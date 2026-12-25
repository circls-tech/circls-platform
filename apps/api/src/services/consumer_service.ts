/**
 * Consumer service (subproject E). Read + book surface for the public
 * circls.app portal.
 *
 * Visibility rule (subproject B, decision 4): a listing is public iff it is in
 * its approved state AND the owning tenant is active and not hidden from the
 * catalogue (`hidden_from_catalog`: App Review demo and test orgs). Every read
 * here enforces that — the consumer portal must never surface a
 * pending_review, rejected, suspended-tenant or hidden-tenant listing.
 *
 * Booking/purchase reuse the existing services (prepareOnlineBookingWithPayment,
 * bookEvent, purchaseMembership) but first re-check public visibility so a
 * consumer can't book against an unapproved venue by guessing ids.
 */
import { and, eq, inArray, isNull, sql, type AnyColumn, type SQL } from 'drizzle-orm';
import { db } from '../db/client.js';
import { isUniqueViolation } from '../db/errors.js';
import { arenas } from '../db/schema/arenas.js';
import { bookings } from '../db/schema/bookings.js';
import { events, type Event } from '../db/schema/events.js';
import type { PostBookingRedirect } from '../db/schema/post_booking_redirect.js';
import { memberships, userMemberships, type Membership } from '../db/schema/memberships.js';
import { slots } from '../db/schema/slots.js';
import { tenants } from '../db/schema/tenants.js';
import { users, type User } from '../db/schema/users.js';
import { consumerActivity } from '../db/schema/consumer_activity.js';
import { eventApplications } from '../db/schema/event_applications.js';
import { wishlistItems } from '../db/schema/wishlist_items.js';
import { feedbackDismissals, siteFeedback, userFeedback } from '../db/schema/user_feedback.js';
import { notifications } from '../db/schema/notifications.js';
import { supportIssues } from '../db/schema/support_issues.js';
import { tenantMembers } from '../db/schema/tenant_members.js';
import { venues, type Venue } from '../db/schema/venues.js';
import { BadRequest, Conflict, Forbidden, NotFound, Unauthorized, Upstream } from '../lib/errors.js';
import { assertNotObjectionable } from '../lib/objectionable.js';
import { deleteFirebaseUser } from '../lib/firebase_admin.js';
import { browseCityFor } from '../lib/geocoding/gazetteer.js';
import { logger } from '../lib/logger.js';
import { writeAudit } from '../lib/audit.js';
import { myBookingsCondition, ownBookingCondition } from './booking_ownership.js';
import { bookingStillOnSql, canShareBooking, firstNameOf, releaseTicketSharesOf } from './ticket_share_service.js';
import { prepareOnlineBookingWithPayment, bookEvent, type EventLine } from './booking_service.js';
import type {
  PrepareOnlineBookingResult,
  BookEventCustomer,
  BookEventResult,
  CouponPricing,
} from './booking_service.js';
import { priceItem, resolveCouponForCheckout } from './coupon_service.js';
import { normalizeActivityEventType } from './engagement_signals.js';
import { listTiersWithRemaining, type TierWithRemaining } from './event_tiers_service.js';
import { tierSaleEnded } from '../lib/event_tier_times.js';
import type { AddOnLine } from '../lib/add_ons.js';
import { addOnsForBookings, listAddOnsWithRemaining, type AddOnWithRemaining } from './add_ons_service.js';
import type { TierGroup } from '../db/schema/memberships.js';
import { listQuestions, type RegistrationAnswerInput } from './event_registration_questions_service.js';
import {
  findMyApplication,
  isApprovedApplicant,
  submitApplication,
  type MyEventApplication,
} from './event_applications_service.js';
import type {
  EventRegistrationQuestion,
  RegistrationQuestionType,
} from '../db/schema/event_registration_questions.js';
import { purchaseMembership } from './memberships_service.js';
import type { PurchaseMembershipResult } from './memberships_service.js';
import { qrTicketDataUrl } from './qr_ticket_service.js';
import {
  tiersWithRemainingByMembership,
  type MembershipTierWithRemaining,
} from './membership_tiers_service.js';
import { imagesForEvents, imagesForSeries } from './event_image_service.js';
import { listSlots, type SlotWithBounds } from './slot_service.js';
import { imagesForVenues, type PublicImageRef } from './venue_image_service.js';
import { previewAllows } from './listing_preview_service.js';
import { coerceBenefits } from '../lib/membership_benefits.js';
import type { PurchaseLine } from '../lib/membership_purchase.js';
import { awaitingStart, passRulesSummary, type PassRules } from '../lib/pass_rules.js';
import { customerTierGroups } from '../lib/membership_tier_groups.js';
import { getStorage } from '../lib/storage.js';
import { type BrandSummary, getPublicOrgBySlug, listPublicOrgs, type PublicOrg, type PublicOrgSummary, toBrandSummary } from './tenant_service.js';
import type { MembershipBenefits } from '../db/schema/memberships.js';

export { getPublicOrgBySlug, listPublicOrgs };
export type { PublicOrg, PublicOrgSummary, BrandSummary };

/**
 * Compact brand columns selected alongside public listings so each card can show
 * "by {org}" without a second query. Mapped to a {@link BrandSummary} via
 * {@link toBrandSummary}.
 */
const BRAND_COLUMNS = {
  id: tenants.id,
  slug: tenants.slug,
  name: tenants.name,
  logoStorageKey: tenants.logoStorageKey,
} as const;

// ── Browse ───────────────────────────────────────────────────────────────────

export interface PublicVenue {
  id: string;
  name: string;
  tags: string[];
  lat: number | null;
  lng: number | null;
  addressJson: Record<string, unknown> | null;
  /** IANA zone the venue's slots happen in. */
  tzName: string;
  /** Trust metadata (PR #109). */
  description: string | null;
  amenities: string[];
  openingHours: Record<string, { open: string; close: string }[]> | null;
  contactPhone: string | null;
  contactEmail: string | null;
  address: {
    line1: string | null;
    line2: string | null;
    city: string | null;
    state: string | null;
    postalCode: string | null;
    country: string | null;
  };
  /** City the venue is browsed under: its own, or the big city it is close to
   *  (see browseCityFor). For the location filter, never for display. */
  browseCity: string | null;
  /** Compact owning-org summary (PR #108). */
  brand: BrandSummary;
  /** Uploaded venue photos (public R2 URLs), ordered by position; [] if none. */
  images: PublicImageRef[];
}

/** A non-blank string field of a freeform address, trimmed, or null. */
function addressField(
  addressJson: Record<string, unknown> | null | undefined,
  key: string,
): string | null {
  const value = addressJson?.[key];
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function toPublicVenue(v: Venue, brand: BrandSummary, images: PublicImageRef[] = []): PublicVenue {
  return {
    id: v.id,
    name: v.name,
    tags: v.tags,
    lat: v.lat,
    lng: v.lng,
    addressJson: v.addressJson ?? null,
    tzName: v.tzName,
    description: v.description,
    amenities: v.amenities,
    openingHours: v.openingHours ?? null,
    contactPhone: v.contactPhone,
    contactEmail: v.contactEmail,
    address: {
      line1: v.addressLine1,
      line2: v.addressLine2,
      city: v.city,
      state: v.state,
      postalCode: v.postalCode,
      country: v.country,
    },
    browseCity: browseCityFor({
      city: v.city ?? addressField(v.addressJson, 'city'),
      country: v.country ?? addressField(v.addressJson, 'country'),
      lat: v.lat,
      lng: v.lng,
    }),
    brand,
    images,
  };
}

/**
 * A consumer search term as a case-insensitive `LIKE` pattern. The user's
 * `%`, `_` and `\` are escaped so "100% futsal" matches that text rather than
 * everything; every `like` below pairs with `escape '\'`.
 */
export function likePattern(search: string): string {
  return `%${search.trim().toLowerCase().replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
}

/** `lower(col) like pattern` for one text column. */
const likeCond = (col: SQL | AnyColumn, like: string): SQL =>
  sql`lower(${col}) like ${like} escape '\\'`;

/**
 * Whether a venue has anything on its page to book or buy: a live arena, a
 * live plan sold there (or across the whole organisation), or an upcoming
 * event customers can find. A venue without an arena must also have a street
 * address, so a card never leads to a place with no directions; one with an
 * arena was listed before that was asked for, and stays.
 */
const hasSomethingOn = (): SQL => sql`(
  exists (select 1 from ${arenas} a where a.venue_id = ${venues.id} and a.status = 'active')
  or (
    coalesce(nullif(btrim(${venues.addressLine1}), ''), nullif(btrim(${venues.addressJson}->>'line1'), '')) is not null
    and (
      exists (
        select 1 from ${memberships} m
         where m.status = 'active'
           and (m.venue_id = ${venues.id} or (m.venue_id is null and m.tenant_id = ${venues.tenantId}))
      )
      or exists (
        select 1 from ${events} e
         where e.venue_id = ${venues.id}
           and e.status = 'published'
           and e.visibility <> 'unlisted'
           and e.ends_at >= now()
      )
    )
  )
)`;

/** Approved + tenant-active venues with something on (see hasSomethingOn);
 *  optional search on the venue name, its tags (sports) and the organiser's name. */
export async function listPublicVenues(opts: { search?: string; limit?: number }): Promise<PublicVenue[]> {
  const limit = Math.min(opts.limit ?? 50, 100);
  const conds = [
    eq(venues.status, 'active'),
    eq(tenants.status, 'active'),
    eq(tenants.hiddenFromCatalog, false),
    // Only surface venues with something a customer can act on (§12.1).
    hasSomethingOn(),
  ];
  if (opts.search?.trim()) {
    const like = likePattern(opts.search);
    conds.push(sql`(${likeCond(venues.name, like)} or ${likeCond(tenants.name, like)} or exists (
      select 1 from unnest(${venues.tags}) tag where lower(tag) like ${like} escape '\\'
    ))`);
  }
  const rows = await db
    .select({ v: venues, brand: BRAND_COLUMNS })
    .from(venues)
    .innerJoin(tenants, eq(tenants.id, venues.tenantId))
    .where(and(...conds))
    .orderBy(sql`${venues.createdAt} desc`)
    .limit(limit);
  const imagesByVenue = await imagesForVenues(rows.map((r) => r.v.id));
  return rows.map((r) =>
    toPublicVenue(r.v, toBrandSummary(r.brand), imagesByVenue.get(r.v.id) ?? []),
  );
}

/**
 * Preview escape hatch for the single-listing reads. `previewToken` is the
 * `?preview=` value a partner or Circls reviewer carries into the consumer
 * site (services/listing_preview_service.ts). When it is a valid token for
 * exactly the listing being read, that read skips the visibility gate —
 * approval status, tenant active/hidden, owning venue active — so an
 * unapproved listing renders as it will once live. Anything the token does
 * not name is read with the normal public rules, and nothing here lets a
 * preview be booked: the booking paths re-check visibility on their own.
 */
export interface PublicReadOpts {
  previewToken?: string | undefined;
}

function venuePreview(venueId: string, opts: PublicReadOpts): boolean {
  return previewAllows(opts.previewToken, { type: 'venue', id: venueId });
}

/** A single approved + tenant-active venue in card shape (with images), or
 *  null — or, with a valid preview token for it, the venue in any state. */
export async function getPublicVenueWithImages(
  venueId: string,
  opts: PublicReadOpts = {},
): Promise<PublicVenue | null> {
  const [row] = await db
    .select({ v: venues, brand: BRAND_COLUMNS })
    .from(venues)
    .innerJoin(tenants, eq(tenants.id, venues.tenantId))
    .where(venuePreview(venueId, opts) ? eq(venues.id, venueId) : publicVenueWhere(venueId))
    .limit(1);
  if (!row) return null;
  const imagesByVenue = await imagesForVenues([row.v.id]);
  return toPublicVenue(row.v, toBrandSummary(row.brand), imagesByVenue.get(row.v.id) ?? []);
}

/** Visibility gate for a venue row joined to its tenant (the detail-page
 *  rule: it needn't have anything on). */
const publicVenueConds = (): SQL[] => [
  eq(venues.status, 'active'),
  eq(tenants.status, 'active'),
  eq(tenants.hiddenFromCatalog, false),
];

/** The public visibility gate for one venue: approved, owner active and listed. */
function publicVenueWhere(venueId: string): SQL {
  return and(eq(venues.id, venueId), ...publicVenueConds())!;
}

/** Which of `ids` are publicly visible venues — an existence check, no card
 *  hydration. */
export async function publicVenueIdsAmong(ids: string[]): Promise<Set<string>> {
  if (ids.length === 0) return new Set();
  const rows = await db
    .select({ id: venues.id })
    .from(venues)
    .innerJoin(tenants, eq(tenants.id, venues.tenantId))
    .where(and(inArray(venues.id, ids), ...publicVenueConds()));
  return new Set(rows.map((r) => r.id));
}

/**
 * The publicly visible venues among `ids`, in card shape (with images), in no
 * particular order. Ids that don't exist or fail the visibility gate are
 * simply absent. Same gate as {@link getPublicVenueWithImages} (the detail
 * page), so a venue with nothing on still resolves.
 */
export async function listPublicVenuesByIds(ids: string[]): Promise<PublicVenue[]> {
  if (ids.length === 0) return [];
  const rows = await db
    .select({ v: venues, brand: BRAND_COLUMNS })
    .from(venues)
    .innerJoin(tenants, eq(tenants.id, venues.tenantId))
    .where(and(inArray(venues.id, ids), ...publicVenueConds()));
  const imagesByVenue = await imagesForVenues(rows.map((r) => r.v.id));
  return rows.map((r) =>
    toPublicVenue(r.v, toBrandSummary(r.brand), imagesByVenue.get(r.v.id) ?? []),
  );
}

/** A single approved + tenant-active venue, or null. */
export async function getPublicVenue(venueId: string, opts: PublicReadOpts = {}): Promise<Venue | null> {
  const [row] = await db
    .select({ v: venues })
    .from(venues)
    .innerJoin(tenants, eq(tenants.id, venues.tenantId))
    .where(venuePreview(venueId, opts) ? eq(venues.id, venueId) : publicVenueWhere(venueId))
    .limit(1);
  return row?.v ?? null;
}

/** Whether a venue is publicly visible (approved + tenant active) — or being
 *  previewed with a token for it. */
async function assertVenueVisible(venueId: string, opts: PublicReadOpts = {}): Promise<Venue> {
  const v = await getPublicVenue(venueId, opts);
  if (!v) throw new NotFound('Venue not found', 'venue_not_found');
  return v;
}

export interface PublicArena {
  id: string;
  name: string;
  sport: string | null;
  capacity: number | null;
  tags: string[];
}

/**
 * Approved arenas for an approved + tenant-active venue.
 *
 * Deliberately omits the arena's `slotDurationMin` column: bookable slots come
 * from release / weekly-schedule cells that carry their own duration, so the
 * arena-level value is descriptive only and was misleading in public payloads.
 */
export async function listPublicArenas(
  venueId: string,
  opts: PublicReadOpts = {},
): Promise<PublicArena[]> {
  await assertVenueVisible(venueId, opts);
  // A venue preview shows its arenas awaiting review too — they go live with
  // it, and the reviewer wants to see the page as it will be. Closed and
  // rejected arenas stay out: they are not on the way to the public page.
  const arenaStatus = venuePreview(venueId, opts)
    ? inArray(arenas.status, ['active', 'pending_review'])
    : eq(arenas.status, 'active');
  const rows = await db
    .select()
    .from(arenas)
    .where(and(eq(arenas.venueId, venueId), arenaStatus));
  return rows.map((a) => ({
    id: a.id,
    name: a.name,
    sport: a.sport,
    capacity: a.capacity,
    tags: a.tags,
  }));
}

/** Open (bookable) slots for an arena whose venue is publicly visible. */
export async function listPublicArenaSlots(
  arenaId: string,
  fromIso: string,
  toIso: string,
  opts: PublicReadOpts = {},
): Promise<SlotWithBounds[]> {
  // Resolve the arena's venue and confirm both arena + venue are visible.
  const [row] = await db
    .select({ arenaStatus: arenas.status, venueId: arenas.venueId })
    .from(arenas)
    .where(eq(arenas.id, arenaId))
    .limit(1);
  if (!row) throw new NotFound('Arena not found', 'arena_not_found');
  // Under a preview of the owning venue, a pending arena's slots show as they
  // will once it is approved (the same arenas listPublicArenas lets through).
  const preview = venuePreview(row.venueId, opts);
  const arenaVisible = preview
    ? row.arenaStatus === 'active' || row.arenaStatus === 'pending_review'
    : row.arenaStatus === 'active';
  if (!arenaVisible) throw new NotFound('Arena not found', 'arena_not_found');
  await assertVenueVisible(row.venueId, opts);

  const all = await listSlots(arenaId, fromIso, toIso);
  return all.filter((s) => s.status === 'open');
}

/**
 * Published, upcoming events for an approved + tenant-active venue, soonest
 * first. Recurring series collapse to their next upcoming occurrence, with
 * `seriesCount` = how many upcoming dates the venue has for that series.
 */
export async function listPublicEvents(
  venueId: string,
  opts: PublicReadOpts = {},
): Promise<Array<PublicEventColumns & { seriesCount: number; locked: boolean }>> {
  await assertVenueVisible(venueId, opts);
  const rows = await db
    .select()
    .from(events)
    .where(
      and(
        eq(events.venueId, venueId),
        eq(events.status, 'published'),
        // Unlisted events never appear in listings — direct link only.
        sql`${events.visibility} <> 'unlisted'`,
        // Hide events that have already ended (§12.2).
        sql`${events.endsAt} >= now()`,
      ),
    )
    .orderBy(sql`${events.startsAt} asc`);
  // Group on the full rows (grouping reads id/seriesId), then strip — this is
  // a public, unauthenticated endpoint, so the raw row must not go out.
  // A list never carries a code, so an invite-only event is always locked here.
  return groupBySeries(rows, (e) => e).map((e) => lockedColumns(toPublicEventColumns(e), false));
}

/**
 * Add `locked` to an event's public columns. A locked event (access_code, not
 * unlocked) is a teaser — name, when, where — so its price is withheld too,
 * like its tiers.
 */
function lockedColumns<T extends Pick<Event, 'visibility' | 'pricePaise'>>(
  row: T,
  unlocked: boolean,
): T & { locked: boolean } {
  const locked = row.visibility === 'access_code' && !unlocked;
  return locked ? { ...row, pricePaise: 0, locked } : { ...row, locked };
}

/**
 * Collapse soonest-first event rows to one representative per series (the next
 * upcoming occurrence), attaching how many upcoming dates the series has.
 * One-off events (null seriesId) pass through with seriesCount = 1.
 */
function groupBySeries<T>(rows: T[], getEvent: (r: T) => Event): Array<T & { seriesCount: number }> {
  const reps: Array<T & { seriesCount: number }> = [];
  const repByKey = new Map<string, T & { seriesCount: number }>();
  for (const r of rows) {
    const e = getEvent(r);
    const key = e.seriesId ?? e.id;
    const existing = repByKey.get(key);
    if (existing) {
      existing.seriesCount += 1;
    } else {
      const rep = { ...r, seriesCount: 1 };
      repByKey.set(key, rep);
      reps.push(rep);
    }
  }
  return reps;
}

/**
 * A public event with a resolved ("effective") location: a venue event reads
 * its location from the venue; a standalone (venue-less) event uses its own
 * columns and the tenant/org name. `loc*` fields are what the UI renders.
 */
/**
 * An event row with the partner-only columns removed: the organiser's
 * post-booking link (it travels with the booking, never with a listing) and
 * the per-event billing terms + archive flag, which are commercial data
 * between Circls and the partner. The consumer event endpoints are
 * unauthenticated, so a raw `Event` publishes all of it.
 *
 * EVERY consumer-facing path that returns event columns must go through
 * {@link toPublicEventColumns}.
 */
export type PublicEventColumns = Omit<
  Event,
  | 'postBookingRedirect'
  | 'partnerCommissionBps'
  | 'consumerCommissionBps'
  | 'advancePayoutBps'
  | 'archivedAt'
  | 'accessCode'
>;

/** Drop the partner-only columns from an event row. See {@link PublicEventColumns}. */
function toPublicEventColumns<T extends Event>(
  row: T,
): Omit<
  T,
  | 'postBookingRedirect'
  | 'partnerCommissionBps'
  | 'consumerCommissionBps'
  | 'advancePayoutBps'
  | 'archivedAt'
  | 'accessCode'
> {
  const {
    postBookingRedirect: _redirect,
    partnerCommissionBps: _partnerBps,
    consumerCommissionBps: _consumerBps,
    advancePayoutBps: _advanceBps,
    archivedAt: _archivedAt,
    accessCode: _accessCode,
    ...publicColumns
  } = row;
  return publicColumns;
}

/**
 * Whether `code` opens the event: always true unless it is an access_code
 * event, where the code must match (trimmed, case-insensitive). No code opens
 * one entered by application (see isApprovedApplicant).
 */
function accessCodeMatches(
  ev: Pick<Event, 'visibility' | 'accessCode' | 'entryMode'>,
  code: string | undefined,
): boolean {
  if (ev.visibility !== 'access_code') return true;
  if (ev.entryMode === 'application') return false;
  if (!ev.accessCode || !code) return false;
  return ev.accessCode.trim().toLowerCase() === code.trim().toLowerCase();
}

/**
 * Public projection of an event with its resolved location. Built on
 * {@link PublicEventColumns}, so the post-booking link is never included.
 */
export interface PublicEventWithVenue extends PublicEventColumns {
  venueName: string | null;
  venueTags: string[];
  isStandalone: boolean;
  /**
   * True for an access_code event until the caller presents the right code:
   * tiers stay empty and booking is refused server-side. Always false for
   * public/unlisted events.
   */
  locked: boolean;
  locationName: string;
  locLat: number | null;
  locLng: number | null;
  locTzName: string;
  locAddressJson: Record<string, unknown> | null;
  /** City the event is browsed under: its own, or the big city it is close to
   *  (see browseCityFor). For the location filter, never for display. */
  browseCity: string | null;
  /** Compact owning-org summary (PR #108). */
  brand: BrandSummary;
  /** Uploaded event photos (public R2 URLs), ordered by position; [] if none. */
  images: PublicImageRef[];
  /** Purchasable ticket tiers (public projection); [] on list rows (single-event read only). */
  tiers: PublicTier[];
  /**
   * The event's sub-events, in the partner's order, each holding at least one
   * of `tiers` (a tier's `groupKey` names its sub-event). [] = no sub-events:
   * show the tiers as one list. [] on list rows (single-event read only).
   */
  tierGroups: TierGroup[];
  /** Extras sold with the tickets; [] on list rows and while locked. */
  addOns: PublicAddOn[];
  /** Registration questions answered at booking; [] on list rows (single-event read only). */
  questions: PublicRegistrationQuestion[];
  /** Upcoming published dates in this event's series (1 for one-off events). */
  seriesCount?: number;
  /** Every upcoming date of the series, soonest first (single-event read only). */
  seriesOccurrences?: PublicSeriesOccurrence[];
}

/** One bookable date of a recurring event, for the consumer date picker. */
export interface PublicSeriesOccurrence {
  id: string;
  startsAt: Date;
  endsAt: Date;
  /** Venue name, or the org name for standalone dates. */
  locationName: string;
}

/**
 * Public-facing ticket tier — the consumer-safe slice of a tier row. Excludes
 * internal columns (tenantId, eventId, sortOrder, timestamps, deletedAt) and the
 * raw sold count; consumers only need price, cap, and how many are left.
 */
export interface PublicTier {
  id: string;
  name: string;
  description: string | null;
  pricePaise: number;
  capacity: number | null;
  remaining: number | null;
  /** The sub-event (`tierGroups` key) this tier is under; null = ungrouped. */
  groupKey: string | null;
  /** When this tier runs, when it has its own times; null = the whole event. */
  startsAt: Date | null;
  endsAt: Date | null;
  /** True once the tier has ended: shown, but no longer on sale. */
  ended: boolean;
}

function toPublicTier(t: TierWithRemaining, event: Pick<Event, 'startsAt' | 'endsAt'>): PublicTier {
  return {
    id: t.id,
    name: t.name,
    description: t.description,
    pricePaise: t.pricePaise,
    capacity: t.capacity,
    remaining: t.remaining,
    groupKey: t.groupKey,
    startsAt: t.startsAt,
    endsAt: t.endsAt,
    ended: tierSaleEnded(t, event),
  };
}

/**
 * An add-on as customers see it: what it is, its price, what is left, and
 * the tiers it comes with (null = any). Only the detail reads carry them.
 */
export interface PublicAddOn {
  id: string;
  name: string;
  description: string | null;
  pricePaise: number;
  /** Null = unlimited. */
  remaining: number | null;
  /** Most one purchase may hold; null = no cap of its own. */
  maxPerOrder: number | null;
  /** The tiers it is offered with; null = every tier. */
  tierIds: string[] | null;
}

function toPublicAddOn(a: AddOnWithRemaining): PublicAddOn {
  return {
    id: a.id,
    name: a.name,
    description: a.description,
    pricePaise: a.pricePaise,
    remaining: a.remaining,
    maxPerOrder: a.maxPerOrder,
    tierIds: a.tierIds && a.tierIds.length > 0 ? a.tierIds : null,
  };
}

/**
 * Public-facing registration question — the consumer-safe slice of a question
 * row (no tenantId/eventId/sortOrder/timestamps).
 */
export interface PublicRegistrationQuestion {
  id: string;
  label: string;
  /** 'text' = free text; 'select' = pick one option; 'multiselect' = pick any. */
  type: RegistrationQuestionType;
  required: boolean;
  /** Choices for 'select' / 'multiselect' questions; null for free-text. */
  options: string[] | null;
}

function toPublicQuestion(q: EventRegistrationQuestion): PublicRegistrationQuestion {
  return {
    id: q.id,
    label: q.label,
    type: q.type,
    required: q.required,
    options: q.options,
  };
}

interface EventJoinRow {
  e: Event;
  venueName: string | null;
  venueTags: string[] | null;
  venueLat: number | null;
  venueLng: number | null;
  venueTz: string | null;
  venueAddr: Record<string, unknown> | null;
  tenantName: string;
  brand: { id: string; slug: string; name: string; logoStorageKey: string | null };
}

function toPublicEvent(
  r: EventJoinRow,
  images: PublicImageRef[] = [],
  opts: { unlocked?: boolean } = {},
): PublicEventWithVenue {
  const isStandalone = r.e.venueId === null;
  const locLat = isStandalone ? r.e.lat : r.venueLat;
  const locLng = isStandalone ? r.e.lng : r.venueLng;
  const locAddressJson = isStandalone ? (r.e.addressJson ?? null) : r.venueAddr;
  return {
    ...lockedColumns(toPublicEventColumns(r.e), Boolean(opts.unlocked)),
    venueName: r.venueName,
    venueTags: r.venueTags ?? [],
    isStandalone,
    locationName: r.venueName ?? addressField(r.e.addressJson, 'placeName') ?? r.tenantName,
    locLat,
    locLng,
    locTzName: (isStandalone ? r.e.tzName : r.venueTz) ?? 'Asia/Kolkata',
    locAddressJson,
    browseCity: browseCityFor({
      city: addressField(locAddressJson, 'city'),
      country: addressField(locAddressJson, 'country'),
      lat: locLat,
      lng: locLng,
    }),
    brand: toBrandSummary(r.brand),
    images,
    tiers: [],
    tierGroups: [],
    addOns: [],
    questions: [],
  };
}

const PUBLIC_EVENT_COLUMNS = {
  e: events,
  venueName: venues.name,
  venueTags: venues.tags,
  venueLat: venues.lat,
  venueLng: venues.lng,
  venueTz: venues.tzName,
  venueAddr: venues.addressJson,
  tenantName: tenants.name,
  brand: BRAND_COLUMNS,
} as const;

/**
 * All published, upcoming events across every visible tenant, soonest first.
 * Venue events require an active venue; org-scoped events have none. Each row
 * carries a resolved location (see toPublicEvent). `search` narrows to events
 * whose name, venue name or organiser name contains the term.
 */
export async function listPublicUpcomingEvents(
  opts: { limit?: number; search?: string },
): Promise<PublicEventWithVenue[]> {
  const limit = Math.min(opts.limit ?? 50, 100);
  const conds: SQL[] = [
    eq(events.status, 'published'),
    eq(tenants.status, 'active'),
    eq(tenants.hiddenFromCatalog, false),
    // Unlisted events never appear in listings or search — direct link only.
    sql`${events.visibility} <> 'unlisted'`,
    sql`(${events.venueId} is null or ${venues.status} = 'active')`,
    sql`${events.endsAt} >= now()`,
  ];
  if (opts.search?.trim()) {
    const like = likePattern(opts.search);
    conds.push(
      sql`(${likeCond(events.name, like)} or ${likeCond(venues.name, like)} or ${likeCond(tenants.name, like)})`,
    );
  }
  // Overfetch: recurring series collapse to one card below, and a long series
  // would otherwise eat the whole window before other events get a row.
  const rows = await db
    .select(PUBLIC_EVENT_COLUMNS)
    .from(events)
    .leftJoin(venues, eq(venues.id, events.venueId))
    .innerJoin(tenants, eq(tenants.id, events.tenantId))
    .where(and(...conds))
    .orderBy(sql`${events.startsAt} asc`)
    .limit(Math.min(limit * 4, 400));
  const joinRows = rows as EventJoinRow[];
  const reps = groupBySeries(joinRows, (r) => r.e).slice(0, limit);
  const imagesByEvent = await imagesForEvents(reps.map((r) => r.e.id));
  const fallbackSeriesIds = [
    ...new Set(
      reps
        .filter((r) => r.e.seriesId && (imagesByEvent.get(r.e.id) ?? []).length === 0)
        .map((r) => r.e.seriesId!),
    ),
  ];
  const imagesBySeries = await imagesForSeries(fallbackSeriesIds);
  return reps.map((r) => ({
    ...toPublicEvent(
      r,
      imagesByEvent.get(r.e.id) ??
        (r.e.seriesId ? imagesBySeries.get(r.e.seriesId) : undefined) ??
        [],
    ),
    seriesCount: r.seriesCount,
  }));
}

/**
 * A single published, upcoming event (venue or standalone) by id, or null —
 * or, with a valid preview token for it, the event in any state. Unlisted
 * events resolve here too: a direct link is exactly how they are shared. An
 * access_code event comes back `locked` (no tiers, no questions) unless
 * `accessCode` matches its code or `applicant` was approved to attend; a
 * preview shows it unlocked.
 */
export async function getPublicEventById(
  id: string,
  opts: PublicReadOpts & {
    accessCode?: string | undefined;
    /** Signed-in reader, checked for an approved application. */
    applicant?: string | undefined;
  } = {},
): Promise<PublicEventWithVenue | null> {
  const preview = previewAllows(opts.previewToken, { type: 'event', id });
  const [row] = await db
    .select(PUBLIC_EVENT_COLUMNS)
    .from(events)
    .leftJoin(venues, eq(venues.id, events.venueId))
    .innerJoin(tenants, eq(tenants.id, events.tenantId))
    .where(
      preview
        ? eq(events.id, id)
        : and(
            eq(events.id, id),
            eq(events.status, 'published'),
            eq(tenants.status, 'active'),
            eq(tenants.hiddenFromCatalog, false),
            sql`(${events.venueId} is null or ${venues.status} = 'active')`,
            sql`${events.endsAt} >= now()`,
          ),
    )
    .limit(1);
  if (!row) return null;
  const joinRow = row as EventJoinRow;
  const unlocked =
    preview ||
    accessCodeMatches(joinRow.e, opts.accessCode) ||
    (await approvedToEnter(joinRow.e, opts.applicant));
  const imagesByEvent = await imagesForEvents([joinRow.e.id]);
  let images = imagesByEvent.get(joinRow.e.id) ?? [];
  // A locked event (access_code, no or wrong code) keeps its tiers and
  // registration questions back: the visitor sees the teaser — name, when,
  // where, photos — but no prices, and cannot book.
  const shown = customerTierGroups(
    joinRow.e.tierGroups,
    unlocked ? (await listTiersWithRemaining(db, joinRow.e.id)).map((t) => toPublicTier(t, joinRow.e)) : [],
  );
  const tiers = shown.tiers;
  const questions = unlocked
    ? (await listQuestions(db, joinRow.e.id)).map(toPublicQuestion)
    : [];

  // Recurring event: expose every upcoming published date of the series for the
  // date picker, and borrow the series gallery when this occurrence has none.
  // A preview of one date shows the dates that will stand beside it once the
  // series is approved — the unapproved siblings included, and rejected ones
  // the partner is fixing to send again — so the picker reads as it will when
  // live.
  let seriesOccurrences: PublicSeriesOccurrence[] | undefined;
  if (joinRow.e.seriesId) {
    const occRows = await db
      .select({
        id: events.id,
        startsAt: events.startsAt,
        endsAt: events.endsAt,
        venueName: venues.name,
        addressJson: events.addressJson,
        tenantName: tenants.name,
      })
      .from(events)
      .leftJoin(venues, eq(venues.id, events.venueId))
      .innerJoin(tenants, eq(tenants.id, events.tenantId))
      .where(
        and(
          eq(events.seriesId, joinRow.e.seriesId),
          preview
            ? inArray(events.status, ['draft', 'pending_review', 'rejected', 'published'])
            : eq(events.status, 'published'),
          ...(preview ? [] : [sql`(${events.venueId} is null or ${venues.status} = 'active')`]),
          // A private-link date stays out of a listed date's picker; from a
          // private-link date the visitor already holds the link.
          ...(preview || joinRow.e.visibility === 'unlisted'
            ? []
            : [sql`${events.visibility} <> 'unlisted'`]),
          sql`${events.endsAt} >= now()`,
        ),
      )
      .orderBy(sql`${events.startsAt} asc`);
    seriesOccurrences = occRows.flatMap((o) =>
      // A draft date with no window yet (preview only) has nothing to show.
      o.startsAt && o.endsAt
        ? [
            {
              id: o.id,
              startsAt: o.startsAt,
              endsAt: o.endsAt,
              locationName: o.venueName ?? addressField(o.addressJson, 'placeName') ?? o.tenantName,
            },
          ]
        : [],
    );
    if (images.length === 0) {
      const imagesBySeries = await imagesForSeries([joinRow.e.seriesId]);
      images = imagesBySeries.get(joinRow.e.seriesId) ?? [];
    }
  }

  return {
    ...toPublicEvent(joinRow, images, { unlocked }),
    tiers,
    tierGroups: shown.groups,
    addOns: unlocked ? (await listAddOnsWithRemaining(db, { eventId: joinRow.e.id })).map(toPublicAddOn) : [],
    questions,
    ...(seriesOccurrences
      ? { seriesOccurrences, seriesCount: seriesOccurrences.length }
      : { seriesCount: 1 }),
  };
}

/** Visibility gate for an event row joined to tenants and (left) venues:
 *  published, upcoming, visible tenant, and an active venue when it has one. */
const publicEventConds = (): SQL[] => [
  eq(events.status, 'published'),
  eq(tenants.status, 'active'),
  eq(tenants.hiddenFromCatalog, false),
  sql`(${events.venueId} is null or ${venues.status} = 'active')`,
  sql`${events.endsAt} >= now()`,
];

/** Which of `ids` are publicly visible events — an existence check, no
 *  images or tiers. */
export async function publicEventIdsAmong(ids: string[]): Promise<Set<string>> {
  if (ids.length === 0) return new Set();
  const rows = await db
    .select({ id: events.id })
    .from(events)
    .leftJoin(venues, eq(venues.id, events.venueId))
    .innerJoin(tenants, eq(tenants.id, events.tenantId))
    .where(and(inArray(events.id, ids), ...publicEventConds()));
  return new Set(rows.map((r) => r.id));
}

/**
 * For event ids that are no longer publicly visible, the id of the NEXT
 * upcoming published date in the same series, when there is one. Lets a
 * saved date of a recurring event roll forward instead of vanishing once that
 * date has passed. Ids with no series, or whose series has nothing upcoming,
 * are absent. Never maps an id to itself.
 */
export async function nextSeriesOccurrenceFor(ids: string[]): Promise<Map<string, string>> {
  if (ids.length === 0) return new Map();
  const liked = await db
    .select({ id: events.id, seriesId: events.seriesId })
    .from(events)
    .where(and(inArray(events.id, ids), sql`${events.seriesId} is not null`));
  const seriesIds = [...new Set(liked.map((r) => r.seriesId!))];
  if (seriesIds.length === 0) return new Map();
  const upcoming = await db
    .select({ id: events.id, seriesId: events.seriesId })
    .from(events)
    .leftJoin(venues, eq(venues.id, events.venueId))
    .innerJoin(tenants, eq(tenants.id, events.tenantId))
    .where(
      and(
        inArray(events.seriesId, seriesIds),
        ...publicEventConds(),
        // A private-link date is reached by its link only: a saved date must
        // never roll forward onto one.
        sql`${events.visibility} <> 'unlisted'`,
      ),
    )
    .orderBy(sql`${events.seriesId}`, sql`${events.startsAt} asc`);
  const nextBySeries = new Map<string, string>();
  for (const r of upcoming) if (!nextBySeries.has(r.seriesId!)) nextBySeries.set(r.seriesId!, r.id);
  const out = new Map<string, string>();
  for (const r of liked) {
    const next = nextBySeries.get(r.seriesId!);
    if (next && next !== r.id) out.set(r.id, next);
  }
  return out;
}

/**
 * The publicly visible events among `ids` as list rows (images, no tiers or
 * questions), in no particular order. Same visibility gate as
 * {@link getPublicEventById}: published, upcoming, visible tenant and venue.
 * Ids that don't exist or fail the gate are simply absent. Recurring events are
 * NOT collapsed to one card per series here — every id is a specific date.
 */
export async function listPublicEventsByIds(ids: string[]): Promise<PublicEventWithVenue[]> {
  if (ids.length === 0) return [];
  const rows = await db
    .select(PUBLIC_EVENT_COLUMNS)
    .from(events)
    .leftJoin(venues, eq(venues.id, events.venueId))
    .innerJoin(tenants, eq(tenants.id, events.tenantId))
    .where(and(inArray(events.id, ids), ...publicEventConds()));
  const joinRows = rows as EventJoinRow[];
  const imagesByEvent = await imagesForEvents(joinRows.map((r) => r.e.id));
  const fallbackSeriesIds = [
    ...new Set(
      joinRows
        .filter((r) => r.e.seriesId && (imagesByEvent.get(r.e.id) ?? []).length === 0)
        .map((r) => r.e.seriesId!),
    ),
  ];
  const imagesBySeries = await imagesForSeries(fallbackSeriesIds);
  return joinRows.map((r) =>
    toPublicEvent(
      r,
      imagesByEvent.get(r.e.id) ??
        (r.e.seriesId ? imagesBySeries.get(r.e.seriesId) : undefined) ??
        [],
    ),
  );
}

/** Active memberships (tenant-wide or venue-scoped) for a visible venue. */
export async function listPublicMemberships(
  venueId: string,
  opts: PublicReadOpts = {},
): Promise<PublicMembershipWithScope[]> {
  const venue = await assertVenueVisible(venueId, opts);
  const rows = await db
    .select(PUBLIC_MEMBERSHIP_COLUMNS)
    .from(memberships)
    .innerJoin(tenants, eq(tenants.id, memberships.tenantId))
    .leftJoin(venues, eq(venues.id, memberships.venueId))
    .where(
      and(
        eq(memberships.tenantId, venue.tenantId),
        eq(memberships.status, 'active'),
        sql`(${memberships.venueId} is null or ${memberships.venueId} = ${venueId})`,
      ),
    );
  return attachMembershipTiers(rows as MembershipJoinRow[]);
}

/** A public membership enriched with its scope (venue or tenant) for cross-venue cards. */
export interface PublicMembershipWithScope extends Membership {
  /** The owning venue id, or null for tenant-wide memberships. */
  venueId: string | null;
  /** Venue name for venue-scoped; tenant/brand name for tenant-wide. */
  scopeName: string;
  /** Owning venue's city for venue-scoped plans; null for tenant-wide (a
   *  brand pass isn't city-bound) or when the venue has no city on file. */
  city: string | null;
  /** City the plan is browsed under: `city`, or the big city the venue is close
   *  to (see browseCityFor). Null whenever `city` is. */
  browseCity: string | null;
  /** Owning venue's coordinates for venue-scoped plans (for the consumer
   *  "near you" radius); null for tenant-wide or ungeocoded venues. */
  lat: number | null;
  lng: number | null;
  /** Country the plan's prices are denominated in: the owning venue's country,
   *  falling back to the tenant's (mirrors the gateway's settlement rule). */
  country: string | null;
  /** Owning venue's tags; empty for tenant-wide (card falls back to motif). */
  venueTags: string[];
  /** Typed benefits (PR #110) — always coerced to { items: [...] } on read. */
  benefits: MembershipBenefits;
  /** Public artwork URL (PR #110), or null when no cover is set. */
  artworkUrl: string | null;
  /** Compact owning-org summary (PR #108). */
  brand: BrandSummary;
  /** Live plan tiers (min 1). `pricePaise`/`durationDays` above mirror the cheapest. */
  tiers: PublicMembershipTier[];
  /** Extras sold with the passes; present on the detail read only. */
  addOns?: PublicAddOn[];
}

/**
 * Public-facing membership tier — the consumer-safe slice of a tier row. Carries
 * duration + typed benefits (a membership tier is a plan, not a ticket).
 */
export interface PublicMembershipTier {
  id: string;
  name: string;
  description: string | null;
  pricePaise: number;
  durationDays: number;
  /** Set for a pass sold by the hour; `durationDays` is then rounded up. */
  durationHours: number | null;
  /** Access rules checked at check-in (null = none). */
  passRules: PassRules | null;
  /** The fewest that may be bought in one purchase (null = one). */
  minQuantity: number | null;
  benefits: MembershipBenefits;
  capacity: number | null;
  remaining: number | null;
  /** Key of the `tierGroups` entry this tier shows under; null = ungrouped. */
  groupKey: string | null;
}

function toPublicMembershipTier(t: MembershipTierWithRemaining): PublicMembershipTier {
  return {
    id: t.id,
    name: t.name,
    description: t.description,
    pricePaise: t.pricePaise,
    durationDays: t.durationDays,
    durationHours: t.durationHours,
    passRules: t.passRules,
    minQuantity: t.minQuantity,
    benefits: coerceBenefits(t.benefits),
    capacity: t.capacity,
    remaining: t.remaining,
    groupKey: t.groupKey,
  };
}

/** Map join rows to public memberships and attach live tiers (one grouped query). */
async function attachMembershipTiers(
  rows: MembershipJoinRow[],
): Promise<PublicMembershipWithScope[]> {
  const base = rows.map(toPublicMembership);
  const byMembership = await tiersWithRemainingByMembership(db, base.map((m) => m.id));
  for (const m of base) {
    // Customers see only groups that have plans; an orphaned plan shows ungrouped.
    const shown = customerTierGroups(m.tierGroups, (byMembership.get(m.id) ?? []).map(toPublicMembershipTier));
    m.tierGroups = shown.groups;
    m.tiers = shown.tiers;
  }
  return base;
}

interface MembershipJoinRow {
  m: Membership;
  venueName: string | null;
  venueTags: string[] | null;
  venueCity: string | null;
  venueLat: number | null;
  venueLng: number | null;
  venueCountry: string | null;
  tenantName: string;
  tenantCountry: string | null;
  brand: { id: string; slug: string; name: string; logoStorageKey: string | null };
}

/** Columns selected by every public-membership query. */
const PUBLIC_MEMBERSHIP_COLUMNS = {
  m: memberships,
  venueName: venues.name,
  venueTags: venues.tags,
  venueCity: venues.city,
  venueLat: venues.lat,
  venueLng: venues.lng,
  venueCountry: venues.country,
  tenantName: tenants.name,
  tenantCountry: tenants.country,
  brand: BRAND_COLUMNS,
} as const;

function toPublicMembership(r: MembershipJoinRow): PublicMembershipWithScope {
  return {
    ...r.m,
    venueId: r.m.venueId,
    scopeName: r.venueName ?? r.tenantName,
    city: r.m.venueId ? r.venueCity : null,
    browseCity: r.m.venueId
      ? browseCityFor({ city: r.venueCity, country: r.venueCountry, lat: r.venueLat, lng: r.venueLng })
      : null,
    lat: r.m.venueId ? r.venueLat : null,
    lng: r.m.venueId ? r.venueLng : null,
    country: r.venueCountry ?? r.tenantCountry,
    venueTags: r.venueTags ?? [],
    benefits: coerceBenefits(r.m.benefits),
    artworkUrl: r.m.coverStorageKey ? getStorage().publicUrl(r.m.coverStorageKey) : null,
    brand: toBrandSummary(r.brand),
    tiers: [],
  };
}

/**
 * All active memberships across every visible tenant, for the landing
 * "Memberships" row (§12.4). Tenant-wide memberships (venue_id NULL) are kept
 * and labelled with the tenant/brand name; venue-scoped ones require their
 * venue to be active. LEFT JOINs venues so tenant-wide rows survive the join.
 */
export async function listPublicMembershipsAcrossVenues(
  opts: { limit?: number; search?: string },
): Promise<PublicMembershipWithScope[]> {
  const limit = Math.min(opts.limit ?? 50, 100);
  // Visibility (§12.4): active membership, active tenant, and — only for
  // venue-scoped memberships — an active venue. Tenant-wide rows (venue_id NULL)
  // skip the venue gate; the LEFT JOIN leaves venues.status NULL there, so a bare
  // eq(venues.status,'active') would wrongly drop every tenant-wide membership.
  const conds: SQL[] = [
    eq(memberships.status, 'active'),
    eq(tenants.status, 'active'),
    eq(tenants.hiddenFromCatalog, false),
    sql`(${memberships.venueId} is null or ${venues.status} = 'active')`,
  ];
  // `search`: the plan's name, the venue it belongs to, or the organiser.
  if (opts.search?.trim()) {
    const like = likePattern(opts.search);
    conds.push(
      sql`(${likeCond(memberships.name, like)} or ${likeCond(venues.name, like)} or ${likeCond(tenants.name, like)})`,
    );
  }
  const rows = await db
    .select(PUBLIC_MEMBERSHIP_COLUMNS)
    .from(memberships)
    .innerJoin(tenants, eq(tenants.id, memberships.tenantId))
    .leftJoin(venues, eq(venues.id, memberships.venueId))
    .where(and(...conds))
    .orderBy(sql`${memberships.createdAt} desc`)
    .limit(limit);
  return attachMembershipTiers(rows as MembershipJoinRow[]);
}

// ── Search ────────────────────────────────────────────────────────────────────

export const SEARCH_TYPES = ['event', 'membership', 'venue'] as const;
export type SearchType = (typeof SEARCH_TYPES)[number];

export interface SearchResults {
  events: PublicEventWithVenue[];
  memberships: PublicMembershipWithScope[];
  venues: PublicVenue[];
}

/**
 * The consumer search bar: one term matched by name across upcoming events,
 * active memberships and bookable venues, each section under the same public
 * visibility gate as its browse list. A listing also matches on the name of
 * the venue or organiser it belongs to, so "Turf Park" finds the park, its
 * events and its passes. `types` limits which sections are queried; the
 * others come back empty. Ordering per section is the browse order (events
 * soonest first, the rest newest first).
 */
export async function searchPublicCatalogue(opts: {
  q: string;
  types?: readonly SearchType[];
  /** Per-section cap. */
  limit?: number;
}): Promise<SearchResults> {
  const types = new Set<SearchType>(opts.types?.length ? opts.types : SEARCH_TYPES);
  const limit = Math.min(opts.limit ?? 20, 50);
  const search = opts.q.trim();
  if (!search) return { events: [], memberships: [], venues: [] };
  const [events, memberships, venues] = await Promise.all([
    types.has('event') ? listPublicUpcomingEvents({ search, limit }) : [],
    types.has('membership') ? listPublicMembershipsAcrossVenues({ search, limit }) : [],
    types.has('venue') ? listPublicVenues({ search, limit }) : [],
  ]);
  return { events, memberships, venues };
}

/** A single public membership by id, enriched with scope, or null when it does
 *  not exist or fails the public visibility gate (same rules as
 *  listPublicMembershipsAcrossVenues). */
export async function getPublicMembershipById(
  id: string,
  opts: PublicReadOpts = {},
): Promise<PublicMembershipWithScope | null> {
  const preview = previewAllows(opts.previewToken, { type: 'membership', id });
  const rows = await db
    .select(PUBLIC_MEMBERSHIP_COLUMNS)
    .from(memberships)
    .innerJoin(tenants, eq(tenants.id, memberships.tenantId))
    .leftJoin(venues, eq(venues.id, memberships.venueId))
    .where(
      preview
        ? eq(memberships.id, id)
        : and(
            eq(memberships.id, id),
            eq(memberships.status, 'active'),
            eq(tenants.status, 'active'),
            eq(tenants.hiddenFromCatalog, false),
            sql`(${memberships.venueId} is null or ${venues.status} = 'active')`,
          ),
    )
    .limit(1);
  const r = rows[0] as MembershipJoinRow | undefined;
  if (!r) return null;
  const [withTiers] = await attachMembershipTiers([r]);
  if (!withTiers) return null;
  return { ...withTiers, addOns: (await listAddOnsWithRemaining(db, { membershipId: withTiers.id })).map(toPublicAddOn) };
}

/** Visibility gate for a membership row joined to tenants and (left) venues. */
const publicMembershipConds = (): SQL[] => [
  eq(memberships.status, 'active'),
  eq(tenants.status, 'active'),
  eq(tenants.hiddenFromCatalog, false),
  sql`(${memberships.venueId} is null or ${venues.status} = 'active')`,
];

/** Which of `ids` are publicly visible memberships — an existence check, no
 *  tiers. */
export async function publicMembershipIdsAmong(ids: string[]): Promise<Set<string>> {
  if (ids.length === 0) return new Set();
  const rows = await db
    .select({ id: memberships.id })
    .from(memberships)
    .innerJoin(tenants, eq(tenants.id, memberships.tenantId))
    .leftJoin(venues, eq(venues.id, memberships.venueId))
    .where(and(inArray(memberships.id, ids), ...publicMembershipConds()));
  return new Set(rows.map((r) => r.id));
}

/**
 * The publicly visible memberships among `ids`, enriched with scope and live
 * tiers, in no particular order. Same gate as {@link getPublicMembershipById};
 * ids that don't exist or fail it are simply absent.
 */
export async function listPublicMembershipsByIds(
  ids: string[],
): Promise<PublicMembershipWithScope[]> {
  if (ids.length === 0) return [];
  const rows = await db
    .select(PUBLIC_MEMBERSHIP_COLUMNS)
    .from(memberships)
    .innerJoin(tenants, eq(tenants.id, memberships.tenantId))
    .leftJoin(venues, eq(venues.id, memberships.venueId))
    .where(and(inArray(memberships.id, ids), ...publicMembershipConds()));
  return attachMembershipTiers(rows as MembershipJoinRow[]);
}

// ── Book / purchase ────────────────────────────────────────────────────────

export interface ConsumerSlotBookingInput {
  slotIds: string[];
  customerName: string;
  customerContact: string;
  note?: string | null;
  actorUserId: string;
  /** Optional coupon typed at checkout; resolved + validated before booking. */
  couponCode?: string;
  /** The gateways the customer's checkout can open (see resolvePaymentContext). */
  checkoutGateways?: ReadonlySet<string> | undefined;
}

/**
 * Resolve + validate a typed coupon code for an item, returning the
 * `CouponPricing` to thread into the booking flow, or throwing a typed
 * 400/409. Shared by the three consumer book/purchase paths.
 */
async function resolvePricing(
  req:
    | { itemType: 'slot'; slotIds: string[] }
    | { itemType: 'event'; eventId: string; lines?: { tierId: string; quantity: number }[]; addOns?: AddOnLine[] }
    | {
        itemType: 'membership';
        membershipId: string;
        membershipTierId?: string;
        lines?: PurchaseLine[];
        addOns?: AddOnLine[];
      },
  userId: string,
  couponCode: string,
): Promise<CouponPricing> {
  const priced = await priceItem(req);
  const resolved = await resolveCouponForCheckout({
    code: couponCode,
    tenantId: priced.tenantId,
    userId,
    basePaise: priced.basePaise,
    now: new Date(),
    item: priced.item,
  });
  if (!resolved.ok) {
    if (resolved.code === 'coupon_max_redeemed' || resolved.code === 'coupon_user_limit') {
      throw new Conflict('Coupon not applicable', resolved.code);
    }
    throw new BadRequest('Coupon not applicable', resolved.code);
  }
  return { coupon: resolved.coupon, funder: resolved.funder };
}

/**
 * Book + pay for slots as a consumer. Resolves the owning tenant/venue from the
 * slots, confirms the venue is publicly visible, then delegates to the existing
 * online-booking flow (which claims the slots and mints a Razorpay order).
 */
export async function consumerBookSlots(
  input: ConsumerSlotBookingInput,
): Promise<PrepareOnlineBookingResult> {
  if (input.slotIds.length === 0) throw new Conflict('No slots selected', 'no_slots');

  // All slots must belong to one venue/tenant; resolve from the first and
  // verify the rest match (the booking service also asserts single-arena).
  const slotRows = await db
    .select({
      id: slots.id,
      tenantId: slots.tenantId,
      venueId: arenas.venueId,
      arenaStatus: arenas.status,
    })
    .from(slots)
    .innerJoin(arenas, eq(arenas.id, slots.arenaId))
    .where(inArray(slots.id, input.slotIds));
  if (slotRows.length !== input.slotIds.length) {
    throw new NotFound('Slot not found', 'slot_not_found');
  }
  const tenantId = slotRows[0]!.tenantId;
  const venueId = slotRows[0]!.venueId;
  if (slotRows.some((s) => s.tenantId !== tenantId || s.venueId !== venueId)) {
    throw new Conflict('Slots span multiple venues', 'mixed_venue_slots');
  }

  // The same rule listPublicArenaSlots applies when showing slots: every arena
  // must be live, not just the venue. Checking only the venue let a slot on a
  // closed, rejected or unreviewed arena be bought straight from a cart that
  // was built before it went off sale.
  if (slotRows.some((s) => s.arenaStatus !== 'active')) {
    throw new NotFound('Arena not found', 'arena_not_found');
  }
  await assertVenueVisible(venueId);

  const pricing = input.couponCode
    ? await resolvePricing({ itemType: 'slot', slotIds: input.slotIds }, input.actorUserId, input.couponCode)
    : null;

  return prepareOnlineBookingWithPayment(
    { tenantId, actorUserId: input.actorUserId },
    venueId,
    {
      slotIds: input.slotIds,
      customerName: input.customerName,
      customerContact: input.customerContact,
      note: input.note ?? null,
      // The consumer books for themselves — the actor IS the customer. Lets
      // notifications resolve the profile's phone + email.
      customerUserId: input.actorUserId,
      checkoutGateways: input.checkoutGateways,
    },
    pricing,
  );
}

/** Whether the event takes applications and `userId`'s was approved. */
async function approvedToEnter(
  ev: Pick<Event, 'id' | 'visibility' | 'entryMode'>,
  userId: string | undefined,
): Promise<boolean> {
  if (!userId || ev.visibility !== 'access_code' || ev.entryMode !== 'application') return false;
  return isApprovedApplicant(ev.id, userId);
}

/**
 * The signed-in visitor's application to an event (null = none yet) and, once
 * approved, the event with its tickets: the public read has no user, so it
 * always shows such an event locked.
 */
export async function getMyEventApplication(
  eventId: string,
  userId: string,
): Promise<{ application: MyEventApplication | null; event: PublicEventWithVenue | null }> {
  const application = await findMyApplication(eventId, userId);
  const event =
    application?.status === 'approved'
      ? await getPublicEventById(eventId, { applicant: userId })
      : null;
  return { application, event };
}

/** Apply to attend an event customers can see (published, upcoming, visible). */
export async function applyToEvent(
  eventId: string,
  userId: string,
  answers: RegistrationAnswerInput[],
): Promise<MyEventApplication> {
  if (!(await publicEventIdsAmong([eventId])).has(eventId)) {
    throw new NotFound('Event not found', 'event_not_found');
  }
  return submitApplication(eventId, userId, answers);
}

/**
 * 404s unless `eventId` is on sale to consumers: published, and its venue
 * visible — or, for an org-wide event, which has no venue, its organisation
 * live. Every event booking route passes through here.
 *
 * An invite-only (access_code) event also needs its code, or, when people get
 * in by applying, an approved application from `userId`. Checked here as
 * well as on the read: knowing the tier ids is not enough to book. A member
 * of the organisation that runs the event (`staffUserId`) is let through
 * without it — that is the door desk registering a walk-in.
 */
export async function assertEventBookable(
  eventId: string,
  gate: {
    accessCode?: string | undefined;
    userId?: string | undefined;
    staffUserId?: string | undefined;
  } = {},
): Promise<void> {
  const [ev] = await db.select().from(events).where(eq(events.id, eventId)).limit(1);
  if (!ev || ev.status !== 'published') throw new NotFound('Event not found', 'event_not_found');
  if (!accessCodeMatches(ev, gate.accessCode) && !(await approvedToEnter(ev, gate.userId))) {
    const staff = gate.staffUserId
      ? await db.query.tenantMembers.findFirst({
          where: and(
            eq(tenantMembers.tenantId, ev.tenantId),
            eq(tenantMembers.userId, gate.staffUserId),
          ),
          columns: { tenantId: true },
        })
      : undefined;
    if (!staff) {
      if (ev.entryMode === 'application') {
        throw new Forbidden(
          'The organiser hasn’t approved you for this event',
          'event_application_required',
        );
      }
      throw new Forbidden('This event needs an access code', 'event_access_code_invalid');
    }
  }
  if (ev.venueId != null) {
    await assertVenueVisible(ev.venueId);
  } else {
    const [t] = await db
      .select({ status: tenants.status, hidden: tenants.hiddenFromCatalog })
      .from(tenants)
      .where(eq(tenants.id, ev.tenantId))
      .limit(1);
    if (!t || t.status !== 'active' || t.hidden) {
      throw new NotFound('Event not found', 'event_not_found');
    }
  }
}

/**
 * 404s unless `membershipId` is on sale to consumers: an active plan of a live
 * organisation, and — for a plan tied to a venue — that venue visible. Every
 * membership purchase route passes through here.
 */
export async function assertMembershipPurchasable(membershipId: string): Promise<void> {
  const [m] = await db.select().from(memberships).where(eq(memberships.id, membershipId)).limit(1);
  if (!m || m.status !== 'active') throw new NotFound('Membership not found', 'membership_not_found');
  const [t] = await db
    .select({ status: tenants.status, hidden: tenants.hiddenFromCatalog })
    .from(tenants)
    .where(eq(tenants.id, m.tenantId))
    .limit(1);
  if (!t || t.status !== 'active' || t.hidden) {
    throw new NotFound('Membership not found', 'membership_not_found');
  }
  if (m.venueId != null) await assertVenueVisible(m.venueId);
}

/** Book an event seat as a consumer (event must be published + venue visible). */
export async function consumerBookEvent(
  eventId: string,
  customer: BookEventCustomer,
  lines: EventLine[],
  couponCode?: string,
  answers: RegistrationAnswerInput[] = [],
  accessCode?: string,
  addOns: AddOnLine[] = [],
): Promise<BookEventResult> {
  await assertEventBookable(eventId, { accessCode, userId: customer.userId });
  const pricing = couponCode
    ? await resolvePricing({ itemType: 'event', eventId, lines, addOns }, customer.userId, couponCode)
    : null;
  return bookEvent(eventId, customer, pricing, lines, answers, addOns);
}

/** Purchase a membership as a consumer (must be on sale — see assertMembershipPurchasable). */
export async function consumerPurchaseMembership(
  membershipId: string,
  userId: string,
  couponCode?: string,
  membershipTierId?: string,
  checkoutGateways?: ReadonlySet<string>,
  lines?: PurchaseLine[],
  addOns: AddOnLine[] = [],
): Promise<PurchaseMembershipResult> {
  await assertMembershipPurchasable(membershipId);
  const pricing = couponCode
    ? await resolvePricing(
        {
          itemType: 'membership',
          membershipId,
          ...(membershipTierId ? { membershipTierId } : {}),
          ...(lines ? { lines } : {}),
          addOns,
        },
        userId,
        couponCode,
      )
    : null;
  return purchaseMembership({ membershipId, userId, membershipTierId, checkoutGateways, lines, addOns }, pricing);
}

// ── My bookings ──────────────────────────────────────────────────────────────

export interface MyBookingItem {
  id: string;
  venueId: string | null;
  venueName: string;
  itemType: string;
  status: string;
  totalPaise: number;
  /** ISO 4217 — totalPaise is in this currency's minor units. */
  currency: string;
  createdAt: string;
  /**
   * For a booking a friend shared tickets of with this user: the friend's
   * first name (and `totalPaise` is 0, the price being theirs). Null for the
   * user's own bookings.
   */
  sharedBy: string | null;
}

/**
 * A consumer's own bookings (slots, events, memberships), newest first. LEFT
 * JOINs venues so tenant-wide membership bookings (venue_id NULL) still appear,
 * and falls back to the membership name as the title for those.
 */
export async function listMyBookings(userId: string): Promise<MyBookingItem[]> {
  const raw = await db.execute<Record<string, unknown>>(sql`
    select
      b.id,
      b.venue_id,
      coalesce(v.name, mm.name, ev.name, 'Booking') as title,
      b.item_type,
      b.status,
      b.total_paise,
      b.currency,
      b.created_at,
      ${ownBookingCondition(userId)} as is_own,
      (select su.display_name from booking_ticket_shares s join users su on su.id = s.shared_by_user_id
        where s.booking_id = b.id and s.claimed_by_user_id = ${userId}::uuid and s.withdrawn_at is null
        limit 1) as shared_by_name
    from bookings b
    left join venues v on v.id = b.venue_id
    left join memberships mm on mm.id = nullif(b.item_data->>'membershipId', '')::uuid
    left join events ev on ev.id = nullif(b.item_data->>'eventId', '')::uuid
    -- The customer's bookings (see ownBookingCondition), and bookings friends
    -- shared tickets of with them.
    where ${myBookingsCondition(userId)}
    order by b.created_at desc
    limit 100
  `);
  const rows = raw as unknown as Record<string, unknown>[];
  return rows.map((r) => {
    const own = Boolean(r['is_own']);
    return {
      id: r['id'] as string,
      venueId: (r['venue_id'] as string | null) ?? null,
      venueName: r['title'] as string,
      itemType: r['item_type'] as string,
      status: r['status'] as string,
      totalPaise: own ? Number(r['total_paise']) : 0,
      currency: r['currency'] as string,
      createdAt: new Date(r['created_at'] as string).toISOString(),
      sharedBy: own ? null : firstNameOf(r['shared_by_name'] as string | null),
    };
  });
}

/** One booked slot within a court (slot) booking, oldest-first. */
export interface MyBookingSlot {
  id: string;
  startAt: string;
  endAt: string;
  pricePaise: number;
  arenaName: string;
}

/**
 * The full view of one of the consumer's own bookings, returned by
 * GET /v1/consumer/me/bookings/:id. Carries the shared header fields plus
 * type-specific blocks: `slots` (court bookings), `event` (event bookings), and
 * `membership` (membership purchases). Only the block matching `itemType` is
 * populated; the others are empty/null.
 */
export interface MyBookingDetail {
  id: string;
  venueId: string | null;
  venueName: string;
  itemType: string;
  status: string;
  channel: string;
  paymentMethod: string;
  totalPaise: number;
  /** ISO 4217 — totalPaise/slot prices are in this currency's minor units. */
  currency: string;
  note: string | null;
  customerName: string | null;
  customerContact: string | null;
  createdAt: string;
  /** IANA time zone the booking happens in: the venue's, or a venue-less
   *  event's own. Times shared from the booking are written in it. */
  timeZone: string;
  /** Court bookings: the booked slots, oldest-first (empty for other types). */
  slots: MyBookingSlot[];
  /**
   * Add-ons bought with the tickets or passes (shoe rental…), with the unit
   * price paid. [] for none, and for a friend.
   */
  addOns: { name: string; quantity: number; unitPricePaise: number }[];
  /** Event bookings: the event details (null otherwise). */
  event: {
    id: string;
    name: string;
    startsAt: string;
    endsAt: string;
    description: string | null;
    /** The user's registration-question answers, in the order asked. */
    answers: { label: string; answer: string }[];
    /**
     * What was booked, in the tiers' order: each tier with its sub-event and
     * its own times when it has them (null = the event's). [] for a friend.
     */
    tickets: MyBookingEventTicket[];
    /**
     * The partner's "what to do next" link, or null when they set none — and
     * always null until the booking is confirmed, so an abandoned checkout
     * can't be used to read it.
     */
    postBookingRedirect: PostBookingRedirect | null;
  } | null;
  /** Membership purchases: the plan details (null otherwise). */
  membership: {
    id: string;
    name: string;
    durationDays: number;
    /** Set for a pass sold by the hour; `durationDays` is then rounded up. */
    durationHours: number | null;
    /** How many passes this purchase bought (each has its own QR ticket). */
    passes: number;
    description: string | null;
    /** When the membership this purchase started runs out; null until it exists. */
    endsAt: string | null;
  } | null;
  /** QR entry tickets issued for this booking (empty when the listing has QR
   *  tickets disabled or the booking isn't confirmed yet). A friend the
   *  booking was shared with gets only the tickets they accepted. */
  qrTickets: MyBookingQrTicket[];
  /**
   * For a friend the booking was shared with: the customer's first name. Their
   * view leaves out the price, payment, contact, note and registration
   * answers, which are the customer's. Null on the customer's own view.
   */
  sharedBy: string | null;
  /** Whether the viewer can share this booking's tickets (their own event or
   *  court booking, confirmed and not over). */
  canShare: boolean;
}

/** Where a ticket stands with friends, on its customer's own view. */
export interface MyBookingTicketShare {
  /** pending: a link is out, nobody has accepted it; accepted: a friend has it. */
  state: 'pending' | 'accepted';
  /** The pending link's token, to send it again; null once accepted. */
  token: string | null;
  /** The friend's first name, once accepted. */
  acceptedBy: string | null;
}

/** Where a membership pass with access rules stands, for the member. */
export interface MyPass {
  /** The rules in a line: "Mon–Fri · 11:00–16:00 · 5 visits". */
  rulesSummary: string | null;
  /** What door staff will ask for: "Check student ID, ages 15–24". */
  doorNote: string | null;
  /** Its clock starts at the first check-in, and it has not been used yet. */
  awaitingStart: boolean;
  /** When it ends — or, while it waits to start, the date to use it by. */
  endsAt: string;
  visitsUsed: number;
  /** A punch pass: the visits it was sold with. */
  visitsTotal: number | null;
  visitsPerWeek: number | null;
}

/** One issued QR ticket, as shown on the consumer's booking page. */
export interface MyBookingQrTicket {
  id: string;
  label: string | null;
  /** The string to encode into the QR image (a partner check-in URL). */
  qrData: string;
  code: string;
  validFrom: string | null;
  validUntil: string | null;
  multiUse: boolean;
  maxScans: number | null;
  scanCount: number;
  status: string;
  /** A membership pass with access rules: where it stands. Null otherwise. */
  pass: MyPass | null;
  /** Its share, on the customer's own view; always null on a friend's. */
  share: MyBookingTicketShare | null;
}

/** One line of an event booking: a tier and how many of it. */
export interface MyBookingEventTicket {
  tierName: string;
  quantity: number;
  /** The tier's sub-event name; null = ungrouped. */
  groupName: string | null;
  /** The tier's own times (ISO); null = the whole event. */
  startsAt: string | null;
  endsAt: string | null;
}

/**
 * Load one of the consumer's own bookings in full. Scoped to the requesting user
 * (either the actor who created it or the customer it's for) so guessing another
 * user's booking id returns a 404 — mirroring the tenant-scoping in
 * `bookings_read_service.getBookingDetail`. LEFT JOINs venues / memberships /
 * events to resolve a title and the type-specific block; the slot rows are
 * loaded separately (only court bookings have them).
 */
export async function getMyBookingDetail(
  userId: string,
  bookingId: string,
): Promise<MyBookingDetail> {
  const rows = await db.execute<Record<string, unknown>>(sql`
    select
      b.id                       as id,
      b.venue_id                 as venue_id,
      coalesce(v.name, mm.name, ev.name, 'Booking') as title,
      b.item_type                as item_type,
      b.status                   as status,
      b.channel                  as channel,
      b.payment_method           as payment_method,
      b.total_paise              as total_paise,
      b.currency                 as currency,
      b.note                     as note,
      b.customer_name            as customer_name,
      b.customer_contact         as customer_contact,
      b.created_at               as created_at,
      b.item_data->>'userMembershipId' as user_membership_id,
      ev.id                      as event_id,
      ev.name                    as event_name,
      ev.description             as event_description,
      ev.post_booking_redirect   as event_post_booking_redirect,
      ev.starts_at               as event_starts_at,
      ev.ends_at                 as event_ends_at,
      mm.id                      as membership_id,
      mm.name                    as membership_name,
      mm.description             as membership_description,
      mm.duration_days           as membership_duration_days,
      mm.duration_hours          as membership_duration_hours,
      (select count(*)::int from user_memberships xp where xp.booking_id = b.id) as membership_passes,
      um.ends_at                 as membership_ends_at,
      coalesce(v.tz_name, ev.tz_name, 'Asia/Kolkata') as tz_name,
      ${ownBookingCondition(userId)} as is_own,
      ${bookingStillOnSql('b')} as still_on,
      (select su.display_name from booking_ticket_shares s join users su on su.id = s.shared_by_user_id
        where s.booking_id = b.id and s.claimed_by_user_id = ${userId}::uuid and s.withdrawn_at is null
        limit 1) as shared_by_name
    from bookings b
    left join venues v on v.id = b.venue_id
    left join memberships mm on mm.id = nullif(b.item_data->>'membershipId', '')::uuid
    left join events ev on ev.id = nullif(b.item_data->>'eventId', '')::uuid
    left join user_memberships um on um.id = nullif(b.item_data->>'userMembershipId', '')::uuid
    where b.id = ${bookingId}
      and ${myBookingsCondition(userId)}
    limit 1
  `);
  const arr = rows as unknown as Record<string, unknown>[];
  const r = arr[0];
  if (!r) throw new NotFound('Booking not found', 'booking_not_found');

  const itemType = r['item_type'] as string;
  // A friend the booking was shared with gets friendView of it below; what
  // is loaded here is the customer's own view.
  const own = Boolean(r['is_own']);

  let bookingSlots: MyBookingSlot[] = [];
  if (itemType === 'slot') {
    const slotRows = await db.execute<Record<string, unknown>>(sql`
      select s.id              as id,
             lower(s.time_range) as start_at,
             upper(s.time_range) as end_at,
             s.price_paise      as price_paise,
             a.name             as arena_name
      from slots s
      join arenas a on a.id = s.arena_id
      where s.booking_id = ${bookingId}
        and s.deleted_at is null
      order by lower(s.time_range)
    `);
    bookingSlots = (slotRows as unknown as Record<string, unknown>[]).map((s) => ({
      id: s['id'] as string,
      startAt: new Date(s['start_at'] as string).toISOString(),
      endAt: new Date(s['end_at'] as string).toISOString(),
      pricePaise: Number(s['price_paise']),
      arenaName: s['arena_name'] as string,
    }));
  }

  let event: MyBookingDetail['event'] = null;
  if (itemType === 'event' && r['event_id'] != null) {
    // The customer's answers; never loaded for a friend.
    const answerRows = own
      ? await db.execute<Record<string, unknown>>(sql`
          select era.question_label, era.answer
          from event_registration_answers era
          left join event_registration_questions q on q.id = era.question_id
          where era.booking_id = ${bookingId}
          order by q.sort_order, era.created_at
        `)
      : [];
    const ticketRows = own
      ? await db.execute<Record<string, unknown>>(sql`
          select tt.name as tier_name, ebt.quantity, tt.starts_at, tt.ends_at,
                 (select g->>'name' from jsonb_array_elements(e.tier_groups) g
                   where g->>'key' = tt.group_key limit 1) as group_name
          from event_booking_tickets ebt
          join event_ticket_tiers tt on tt.id = ebt.tier_id
          join events e on e.id = tt.event_id
          where ebt.booking_id = ${bookingId}
          order by tt.sort_order, tt.name
        `)
      : [];
    event = {
      id: r['event_id'] as string,
      name: r['event_name'] as string,
      startsAt: new Date(r['event_starts_at'] as string).toISOString(),
      endsAt: new Date(r['event_ends_at'] as string).toISOString(),
      description: (r['event_description'] as string | null) ?? null,
      answers: (answerRows as unknown as Record<string, unknown>[]).map((a) => ({
        label: a['question_label'] as string,
        answer: a['answer'] as string,
      })),
      tickets: (ticketRows as unknown as Record<string, unknown>[]).map((t) => ({
        tierName: t['tier_name'] as string,
        quantity: Number(t['quantity']),
        groupName: (t['group_name'] as string | null) ?? null,
        startsAt: t['starts_at'] ? new Date(t['starts_at'] as string).toISOString() : null,
        endsAt: t['ends_at'] ? new Date(t['ends_at'] as string).toISOString() : null,
      })),
      postBookingRedirect:
        (r['status'] as string) === 'confirmed'
          ? ((r['event_post_booking_redirect'] as PostBookingRedirect | null) ?? null)
          : null,
    };
  }

  // Issued QR tickets for this booking. Membership tickets are keyed on the
  // user_membership (the plain-free path has no booking), so match either way.
  // A friend gets only the tickets they accepted; the customer gets every
  // ticket, with where each stands with friends.
  const userMembershipId = (r['user_membership_id'] as string | null) ?? null;
  const qrRaw = await db.execute<Record<string, unknown>>(sql`
    select t.id, t.label, t.code, t.valid_from, t.valid_until, t.multi_use, t.max_scans, t.scan_count, t.status,
           s.token as share_token, s.claimed_at as share_claimed_at, cu.display_name as share_claimed_by,
           um.pass_rules, um.activated_at as pass_activated_at, um.visits_used, um.ends_at as pass_ends_at
    from qr_tickets t
    left join user_memberships um on um.id = t.user_membership_id
    left join booking_ticket_shares s on s.qr_ticket_id = t.id and s.withdrawn_at is null
    left join users cu on cu.id = s.claimed_by_user_id
    where (t.booking_id = ${bookingId}
       or t.user_membership_id = nullif(${userMembershipId ?? ''}, '')::uuid)
      ${own ? sql`` : sql`and s.claimed_by_user_id = ${userId}::uuid`}
    order by t.created_at, t.label
  `);
  const qrTicketRows: MyBookingQrTicket[] = (qrRaw as unknown as Record<string, unknown>[]).map(
    (q) => ({
      id: q['id'] as string,
      label: (q['label'] as string | null) ?? null,
      code: q['code'] as string,
      qrData: qrTicketDataUrl(q['code'] as string),
      validFrom: q['valid_from'] ? new Date(q['valid_from'] as string).toISOString() : null,
      validUntil: q['valid_until'] ? new Date(q['valid_until'] as string).toISOString() : null,
      multiUse: Boolean(q['multi_use']),
      maxScans: q['max_scans'] == null ? null : Number(q['max_scans']),
      scanCount: Number(q['scan_count']),
      status: q['status'] as string,
      pass: q['pass_rules']
        ? {
            rulesSummary: passRulesSummary(q['pass_rules'] as PassRules),
            doorNote: (q['pass_rules'] as PassRules).doorNote ?? null,
            awaitingStart: awaitingStart(
              q['pass_rules'] as PassRules,
              q['pass_activated_at'] ? new Date(q['pass_activated_at'] as string) : null,
            ),
            endsAt: new Date(q['pass_ends_at'] as string).toISOString(),
            visitsUsed: Number(q['visits_used'] ?? 0),
            visitsTotal: (q['pass_rules'] as PassRules).visits ?? null,
            visitsPerWeek: (q['pass_rules'] as PassRules).visitsPerWeek ?? null,
          }
        : null,
      share:
        q['share_token']
          ? q['share_claimed_at']
            ? { state: 'accepted', token: null, acceptedBy: firstNameOf(q['share_claimed_by'] as string | null) }
            : { state: 'pending', token: q['share_token'] as string, acceptedBy: null }
          : null,
    }),
  );

  const membership =
    itemType === 'membership' && r['membership_id'] != null
      ? {
          id: r['membership_id'] as string,
          name: r['membership_name'] as string,
          durationDays: Number(r['membership_duration_days']),
          durationHours: r['membership_duration_hours'] == null ? null : Number(r['membership_duration_hours']),
          passes: Math.max(1, Number(r['membership_passes'] ?? 1)),
          description: (r['membership_description'] as string | null) ?? null,
          endsAt: r['membership_ends_at'] ? new Date(r['membership_ends_at'] as string).toISOString() : null,
        }
      : null;

  const detail: MyBookingDetail = {
    id: r['id'] as string,
    venueId: (r['venue_id'] as string | null) ?? null,
    venueName: r['title'] as string,
    itemType,
    status: r['status'] as string,
    channel: r['channel'] as string,
    paymentMethod: r['payment_method'] as string,
    totalPaise: Number(r['total_paise']),
    currency: r['currency'] as string,
    note: (r['note'] as string | null) ?? null,
    customerName: (r['customer_name'] as string | null) ?? null,
    customerContact: (r['customer_contact'] as string | null) ?? null,
    createdAt: new Date(r['created_at'] as string).toISOString(),
    timeZone: r['tz_name'] as string,
    slots: bookingSlots,
    event,
    membership,
    addOns: ((await addOnsForBookings(db, [bookingId])).get(bookingId) ?? []).map((a) => ({
      name: a.name,
      quantity: a.quantity,
      unitPricePaise: a.unitPricePaise,
    })),
    qrTickets: qrTicketRows,
    sharedBy: null,
    canShare:
      canShareBooking(itemType, r['status'] as string, Boolean(r['still_on'])) &&
      qrTicketRows.some((t) => t.status === 'active'),
  };
  return own ? detail : friendView(detail, firstNameOf(r['shared_by_name'] as string | null));
}

/**
 * What a friend sees of a booking whose tickets were shared with them: what
 * it is, when and where, and their own tickets (the query loaded no others),
 * never the customer's price, payment, contact, note or answers. Every field
 * is spelled out rather than copied, so a field added to MyBookingDetail
 * reaches friends only once it has been decided here.
 */
function friendView(d: MyBookingDetail, sharedBy: string | null): MyBookingDetail {
  return {
    id: d.id,
    venueId: d.venueId,
    venueName: d.venueName,
    itemType: d.itemType,
    status: d.status,
    channel: '',
    paymentMethod: '',
    totalPaise: 0,
    currency: d.currency,
    note: null,
    customerName: null,
    customerContact: null,
    createdAt: d.createdAt,
    timeZone: d.timeZone,
    slots: d.slots.map((s) => ({ id: s.id, startAt: s.startAt, endAt: s.endAt, pricePaise: 0, arenaName: s.arenaName })),
    event: d.event && {
      id: d.event.id,
      name: d.event.name,
      startsAt: d.event.startsAt,
      endsAt: d.event.endsAt,
      description: d.event.description,
      answers: [],
      tickets: [],
      postBookingRedirect: d.event.postBookingRedirect,
    },
    // Memberships are never shared.
    membership: null,
    // What the customer bought for themselves, and paid for.
    addOns: [],
    qrTickets: d.qrTickets.map((t) => ({
      id: t.id,
      label: t.label,
      qrData: t.qrData,
      // A friend's view never carries a membership pass.
      pass: null,
      code: t.code,
      validFrom: t.validFrom,
      validUntil: t.validUntil,
      multiUse: t.multiUse,
      maxScans: t.maxScans,
      scanCount: t.scanCount,
      status: t.status,
      share: null,
    })),
    sharedBy,
    canShare: false,
  };
}

// ── Consumer profile (M2) ────────────────────────────────────────────────────

/** The consumer's own profile, as returned by GET /v1/consumer/me. */
export interface MyProfile {
  id: string;
  phoneE164: string | null;
  email: string | null;
  displayName: string | null;
  interests: string[];
}

function toMyProfile(u: User): MyProfile {
  return {
    id: u.id,
    phoneE164: u.phoneE164,
    email: u.email,
    displayName: u.displayName,
    interests: u.interests,
  };
}

/** Load the current user's profile by their resolved user id. */
export async function getMyProfile(userId: string): Promise<MyProfile> {
  const row = await db.query.users.findFirst({ where: eq(users.id, userId) });
  if (!row) throw new NotFound('User not found', 'user_not_found');
  return toMyProfile(row);
}

/** Patch fields a consumer is allowed to set on their own profile. */
export interface UpdateMyProfileInput {
  displayName?: string;
  email?: string;
  interests?: string[];
}

export async function updateMyProfile(
  userId: string,
  input: UpdateMyProfileInput,
): Promise<MyProfile> {
  const patch: Partial<typeof users.$inferInsert> = {};
  if (input.displayName !== undefined) {
    // Shown as the author on public question threads (App Store 1.2).
    assertNotObjectionable(input.displayName);
    patch.displayName = input.displayName;
  }
  if (input.email !== undefined) {
    // A self-reported email is contact info, not proof of ownership: mark it
    // unverified so it never acts as an identity key (adoptStaleIdentity).
    // Re-submitting the current email unchanged keeps its verified status.
    const current = await db.query.users.findFirst({
      where: eq(users.id, userId),
      columns: { email: true },
    });
    if (current?.email !== input.email) {
      patch.email = input.email;
      patch.emailVerified = false;
    }
  }
  if (input.interests !== undefined) patch.interests = input.interests;
  if (Object.keys(patch).length === 0) return getMyProfile(userId);

  let updated;
  try {
    updated = await db
      .update(users)
      .set(patch)
      // `isNull(deletedAt)` closes a race with DELETE /v1/consumer/me: a PATCH
      // whose `currentUser` resolved just before the deletion committed would
      // otherwise write the caller's name/email straight back onto the
      // tombstone. Enforcing it in the WHERE (rather than a prior read) makes it
      // atomic — the update simply affects no rows.
      .where(and(eq(users.id, userId), isNull(users.deletedAt)))
      .returning();
  } catch (err) {
    // Email uniqueness is verified-only, and this PATCH always stores emails
    // unverified, so this is defensive: surface a clean 409 instead of a 500
    // should a unique index ever trip here.
    if (isUniqueViolation(err)) {
      throw new Conflict('Email already in use by another account', 'email_in_use');
    }
    throw err;
  }
  const row = updated[0];
  if (!row) {
    // Zero rows means the id is unknown or the account was deleted mid-flight.
    // Report the deleted case honestly so the client signs out instead of
    // retrying a PATCH that can never succeed.
    const tombstone = await db.query.users.findFirst({
      where: eq(users.id, userId),
      columns: { id: true },
    });
    if (tombstone) throw new Unauthorized('This account has been deleted', 'account_deleted');
    throw new NotFound('User not found', 'user_not_found');
  }
  return toMyProfile(row);
}

// -- Behavioral telemetry (M6) ------------------------------------------------

/** One client-logged behavioral event. event_type/item_type are open strings. */
export interface ActivityEventInput {
  eventType: string;
  itemType?: string | undefined;
  itemId?: string | undefined;
  props?: Record<string, unknown> | undefined;
  clientTs: string;
  sessionId?: string | undefined;
}

const ACTIVITY_UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Append-only ingest of consumer behavioral telemetry. Best-effort: a non-uuid
 * `itemId` is stored as null rather than failing the row (the column is uuid).
 * `user_id` is the caller's id (stamped by the route), never client-supplied.
 * A view named after its item type (the Flutter app's `event_view`) is stored
 * as `item_view`, the web app's name, so readers count one name (see
 * engagement_signals.ts). Returns the number of rows inserted.
 */
export async function logConsumerActivity(
  userId: string,
  events: ActivityEventInput[],
  app: string | null = null,
): Promise<number> {
  if (events.length === 0) return 0;
  const rows = events.map((e) => ({
    userId,
    sessionId: e.sessionId ?? null,
    app,
    eventType: normalizeActivityEventType(e.eventType, e.itemType),
    itemType: e.itemType ?? null,
    itemId: e.itemId && ACTIVITY_UUID_RE.test(e.itemId) ? e.itemId : null,
    props: e.props ?? null,
    clientTs: new Date(e.clientTs),
  }));
  await db.insert(consumerActivity).values(rows);
  return rows.length;
}

// ── Account deletion (A7 — Google Play / App Store compliance) ────────────────

/** Placeholder written over free-text/contact fields the deleted account owned. */
const REDACTED = '[deleted account]';

/**
 * Self-service account deletion for a consumer, keyed on the caller's Firebase
 * uid (deliberately NOT `currentUser`, which creates a row on first sight — a
 * repeat call on a cached token must not mint a fresh user just to delete it).
 *
 * Anonymise, never hard-delete: `bookings` and `payments` reference `users.id`
 * and must survive for financial/tax retention and Razorpay/Stripe
 * reconciliation, so the users row stays and loses every identity field.
 *
 * Order matters. DB anonymisation commits first, Firebase teardown follows — if
 * Firebase fails we surface a 502 with the DB already anonymised (no PII left)
 * and the endpoint stays genuinely retryable: the caller's token is untouched
 * (see `deleteFirebaseUser` on why nothing is revoked), so their next attempt
 * gets past `requireAuth`, finds no LIVE row, skips the DB work and redoes only
 * the Firebase side.
 *
 * What is NOT touched, on purpose:
 *   - `bookings` / `payments` — retention (they keep the name/contact captured
 *     at booking time; that is the record of a financial transaction).
 *   - `question_threads` / `question_messages` — public thread content stays
 *     readable; the author renders as "Member" once `display_name` is null.
 *   - `user_memberships`, `coupon_redemptions`, `login_events` — no PII beyond
 *     the (now anonymous) user id.
 *
 * One `users` row backs BOTH the consumer app and the partner/admin portals, so
 * a partner deleting from circls.app would destroy their own org access with no
 * way back. That is rejected with 409 `partner_account` rather than silently
 * performed — see the guard below.
 */
type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/**
 * Partner half of `DELETE /v1/me`: drops every `tenant_members` row of the user.
 *
 * As the sole owner of an org (owner rows locked against a concurrent demotion):
 *  - if they are its ONLY member and it has never taken a booking — a fresh
 *    sign-up — the org is suspended in the same transaction, which takes it off
 *    the consumer catalogue (every public query requires tenants.status =
 *    'active'), and the account goes;
 *  - otherwise 409 `last_owner_protected`: with teammates, promote one first;
 *    with bookings on record, closing the org is a support job (financial
 *    records and customers' upcoming bookings are involved).
 */
async function releasePartnerAccess(tx: Tx, userId: string): Promise<void> {
  const rows = await tx
    .select({ tenantId: tenantMembers.tenantId, role: tenantMembers.role })
    .from(tenantMembers)
    .where(eq(tenantMembers.userId, userId));
  const toClose: string[] = [];
  for (const m of rows) {
    if (m.role !== 'owner') continue;
    const owners = await tx
      .select({ id: tenantMembers.userId })
      .from(tenantMembers)
      .where(and(eq(tenantMembers.tenantId, m.tenantId), eq(tenantMembers.role, 'owner')))
      .for('update');
    if (owners.length > 1) continue;
    const [members] = await tx
      .select({ n: sql<number>`count(*)::int` })
      .from(tenantMembers)
      .where(eq(tenantMembers.tenantId, m.tenantId));
    if ((members?.n ?? 0) > 1) {
      throw new Conflict(
        'You are the only owner of an organisation. Make another member an owner first.',
        'last_owner_protected',
      );
    }
    const [anyBooking] = await tx
      .select({ id: bookings.id })
      .from(bookings)
      .where(eq(bookings.tenantId, m.tenantId))
      .limit(1);
    // Members added at the desk or on a free plan have no booking row, but
    // they are customers of the org all the same.
    const [anyMember] = await tx
      .select({ id: userMemberships.id })
      .from(userMemberships)
      .innerJoin(memberships, eq(memberships.id, userMemberships.membershipId))
      .where(eq(memberships.tenantId, m.tenantId))
      .limit(1);
    if (anyBooking || anyMember) {
      throw new Conflict(
        'Your organisation has bookings or members on record. Email contact@gibbous.io and we will close it with you.',
        'last_owner_protected',
      );
    }
    toClose.push(m.tenantId);
  }
  for (const tenantId of toClose) {
    await tx.update(tenants).set({ status: 'suspended' }).where(eq(tenants.id, tenantId));
    await writeAudit(
      tx,
      { tenantId, actorUserId: userId },
      'tenant.closed',
      'tenant',
      tenantId,
      { status: 'active' },
      { status: 'suspended', reason: 'sole_owner_account_deleted' },
    );
  }
  for (const m of rows) {
    await tx
      .delete(tenantMembers)
      .where(and(eq(tenantMembers.tenantId, m.tenantId), eq(tenantMembers.userId, userId)));
    await writeAudit(
      tx,
      { tenantId: m.tenantId, actorUserId: userId },
      'tenant.member_removed',
      'tenant_member',
      userId,
      { role: m.role },
      { removedAt: new Date(), reason: 'account_deleted' },
    );
  }
}

/**
 * `releasePartnerAccess` is set by `DELETE /v1/me` (the partners app): instead
 * of refusing a partner with 409 `partner_account`, their memberships are
 * dropped in the same transaction, unless they are an org's last owner.
 */
export async function deleteMyAccount(
  firebaseUid: string,
  opts: { releasePartnerAccess?: boolean } = {},
): Promise<void> {
  // Live rows only: a tombstone keeps its firebase_uid, and finding one here
  // means the account is already deleted (a retry after a Firebase failure, or a
  // token that outlived the DB write). Skip straight to the Firebase teardown —
  // that is what makes the endpoint idempotent.
  const row = await db.query.users.findFirst({
    where: and(eq(users.firebaseUid, firebaseUid), isNull(users.deletedAt)),
  });

  if (row) {
    // Partner lockout guard. `tenant_members` has no status column — the row's
    // existence IS the access — so any membership blocks self-service deletion.
    // Deleting anyway would leave the org with an owner who cannot sign in and
    // no recovery path short of a manual DB fix.
    const membership = await db.query.tenantMembers.findFirst({
      where: eq(tenantMembers.userId, row.id),
      columns: { tenantId: true },
    });
    if (membership && !opts.releasePartnerAccess) {
      throw new Conflict(
        'This account manages a partner organisation. Transfer or close your organisation first, or email contact@gibbous.io and we will help.',
        'partner_account',
      );
    }

    await db.transaction(async (tx) => {
      if (membership) await releasePartnerAccess(tx, row.id);

      // Behavioural telemetry is pure personal data with no retention duty.
      await tx.delete(consumerActivity).where(eq(consumerActivity.userId, row.id));
      // So is the wishlist: the users row is kept as a tombstone, so the FK
      // cascade never fires for a self-service deletion.
      await tx.delete(wishlistItems).where(eq(wishlistItems.userId, row.id));
      // And applications to attend: the answers are the applicant's own, and
      // the organiser keeps whatever they went on to book.
      await tx.delete(eventApplications).where(eq(eventApplications.userId, row.id));
      // Feedback keeps its scores (they count towards the averages) but loses
      // the contact snapshots and the free text, which can carry personal
      // details; pending "Not now" records go entirely.
      await tx
        .update(userFeedback)
        .set({ phoneE164: null, email: null, comment: null })
        .where(eq(userFeedback.userId, row.id));
      await tx
        .update(siteFeedback)
        .set({ phoneE164: null, email: null, challenges: null, comments: null })
        .where(eq(siteFeedback.userId, row.id));
      await tx.delete(feedbackDismissals).where(eq(feedbackDismissals.userId, row.id));
      // Ticket links it sent and nobody took are withdrawn, and tickets it
      // took go back to whoever shared them.
      await releaseTicketSharesOf(row.id, tx);

      // Support tickets stay (the org's record of the issue) but lose the
      // free text, which routinely carries phone numbers/addresses the user
      // typed. Public forum threads keep their body — see the doc comment.
      await tx
        .update(supportIssues)
        .set({ message: REDACTED, flowAnswers: null })
        .where(eq(supportIssues.userId, row.id));

      // Never dispatch to a deleted account, and drop the raw phone/email the
      // outbound ledger stored as `recipient`.
      await tx
        .update(notifications)
        .set({ status: 'skipped' })
        .where(and(eq(notifications.userId, row.id), eq(notifications.status, 'pending')));
      await tx
        .update(notifications)
        .set({ recipient: REDACTED, payload: {} })
        .where(eq(notifications.userId, row.id));
      // An organiser's "someone applied" email carries the applicant's name and
      // answers: emptied too, and not sent if it is still waiting.
      const aboutTheirApplications = and(
        eq(notifications.templateKey, 'application.received'),
        sql`${notifications.payload}->>'applicantUserId' = ${row.id}`,
      );
      await tx
        .update(notifications)
        .set({ status: 'skipped' })
        .where(and(aboutTheirApplications, eq(notifications.status, 'pending')));
      await tx.update(notifications).set({ payload: {} }).where(aboutTheirApplications);

      // firebase_uid is deliberately KEPT: it is what lets the login path
      // recognise this tombstone and refuse it (401 `account_deleted`) instead
      // of minting a fresh row from the token claims. Uniqueness on that column
      // is partial (live rows only), so it cannot collide with a re-signup.
      await tx
        .update(users)
        .set({
          phoneE164: null,
          email: null,
          emailVerified: false,
          displayName: null,
          interests: [],
          deletedAt: new Date(),
        })
        .where(eq(users.id, row.id));
    });
  }

  try {
    await deleteFirebaseUser(firebaseUid);
  } catch (err) {
    logger.error({ err, firebaseUid }, 'account_deletion_firebase_failed');
    throw new Upstream(
      'Your data was removed but the sign-in account could not be deleted. Please try again.',
      'firebase_delete_failed',
    );
  }
}
