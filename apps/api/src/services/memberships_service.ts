/**
 * Memberships service — Phase 15.
 *
 * Free memberships skip KYC and activate instantly. Paid memberships require
 * tenant.kyc_status='verified', insert a `payments` row of kind='charge', and
 * call `payments_service.createPaymentOrder` so the Phase 12 webhook can move
 * the payment from 'pending' → 'captured' once the customer pays.
 *
 * Simplification (documented): the `user_membership_status` enum doesn't have
 * a 'pending' value, so paid purchases insert a `user_memberships` row with
 * status='active' immediately. The payment_id linkage discriminates "really
 * paid" from "awaiting capture" — a future migration can add 'pending' and the
 * webhook can flip it to 'active'. For the walk-in/MVP flow this is good
 * enough; the consumer Flutter app will gate access via payment status.
 */
import { randomUUID } from 'node:crypto';
import { and, eq, inArray, isNull, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import {
  memberships,
  type Membership,
  type MembershipBenefits,
  type MembershipTierGroup,
  userMemberships,
} from '../db/schema/memberships.js';
import { DESK_PAYMENT_METHODS, type DeskPaymentMethod } from '../db/schema/memberships.js';
import type { QrTicketConfig } from '../db/schema/qr_ticket_config.js';
import { membershipTiers } from '../db/schema/membership_tiers.js';
import { qrTickets } from '../db/schema/qr_tickets.js';
import { bookings } from '../db/schema/bookings.js';
import { payments } from '../db/schema/payments.js';
import { tenants } from '../db/schema/tenants.js';
import { writeAudit, type AuditCtx } from '../lib/audit.js';
import { cancelPaidBooking, type CancelResult } from './cancellation_service.js';
import { currentVenueId } from './current_venue.js';
import { BadRequest, Conflict, NotFound } from '../lib/errors.js';
import { autoApproves, isSubmittable, latestRejection, type ListingRejection, submitForReview } from './listing_review.js';
import { logger } from '../lib/logger.js';
import { purchaseProblem, type PurchaseLine } from '../lib/membership_purchase.js';
import { awaitingStart, memberTerms, type MemberPassRules, type PassRules } from '../lib/pass_rules.js';
import { getStorage } from '../lib/storage.js';
import { publicKeyIdFor, type PaymentProviderId } from '../lib/gateway.js';
import * as paymentsService from './payments_service.js';
import { onBookingConfirmed } from './notification_hooks.js';
import { paidOutPayment } from './settlement_credit.js';
import { customerSearch, type CustomerSearch } from './customer_search.js';
import {
  issueQrTicketsForUserMembership,
  qrTicketDataUrl,
  refreshQrWindowForUserMembership,
  restoreQrTicketsForUserMembership,
  revokeQrTicketsForUserMembership,
} from './qr_ticket_service.js';
import { computeCheckout } from './checkout_pricing.js';
import {
  buildBillingMetadata,
  computeChargeSnapshots,
  resolveBillingConfig,
} from './billing_config.js';
import { recordRedemption } from './coupon_service.js';
import { onListingSubmitted } from './notification_hooks.js';
import type { CouponPricing } from './booking_service.js';
import {
  listTiersWithRemaining,
  regroupTiers,
  replaceTiers,
  tiersWithRemainingByMembership,
  ungroupMissingKeys,
  type MembershipTierInput,
  type MembershipTierWithRemaining,
} from './membership_tiers_service.js';
import { assertKnownGroupKeys, carryOverGroupKeys } from '../lib/membership_tier_groups.js';
import type { AddOnInput, AddOnLine } from '../lib/add_ons.js';
import {
  claimAddOns,
  insertBookingAddOns,
  addOnsForBookings,
  listAddOnsWithRemaining,
  pruneAddOnTiers,
  type AddOnWithRemaining,
  writeAddOns,
} from './add_ons_service.js';

/** Partner-facing membership row enriched with the derived artwork URL (PR #110). */
export interface PartnerMembership extends Membership {
  coverUrl: string | null;
}

/** Partner-facing membership with its live plan tiers attached. */
export type PartnerMembershipWithTiers = PartnerMembership & {
  tiers: MembershipTierWithRemaining[];
  /** On the detail read: what a draft or rejected plan still lacks before
   *  review ([] when complete, and on every other status). Absent on write
   *  results. */
  missing?: ('tiers')[];
  /** On the detail read of a rejected plan: why Circls rejected it. */
  rejection?: ListingRejection | null;
  /** On the detail read: the plan's add-ons with what is left of each. */
  addOns?: AddOnWithRemaining[];
};

function withCoverUrl(m: Membership): PartnerMembership {
  return { ...m, coverUrl: m.coverStorageKey ? getStorage().publicUrl(m.coverStorageKey) : null };
}

export async function listMembershipsForTenant(
  tenantId: string,
): Promise<PartnerMembershipWithTiers[]> {
  const rows = await db.select().from(memberships).where(eq(memberships.tenantId, tenantId));
  const byMembership = await tiersWithRemainingByMembership(db, rows.map((r) => r.id));
  return rows.map((r) => ({ ...withCoverUrl(r), tiers: byMembership.get(r.id) ?? [] }));
}

export async function getMembership(
  membershipId: string,
  tenantId: string,
): Promise<PartnerMembershipWithTiers | null> {
  const [row] = await db
    .select()
    .from(memberships)
    .where(and(eq(memberships.id, membershipId), eq(memberships.tenantId, tenantId)))
    .limit(1);
  if (!row) return null;
  const tiers = await listTiersWithRemaining(db, membershipId);
  // What a draft or rejected plan still lacks before review, as submission
  // will judge it; and, once rejected, what Circls asked to change.
  const missing = isSubmittable(row.status) ? membershipMissing(tiers.length) : [];
  const rejection = row.status === 'rejected' ? await latestRejection('membership', row.id) : null;
  const addOns = await listAddOnsWithRemaining(db, { membershipId });
  return { ...withCoverUrl(row), tiers, addOns, missing, rejection };
}

export interface MembershipPurchaseRow {
  userMembershipId: string;
  /** Add-ons bought in the same purchase as this pass (shared by its passes). */
  addOns: { name: string; quantity: number }[];
  buyerName: string | null;
  buyerContact: string | null;
  /** The tier the buyer purchased, or null for legacy/no-tier purchases. */
  tierName: string | null;
  /** True when the partner added this member by hand — no circls account
   *  behind them, and no money passed through circls. */
  external: boolean;
  /** circls took money for this membership, so it can be refunded. False for
   *  hand-added and free memberships, which have nothing to give back. */
  refundable: boolean;
  /** What they paid has been sent on to the partner, so the partner can no
   *  longer refund it — only Circls can. False once it's fully refunded. */
  paidOut: boolean;
  /** The booking their payment was for, which a refund is made against; null
   *  when no payment is behind the membership. */
  bookingId: string | null;
  /** What a hand-added member paid the partner directly, in minor units of the
   *  plan's currency; null for consumer purchases and members recorded before
   *  the desk kept this. */
  paidPaise: number | null;
  /** How a hand-added member paid, when the desk recorded it. */
  paymentMethod: DeskPaymentMethod | null;
  /** The partner's note on the member, if any. */
  note: string | null;
  status: string;
  startsAt: string;
  endsAt: string;
  /** The pass has not started: its clock begins at the first check-in, and
   *  `endsAt` is only the date it must be used by. */
  awaitingCheckIn: boolean;
  /** Visits counted on the pass so far. */
  visitsUsed: number;
  /** A punch pass: the visits it was sold with (null = no total). */
  visitsTotal: number | null;
  /** The visits it allows in a week (null = no weekly limit). */
  visitsPerWeek: number | null;
  /** Passes still standing that were bought in the same purchase as this
   *  one, itself included. A refund returns the whole payment and ends them
   *  all. 1 for a pass bought on its own, or with no payment behind it. */
  purchasePasses: number;
  /** Of those, the ones besides this pass: what a refund of it would also
   *  end. Unlike `purchasePasses`, exact for a pass already cancelled. */
  otherPasses: number;
  /** Bought on circls and not paid for yet: the checkout is still open. The
   *  pass holds its seat but has no QR and admits nobody. It becomes a member
   *  when the payment lands, or is cancelled when the checkout is abandoned. */
  awaitingPayment: boolean;
  createdAt: string;
}

/** The member states a partner can list separately. */
export const MEMBER_STATUSES = ['active', 'expired', 'cancelled'] as const;

export type MemberStatus = (typeof MEMBER_STATUSES)[number];

/** How many members a plan holds in each state, whatever the listing shows. */
export type MemberStatusCounts = Record<MemberStatus, number>;

/** Most rows one members listing returns. Reported to the caller so it can say
 *  when there are more than it was given. */
export const MEMBER_LIST_LIMIT = 500;

/**
 * Buyers of a membership (partner-facing). Joins user_memberships → users; the
 * buyer's display name / phone / email are surfaced for the partner's records.
 * Tenant-scoped via the parent membership.
 *
 * `status` narrows the list to one state. The filter is applied in SQL rather
 * than in the portal because the query is capped: on a plan that has churned
 * through hundreds of members, the newest 500 rows are mostly lapsed ones, and
 * filtering after the cap would hide active members the partner needs. `search`
 * is applied there too, for the same reason.
 */
export async function listMembershipPurchases(
  tenantId: string,
  membershipId: string,
  status?: MemberStatus,
  search?: CustomerSearch,
): Promise<MembershipPurchaseRow[]> {
  const raw = await db.execute<Record<string, unknown>>(sql`
    select um.id, um.status, um.starts_at, um.ends_at, um.created_at,
           u.display_name, u.phone_e164, u.email, mt.name as tier_name,
           um.external_name, um.external_contact, um.user_id, um.payment_id,
           um.desk_paid_paise, um.desk_payment_method, um.note,
           um.pass_rules, um.activated_at, um.visits_used,
           (select count(*)::int from user_memberships x
             where um.payment_id is not null
               and x.payment_id = um.payment_id
               and x.status <> 'cancelled') as purchase_passes,
           (select count(*)::int from user_memberships x
             where um.payment_id is not null
               and x.payment_id = um.payment_id
               and x.id <> um.id
               and x.status <> 'cancelled') as other_passes,
           (um.status = 'active' and b.status = 'pending') as awaiting_payment,
           b.status as booking_status, um.booking_id,
           pay.booking_id as paid_booking_id,
           exists (
             select 1 from payments p
              where p.booking_id = pay.booking_id
                and p.kind = 'charge'
                and p.status in ('captured', 'partially_refunded')
                and ${paidOutPayment('p')}
           ) as paid_out
    from user_memberships um
    join memberships m on m.id = um.membership_id
    left join bookings b on b.id = um.booking_id
    left join payments pay on pay.id = um.payment_id
    left join users u on u.id = um.user_id
    left join membership_tiers mt on mt.id = um.membership_tier_id
    where m.tenant_id = ${tenantId} and um.membership_id = ${membershipId}
      ${status ? sql`and um.status = ${status}` : sql``}
      ${customerSearch(search, {
        names: [sql`u.display_name`, sql`um.external_name`],
        contacts: [sql`u.phone_e164`, sql`u.email`, sql`um.external_contact`],
      })}
    order by um.created_at desc
    limit ${MEMBER_LIST_LIMIT}
  `);
  const rows = raw as unknown as Record<string, unknown>[];
  const extras = await addOnsForBookings(
    db,
    [...new Set(rows.flatMap((r) => (r['booking_id'] ? [r['booking_id'] as string] : [])))],
  );
  return rows.map((r) => ({
    userMembershipId: r['id'] as string,
    // Bought with the whole purchase, so every pass of it shows the same list.
    addOns: (r['booking_id'] ? (extras.get(r['booking_id'] as string) ?? []) : []).map((a) => ({
      name: a.name,
      quantity: a.quantity,
    })),
    buyerName:
      (r['display_name'] as string | null) ?? (r['external_name'] as string | null) ?? null,
    buyerContact:
      (r['phone_e164'] as string | null) ??
      (r['email'] as string | null) ??
      (r['external_contact'] as string | null) ??
      null,
    tierName: (r['tier_name'] as string | null) ?? null,
    external: r['user_id'] === null,
    // Only where there is money to hand back: not before it has arrived
    // (booking still pending), and not once it has gone back or never came
    // (booking cancelled — a refunded member the partner reactivated, or a
    // checkout that was dropped).
    refundable:
      r['payment_id'] !== null &&
      r['status'] !== 'cancelled' &&
      r['booking_status'] !== 'pending' &&
      r['booking_status'] !== 'cancelled',
    paidOut: r['paid_out'] === true,
    bookingId: (r['paid_booking_id'] as string | null) ?? null,
    // bigint comes back from pg as a string.
    paidPaise: r['desk_paid_paise'] == null ? null : Number(r['desk_paid_paise']),
    paymentMethod: (r['desk_payment_method'] as DeskPaymentMethod | null) ?? null,
    note: (r['note'] as string | null) ?? null,
    status: r['status'] as string,
    startsAt: new Date(r['starts_at'] as string).toISOString(),
    endsAt: new Date(r['ends_at'] as string).toISOString(),
    awaitingCheckIn: awaitingStart(r['pass_rules'] as PassRules | null, r['activated_at'] ? new Date(r['activated_at'] as string) : null),
    visitsUsed: Number(r['visits_used'] ?? 0),
    visitsTotal: (r['pass_rules'] as PassRules | null)?.visits ?? null,
    visitsPerWeek: (r['pass_rules'] as PassRules | null)?.visitsPerWeek ?? null,
    purchasePasses: Math.max(1, Number(r['purchase_passes'] ?? 1)),
    otherPasses: Number(r['other_passes'] ?? 0),
    awaitingPayment: r['awaiting_payment'] === true,
    createdAt: new Date(r['created_at'] as string).toISOString(),
  }));
}

/**
 * How many members the plan holds in each state. Counted separately from the
 * listing so a tab can show its size without loading its rows — and so the
 * counts stay honest when the listing hits its cap.
 */
export async function countMembersByStatus(
  tenantId: string,
  membershipId: string,
): Promise<MemberStatusCounts> {
  const raw = await db.execute<Record<string, unknown>>(sql`
    select um.status, count(*)::int as n
      from user_memberships um
      join memberships m on m.id = um.membership_id
     where m.tenant_id = ${tenantId} and um.membership_id = ${membershipId}
     group by um.status
  `);
  const counts: MemberStatusCounts = { active: 0, expired: 0, cancelled: 0 };
  for (const r of raw as unknown as Record<string, unknown>[]) {
    const key = r['status'] as MemberStatus;
    if (key in counts) counts[key] = Number(r['n']);
  }
  return counts;
}

export interface CreateMembershipInput {
  tenantId: string;
  actorUserId: string;
  /** Save as a draft — tiers may wait; submission for review asks for one. */
  draft?: boolean | undefined;
  venueId?: string | undefined;
  name: string;
  description?: string | undefined;
  terms?: string | null | undefined;
  /**
   * Plan tiers (min 1). When omitted, a single "Standard" tier is synthesized
   * from the legacy `pricePaise`/`durationDays`/`benefits` fields so older
   * callers and tests keep working.
   */
  tiers?: MembershipTierInput[] | undefined;
  pricePaise?: number | undefined;
  durationDays?: number | undefined;
  benefits?: MembershipBenefits | undefined;
  /** QR entry-ticket rules (null/omitted = disabled). */
  qrTicketConfig?: QrTicketConfig | null | undefined;
  /** Ordered plan groups the tiers' `groupKey`s refer to (omitted = none). */
  tierGroups?: MembershipTierGroup[] | undefined;
  /** Extras sold with the passes (towel, locker…); omitted = none. Their
   *  `tierIndexes` point into `tiers`. */
  addOns?: AddOnInput[] | undefined;
}

/** Resolve the create payload's tiers, falling back to a single legacy tier. */
function resolveCreateTiers(input: CreateMembershipInput): MembershipTierInput[] {
  if (input.tiers && input.tiers.length > 0) return input.tiers;
  if (input.pricePaise === undefined || input.durationDays === undefined) {
    // A draft may have no tiers yet (eventMissing-style: checked at submission).
    if (input.draft) return [];
    throw new BadRequest('A membership needs at least one tier', 'membership_tiers_required');
  }
  return [
    {
      name: 'Standard',
      description: input.description ?? null,
      pricePaise: input.pricePaise,
      durationDays: input.durationDays,
      benefits: input.benefits ?? { items: [] },
      capacity: null,
    },
  ];
}

export async function createMembership(
  input: CreateMembershipInput,
): Promise<PartnerMembershipWithTiers> {
  const tiers = resolveCreateTiers(input);
  const tierGroups = input.tierGroups ?? [];
  assertKnownGroupKeys(tierGroups, tiers.map((t) => t.groupKey));
  // Legacy display fields mirror the cheapest tier; a tierless draft shows nothing yet.
  const cheapest = tiers.length
    ? tiers.reduce((a, b) => (b.pricePaise < a.pricePaise ? b : a))
    : { pricePaise: 0, durationDays: 30, durationHours: null, benefits: { items: [] } as MembershipBenefits };
  const created = await db.transaction(async (tx) => {
    const [row] = await tx
      .insert(memberships)
      .values({
        tenantId: input.tenantId,
        venueId: await currentVenueId(tx, input.venueId ?? null),
        name: input.name,
        description: input.description ?? null,
        // Legacy display fields, kept in sync with the cheapest tier.
        pricePaise: cheapest.pricePaise,
        durationDays: cheapest.durationDays,
        durationHours: cheapest.durationHours ?? null,
        benefits: cheapest.benefits ?? { items: [] },
        terms: input.terms ?? null,
        qrTicketConfig: input.qrTicketConfig ?? null,
        tierGroups,
        // New listings await Circls review before going live (subproject B) —
        // unless the partner wants a draft to come back to first.
        status: input.draft ? 'draft' : (await autoApproves(tx, input.tenantId, 'memberships') ? 'active' : 'pending_review'),
      })
      .returning();
    if (!row) throw new Error('membership insert returned no row');

    // A tierless draft writes no tiers; replaceTiers insists on one.
    const liveTiers = tiers.length > 0 ? await replaceTiers(tx, row.id, input.tenantId, tiers) : [];
    if (input.addOns && input.addOns.length > 0) {
      const ordered = await listTiersWithRemaining(tx, row.id);
      await writeAddOns(tx, { membershipId: row.id }, input.tenantId, input.addOns, ordered.map((t) => t.id));
    }

    await writeAudit(
      tx,
      { tenantId: input.tenantId, actorUserId: input.actorUserId },
      'membership.created',
      'membership',
      row.id,
      null,
      {
        name: row.name,
        pricePaise: row.pricePaise,
        durationDays: row.durationDays,
        venueId: row.venueId,
        tierCount: liveTiers.length,
      },
    );

    return {
      ...withCoverUrl(row),
      tiers: liveTiers.map((t) => ({ ...t, sold: 0, remaining: t.capacity })),
    };
  });
  // A draft isn't in review yet; it alerts the team when it's submitted.
  if (created.status === 'pending_review') await onListingSubmitted('membership', created.id);
  return created;
}

/** The statuses in which no buyer can see the plan, so it may be edited freely. */
const EDITABLE_PLAN_STATUSES = new Set(['draft', 'pending_review', 'rejected', 'inactive']);

export interface UpdateMembershipPatch {
  name?: string;
  description?: string | null;
  pricePaise?: number;
  durationDays?: number;
  venueId?: string | null;
  benefits?: MembershipBenefits;
  terms?: string | null;
  /** null clears (QR tickets off); omitted = unchanged. */
  qrTicketConfig?: QrTicketConfig | null;
  /** When provided, replaces all plan tiers (editable states only). A tier
   *  sent without `groupKey` keeps the group of the live tier of that name. */
  tiers?: MembershipTierInput[];
  /** When provided, replaces the plan groups; tiers in a removed group are ungrouped. */
  tierGroups?: MembershipTierGroup[];
  /**
   * When provided, sets the plan's add-ons (editable states only, like its
   * tiers): with an id = updated in place, without = added, left out =
   * removed. `tierIndexes` point into the tiers as this patch leaves them.
   */
  addOns?: AddOnInput[];
}


/**
 * Send a plan to Circls review: draft → pending_review, or rejected →
 * pending_review once the partner has fixed what Circls asked for. A plan is
 * sold by its tiers, so it needs at least one; everything else may follow.
 */
export async function submitMembershipForReview(
  ctx: { tenantId: string; actorUserId: string },
  membershipId: string,
): Promise<Membership> {
  const submitted = await db.transaction(async (tx) => {
    const [existing] = await tx
      .select()
      .from(memberships)
      .where(and(eq(memberships.id, membershipId), eq(memberships.tenantId, ctx.tenantId)))
      .limit(1)
      .for('update');
    if (!existing) throw new NotFound('Membership not found', 'membership_not_found');
    if (!isSubmittable(existing.status)) {
      throw new Conflict('Only a draft or rejected plan can be submitted for review', 'membership_not_draft', {
        status: existing.status,
      });
    }
    const [tierCount] = await tx
      .select({ n: sql<number>`count(*)::int` })
      .from(membershipTiers)
      .where(eq(membershipTiers.membershipId, membershipId));
    return submitForReview(
      tx,
      ctx,
      'membership',
      membershipId,
      existing.status,
      membershipMissing(Number(tierCount?.n ?? 0)),
    );
  });
  if (submitted.status === 'pending_review') await onListingSubmitted('membership', membershipId);
  return submitted;
}

/** What a draft (or rejected) plan still lacks before review: a tier. */
export function membershipMissing(tierCount: number): ('tiers')[] {
  return tierCount === 0 ? ['tiers'] : [];
}

/**
 * Edit a membership's fields. Allowed only when it's not consumer-live
 * (draft, pending_review, rejected or inactive) — a live (`active`) one must be
 * deactivated first, so its public price/terms don't change underneath buyers.
 * A rejected plan is fixed here and then sent back through
 * {@link submitMembershipForReview}.
 */
export async function updateMembership(
  ctx: { tenantId: string; actorUserId: string },
  membershipId: string,
  patch: UpdateMembershipPatch,
): Promise<PartnerMembershipWithTiers> {
  return db.transaction(async (tx) => {
    const [existing] = await tx
      .select()
      .from(memberships)
      .where(and(eq(memberships.id, membershipId), eq(memberships.tenantId, ctx.tenantId)))
      .limit(1);
    if (!existing) throw new NotFound('Membership not found', 'membership_not_found');
    if (!EDITABLE_PLAN_STATUSES.has(existing.status)) {
      throw new Conflict(
        `A ${existing.status} membership can't be edited — deactivate it first`,
        'membership_not_editable',
        { status: existing.status },
      );
    }

    const set: Partial<typeof memberships.$inferInsert> = {};
    if (patch.name !== undefined) set.name = patch.name;
    if (patch.description !== undefined) set.description = patch.description;
    if (patch.pricePaise !== undefined) set.pricePaise = patch.pricePaise;
    if (patch.durationDays !== undefined) set.durationDays = patch.durationDays;
    if (patch.venueId !== undefined) set.venueId = await currentVenueId(tx, patch.venueId);
    if (patch.benefits !== undefined) set.benefits = patch.benefits;
    if (patch.terms !== undefined) set.terms = patch.terms;
    if (patch.qrTicketConfig !== undefined) set.qrTicketConfig = patch.qrTicketConfig;
    if (patch.tierGroups !== undefined) set.tierGroups = patch.tierGroups;
    const groups = patch.tierGroups ?? existing.tierGroups;
    // Check the tiers' groups before writing anything.
    let nextTiers: MembershipTierInput[] | undefined;
    if (patch.tiers !== undefined) {
      const previous = await listTiersWithRemaining(tx, membershipId);
      nextTiers = carryOverGroupKeys(previous, patch.tiers, groups);
      assertKnownGroupKeys(groups, nextTiers.map((t) => t.groupKey));
    }
    if (Object.keys(set).length > 0) {
      await tx.update(memberships).set(set).where(eq(memberships.id, membershipId));
    }

    // Replacing tiers also re-syncs the membership's legacy price/duration/benefits.
    if (nextTiers !== undefined) {
      await replaceTiers(tx, membershipId, ctx.tenantId, nextTiers);
    } else if (patch.tierGroups !== undefined) {
      await ungroupMissingKeys(tx, membershipId, groups.map((g) => g.key));
    }
    if (patch.addOns !== undefined || nextTiers !== undefined) {
      const tierIds = (await listTiersWithRemaining(tx, membershipId)).map((t) => t.id);
      if (patch.addOns !== undefined) {
        await writeAddOns(tx, { membershipId }, ctx.tenantId, patch.addOns, tierIds);
      } else {
        await pruneAddOnTiers(tx, { membershipId }, tierIds);
      }
    }

    const [updated] = await tx
      .select()
      .from(memberships)
      .where(eq(memberships.id, membershipId))
      .limit(1);
    await writeAudit(
      tx,
      ctx,
      'membership.updated',
      'membership',
      membershipId,
      existing as unknown as Record<string, unknown>,
      set,
    );
    const tiers = await listTiersWithRemaining(tx, membershipId);
    return { ...withCoverUrl(updated!), tiers };
  });
}

/**
 * Rename, reorder or regroup a membership's plans. Allowed in every status,
 * live included: it touches only the groups and each plan's group and order,
 * never a price, duration or capacity, and keeps the plans' ids, so buyers
 * and links are unaffected. `tiers` lists every live plan once, in display
 * order.
 */
export async function regroupMembershipTiers(
  ctx: { tenantId: string; actorUserId: string },
  membershipId: string,
  input: { tierGroups: MembershipTierGroup[]; tiers: { id: string; groupKey: string | null }[] },
): Promise<PartnerMembershipWithTiers> {
  return db.transaction(async (tx) => {
    const [existing] = await tx
      .select()
      .from(memberships)
      .where(and(eq(memberships.id, membershipId), eq(memberships.tenantId, ctx.tenantId)))
      .limit(1)
      .for('update');
    if (!existing) throw new NotFound('Membership not found', 'membership_not_found');
    assertKnownGroupKeys(input.tierGroups, input.tiers.map((t) => t.groupKey));
    await regroupTiers(tx, membershipId, input.tiers);
    const [updated] = await tx
      .update(memberships)
      .set({ tierGroups: input.tierGroups })
      .where(eq(memberships.id, membershipId))
      .returning();
    await writeAudit(
      tx,
      ctx,
      'membership.tiers_regrouped',
      'membership',
      membershipId,
      { tierGroups: existing.tierGroups },
      { tierGroups: input.tierGroups, tiers: input.tiers },
    );
    const tiers = await listTiersWithRemaining(tx, membershipId);
    return { ...withCoverUrl(updated!), tiers };
  });
}

/**
 * Toggle an approved membership between active (live) and inactive. The
 * approval states (pending_review/rejected) are admin-controlled and can't be
 * toggled here.
 */
export async function setMembershipActive(
  ctx: { tenantId: string; actorUserId: string },
  membershipId: string,
  active: boolean,
): Promise<Membership> {
  return db.transaction(async (tx) => {
    const [existing] = await tx
      .select()
      .from(memberships)
      .where(and(eq(memberships.id, membershipId), eq(memberships.tenantId, ctx.tenantId)))
      .limit(1);
    if (!existing) throw new NotFound('Membership not found', 'membership_not_found');
    const from = active ? 'inactive' : 'active';
    const to = active ? 'active' : 'inactive';
    if (existing.status !== from) {
      throw new Conflict(
        `Cannot ${active ? 'activate' : 'deactivate'} a ${existing.status} membership`,
        'membership_bad_transition',
        { status: existing.status },
      );
    }
    const [updated] = await tx
      .update(memberships)
      .set({ status: to })
      .where(eq(memberships.id, membershipId))
      .returning();
    await writeAudit(
      tx,
      ctx,
      active ? 'membership.activated' : 'membership.deactivated',
      'membership',
      membershipId,
      { status: from },
      { status: to },
    );
    return updated!;
  });
}

export interface PurchaseMembershipInput {
  membershipId: string;
  userId: string;
  /** The gateways the buyer's checkout can open (see resolvePaymentContext). */
  checkoutGateways?: ReadonlySet<string> | undefined;
  /**
   * The tier to buy. When omitted, the cheapest live tier is used (so a
   * single-tier membership "just works"). Price, duration and capacity come
   * from the resolved tier.
   */
  membershipTierId?: string | undefined;
  /**
   * Several passes in one purchase: the tiers wanted and how many of each.
   * When given it replaces `membershipTierId`. One payment covers them all,
   * and each pass is its own membership with its own QR.
   */
  lines?: PurchaseLine[] | undefined;
  /** Extras bought with the passes (towel, locker…); priced into the base. */
  addOns?: AddOnLine[] | undefined;
}

export interface PurchaseMembershipResult {
  /** The first pass of the purchase (the only one, for a single-pass purchase). */
  userMembershipId: string;
  /** Every pass of the purchase, in the order bought. */
  userMembershipIds: string[];
  paymentId?: string;
  orderId?: string;
  /** Which gateway the order was minted on (paid only). */
  gateway?: PaymentProviderId;
  /** The gateway's browser-safe key + amount, so the client can open checkout. */
  keyId?: string;
  /** Stripe PaymentIntent client secret / Cashfree payment session id. */
  clientSecret?: string | undefined;
  amountPaise?: number;
  currency?: string;
}

export interface AddExternalMemberInput {
  membershipId: string;
  name: string;
  contact?: string | null;
  /** Defaults to the cheapest live tier, like a consumer purchase. */
  membershipTierId?: string | null;
  /** Defaults to now. */
  startsAt?: Date;
  /** Defaults to the tier's duration from startsAt. */
  endsAt?: Date;
  /**
   * What they paid the partner, in minor units of the plan's currency.
   * Defaults to the tier's price; pass a value for a custom amount.
   */
  paidPaise?: number | null;
  /** How they paid, when the desk wants it on record. */
  paymentMethod?: DeskPaymentMethod | null;
  /** Anything else worth remembering about this member. */
  note?: string | null;
}

/**
 * Record a member who joined off-platform — signed up at the desk, over the
 * phone, or on paper.
 *
 * They are a real member where it constrains the plan: the row counts towards
 * per-tier capacity exactly like a purchase, so a tier can sell out because of
 * them. They are invisible to money: `payment_id` stays null, and payouts are
 * computed purely from `payments`, so this can never reach a settlement or
 * attract commission — whatever they paid went to the partner directly. What
 * they paid, and how, is kept on the row for the partner's own records.
 */
export async function addExternalMember(
  ctx: AuditCtx,
  input: AddExternalMemberInput,
): Promise<{ userMembershipId: string }> {
  const name = input.name.trim();
  if (!name) throw new BadRequest('A name is required', 'bad_request');
  if (
    input.paidPaise != null &&
    (!Number.isInteger(input.paidPaise) || input.paidPaise < 0)
  ) {
    throw new BadRequest('The amount paid must be zero or more', 'bad_request');
  }
  if (input.paymentMethod != null && !DESK_PAYMENT_METHODS.includes(input.paymentMethod)) {
    throw new BadRequest('Unknown payment method', 'bad_request');
  }

  return db.transaction(async (tx) => {
    const [m] = await tx
      .select()
      .from(memberships)
      .where(and(eq(memberships.id, input.membershipId), eq(memberships.tenantId, ctx.tenantId)))
      .limit(1);
    if (!m) throw new NotFound('Membership not found', 'membership_not_found');

    const liveTiers = await tx
      .select()
      .from(membershipTiers)
      .where(and(eq(membershipTiers.membershipId, m.id), isNull(membershipTiers.deletedAt)))
      .orderBy(membershipTiers.pricePaise);
    const tier = input.membershipTierId
      ? liveTiers.find((t) => t.id === input.membershipTierId)
      : liveTiers[0];
    if (input.membershipTierId && !tier) {
      throw new NotFound('Membership tier not found', 'membership_tier_not_found');
    }

    // Same capacity rule as a purchase — a seat is a seat however it was filled.
    if (tier && tier.capacity != null) {
      const [{ sold } = { sold: 0 }] = await tx
        .select({ sold: sql<number>`count(*)::int` })
        .from(userMemberships)
        .where(
          and(
            eq(userMemberships.membershipTierId, tier.id),
            sql`${userMemberships.status} <> 'cancelled'`,
          ),
        );
      if (sold >= tier.capacity) {
        throw new Conflict('This tier is sold out', 'membership_tier_sold_out');
      }
    }

    // Dates the desk typed are the pass's clock: it does not wait for a check-in.
    const clockSetByHand = input.startsAt !== undefined || input.endsAt !== undefined;
    const terms = memberTerms(tier ?? m, input.startsAt ?? new Date(), { clockSetByHand });
    const startsAt = terms.startsAt;
    const endsAt = input.endsAt ?? terms.endsAt;
    if (endsAt.getTime() <= startsAt.getTime()) {
      throw new BadRequest('The end date must be after the start date', 'bad_date_range');
    }

    // The desk's record of the money. The tier's price unless the desk said
    // otherwise, so the common case is a click; written to the row rather than
    // `payments`, which stays untouched — see the money note above.
    const paidPaise = input.paidPaise ?? tier?.pricePaise ?? m.pricePaise;
    const paymentMethod = input.paymentMethod ?? null;
    const note = input.note?.trim() || null;

    const [row] = await tx
      .insert(userMemberships)
      .values({
        userId: null,
        membershipId: m.id,
        membershipTierId: tier?.id ?? null,
        paymentId: null,
        startsAt,
        endsAt,
        passRules: terms.passRules,
        activatedAt: terms.activatedAt,
        status: 'active',
        externalName: name,
        externalContact: input.contact?.trim() || null,
        deskPaidPaise: paidPaise,
        deskPaymentMethod: paymentMethod,
        note,
        createdByUserId: ctx.actorUserId,
      })
      .returning();
    if (!row) throw new Error('user_membership insert returned no row');

    await writeAudit(tx, ctx, 'membership.member_added', 'user_membership', row.id, null, {
      membershipId: m.id,
      name,
      tierId: tier?.id ?? null,
      startsAt: startsAt.toISOString(),
      endsAt: endsAt.toISOString(),
      paidPaise,
      paymentMethod,
      note,
    });

    // A desk-added member is admitted at the door like any other: mint their
    // pass when the plan (or their tier) has QR tickets enabled, exactly as a
    // purchase does. Idempotent and a no-op when QR is off, so this is safe on
    // every add. Without it a "Find by name" check-in could only answer
    // not_found for someone who paid at the counter.
    await issueQrTicketsForUserMembership(row.id, {}, tx);

    return { userMembershipId: row.id };
  });
}

/**
 * Refuse to change a pass whose checkout is still open. It is not a member
 * yet: the customer is paying for the whole purchase as they ordered it, so
 * ending or re-dating one pass now would leave them charged for something
 * they no longer get. It settles by itself — the payment confirms it, or the
 * abandoned-cart sweep cancels it.
 */
async function assertNotAwaitingPayment(um: {
  status: string;
  bookingId: string | null;
}): Promise<void> {
  if (um.status !== 'active' || !um.bookingId) return;
  const [b] = await db
    .select({ status: bookings.status })
    .from(bookings)
    .where(eq(bookings.id, um.bookingId))
    .limit(1);
  if (b?.status === 'pending') {
    throw new Conflict(
      'This pass is still being paid for. It becomes a membership when the payment arrives, and is removed by itself if the customer does not pay.',
      'membership_awaiting_payment',
    );
  }
}

/**
 * Refund a member's purchase and end their membership.
 *
 * Cancelling a member only frees their seat — it never moved money, which is
 * why that button says Cancel. This is the other half: it hands back what the
 * member paid AND cancels them, so the partner has a route that doesn't end
 * off-platform.
 *
 * Goes through the same {@link cancelPaidBooking} the booking and event-
 * registration refunds use, rather than a second money path of its own: that
 * one already handles the gateway call, the payment ledger, QR revocation and
 * the audit trail. `bySelf: false` marks it a staff refund, which is a full
 * out-of-policy refund by design — the same treatment a staff-cancelled event
 * registration gets.
 *
 * Once the money has been paid out to the partner this is refused, unless it
 * is Circls refunding from the admin portal (`byCircls`).
 */
export async function refundMember(
  ctx: AuditCtx,
  userMembershipId: string,
  membershipId: string,
  reason: string,
  opts: { byCircls?: boolean } = {},
): Promise<Pick<CancelResult, 'refundPaise' | 'refundId' | 'refundStatus'> & { passesEnded: number }> {
  const [existing] = await db
    .select({ um: userMemberships, tenantId: memberships.tenantId })
    .from(userMemberships)
    .innerJoin(memberships, eq(memberships.id, userMemberships.membershipId))
    .where(
      and(
        eq(userMemberships.id, userMembershipId),
        eq(userMemberships.membershipId, membershipId),
      ),
    )
    .limit(1);
  if (!existing || existing.tenantId !== ctx.tenantId) {
    throw new NotFound('Member not found', 'member_not_found');
  }
  if (existing.um.status === 'cancelled') {
    throw new Conflict('This membership is already cancelled', 'member_already_cancelled');
  }
  // Nothing has been paid yet, so there is nothing to hand back.
  await assertNotAwaitingPayment(existing.um);
  if (!existing.um.paymentId) {
    throw new Conflict(
      'circls took no money for this membership, so there is nothing to refund — cancel it instead',
      'membership_not_refundable',
    );
  }

  const [pay] = await db
    .select({ bookingId: payments.bookingId })
    .from(payments)
    .where(eq(payments.id, existing.um.paymentId))
    .limit(1);
  if (!pay?.bookingId) {
    throw new Conflict(
      'No booking behind this membership to refund against',
      'membership_not_refundable',
    );
  }

  // Refund first: cancelling the membership before the money is safely back
  // would leave a member with neither their pass nor their payment if the
  // gateway call failed.
  const result = await cancelPaidBooking({
    bookingId: pay.bookingId,
    actorUserId: ctx.actorUserId,
    reason,
    bySelf: false,
    byCircls: opts.byCircls,
  });

  // The refund hands back the whole payment, so every pass bought with it
  // ends — not only the one the partner clicked. (Their QR passes were
  // revoked with the booking.)
  const passesEnded = await db.transaction(async (tx) => {
    const bought = await tx
      .select({ id: userMemberships.id, status: userMemberships.status })
      .from(userMemberships)
      .where(
        and(
          eq(userMemberships.paymentId, existing.um.paymentId!),
          sql`${userMemberships.status} <> 'cancelled'`,
        ),
      )
      .for('update');
    if (bought.length > 0) {
      await tx
        .update(userMemberships)
        .set({ status: 'cancelled' })
        .where(inArray(userMemberships.id, bought.map((b) => b.id)));
    }
    for (const pass of bought) {
      await writeAudit(
        tx,
        ctx,
        'membership.member_refunded',
        'user_membership',
        pass.id,
        { status: pass.status },
        {
          status: 'cancelled',
          refundPaise: result.refundPaise,
          policy: result.policy,
          passes: bought.length,
          // Which pass the partner refunded; the others ended with it.
          refundedFrom: userMembershipId,
        },
      );
    }
    return bought.length;
  });

  return {
    refundPaise: result.refundPaise,
    passesEnded,
    ...(result.refundId ? { refundId: result.refundId } : {}),
    ...(result.refundStatus ? { refundStatus: result.refundStatus } : {}),
  };
}

export interface UpdateMemberInput {
  startsAt?: Date;
  endsAt?: Date;
  status?: 'active' | 'cancelled';
}

/**
 * Correct a member's validity window, or cancel their membership.
 *
 * Extending a window changes what the member can get through the door with.
 * A pass carries its own copy of its validity window, computed at issue, so
 * the pass is re-derived here whenever the dates move.
 */
export async function updateMember(
  ctx: AuditCtx,
  userMembershipId: string,
  membershipId: string,
  input: UpdateMemberInput,
): Promise<void> {
  await db.transaction(async (tx) => {
    // Locked so the expiry sweep can't flip this row between the read and the
    // write below; it waits, then re-checks ends_at against what we committed.
    const [existing] = await tx
      .select({ um: userMemberships, tenantId: memberships.tenantId })
      .from(userMemberships)
      .innerJoin(memberships, eq(memberships.id, userMemberships.membershipId))
      .where(
        and(
          eq(userMemberships.id, userMembershipId),
          eq(userMemberships.membershipId, membershipId),
        ),
      )
      .limit(1)
      .for('update', { of: userMemberships });
    if (!existing || existing.tenantId !== ctx.tenantId) {
      throw new NotFound('Member not found', 'member_not_found');
    }
    await assertNotAwaitingPayment(existing.um);

    const startsAt = input.startsAt ?? existing.um.startsAt;
    const endsAt = input.endsAt ?? existing.um.endsAt;
    if (endsAt.getTime() <= startsAt.getTime()) {
      throw new BadRequest('The end date must be after the start date', 'bad_date_range');
    }

    // Reactivating takes a seat back, and the seat may have been given away
    // while this member was cancelled. Without this, cancelling a member on a
    // full tier, selling the freed seat, then reactivating them puts the tier
    // over capacity — the one invariant adding a member is careful to hold.
    const reactivating = input.status === 'active' && existing.um.status !== 'active';
    if (reactivating && existing.um.membershipTierId) {
      const [tier] = await tx
        .select()
        .from(membershipTiers)
        .where(eq(membershipTiers.id, existing.um.membershipTierId))
        .limit(1);
      if (tier && tier.capacity != null) {
        const [{ sold } = { sold: 0 }] = await tx
          .select({ sold: sql<number>`count(*)::int` })
          .from(userMemberships)
          .where(
            and(
              eq(userMemberships.membershipTierId, tier.id),
              sql`${userMemberships.status} <> 'cancelled'`,
              // Exclude this row: an expired member already occupies a seat, so
              // counting it would refuse to reactivate them into their own.
              sql`${userMemberships.id} <> ${userMembershipId}::uuid`,
            ),
          );
        if (sold >= tier.capacity) {
          throw new Conflict('This tier is sold out', 'membership_tier_sold_out');
        }
      }
    }

    // Extending an expired member's window into the future renews them. The
    // expiry sweep only ever moves active → expired, so without this a partner
    // who fixed someone's dates would leave them expired — out of the
    // customer's "My memberships" — with no visible reason. No capacity check:
    // an expired member never gave up their seat.
    const renewing =
      input.status === undefined &&
      existing.um.status === 'expired' &&
      endsAt.getTime() > Date.now();
    const nextStatus = input.status ?? (renewing ? 'active' : undefined);

    await tx
      .update(userMemberships)
      .set({
        startsAt,
        endsAt,
        // Dates set by hand start the clock: a pass that was waiting for its
        // first check-in no longer is, or that scan would move them again.
        ...(awaitingStart(existing.um.passRules, existing.um.activatedAt) &&
        (startsAt.getTime() !== existing.um.startsAt.getTime() ||
          endsAt.getTime() !== existing.um.endsAt.getTime())
          ? { activatedAt: new Date() }
          : {}),
        ...(nextStatus ? { status: nextStatus } : {}),
      })
      .where(eq(userMemberships.id, userMembershipId));

    // The pass follows the membership: a cancelled member loses it, and one
    // the partner reactivates gets it back. Restore runs before the window
    // refresh below, which skips revoked passes.
    if (nextStatus === 'cancelled' && existing.um.status !== 'cancelled') {
      await revokeQrTicketsForUserMembership(userMembershipId, tx);
    } else if (nextStatus === 'active' && existing.um.status === 'cancelled') {
      await restoreQrTicketsForUserMembership(userMembershipId, tx);
    }

    const datesMoved =
      startsAt.getTime() !== existing.um.startsAt.getTime() ||
      endsAt.getTime() !== existing.um.endsAt.getTime();
    if (datesMoved) await refreshQrWindowForUserMembership(userMembershipId, tx);

    await writeAudit(
      tx,
      ctx,
      'membership.member_updated',
      'user_membership',
      userMembershipId,
      {
        startsAt: existing.um.startsAt.toISOString(),
        endsAt: existing.um.endsAt.toISOString(),
        status: existing.um.status,
      },
      {
        startsAt: startsAt.toISOString(),
        endsAt: endsAt.toISOString(),
        status: nextStatus ?? existing.um.status,
      },
    );
  });
}

/**
 * Purchase a membership.
 *
 * Free path (pricePaise === 0):
 *   - Insert `user_memberships` with status='active' immediately.
 *   - No KYC required, no payment row.
 *
 * Paid path:
 *   - Circls is the merchant — no per-tenant KYC / Linked Account gate.
 *   - We synthesize a `bookings` row (item_type='membership', status='pending')
 *     because `payments.booking_id` is NOT NULL — payments hangs off bookings
 *     across the system, and memberships reuse that ledger to keep refund /
 *     reconciliation code paths identical.
 *   - Insert `user_memberships` status='active' with payment_id set.
 *   - Call `payments_service.createPaymentOrder` to mint the gateway order.
 *
 * If the Phase 12 stub still throws, we surface `payment_not_available` so
 * callers (and tests) can distinguish "not implemented" from "really failed".
 */
export async function purchaseMembership(
  input: PurchaseMembershipInput,
  pricing?: CouponPricing | null,
): Promise<PurchaseMembershipResult> {
  // Phase 1 — atomic reserve. Free memberships finish here; paid ones return
  // their booking + user_membership ids for the Phase 2 createPaymentOrder call.
  const reserved = await db.transaction(async (tx) => {
    const [m] = await tx
      .select()
      .from(memberships)
      .where(eq(memberships.id, input.membershipId))
      .limit(1);
    if (!m) throw new NotFound('Membership not found', 'membership_not_found');

    const liveTiers = await tx
      .select()
      .from(membershipTiers)
      .where(and(eq(membershipTiers.membershipId, m.id), isNull(membershipTiers.deletedAt)))
      .orderBy(membershipTiers.pricePaise);

    // What is being bought: explicit lines (several tiers, a quantity of each)
    // or, the older single-pass shape, one tier — the requested one, else the
    // cheapest. Price, duration, rules and capacity all come from each tier.
    const wanted: { membershipTierId?: string | undefined; quantity: number }[] =
      input.lines && input.lines.length > 0
        ? input.lines
        : [{ membershipTierId: input.membershipTierId, quantity: 1 }];
    const lines = wanted.map((w) => {
      const tier = w.membershipTierId
        ? liveTiers.find((t) => t.id === w.membershipTierId)
        : liveTiers[0];
      if (w.membershipTierId && !tier) {
        throw new NotFound('Membership tier not found', 'membership_tier_not_found');
      }
      return { tier: tier ?? null, quantity: w.quantity };
    });

    // Capacity is per-tier (null = unlimited). Count non-cancelled holders of
    // each capped tier inside the tx so concurrent buys can't oversell
    // (best-effort); the whole quantity must fit.
    const cappedIds = lines.flatMap((l) => (l.tier && l.tier.capacity != null ? [l.tier.id] : []));
    const soldRows =
      cappedIds.length > 0
        ? await tx
            .select({ tierId: userMemberships.membershipTierId, sold: sql<number>`count(*)::int` })
            .from(userMemberships)
            .where(
              and(
                inArray(userMemberships.membershipTierId, cappedIds),
                sql`${userMemberships.status} <> 'cancelled'`,
              ),
            )
            .groupBy(userMemberships.membershipTierId)
        : [];
    const soldBy = new Map(soldRows.map((r) => [r.tierId, Number(r.sold)]));
    const problem = purchaseProblem(
      lines.map((l) => ({
        tierId: l.tier?.id ?? null,
        name: l.tier?.name ?? m.name,
        quantity: l.quantity,
        capacity: l.tier?.capacity ?? null,
        sold: l.tier ? (soldBy.get(l.tier.id) ?? 0) : 0,
        minQuantity: l.tier?.minQuantity ?? null,
      })),
    );
    if (problem) {
      throw problem.status === 400
        ? new BadRequest(problem.message, problem.code, problem.details)
        : new Conflict(problem.message, problem.code, problem.details);
    }

    // One pass per unit bought, each on its own tier's terms. A plan with no
    // tiers falls back to the membership's legacy fields.
    const now = new Date();
    const passes = lines.flatMap((l) =>
      Array.from({ length: l.quantity }, () => ({
        tierId: l.tier?.id ?? null,
        unitPricePaise: l.tier?.pricePaise ?? m.pricePaise,
        terms: memberTerms(l.tier ?? m, now),
      })),
    );
    const lineData = lines.map((l) => ({
      tierId: l.tier?.id ?? null,
      quantity: l.quantity,
      unitPricePaise: l.tier?.pricePaise ?? m.pricePaise,
    }));

    // Gateway + currency follow the membership's venue country when venue-
    // scoped, else the owning tenant's country.
    const payCtx = await paymentsService.resolvePaymentContext(
      { venueId: m.venueId, tenantId: m.tenantId, checkoutGateways: input.checkoutGateways },
      tx,
    );

    // Money model: discount + consumer commission + gross-up, shaped by the
    // tenant's billing knobs (memberships have no per-listing overrides). The
    // base is the whole purchase — every pass at its tier's price — and a
    // coupon applies to that total. A 100%/over-base coupon makes a paid
    // purchase free; isFree derives from the grossed-up total, not the base.
    // Add-ons join the base, so the coupon and commission treat them like the
    // passes they came with. Locked against a race for the last one.
    const extras = await claimAddOns(
      tx,
      { membershipId: m.id },
      input.addOns ?? [],
      lines.map((l) => l.tier?.id ?? null),
      { lock: true },
    );
    const basePaise = passes.reduce((n, p) => n + p.unitPricePaise, 0) + extras.basePaise;
    const billingCfg = await resolveBillingConfig({ tenantId: m.tenantId }, tx);
    const breakdown = computeCheckout(
      basePaise,
      pricing
        ? {
            discountType: pricing.coupon.discountType,
            discountValue: pricing.coupon.discountValue,
            maxDiscountPaise: pricing.coupon.maxDiscountPaise,
          }
        : null,
      payCtx.provider,
      billingCfg,
    );
    const isFree = breakdown.totalPaise === 0;
    const preFeeSettleBase =
      pricing && pricing.funder === 'platform' ? basePaise : breakdown.discountedBasePaise;
    const chargeSnapshots = computeChargeSnapshots(preFeeSettleBase, breakdown, billingCfg);

    /** The passes of this purchase, in the order bought; `bookingId` ties them to it. */
    const insertPasses = async (bookingId: string | null) => {
      const rows = await tx
        .insert(userMemberships)
        .values(
          passes.map((p) => ({
            userId: input.userId,
            membershipId: m.id,
            membershipTierId: p.tierId,
            paymentId: null, // patched in Phase 2 once createPaymentOrder returns
            bookingId,
            startsAt: now,
            endsAt: p.terms.endsAt,
            passRules: p.terms.passRules,
            status: 'active' as const,
          })),
        )
        .returning();
      if (rows.length !== passes.length) throw new Error('user_membership insert returned too few rows');
      return rows;
    };

    // A coupon redemption must reference a bookings row (FK NOT NULL). The
    // original free path skipped the synthetic booking; we still skip it when
    // free AND no coupon, but mint one when a coupon makes the purchase free so
    // the redemption has something to anchor on.
    // (Add-ons, even free ones, need a booking to hang on.)
    if (isFree && !pricing && extras.lines.length === 0) {
      const ums = await insertPasses(null);
      for (const um of ums) {
        await writeAudit(
          tx,
          { tenantId: m.tenantId, actorUserId: input.userId },
          'membership.purchased',
          'user_membership',
          um.id,
          null,
          {
            membershipId: m.id,
            membershipTierId: um.membershipTierId,
            pricePaise: 0,
            free: true,
            passes: ums.length,
          },
        );
      }
      return { kind: 'free' as const, userMembershipIds: ums.map((u) => u.id) };
    }

    // Circls is the merchant, no per-tenant KYC / Linked Account.
    // Synthetic bookings row anchors the payment (payments.booking_id NOT NULL)
    // and any coupon redemption. One booking, however many passes.
    const [b] = await tx
      .insert(bookings)
      .values({
        tenantId: m.tenantId,
        venueId: await currentVenueId(tx, m.venueId),
        itemType: 'membership',
        channel: 'circls',
        paymentMethod: isFree ? 'free' : 'razorpay_route',
        status: isFree ? 'confirmed' : 'pending',
        customerUserId: input.userId,
        pricePaise: basePaise,
        basePaise,
        discountPaise: breakdown.discountPaise,
        couponId: pricing?.coupon.id ?? null,
        totalPaise: breakdown.totalPaise,
        currency: payCtx.currency,
        itemData: { membershipId: m.id },
      })
      .returning();
    if (!b) throw new Error('booking insert returned no row');

    const ums = await insertPasses(b.id);
    const ids = ums.map((u) => u.id);
    await insertBookingAddOns(tx, b.id, extras.lines);

    // Stamp the passes onto the booking too. `userMembershipId` (the first
    // pass) is what older readers and apps look for; `userMembershipIds` and
    // `lines` say the whole of it. Each pass also points back through
    // `user_memberships.booking_id`, which is what queries should join on.
    await tx
      .update(bookings)
      .set({
        itemData: {
          membershipId: m.id,
          userMembershipId: ids[0],
          userMembershipIds: ids,
          lines: lineData,
        },
      })
      .where(eq(bookings.id, b.id));

    if (pricing) {
      await recordRedemption(tx, {
        coupon: pricing.coupon,
        bookingId: b.id,
        userId: input.userId,
        tenantId: m.tenantId,
        basePaise,
        discountPaise: breakdown.discountPaise,
        funder: pricing.funder,
      });
    }

    for (const [i, um] of ums.entries()) {
      await writeAudit(
        tx,
        { tenantId: m.tenantId, actorUserId: input.userId },
        'membership.purchased',
        'user_membership',
        um.id,
        null,
        {
          membershipId: m.id,
          membershipTierId: um.membershipTierId,
          pricePaise: passes[i]?.unitPricePaise ?? 0,
          totalPaise: breakdown.totalPaise,
          free: isFree,
          bookingId: b.id,
          passes: ums.length,
        },
      );
    }

    // A coupon-driven free purchase finishes here — no gateway order. Carry
    // the booking id out so the caller can send the confirmation (there's no
    // payment webhook to do it).
    if (isFree) {
      return { kind: 'free' as const, userMembershipIds: ids, bookingId: b.id };
    }

    return {
      kind: 'paid' as const,
      bookingId: b.id,
      userMembershipIds: ids,
      tenantId: m.tenantId,
      totalPaise: breakdown.totalPaise,
      snapshots: {
        ...chargeSnapshots,
        orgFeeSharePaise: breakdown.orgFeeSharePaise,
        gatewayFeeEstimatePaise: breakdown.gatewayFeeEstimatePaise,
      },
      billing: billingCfg,
      membershipId: m.id,
      payCtx,
    };
  });

  if (reserved.kind === 'free') {
    // Free purchases confirm inline (no capture webhook), so mint the QR
    // tickets here — keyed on each user_membership because the plain free path
    // has no bookings row. Idempotent, so the booking-keyed hook below (which
    // also issues) can't double-mint on the coupon-made-free path. Best-effort:
    // the purchase is already committed, so a QR hiccup must not fail it.
    const freeBookingId = 'bookingId' in reserved ? (reserved.bookingId ?? null) : null;
    for (const userMembershipId of reserved.userMembershipIds) {
      try {
        await issueQrTicketsForUserMembership(userMembershipId, { bookingId: freeBookingId });
      } catch (err) {
        logger.warn({ err, userMembershipId }, 'membership_qr_issue_failed');
      }
    }
    // Only the coupon-made-free path mints a booking row; the plain free path
    // has nothing for the booking-keyed notification helpers to anchor on.
    if (freeBookingId) {
      await onBookingConfirmed(freeBookingId);
    }
    return {
      userMembershipId: reserved.userMembershipIds[0]!,
      userMembershipIds: reserved.userMembershipIds,
    };
  }

  // Phase 2 — paid: createPaymentOrder runs OUTSIDE the booking tx so the FK to
  // bookings is satisfied (createPaymentOrder inserts a payments row referencing
  // bookingId). Mirrors the bookEvent / prepareOnlineBookingWithPayment split.
  let orderId: string | undefined;
  let paymentId: string | undefined;
  let clientSecret: string | undefined;
  let gateway = reserved.payCtx.provider;
  try {
    const result = await paymentsService.createPaymentOrder({
      bookingId: reserved.bookingId,
      tenantId: reserved.tenantId,
      amountPaise: reserved.totalPaise,
      settleBasePaise: reserved.snapshots.settleBasePaise,
      consumerCommissionPaise: reserved.snapshots.consumerCommissionPaise,
      partnerCommissionPaise: reserved.snapshots.partnerCommissionPaise,
      advancePaise: reserved.snapshots.advancePaise,
      billingMetadata: buildBillingMetadata(reserved.billing, reserved.snapshots),
      provider: reserved.payCtx.provider,
      currency: reserved.payCtx.currency,
      actorUserId: input.userId,
    });
    orderId = result.providerOrderId;
    paymentId = result.paymentId;
    clientSecret = result.clientSecret;
    gateway = result.provider;
  } catch (err) {
    if (err instanceof Error && err.message.includes('not implemented')) {
      throw new Conflict('Payments not yet enabled', 'payment_not_available');
    }
    throw err;
  }

  // Stitch the payment id onto every pass of the purchase now that it exists.
  if (paymentId) {
    await db
      .update(userMemberships)
      .set({ paymentId })
      .where(inArray(userMemberships.id, reserved.userMembershipIds));
  }

  return {
    userMembershipId: reserved.userMembershipIds[0]!,
    userMembershipIds: reserved.userMembershipIds,
    paymentId,
    orderId,
    gateway,
    keyId: publicKeyIdFor(gateway),
    ...(clientSecret !== undefined ? { clientSecret } : {}),
    amountPaise: reserved.totalPaise,
    currency: reserved.payCtx.currency,
  };
}

export interface UserMembershipWithMembership {
  id: string;
  userId: string;
  membershipId: string;
  paymentId: string | null;
  startsAt: Date;
  endsAt: Date;
  status: 'active' | 'expired' | 'cancelled';
  /** The pass starts at the first check-in and has not been used yet;
   *  `endsAt` is then the date it must be used by. */
  awaitingCheckIn: boolean;
  /** The access rules this pass was sold with (null = a plain membership). */
  passRules: MemberPassRules | null;
  /** Visits counted on the pass so far. */
  visitsUsed: number;
  membership: {
    id: string;
    tenantId: string;
    venueId: string | null;
    name: string;
    description: string | null;
    pricePaise: number;
    durationDays: number;
    /** Set for a pass sold by the hour; `durationDays` is then rounded up. */
    durationHours: number | null;
  };
  /** The tier the user bought (null for legacy/no-tier purchases). */
  tier: { id: string; name: string; pricePaise: number; durationDays: number; durationHours: number | null } | null;
  /** The member's QR entry pass, when the plan has QR tickets enabled. */
  qrTicket: {
    code: string;
    qrData: string;
    validFrom: string | null;
    validUntil: string | null;
    multiUse: boolean;
    maxScans: number | null;
    scanCount: number;
    status: string;
  } | null;
}

/** Returns the user's active memberships joined with the membership catalog row. */
export async function listUserMemberships(userId: string): Promise<UserMembershipWithMembership[]> {
  const rows = await db
    .select({
      um: userMemberships,
      m: memberships,
      t: membershipTiers,
      qr: qrTickets,
    })
    .from(userMemberships)
    .innerJoin(memberships, eq(userMemberships.membershipId, memberships.id))
    .leftJoin(membershipTiers, eq(userMemberships.membershipTierId, membershipTiers.id))
    .leftJoin(qrTickets, eq(qrTickets.userMembershipId, userMemberships.id))
    .where(and(eq(userMemberships.userId, userId), eq(userMemberships.status, 'active')));

  return rows.map((r) => ({
    id: r.um.id,
    // The query filters on this userId, so the column is never null here; it is
    // nullable only for members a partner added without a circls account.
    userId: r.um.userId ?? userId,
    membershipId: r.um.membershipId,
    paymentId: r.um.paymentId,
    startsAt: r.um.startsAt,
    endsAt: r.um.endsAt,
    status: r.um.status,
    awaitingCheckIn: awaitingStart(r.um.passRules, r.um.activatedAt),
    passRules: r.um.passRules,
    visitsUsed: r.um.visitsUsed,
    membership: {
      id: r.m.id,
      tenantId: r.m.tenantId,
      venueId: r.m.venueId,
      name: r.m.name,
      description: r.m.description,
      // Reflect the purchased tier when present; else the legacy plan fields.
      pricePaise: r.t?.pricePaise ?? r.m.pricePaise,
      durationDays: r.t?.durationDays ?? r.m.durationDays,
      durationHours: (r.t ?? r.m).durationHours,
    },
    tier: r.t
      ? { id: r.t.id, name: r.t.name, pricePaise: r.t.pricePaise, durationDays: r.t.durationDays, durationHours: r.t.durationHours }
      : null,
    qrTicket: r.qr
      ? {
          code: r.qr.code,
          qrData: qrTicketDataUrl(r.qr.code),
          validFrom: r.qr.validFrom?.toISOString() ?? null,
          validUntil: r.qr.validUntil?.toISOString() ?? null,
          multiUse: r.qr.multiUse,
          maxScans: r.qr.maxScans,
          scanCount: r.qr.scanCount,
          status: r.qr.status,
        }
      : null,
  }));
}

// ── Membership artwork (PR #110) ──────────────────────────────────────────────
// Single cover image per membership, finalized via presign+HEAD like venue
// images. JPEG/PNG/WebP, ≤10 MiB.

const COVER_TYPES: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
};
const MAX_COVER_BYTES = 10 * 1024 * 1024; // 10 MiB

function coverPrefix(membershipId: string): string {
  return `memberships/${membershipId}/cover/`;
}

/** Tenant-scoped fetch so the route can authz before touching artwork. */
async function getMembershipForTenant(tenantId: string, membershipId: string): Promise<Membership> {
  const [m] = await db
    .select()
    .from(memberships)
    .where(and(eq(memberships.id, membershipId), eq(memberships.tenantId, tenantId)))
    .limit(1);
  if (!m) throw new NotFound('Membership not found', 'membership_not_found');
  return m;
}

export async function presignMembershipCover(
  tenantId: string,
  membershipId: string,
  contentType: string,
) {
  await getMembershipForTenant(tenantId, membershipId);
  const ext = COVER_TYPES[contentType];
  if (!ext) {
    throw new Conflict(
      `Unsupported image type "${contentType}" (allowed: ${Object.keys(COVER_TYPES).join(', ')})`,
      'unsupported_media_type',
    );
  }
  const key = `${coverPrefix(membershipId)}${randomUUID()}.${ext}`;
  return getStorage().presignUpload({ key, contentType });
}

export async function finalizeMembershipCover(
  tenantId: string,
  membershipId: string,
  storageKey: string,
): Promise<PartnerMembership> {
  const existing = await getMembershipForTenant(tenantId, membershipId);
  if (!storageKey.startsWith(coverPrefix(membershipId))) {
    throw new Conflict('storageKey does not belong to this membership', 'bad_storage_key');
  }
  const storage = getStorage();
  const head = await storage.head(storageKey);
  if (!head) throw new Conflict('No uploaded object found for that storageKey', 'upload_not_found');
  if (!COVER_TYPES[head.contentType]) {
    await storage.delete(storageKey);
    throw new Conflict(
      `Uploaded object is "${head.contentType}", not an allowed image type`,
      'unsupported_media_type',
    );
  }
  if (head.sizeBytes > MAX_COVER_BYTES) {
    await storage.delete(storageKey);
    throw new Conflict(`Image is ${head.sizeBytes} bytes; max is ${MAX_COVER_BYTES}`, 'image_too_large');
  }
  const [row] = await db
    .update(memberships)
    .set({ coverStorageKey: storageKey })
    .where(eq(memberships.id, membershipId))
    .returning();
  if (!row) throw new NotFound('Membership not found', 'membership_not_found');
  if (existing.coverStorageKey && existing.coverStorageKey !== storageKey) {
    await storage.delete(existing.coverStorageKey).catch(() => {});
  }
  return withCoverUrl(row);
}

export async function removeMembershipCover(
  tenantId: string,
  membershipId: string,
): Promise<PartnerMembership> {
  const existing = await getMembershipForTenant(tenantId, membershipId);
  const [row] = await db
    .update(memberships)
    .set({ coverStorageKey: null })
    .where(eq(memberships.id, membershipId))
    .returning();
  if (!row) throw new NotFound('Membership not found', 'membership_not_found');
  if (existing.coverStorageKey) {
    await getStorage().delete(existing.coverStorageKey).catch(() => {});
  }
  return withCoverUrl(row);
}
