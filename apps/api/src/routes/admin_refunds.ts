import type { FastifyPluginAsync, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { and, eq, ne } from 'drizzle-orm';
import { db } from '../db/client.js';
import { bookings, memberships, payments, userMemberships } from '../db/schema/index.js';
import { can } from '../lib/authz/can.js';
import type { Capability } from '../lib/authz/capabilities.js';
import { getPlatformTenantId } from '../lib/authz/platform_tenant.js';
import { BadRequest, Forbidden, NotFound } from '../lib/errors.js';
import { currentUser } from '../middleware/current_user.js';
import { requireAuth } from '../middleware/require_auth.js';
import { requireTenantMembership } from '../middleware/tenant_context.js';
import { assertCap } from '../middleware/require_cap.js';
import { listBookings } from '../services/bookings_read_service.js';
import { cancelPaidBooking, previewCancellation } from '../services/cancellation_service.js';
import type { CustomerSearch } from '../services/customer_search.js';
import { getEventById, listEventBookings } from '../services/events_service.js';
import { listMembershipPurchases, refundMember } from '../services/memberships_service.js';
import { isPaidOutCharge, issueRefund, paidOutError } from '../services/refund_service.js';
import { getVenueById } from '../services/venue_service.js';

const refundBodySchema = z.object({
  amountPaise: z.number().int().positive(),
  reason: z.string().min(1).max(500),
});

const bookingRefundBodySchema = z.object({ reason: z.string().trim().min(1).max(500) });
const idParamSchema = z.object({ id: z.string().uuid() });

/** The longest stretch of a venue's bookings one request may list. */
const MAX_WINDOW_MS = 100 * 86_400_000;
const windowQuerySchema = z
  .object({ from: z.string().datetime(), to: z.string().datetime() })
  .refine((w) => {
    const ms = Date.parse(w.to) - Date.parse(w.from);
    return ms > 0 && ms <= MAX_WINDOW_MS;
  }, 'Choose a range of up to 100 days');

const searchQuerySchema = z.object({ q: z.string().trim().max(100).optional() });

/**
 * The signed-in Circls team member, holding `cap` on the platform tenant.
 * `seesContacts` = may see customers' contact details, which follow the user
 * reports (`admin.users.read`) as they do in the audit log.
 */
async function requirePlatformCap(req: FastifyRequest, cap: Capability) {
  const user = await currentUser(req);
  const ctx = await requireTenantMembership(user.id, await getPlatformTenantId());
  assertCap(ctx, cap);
  return { userId: user.id, seesContacts: can(ctx, 'admin.users.read') };
}

/** The list's `?q=`, matched against contact details only if they're shown. */
function searchParam(req: FastifyRequest, seesContacts: boolean): CustomerSearch | undefined {
  const parsed = searchQuerySchema.safeParse(req.query);
  if (!parsed.success) {
    throw new BadRequest('Invalid search', 'bad_request', { issues: parsed.error.issues });
  }
  return parsed.data.q ? { q: parsed.data.q, contacts: seesContacts } : undefined;
}

function idParam(req: FastifyRequest): string {
  const parsed = idParamSchema.safeParse(req.params);
  if (!parsed.success) {
    throw new BadRequest('Invalid id', 'bad_request', { issues: parsed.error.issues });
  }
  return parsed.data.id;
}

/**
 * The membership a booking bought, if it bought one that hasn't ended: its
 * refund also has passes to end, which refundMember does.
 */
async function membershipBoughtWith(bookingId: string) {
  const [pass] = await db
    .select({
      userMembershipId: userMemberships.id,
      membershipId: memberships.id,
      tenantId: memberships.tenantId,
    })
    .from(userMemberships)
    .innerJoin(payments, eq(payments.id, userMemberships.paymentId))
    .innerJoin(memberships, eq(memberships.id, userMemberships.membershipId))
    .where(and(eq(payments.bookingId, bookingId), ne(userMemberships.status, 'cancelled')))
    .limit(1);
  return pass;
}

/**
 * Refunding a partner's customers from the admin portal:
 *
 *   GET  /v1/admin/events/:id/bookings?q        — an event's registrations
 *   GET  /v1/admin/venues/:id/bookings?from&to  — a venue's court bookings
 *   GET  /v1/admin/memberships/:id/members?q    — a plan's members
 *        each with whether its money has reached the partner
 *        (`admin.payouts.read`; contact details, registration answers and
 *        notes are blank without `admin.users.read`)
 *   GET  /v1/admin/bookings/:id/refund-preview  — what a refund would return
 *   POST /v1/admin/bookings/:id/refund          — cancel and refund in full
 *        (`admin.payouts.execute`), whichever of the three it is
 *
 * The same cancellation a partner's own refund is, except that it still works
 * once the money has been paid out; the partner's doesn't.
 *
 * POST /v1/admin/payments/:paymentId/refund
 *
 * Manual, out-of-policy refunds — used when the standard cancellation tiers
 * don't fit (goodwill, billing dispute, partial-service complaint). Bypasses
 * `computeRefundPolicy()` entirely; `issueRefund()` still validates that the
 * requested amount doesn't exceed the remaining-to-refund balance.
 *
 * Authorisation (capability-based):
 *   1. Platform admin with `admin.payouts.execute` (owner/manager of the Circls
 *      platform tenant), OR
 *   2. A member of the tenant the payment belongs to with `payments.refund`
 *      (owner/manager) — self-service refund. Not for money already paid out
 *      to them: that is a 409 `already_paid_out`.
 *
 * `bySelf=false` audit semantics apply implicitly: this is always a staff
 * override.
 */
export const adminRefundRoutes: FastifyPluginAsync = async (app) => {
  app.get('/v1/admin/events/:id/bookings', { preHandler: requireAuth }, async (req) => {
    const { seesContacts } = await requirePlatformCap(req, 'admin.payouts.read');
    const search = searchParam(req, seesContacts);
    const event = await getEventById(idParam(req));
    if (!event) throw new NotFound('Event not found', 'event_not_found');
    const rows = await listEventBookings(event.tenantId, event.id, search);
    if (seesContacts) return { rows };
    return {
      rows: rows.map((r) => ({
        ...r,
        customerContact: null,
        customerEmail: null,
        customerPhone: null,
        answers: [],
      })),
    };
  });

  app.get('/v1/admin/venues/:id/bookings', { preHandler: requireAuth }, async (req) => {
    const { seesContacts } = await requirePlatformCap(req, 'admin.payouts.read');
    const id = idParam(req);
    const parsed = windowQuerySchema.safeParse(req.query);
    if (!parsed.success) {
      throw new BadRequest('Invalid date range', 'bad_request', { issues: parsed.error.issues });
    }
    const venue = await getVenueById(id);
    if (!venue) throw new NotFound('Venue not found', 'venue_not_found');
    const all = await listBookings(venue.tenantId, venue.id, {
      fromIso: parsed.data.from,
      toIso: parsed.data.to,
    });
    const rows = all.filter((b) => b.itemType === 'slot');
    if (seesContacts) return { rows };
    return { rows: rows.map((r) => ({ ...r, customerContact: null, note: null })) };
  });

  app.get('/v1/admin/memberships/:id/members', { preHandler: requireAuth }, async (req) => {
    const { seesContacts } = await requirePlatformCap(req, 'admin.payouts.read');
    const search = searchParam(req, seesContacts);
    const [plan] = await db
      .select({ id: memberships.id, tenantId: memberships.tenantId })
      .from(memberships)
      .where(eq(memberships.id, idParam(req)))
      .limit(1);
    if (!plan) throw new NotFound('Membership not found', 'membership_not_found');
    const rows = await listMembershipPurchases(plan.tenantId, plan.id, undefined, search);
    if (seesContacts) return { rows };
    return { rows: rows.map((r) => ({ ...r, buyerContact: null, note: null })) };
  });

  app.get('/v1/admin/bookings/:id/refund-preview', { preHandler: requireAuth }, async (req) => {
    await requirePlatformCap(req, 'admin.payouts.execute');
    return previewCancellation(idParam(req), false);
  });

  app.post('/v1/admin/bookings/:id/refund', { preHandler: requireAuth }, async (req) => {
    const { userId: actorUserId } = await requirePlatformCap(req, 'admin.payouts.execute');
    const id = idParam(req);
    const parsed = bookingRefundBodySchema.safeParse(req.body);
    if (!parsed.success) {
      throw new BadRequest('A reason is required', 'bad_request', { issues: parsed.error.issues });
    }
    const { reason } = parsed.data;
    const pass = await membershipBoughtWith(id);
    const result = pass
      ? await refundMember(
          { tenantId: pass.tenantId, actorUserId },
          pass.userMembershipId,
          pass.membershipId,
          reason,
          { byCircls: true },
        )
      : await cancelPaidBooking({
          bookingId: id,
          actorUserId,
          reason,
          bySelf: false,
          byCircls: true,
        });
    return {
      bookingId: id,
      status: 'cancelled' as const,
      refundPaise: result.refundPaise,
      ...(result.refundId ? { refundId: result.refundId } : {}),
      ...(result.refundStatus ? { refundStatus: result.refundStatus } : {}),
    };
  });

  app.post(
    '/v1/admin/payments/:paymentId/refund',
    { preHandler: requireAuth },
    async (req) => {
      const { paymentId } = req.params as { paymentId: string };
      const parsed = refundBodySchema.safeParse(req.body);
      if (!parsed.success) {
        throw new BadRequest('Invalid refund payload', 'bad_request', {
          issues: parsed.error.issues,
        });
      }

      const [payment] = await db
        .select()
        .from(payments)
        .where(eq(payments.id, paymentId))
        .limit(1);
      if (!payment) throw new NotFound('Payment not found', 'payment_not_found');
      if (payment.kind !== 'charge') {
        throw new BadRequest('Can only refund a charge row', 'not_a_charge');
      }

      const user = await currentUser(req);

      // 1. Platform admin with refund/payout power?
      let allowed = false;
      const platformTenantId = await getPlatformTenantId();
      try {
        const platformCtx = await requireTenantMembership(user.id, platformTenantId);
        allowed = can(platformCtx, 'admin.payouts.execute');
      } catch (err) {
        // Only "not a member of the platform tenant" is an expected miss here —
        // fall through to the tenant self-service check. Anything else (DB
        // faults, etc.) must propagate rather than be masked as "not allowed".
        if (!(err instanceof Forbidden && err.code === 'tenant_forbidden')) throw err;
      }
      // 2. Otherwise, a member of the payment's own tenant with payments.refund
      //    (owner/manager) — partner self-service refund.
      if (!allowed) {
        try {
          const tenantCtx = await requireTenantMembership(user.id, payment.tenantId);
          assertCap(tenantCtx, 'payments.refund');
          if (await isPaidOutCharge(db, payment.id)) throw paidOutError();
          allowed = true;
        } catch (err) {
          // Swallow ONLY the "not a member" miss and the capability denial;
          // genuine errors (DB faults) propagate.
          const benign =
            err instanceof Forbidden &&
            (err.code === 'tenant_forbidden' || err.code === 'forbidden_capability');
          if (!benign) throw err;
        }
      }
      if (!allowed) {
        throw new Forbidden('Admin refund requires platform-admin or tenant-owner', 'admin_required');
      }

      // Refund the charge in the URL: a booking can carry several (a
      // gateway switch, a failover, a duplicate payment).
      return issueRefund({
        bookingId: payment.bookingId,
        chargePaymentId: payment.id,
        amountPaise: parsed.data.amountPaise,
        reason: parsed.data.reason,
        actorUserId: user.id,
      });
    },
  );
};
