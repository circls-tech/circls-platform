import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import { BadRequest } from '../lib/errors.js';
import { perIdentityRateLimit } from '../lib/rate_limit.js';
import { currentUser } from '../middleware/current_user.js';
import { requireAuth } from '../middleware/require_auth.js';
import { assertCap, assertTenantActive } from '../middleware/require_cap.js';
import { requireTenantMembership } from '../middleware/tenant_context.js';
import {
  type QrScanSubject,
  findFriendTicketsByPhone,
  listPassesForBooking,
  undoCheckIn,
  validateQrTicket,
} from '../services/qr_ticket_service.js';

/**
 * Exactly one subject: the scanned `code`, or — for a desk lookup by name,
 * where staff have the booking or membership in front of them but never the
 * code — the `bookingId` / `userMembershipId` the pass belongs to, or the
 * `ticketId` of one particular pass picked from a booking's list.
 */
export const qrValidateBodySchema = z
  .object({
    code: z.string().min(1).max(200).optional(),
    bookingId: z.string().uuid().optional(),
    userMembershipId: z.string().uuid().optional(),
    ticketId: z.string().uuid().optional(),
    /** false = peek without spending a scan (default true). */
    consume: z.boolean().optional(),
  })
  .refine(
    (b) =>
      [b.code, b.bookingId, b.userMembershipId, b.ticketId].filter((v) => v !== undefined).length === 1,
    { message: 'Send exactly one of code, bookingId, userMembershipId or ticketId' },
  );

export function qrScanSubjectOf(body: z.infer<typeof qrValidateBodySchema>): QrScanSubject {
  if (body.code !== undefined) return { code: body.code };
  if (body.bookingId !== undefined) return { bookingId: body.bookingId };
  if (body.ticketId !== undefined) return { ticketId: body.ticketId };
  return { userMembershipId: body.userMembershipId! };
}

/**
 * Door check-in: validate (and by default consume) a QR ticket, found by its
 * scanned code or by the booking / membership it was issued for. Any member of
 * the tenant can scan, Read-only included, so no capability gates it; a
 * suspended tenant can still look a pass up but not admit anyone. Codes and
 * ids from other tenants read as not_found, so the endpoint can't be used to
 * probe foreign tickets.
 */
const undoParamsSchema = z.object({ tenantId: z.string().uuid(), ticketId: z.string().uuid() });

const undoBodySchema = z.object({
  /** The pass's scan count as the caller saw it; a pass that moved on is a 409. */
  scanCount: z.number().int().min(1),
});

const bookingParamsSchema = z.object({ tenantId: z.string().uuid(), bookingId: z.string().uuid() });

const friendSearchBodySchema = z.object({ phone: z.string().trim().min(7).max(32) });

export const qrTicketRoutes: FastifyPluginAsync = async (app) => {
  // Which tickets the friend with this phone number holds, for Find by name.
  // Any member may ask, like the scan itself. A POST, so the number stays out
  // of URLs and request logs; limited, so numbers can't be tried in bulk.
  app.post(
    '/v1/tenants/:tenantId/qr-tickets/find-friend',
    { preHandler: [requireAuth, perIdentityRateLimit(app)] },
    async (req) => {
      const { tenantId } = req.params as { tenantId: string };
      const user = await currentUser(req);
      await requireTenantMembership(user.id, tenantId);
      const parsed = friendSearchBodySchema.safeParse(req.body);
      if (!parsed.success) throw new BadRequest('Enter a whole phone number', 'bad_request');
      return { rows: await findFriendTicketsByPhone(tenantId, parsed.data.phone) };
    },
  );

  // The passes one booking holds, for checking a party in together or one
  // by one. Any member may read it, like the scan itself; it never returns
  // a pass's code, and another organisation's booking lists nothing.
  app.get(
    '/v1/tenants/:tenantId/bookings/:bookingId/qr-tickets',
    { preHandler: requireAuth },
    async (req) => {
      const parsed = bookingParamsSchema.safeParse(req.params);
      if (!parsed.success) throw new BadRequest('Invalid booking id', 'bad_request');
      const user = await currentUser(req);
      await requireTenantMembership(user.id, parsed.data.tenantId);
      return { rows: await listPassesForBooking(parsed.data.tenantId, parsed.data.bookingId) };
    },
  );

  app.post(
    '/v1/tenants/:tenantId/qr-tickets/validate',
    { preHandler: requireAuth },
    async (req) => {
      const { tenantId } = req.params as { tenantId: string };
      const user = await currentUser(req);
      const ctx = await requireTenantMembership(user.id, tenantId);
      const parsed = qrValidateBodySchema.safeParse(req.body);
      if (!parsed.success)
        throw new BadRequest('Invalid scan payload', 'bad_request', {
          issues: parsed.error.issues,
        });
      if (parsed.data.consume ?? true) assertTenantActive(ctx);
      return validateQrTicket({ tenantId, actorUserId: user.id }, qrScanSubjectOf(parsed.data), {
        consume: parsed.data.consume ?? true,
      });
    },
  );

  // Take back a check-in made by mistake. It makes a spent pass good again, so
  // unlike checking in it is for those who run the events: Owners and Managers.
  app.post(
    '/v1/tenants/:tenantId/qr-tickets/:ticketId/undo-check-in',
    { preHandler: requireAuth },
    async (req) => {
      const params = undoParamsSchema.safeParse(req.params);
      if (!params.success) throw new BadRequest('Invalid ticket id', 'bad_request');
      const { tenantId, ticketId } = params.data;
      const user = await currentUser(req);
      const ctx = await requireTenantMembership(user.id, tenantId);
      assertCap(ctx, 'events.write');
      const body = undoBodySchema.safeParse(req.body);
      if (!body.success)
        throw new BadRequest('Invalid undo payload', 'bad_request', { issues: body.error.issues });
      return undoCheckIn({ tenantId, actorUserId: user.id }, ticketId, body.data.scanCount);
    },
  );
};
