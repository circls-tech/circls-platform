import { addOnsField } from '../lib/add_ons.js';
import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import { BadRequest, NotFound } from '../lib/errors.js';
import { assertCap } from '../middleware/require_cap.js';
import { currentUser } from '../middleware/current_user.js';
import { requireAuth } from '../middleware/require_auth.js';
import { assertTermsAccepted } from '../middleware/require_terms.js';
import { perIdentityRateLimit } from '../lib/rate_limit.js';
import { MAX_DURATION_HOURS, tierLength } from '../lib/plan_length.js';
import { passRulesSchema } from '../lib/pass_rules.js';
import { MAX_MIN_QUANTITY, purchaseLinesSchema, tierQuantityProblem } from '../lib/membership_purchase.js';
import { requireTenantMembership } from '../middleware/tenant_context.js';
import { benefitsSchema, coerceBenefits } from '../lib/membership_benefits.js';
import { tierGroupKeySchema, tierGroupsField } from '../lib/membership_tier_groups.js';
import {
  qrTicketConfigSchema,
  toQrTicketConfig,
  toTierQrTicketConfig,
} from '../lib/qr_ticket_config_schema.js';
import {
  addExternalMember,
  countMembersByStatus,
  createMembership,
  refundMember,
  finalizeMembershipCover,
  getMembership,
  listMembershipPurchases,
  listMembershipsForTenant,
  MEMBER_LIST_LIMIT,
  MEMBER_STATUSES,
  listUserMemberships,
  presignMembershipCover,
  purchaseMembership,
  regroupMembershipTiers,
  removeMembershipCover,
  setMembershipActive,
  updateMember,
  submitMembershipForReview,
  updateMembership,
} from '../services/memberships_service.js';
import { DESK_PAYMENT_METHODS } from '../db/schema/index.js';
import { assertMembershipPurchasable } from '../services/consumer_service.js';
import { getVenueById } from '../services/venue_service.js';

/** A plan may only name one of its own organisation's venues. */
async function assertOwnVenue(tenantId: string, venueId: string | null | undefined): Promise<void> {
  if (!venueId) return;
  const venue = await getVenueById(venueId);
  if (!venue || venue.tenantId !== tenantId) throw new NotFound('Venue not found', 'venue_not_found');
}

const termsField = z
  .string()
  .trim()
  .max(5000)
  .transform((s) => (s.length === 0 ? null : s))
  .nullable()
  .optional();

const tierSchema = z
  .object({
  name: z.string().min(1).max(200),
  description: z
    .string()
    .max(2000)
    .optional()
    .transform((v) => v ?? null),
  pricePaise: z.number().int().min(0),
  // A tier runs for whole days, or (a pass sold by the hour) for whole
  // hours: send `durationHours` and `durationDays` is worked out from it.
  durationDays: z.number().int().min(1).max(3650).optional(),
  durationHours: z.number().int().min(1).max(MAX_DURATION_HOURS).nullable().optional(),
  // Access rules checked at check-in. null = none; omitted (an app that
  // predates them) keeps the rules of the live tier with this name.
  passRules: passRulesSchema.nullable().optional(),
  // The fewest that may be bought in one purchase (a group pass: 5). null =
  // one; omitted keeps the live tier's.
  minQuantity: z.number().int().min(2).max(MAX_MIN_QUANTITY).nullable().optional(),
  benefits: benefitsSchema.optional(),
  capacity: z
    .number()
    .int()
    .min(1)
    .nullable()
    .optional()
    .transform((v) => v ?? null),
  // Per-tier QR override: omitted/null = inherit the plan's config;
  // enabled:false = explicitly off for this tier; enabled:true = custom rules.
  qrTicketConfig: qrTicketConfigSchema.optional(),
  // The plan group this tier shows under; null = ungrouped. Omitted (an app
  // that predates groups) keeps the group of the live tier with this name.
  groupKey: tierGroupKeySchema.nullable().optional(),
  })
  .refine((t) => t.durationDays !== undefined || t.durationHours != null, {
    message: 'Give the tier a length: durationDays, or durationHours',
    path: ['durationDays'],
  })
  .refine((t) => tierQuantityProblem(t) === null, {
    message: 'The minimum per purchase cannot be more than the capacity',
    path: ['minQuantity'],
  });
const tiersField = z.array(tierSchema).min(1).max(20);
/** On create a draft may have no tiers yet; submission for review asks for one. */
const createTiersField = z.array(tierSchema).max(20);

/** Map a parsed tier to the service input, coercing its benefits to the typed shape. */
function tierToInput(t: z.infer<typeof tierSchema>) {
  return {
    name: t.name,
    description: t.description,
    pricePaise: t.pricePaise,
    ...tierLength(t),
    passRules: t.passRules,
    minQuantity: t.minQuantity,
    benefits: t.benefits !== undefined ? coerceBenefits(t.benefits) : { items: [] },
    capacity: t.capacity,
    qrTicketConfig: t.qrTicketConfig !== undefined ? toTierQrTicketConfig(t.qrTicketConfig) : null,
    groupKey: t.groupKey,
  };
}

const createSchema = z
  .object({
    venueId: z.string().uuid().optional(),
    name: z.string().min(1).max(200),
    description: z.string().optional(),
    terms: termsField,
    /** Save as a draft instead of sending it to review; tiers may wait. */
    draft: z.boolean().optional(),
    // Legacy single-plan fields (still accepted). A `tiers` array supersedes them;
    // when only these are sent the service synthesizes a single "Standard" tier.
    pricePaise: z.number().int().min(0).optional(),
    durationDays: z.number().int().min(1).max(3650).optional(),
    benefits: benefitsSchema.optional(),
    tiers: createTiersField.optional(),
    tierGroups: tierGroupsField.optional(),
    addOns: addOnsField.optional(),
    qrTicketConfig: qrTicketConfigSchema.optional(),
  })
  .refine(
    (d) =>
      d.draft === true ||
      (d.tiers && d.tiers.length > 0) ||
      (d.pricePaise !== undefined && d.durationDays !== undefined),
    { message: 'Provide tiers, or pricePaise + durationDays (or save as a draft)' },
  );

const updateSchema = z.object({
  venueId: z.string().uuid().nullable().optional(),
  name: z.string().min(1).max(200).optional(),
  description: z.string().nullable().optional(),
  terms: termsField,
  // Legacy membership-level fields stay editable; `tiers` replaces all tiers.
  pricePaise: z.number().int().min(0).optional(),
  durationDays: z.number().int().min(1).max(3650).optional(),
  benefits: benefitsSchema.optional(),
  tiers: tiersField.optional(),
  tierGroups: tierGroupsField.optional(),
  // Editable with the tiers (not while the plan is live).
  addOns: addOnsField.optional(),
  qrTicketConfig: qrTicketConfigSchema.optional(),
});

/** Live-safe regrouping: the groups, and every live tier in display order. */
const regroupSchema = z.object({
  tierGroups: tierGroupsField,
  tiers: z
    .array(z.object({ id: z.string().uuid(), groupKey: tierGroupKeySchema.nullable() }))
    .min(1)
    .max(20),
});

const purchaseSchema = z.object({
  membershipTierId: z.string().uuid().optional(),
  // Several passes in one purchase; when sent it replaces membershipTierId.
  lines: purchaseLinesSchema.optional(),
});

const coverPresignSchema = z.object({ contentType: z.string().min(1).max(100) });
const coverFinalizeSchema = z.object({ storageKey: z.string().min(1).max(512) });

export const membershipRoutes: FastifyPluginAsync = async (app) => {
  app.get('/v1/tenants/:tenantId/memberships', { preHandler: requireAuth }, async (req) => {
    const { tenantId } = req.params as { tenantId: string };
    const user = await currentUser(req);
    await requireTenantMembership(user.id, tenantId);
    return listMembershipsForTenant(tenantId);
  });

  app.post('/v1/tenants/:tenantId/memberships', { preHandler: requireAuth }, async (req) => {
    const { tenantId } = req.params as { tenantId: string };
    const user = await currentUser(req);
    const ctx = await requireTenantMembership(user.id, tenantId);
    assertCap(ctx, 'memberships.write');
    assertTermsAccepted(ctx);
    const parsed = createSchema.safeParse(req.body);
    if (!parsed.success)
      throw new BadRequest('Invalid membership payload', 'bad_request', {
        issues: parsed.error.issues,
      });
    await assertOwnVenue(tenantId, parsed.data.venueId);
    return createMembership({
      tenantId,
      actorUserId: user.id,
      venueId: parsed.data.venueId,
      name: parsed.data.name,
      description: parsed.data.description,
      terms: parsed.data.terms,
      ...(parsed.data.draft !== undefined ? { draft: parsed.data.draft } : {}),
      ...(parsed.data.tiers ? { tiers: parsed.data.tiers.map(tierToInput) } : {}),
      ...(parsed.data.tierGroups ? { tierGroups: parsed.data.tierGroups } : {}),
      ...(parsed.data.addOns ? { addOns: parsed.data.addOns } : {}),
      ...(parsed.data.pricePaise !== undefined ? { pricePaise: parsed.data.pricePaise } : {}),
      ...(parsed.data.durationDays !== undefined ? { durationDays: parsed.data.durationDays } : {}),
      ...(parsed.data.benefits !== undefined ? { benefits: coerceBenefits(parsed.data.benefits) } : {}),
      ...(parsed.data.qrTicketConfig !== undefined
        ? { qrTicketConfig: toQrTicketConfig(parsed.data.qrTicketConfig) }
        : {}),
    });
  });

  app.get('/v1/tenants/:tenantId/memberships/:id', { preHandler: requireAuth }, async (req) => {
    const { tenantId, id } = req.params as { tenantId: string; id: string };
    const user = await currentUser(req);
    await requireTenantMembership(user.id, tenantId);
    const row = await getMembership(id, tenantId);
    if (!row) throw new NotFound('Membership not found', 'membership_not_found');
    return row;
  });

  app.patch('/v1/tenants/:tenantId/memberships/:id', { preHandler: requireAuth }, async (req) => {
    const { tenantId, id } = req.params as { tenantId: string; id: string };
    const user = await currentUser(req);
    const ctx = await requireTenantMembership(user.id, tenantId);
    assertCap(ctx, 'memberships.write');
    const parsed = updateSchema.safeParse(req.body);
    if (!parsed.success)
      throw new BadRequest('Invalid membership patch', 'bad_request', { issues: parsed.error.issues });
    await assertOwnVenue(tenantId, parsed.data.venueId);
    const patch: Parameters<typeof updateMembership>[2] = {};
    if (parsed.data.venueId !== undefined) patch.venueId = parsed.data.venueId;
    if (parsed.data.name !== undefined) patch.name = parsed.data.name;
    if (parsed.data.description !== undefined) patch.description = parsed.data.description;
    if (parsed.data.terms !== undefined) patch.terms = parsed.data.terms;
    if (parsed.data.pricePaise !== undefined) patch.pricePaise = parsed.data.pricePaise;
    if (parsed.data.durationDays !== undefined) patch.durationDays = parsed.data.durationDays;
    if (parsed.data.benefits !== undefined) patch.benefits = coerceBenefits(parsed.data.benefits);
    if (parsed.data.tiers !== undefined) patch.tiers = parsed.data.tiers.map(tierToInput);
    if (parsed.data.tierGroups !== undefined) patch.tierGroups = parsed.data.tierGroups;
    if (parsed.data.addOns !== undefined) patch.addOns = parsed.data.addOns;
    if (parsed.data.qrTicketConfig !== undefined)
      patch.qrTicketConfig = toQrTicketConfig(parsed.data.qrTicketConfig);
    return updateMembership({ tenantId, actorUserId: user.id }, id, patch);
  });

  // Plan groups, each plan's group and the plans' order. Unlike PATCH this
  // works on a live membership: it never changes a price, duration or tier id.
  app.put('/v1/tenants/:tenantId/memberships/:id/tier-groups', { preHandler: requireAuth }, async (req) => {
    const { tenantId, id } = req.params as { tenantId: string; id: string };
    const user = await currentUser(req);
    const ctx = await requireTenantMembership(user.id, tenantId);
    assertCap(ctx, 'memberships.write');
    const parsed = regroupSchema.safeParse(req.body);
    if (!parsed.success)
      throw new BadRequest('Invalid plan groups', 'bad_request', { issues: parsed.error.issues });
    return regroupMembershipTiers({ tenantId, actorUserId: user.id }, id, parsed.data);
  });

  // ── Artwork (PR #110): single cover image, presign → PUT → finalize. ─────────
  app.post(
    '/v1/tenants/:tenantId/memberships/:id/cover/upload-presign',
    { preHandler: requireAuth },
    async (req) => {
      const { tenantId, id } = req.params as { tenantId: string; id: string };
      const parsed = coverPresignSchema.safeParse(req.body);
      if (!parsed.success)
        throw new BadRequest('Invalid presign payload', 'bad_request', { issues: parsed.error.issues });
      const user = await currentUser(req);
      const ctx = await requireTenantMembership(user.id, tenantId);
      assertCap(ctx, 'memberships.write');
      return presignMembershipCover(tenantId, id, parsed.data.contentType);
    },
  );

  app.post('/v1/tenants/:tenantId/memberships/:id/cover', { preHandler: requireAuth }, async (req) => {
    const { tenantId, id } = req.params as { tenantId: string; id: string };
    const parsed = coverFinalizeSchema.safeParse(req.body);
    if (!parsed.success)
      throw new BadRequest('Invalid finalize payload', 'bad_request', { issues: parsed.error.issues });
    const user = await currentUser(req);
    const ctx = await requireTenantMembership(user.id, tenantId);
    assertCap(ctx, 'memberships.write');
    return finalizeMembershipCover(tenantId, id, parsed.data.storageKey);
  });

  app.delete('/v1/tenants/:tenantId/memberships/:id/cover', { preHandler: requireAuth }, async (req) => {
    const { tenantId, id } = req.params as { tenantId: string; id: string };
    const user = await currentUser(req);
    const ctx = await requireTenantMembership(user.id, tenantId);
    assertCap(ctx, 'memberships.write');
    return removeMembershipCover(tenantId, id);
  });

  // ── POST .../memberships/:id/submit — a draft, or a rejected plan the
  // partner has fixed, goes to Circls review ──────────────────────────────
  app.post('/v1/tenants/:tenantId/memberships/:id/submit', { preHandler: requireAuth }, async (req) => {
    const { tenantId, id } = req.params as { tenantId: string; id: string };
    const user = await currentUser(req);
    const ctx = await requireTenantMembership(user.id, tenantId);
    assertCap(ctx, 'memberships.write');
    return submitMembershipForReview({ tenantId, actorUserId: user.id }, id);
  });

  app.post('/v1/tenants/:tenantId/memberships/:id/activate', { preHandler: requireAuth }, async (req) => {
    const { tenantId, id } = req.params as { tenantId: string; id: string };
    const user = await currentUser(req);
    const ctx = await requireTenantMembership(user.id, tenantId);
    assertCap(ctx, 'memberships.write');
    return setMembershipActive({ tenantId, actorUserId: user.id }, id, true);
  });

  app.post('/v1/tenants/:tenantId/memberships/:id/deactivate', { preHandler: requireAuth }, async (req) => {
    const { tenantId, id } = req.params as { tenantId: string; id: string };
    const user = await currentUser(req);
    const ctx = await requireTenantMembership(user.id, tenantId);
    assertCap(ctx, 'memberships.write');
    return setMembershipActive({ tenantId, actorUserId: user.id }, id, false);
  });

  /**
   * Partner-facing: buyers of a membership. `?status=` narrows the list to one
   * state; the counts cover every state either way, so the portal can size its
   * tabs without fetching the rows behind them. `limit` is the cap the rows
   * were taken under, so a caller can tell a short list from a truncated one.
   */
  const purchasesQuery = z.object({ status: z.enum(MEMBER_STATUSES).optional() });

  app.get('/v1/tenants/:tenantId/memberships/:id/purchases', { preHandler: requireAuth }, async (req) => {
    const { tenantId, id } = req.params as { tenantId: string; id: string };
    const parsed = purchasesQuery.safeParse(req.query);
    if (!parsed.success) {
      throw new BadRequest('Invalid member filter', 'bad_request', { issues: parsed.error.issues });
    }
    const user = await currentUser(req);
    await requireTenantMembership(user.id, tenantId);
    const [rows, counts] = await Promise.all([
      listMembershipPurchases(tenantId, id, parsed.data.status),
      countMembersByStatus(tenantId, id),
    ]);
    return { rows, counts, limit: MEMBER_LIST_LIMIT };
  });

  /**
   * A member the partner signed up off-platform. Counts towards tier capacity
   * like any purchase; writes no payment, so it never reaches a payout. What
   * they paid at the desk (`paidPaise`, defaulting to the tier's price), how
   * (`paymentMethod`) and a `note` are kept on the member for the partner's
   * records only.
   */
  const addMemberSchema = z.object({
    name: z.string().min(1).max(200),
    contact: z.string().max(200).optional(),
    membershipTierId: z.string().uuid().optional(),
    startsAt: z.string().datetime().optional(),
    endsAt: z.string().datetime().optional(),
    /** Minor units of the plan's currency. Omit for the tier's price. */
    paidPaise: z.number().int().min(0).max(1_000_000_000_000).optional(),
    paymentMethod: z.enum(DESK_PAYMENT_METHODS).optional(),
    note: z.string().max(1000).optional(),
  });

  app.post(
    '/v1/tenants/:tenantId/memberships/:id/members',
    { preHandler: requireAuth },
    async (req, reply) => {
      const { tenantId, id } = req.params as { tenantId: string; id: string };
      const user = await currentUser(req);
      const memberCtx = await requireTenantMembership(user.id, tenantId);
      assertCap(memberCtx, 'bookings.create');
      assertTermsAccepted(memberCtx);
      const parsed = addMemberSchema.safeParse(req.body);
      if (!parsed.success) {
        throw new BadRequest('Invalid member', 'bad_request', { issues: parsed.error.issues });
      }
      const result = await addExternalMember(
        { tenantId, actorUserId: user.id },
        {
          membershipId: id,
          name: parsed.data.name,
          ...(parsed.data.contact ? { contact: parsed.data.contact } : {}),
          ...(parsed.data.membershipTierId
            ? { membershipTierId: parsed.data.membershipTierId }
            : {}),
          ...(parsed.data.startsAt ? { startsAt: new Date(parsed.data.startsAt) } : {}),
          ...(parsed.data.endsAt ? { endsAt: new Date(parsed.data.endsAt) } : {}),
          ...(parsed.data.paidPaise != null ? { paidPaise: parsed.data.paidPaise } : {}),
          ...(parsed.data.paymentMethod ? { paymentMethod: parsed.data.paymentMethod } : {}),
          ...(parsed.data.note?.trim() ? { note: parsed.data.note } : {}),
        },
      );
      return reply.code(201).send(result);
    },
  );

  /**
   * Refund a member's purchase and end their membership. Distinct from the
   * cancel above, which only frees the seat and moves no money. The refund
   * cancels the booking behind the purchase, so it needs `bookings.cancel`,
   * the same as refunding any other booking: Read-only members can't.
   */
  const refundMemberSchema = z.object({ reason: z.string().min(1).max(500) });

  app.post(
    '/v1/tenants/:tenantId/memberships/:membershipId/members/:userMembershipId/refund',
    { preHandler: requireAuth },
    async (req) => {
      const { tenantId, membershipId, userMembershipId } = req.params as {
        tenantId: string;
        membershipId: string;
        userMembershipId: string;
      };
      const user = await currentUser(req);
      const memberCtx = await requireTenantMembership(user.id, tenantId);
      assertCap(memberCtx, 'bookings.cancel');
      assertTermsAccepted(memberCtx);
      const parsed = refundMemberSchema.safeParse(req.body);
      if (!parsed.success) {
        throw new BadRequest('A reason is required', 'bad_request', {
          issues: parsed.error.issues,
        });
      }
      return refundMember(
        { tenantId, actorUserId: user.id },
        userMembershipId,
        membershipId,
        parsed.data.reason,
      );
    },
  );

  /** Correct a member's validity window, or cancel their membership. */
  const updateMemberSchema = z
    .object({
      startsAt: z.string().datetime().optional(),
      endsAt: z.string().datetime().optional(),
      status: z.enum(['active', 'cancelled']).optional(),
    })
    .refine((d) => Object.keys(d).length > 0, { message: 'Nothing to update' });

  // Nested under the plan on purpose: /v1/tenants/:tenantId/members/:userId is
  // already taken by team-member role edits, and fastify matches on path shape
  // rather than param name, so a flat path here collides and the server refuses
  // to boot.
  app.patch(
    '/v1/tenants/:tenantId/memberships/:membershipId/members/:userMembershipId',
    { preHandler: requireAuth },
    async (req) => {
      const { tenantId, membershipId, userMembershipId } = req.params as {
        tenantId: string;
        membershipId: string;
        userMembershipId: string;
      };
      const user = await currentUser(req);
      const memberCtx = await requireTenantMembership(user.id, tenantId);
      assertTermsAccepted(memberCtx);
      const parsed = updateMemberSchema.safeParse(req.body);
      if (!parsed.success) {
        throw new BadRequest('Invalid update', 'bad_request', { issues: parsed.error.issues });
      }
      // Desk work on the booking behind the purchase, which Staff do too:
      // cancelling a member takes bookings.cancel; renewing, re-dating or
      // reactivating one takes bookings.create.
      if (parsed.data.status === 'cancelled') assertCap(memberCtx, 'bookings.cancel');
      if (parsed.data.status === 'active' || parsed.data.startsAt || parsed.data.endsAt) {
        assertCap(memberCtx, 'bookings.create');
      }
      await updateMember({ tenantId, actorUserId: user.id }, userMembershipId, membershipId, {
        ...(parsed.data.startsAt ? { startsAt: new Date(parsed.data.startsAt) } : {}),
        ...(parsed.data.endsAt ? { endsAt: new Date(parsed.data.endsAt) } : {}),
        ...(parsed.data.status ? { status: parsed.data.status } : {}),
      });
      return { ok: true };
    },
  );

  app.post('/v1/memberships/:id/purchase', { preHandler: [requireAuth, perIdentityRateLimit(app)] }, async (req) => {
    const { id } = req.params as { id: string };
    const user = await currentUser(req);
    const parsed = purchaseSchema.safeParse(req.body ?? {});
    if (!parsed.success)
      throw new BadRequest('Invalid purchase payload', 'bad_request', { issues: parsed.error.issues });
    // The same on-sale rules as /v1/consumer/memberships/:id/purchase.
    await assertMembershipPurchasable(id);
    return purchaseMembership({
      membershipId: id,
      userId: user.id,
      membershipTierId: parsed.data.membershipTierId,
      lines: parsed.data.lines,
    });
  });

  // Current user's active memberships (across tenants).
  app.get('/v1/users/me/memberships', { preHandler: requireAuth }, async (req) => {
    const user = await currentUser(req);
    return listUserMemberships(user.id);
  });
};
