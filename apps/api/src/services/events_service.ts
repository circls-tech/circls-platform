/**
 * Events service — Phase 15 (venue-scoped, subproject C).
 *
 * An event is a venue-level offering during a single window (no arena binding —
 * the `event_arenas` join was dropped in C). Booking an event creates
 * `bookings` rows with `item_type='event'`; capacity is enforced at service
 * level (events are seat-based, not slot-based) and is independent of arena slot
 * inventory.
 *
 * Authz: routes resolve and assert the actor's tenant membership before reaching
 * this layer.
 */
import { randomUUID } from 'node:crypto';
import { and, eq, inArray, isNull, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import {
  events,
  type Event,
  type EventEntryMode,
  type EventVisibility,
  type NewEvent,
} from '../db/schema/events.js';
import { eventTicketTiers } from '../db/schema/event_ticket_tiers.js';
import {
  isSubmittable,
  latestRejection,
  type ListingRejection,
  submitForReview,
  type SubmittableStatus,
} from './listing_review.js';
import type { PostBookingRedirect } from '../db/schema/post_booking_redirect.js';
import type { QrTicketConfig } from '../db/schema/qr_ticket_config.js';
import {
  type BookingPass,
  listPassesForBookings,
  revokeQrTicketsForEvent,
  rewindowEventPasses,
} from './qr_ticket_service.js';
import { reholdForEvent } from './settlement_hold_service.js';
import { writeAudit, type AuditCtx } from '../lib/audit.js';
import { BadRequest, Conflict, NotFound } from '../lib/errors.js';
import {
  getGeocoder,
  hasGeocodableAddress,
  type GeocodeQuery,
  type GeoPoint,
} from '../lib/geocoding/index.js';
import { canonicalizeCity } from '../lib/geocoding/gazetteer.js';
import { onEventCancelled, onListingSubmitted } from './notification_hooks.js';
import { coordsProvenance, sentCoordsProvenance, withoutGoogleCoords } from '../lib/geocoding/provenance.js';
import {
  applyLiveTiers,
  listTiers,
  listTiersWithRemaining,
  regroupTiers,
  replaceTiers,
  ungroupMissingTierKeys,
  type TierInput,
} from './event_tiers_service.js';
import type { TierGroup } from '../db/schema/memberships.js';
import { assertKnownGroupKeys } from '../lib/membership_tier_groups.js';
import { tierTimesProblem, type Window } from '../lib/event_tier_times.js';
import type { AddOnInput } from '../lib/add_ons.js';
import { addOnsForBookings, listAddOnsWithRemaining, pruneAddOnTiers, writeAddOns } from './add_ons_service.js';
import {
  listQuestions,
  replaceQuestions,
  type RegistrationQuestionInput,
} from './event_registration_questions_service.js';
import { applicationQuestionsFrom } from './event_applications_service.js';
import { paidOutPayment } from './settlement_credit.js';
import { customerSearch, type CustomerSearch } from './customer_search.js';

export interface EventBookingTicketLine {
  tierId: string;
  tierName: string;
  quantity: number;
  /** The tier's sub-event, by key; null = ungrouped. Its name is in the
   *  event's `tierGroups`. */
  groupKey: string | null;
  /** The tier's own times (ISO), when it has them; null = the whole event. */
  startsAt: string | null;
  endsAt: string | null;
}

export interface EventBookingAnswerLine {
  questionId: string;
  /** Question label as it read at booking time. */
  label: string;
  answer: string;
}

export interface EventBookingRow {
  id: string;
  customerName: string | null;
  customerContact: string | null;
  customerEmail: string | null;
  customerPhone: string | null;
  status: string;
  totalPaise: number;
  createdAt: string;
  /** How it was paid. 'external' marks a registration the partner took off
   *  platform — circls processed no money for it, so its total is zero and
   *  it must not be read as a free ticket. */
  paymentMethod: string;
  /** Ticket lines (tier name + quantity), in tier sort order. */
  tickets: EventBookingTicketLine[];
  /** Registration-question answers, in question sort order. */
  answers: EventBookingAnswerLine[];
  /** Add-ons bought with the tickets (what to hand over at the door). */
  addOns: { name: string; quantity: number }[];
  /** Door check-in progress across the booking's QR passes. */
  checkIn: EventBookingCheckIn;
  /** Those passes, with when each is valid (never their codes). */
  passes: BookingPass[];
  /** ISO 4217; `totalPaise` is in its minor units. */
  currency: string;
  /** What they paid has been sent on to the partner, so the partner can no
   *  longer refund it — only Circls can. False once it's fully refunded. */
  paidOut: boolean;
}

/**
 * How far a registration is through the door. Counts the passes that stand or
 * were spent — a revoked pass (cancelled or reissued) is nobody's entry.
 * `issued` is 0 when the tier sells without QR passes, in which case there is
 * nothing to check in.
 */
export interface EventBookingCheckIn {
  /** Passes issued for the booking: one per seat. */
  issued: number;
  /** Passes scanned at least once. */
  admitted: number;
  /** ISO-8601 of the latest scan, or null when none was scanned. */
  lastScannedAt: string | null;
}

/**
 * Registrations for an event (partner-facing). Event bookings live in the
 * `bookings` table with item_type='event' and item_data->>'eventId' = the id —
 * they don't appear in the slot/time-window bookings grid, so this is their
 * dedicated read.
 *
 * Email/phone come from the linked user account when the booking has one;
 * otherwise the free-text `customer_contact` is classified into whichever
 * column it resembles so exports still carry the contact.
 *
 * Only the newest 500 come back; `search` narrows them before that cap, so an
 * older registration can still be found.
 */
export async function listEventBookings(
  tenantId: string,
  eventId: string,
  search?: CustomerSearch,
): Promise<EventBookingRow[]> {
  const raw = await db.execute<Record<string, unknown>>(sql`
    select b.id, b.customer_name, b.customer_contact, b.status, b.total_paise, b.currency, b.created_at,
           b.payment_method,
           u.display_name as user_display_name, u.email as user_email, u.phone_e164 as user_phone,
           coalesce(t.tickets, '[]'::json)::text as tickets,
           coalesce(ans.answers, '[]'::json)::text as answers,
           coalesce(qr.issued, 0) as qr_issued,
           coalesce(qr.admitted, 0) as qr_admitted,
           qr.last_scanned_at as qr_last_scanned_at,
           exists (
             select 1 from payments p
              where p.booking_id = b.id
                and p.kind = 'charge'
                and p.status in ('captured', 'partially_refunded')
                and ${paidOutPayment('p')}
           ) as paid_out
    from bookings b
    left join users u on u.id = b.customer_user_id
    left join (
      select ebt.booking_id,
             json_agg(json_build_object('tierId', tt.id, 'tierName', tt.name, 'quantity', ebt.quantity,
                                        'groupKey', tt.group_key, 'startsAt', tt.starts_at,
                                        'endsAt', tt.ends_at)
                      order by tt.sort_order, tt.name) as tickets
      from event_booking_tickets ebt
      join event_ticket_tiers tt on tt.id = ebt.tier_id
      group by ebt.booking_id
    ) t on t.booking_id = b.id
    left join (
      select era.booking_id,
             json_agg(json_build_object('questionId', era.question_id, 'label', era.question_label,
                                        'answer', era.answer)
                      order by q.sort_order, era.created_at) as answers
      from event_registration_answers era
      left join event_registration_questions q on q.id = era.question_id
      group by era.booking_id
    ) ans on ans.booking_id = b.id
    left join lateral (
      select count(*)::int as issued,
             count(*) filter (where qt.scan_count > 0)::int as admitted,
             max(qt.last_scanned_at) as last_scanned_at
      from qr_tickets qt
      where qt.booking_id = b.id
        and qt.status <> 'revoked'
    ) qr on true
    where b.tenant_id = ${tenantId}
      and b.item_type = 'event'
      and b.item_data->>'eventId' = ${eventId}
      ${customerSearch(search, {
        names: [sql`b.customer_name`, sql`u.display_name`],
        contacts: [sql`b.customer_contact`, sql`u.email`, sql`u.phone_e164`],
      })}
    order by b.created_at desc
    limit 500
  `);
  const rows = raw as unknown as Record<string, unknown>[];
  const ids = rows.map((r) => r['id'] as string);
  const [extras, passes] = await Promise.all([
    addOnsForBookings(db, ids),
    listPassesForBookings(tenantId, ids),
  ]);
  return rows.map((r) => {
    const contact = (r['customer_contact'] as string | null) ?? null;
    const contactIsEmail = contact !== null && contact.includes('@');
    return {
      id: r['id'] as string,
      customerName:
        (r['customer_name'] as string | null) ?? (r['user_display_name'] as string | null) ?? null,
      customerContact: contact,
      customerEmail: (r['user_email'] as string | null) ?? (contactIsEmail ? contact : null),
      customerPhone: (r['user_phone'] as string | null) ?? (!contactIsEmail ? contact : null),
      status: r['status'] as string,
      totalPaise: Number(r['total_paise']),
      createdAt: new Date(r['created_at'] as string).toISOString(),
      paymentMethod: r['payment_method'] as string,
      tickets: JSON.parse(r['tickets'] as string) as EventBookingTicketLine[],
      answers: JSON.parse(r['answers'] as string) as EventBookingAnswerLine[],
      addOns: (extras.get(r['id'] as string) ?? []).map((a) => ({ name: a.name, quantity: a.quantity })),
      checkIn: {
        issued: Number(r['qr_issued']),
        admitted: Number(r['qr_admitted']),
        lastScannedAt: r['qr_last_scanned_at']
          ? new Date(r['qr_last_scanned_at'] as string).toISOString()
          : null,
      },
      passes: passes.get(r['id'] as string) ?? [],
      currency: r['currency'] as string,
      paidOut: r['paid_out'] === true,
    };
  });
}

export async function listEventsForVenue(venueId: string): Promise<Event[]> {
  return db.select().from(events).where(eq(events.venueId, venueId));
}

/**
 * All events for a tenant (venue-scoped + org-scoped), newest first.
 *
 * `archived` selects the shelf: false (the default) is the working list,
 * true is the archive, and undefined returns both.
 */
export async function listEventsForTenant(
  tenantId: string,
  opts: { archived?: boolean } = {},
): Promise<Event[]> {
  const archiveFilter =
    opts.archived === undefined
      ? undefined
      : opts.archived
        ? sql`${events.archivedAt} is not null`
        : sql`${events.archivedAt} is null`;
  return db
    .select()
    .from(events)
    .where(archiveFilter ? and(eq(events.tenantId, tenantId), archiveFilter) : eq(events.tenantId, tenantId))
    .orderBy(sql`${events.createdAt} desc`);
}

export async function getEvent(
  eventId: string,
  tenantId: string,
): Promise<
  | (Event & {
      tiers: Awaited<ReturnType<typeof listTiersWithRemaining>>;
      questions: Awaited<ReturnType<typeof listQuestions>>;
      addOns: Awaited<ReturnType<typeof listAddOnsWithRemaining>>;
      missing: EventMissing[];
      /** Why Circls rejected it; set only on a rejected event. */
      rejection: ListingRejection | null;
    })
  | null
> {
  const [row] = await db
    .select()
    .from(events)
    .where(and(eq(events.id, eventId), eq(events.tenantId, tenantId)))
    .limit(1);
  if (!row) return null;
  const tiers = await listTiersWithRemaining(db, eventId);
  const questions = await listQuestions(db, eventId);
  // What a draft (or a rejected event being fixed) still lacks before review,
  // as submission will judge it, so the portal shows the same list it would be
  // refused with. [] otherwise.
  const missing = isSubmittable(row.status) ? eventMissingFrom(row, tiers.length) : [];
  const rejection = row.status === 'rejected' ? await latestRejection('event', row.id) : null;
  const addOns = await listAddOnsWithRemaining(db, { eventId });
  return { ...row, tiers, questions, addOns, missing, rejection };
}

/** Unscoped lookup — callers must then assert tenant membership on event.tenantId. */
export async function getEventById(eventId: string): Promise<Event | null> {
  const [row] = await db.select().from(events).where(eq(events.id, eventId)).limit(1);
  return row ?? null;
}

export interface CreateEventInput {
  tenantId: string;
  /** Omit for an org-scoped (venue-less) event. */
  venueId?: string | undefined;
  /** Standalone location — required when venueId is omitted. */
  addressJson?: Record<string, unknown> | undefined;
  lat?: number | undefined;
  lng?: number | undefined;
  /** The Google place lat/lng came from, when they did (see lib/geocoding/provenance). */
  coordsPlaceId?: string | null | undefined;
  /** When Google returned lat/lng, if known — a later save keeps its 30 days. */
  coordsFetchedAt?: Date | undefined;
  tzName?: string | undefined;
  name: string;
  description?: string | undefined;
  /** Both may be absent on a draft; submission for review requires them. */
  startsAt?: Date | null | undefined;
  endsAt?: Date | null | undefined;
  /** Legacy: set by replaceTiers to the minimum tier price. Default 0. */
  pricePaise?: number | undefined;
  capacity?: number | undefined;
  /** Per-customer ticket cap for the whole event (all tiers); null/omitted = no limit. */
  maxPerUser?: number | null | undefined;
  tiers: TierInput[];
  /** Ordered sub-events the tiers are grouped under; [] / omitted = one list. */
  tierGroups?: TierGroup[] | undefined;
  /** Extras sold with the tickets (shoe rental…); [] / omitted = none. */
  addOns?: AddOnInput[] | undefined;
  /** Custom registration questions consumers answer at booking; [] / omitted = none. */
  questions?: RegistrationQuestionInput[] | undefined;
  /** QR entry-ticket rules (null/omitted = disabled). */
  qrTicketConfig?: QrTicketConfig | null | undefined;
  /** Where to send the customer after their booking confirms (null/omitted = nowhere). */
  postBookingRedirect?: PostBookingRedirect | null | undefined;
  /** Consumer discovery: public (default) / unlisted / access_code. */
  visibility?: EventVisibility | undefined;
  /** Required when visibility='access_code' with a code; stored trimmed. */
  accessCode?: string | null | undefined;
  /** How people get into an access_code event: 'code' (default) or 'application'. */
  entryMode?: EventEntryMode | undefined;
  /** Asked when applying; only kept for `entryMode` 'application'. */
  applicationQuestions?: RegistrationQuestionInput[] | undefined;
}

/** Trim the code; blank collapses to null so the required-check catches it. */
function normalizeAccessCode(code: string | null | undefined): string | null {
  const trimmed = code?.trim();
  return trimmed ? trimmed : null;
}

/**
 * Map an event's freeform address_json to a geocode query. Events store the
 * postal code under `pincode` (the form's label), not `postalCode`.
 */
export function toGeocodeQuery(addressJson: Record<string, unknown>): GeocodeQuery {
  const str = (k: string) =>
    typeof addressJson[k] === 'string' ? (addressJson[k] as string) : null;
  return {
    line1: str('line1'),
    city: str('city'),
    state: str('state'),
    postalCode: str('pincode'),
    country: str('country'),
  };
}

/** The parts of an address that don't say where it is: what the place is
 *  called, and the country the portal's form starts on. */
const NOT_AN_ADDRESS = ['placeName', 'country'];

/** Whether an event's own address says where to go, beyond a name and a country. */
function hasStreetOrCity(addressJson: Record<string, unknown> | null | undefined): boolean {
  return Object.entries(addressJson ?? {}).some(
    ([k, v]) => !NOT_AN_ADDRESS.includes(k) && v != null && v !== '',
  );
}

/**
 * Derive lat/lng for standalone inputs whose caller left coordinates unset —
 * the events counterpart of the venue flow's applyAddressDerivation (organisers
 * never hand-enter coordinates). Best-effort: a failed geocode leaves the
 * coordinates unset and never fails the create. `cache` dedupes identical
 * addresses so a recurring series geocodes each distinct address once, not once
 * per occurrence. Mutates the inputs in place; call before opening a
 * transaction (this may go to the network).
 */
async function deriveStandaloneCoords(
  inputs: CreateEventInput[],
  cache = new Map<string, GeoPoint | null>(),
): Promise<void> {
  for (const input of inputs) {
    if (input.venueId || input.lat !== undefined || input.lng !== undefined) continue;
    // A country alone would pin the event to the middle of it.
    if (!input.addressJson || !hasStreetOrCity(input.addressJson)) continue;
    const query = toGeocodeQuery(input.addressJson);
    if (!hasGeocodableAddress(query)) continue;
    const key = JSON.stringify(query);
    let point = cache.get(key);
    if (point === undefined) {
      point = await getGeocoder().geocode(query);
      cache.set(key, point);
    }
    if (point) {
      input.lat = point.lat;
      input.lng = point.lng;
      input.coordsPlaceId = point.placeId ?? null;
      input.coordsFetchedAt = undefined; // fetched just now
    }
  }
}

/**
 * Fold a standalone address's city to its canonical gazetteer spelling
 * ("bangalore" → "Bengaluru") so one city never splits into several in the
 * consumer city filter. Unknown cities pass through as typed. Returns the same
 * object when nothing changes.
 */
function canonicalizeAddressJsonCity(
  addressJson: Record<string, unknown>,
): Record<string, unknown> {
  const city = typeof addressJson.city === 'string' ? addressJson.city : null;
  const country = typeof addressJson.country === 'string' ? addressJson.country : null;
  const canonical = canonicalizeCity(city, country);
  return canonical && canonical !== city ? { ...addressJson, city: canonical } : addressJson;
}

/** `canonicalizeAddressJsonCity` over every standalone input, in place. */
function canonicalizeStandaloneCities(inputs: CreateEventInput[]): void {
  for (const input of inputs) {
    if (!input.venueId && input.addressJson) {
      input.addressJson = canonicalizeAddressJsonCity(input.addressJson);
    }
  }
}

/**
 * What a draft must have before it can be created: only a sane window when
 * both dates are given, and a timezone with any standalone address. Dates,
 * location and tiers may all be missing on a draft — {@link eventMissing}
 * lists them, and submission for review refuses until the list is empty.
 */
function validateCreateEventInput(input: CreateEventInput): void {
  if (input.startsAt && input.endsAt && input.startsAt >= input.endsAt) {
    throw new BadRequest('startsAt must be before endsAt', 'invalid_event_window');
  }
  assertKnownGroupKeys(input.tierGroups ?? [], input.tiers.map((t) => t.groupKey), 'event');
  assertTierTimesFit({ startsAt: input.startsAt ?? null, endsAt: input.endsAt ?? null }, input.tiers);
  if (!input.venueId && input.addressJson && !input.tzName) {
    throw new BadRequest('Org-scoped events require a timezone', 'event_tz_required');
  }
  if (
    input.visibility === 'access_code' &&
    input.entryMode !== 'application' &&
    !normalizeAccessCode(input.accessCode)
  ) {
    throw new BadRequest(
      'Invite-only events need an access code',
      'event_access_code_required',
    );
  }
}

/**
 * Throws when a tier's own times don't sit inside the event's window (or are
 * half-set or backwards). Checked on every write that changes either side, so
 * a submitted event's tiers always fit.
 */
function assertTierTimesFit(
  event: Window,
  tiers: readonly { name: string; startsAt?: Date | null | undefined; endsAt?: Date | null | undefined }[],
): void {
  const problem = tierTimesProblem(
    event,
    tiers.map((t) => ({ name: t.name, startsAt: t.startsAt ?? null, endsAt: t.endsAt ?? null })),
  );
  if (problem) throw new BadRequest(problem.message, problem.code, problem.details);
}

/** What an event still lacks before it can go to review, by field. */
export type EventMissing = 'dates' | 'location' | 'tiers';

/**
 * The parts of a draft that are not there yet: its dates (both, in order),
 * a location (a venue, or a standalone address with a timezone) and at
 * least one ticket tier. Empty for a complete event.
 */
export async function eventMissing(exec: Pick<typeof db, 'select'>, event: Event): Promise<EventMissing[]> {
  return (await eventMissingMany(exec, [event])).get(event.id) ?? [];
}

/** The pure part of {@link eventMissing}: what the row itself lacks, given its tier count. */
export function eventMissingFrom(event: Event, tierCount: number): EventMissing[] {
  const missing: EventMissing[] = [];
  if (!event.startsAt || !event.endsAt || event.startsAt >= event.endsAt) missing.push('dates');
  // Its own address or a pin on the map; a name or a country alone isn't enough.
  const hasPin = event.lat != null && event.lng != null;
  const hasLocation = event.addressJson != null && (hasStreetOrCity(event.addressJson) || hasPin);
  if (!event.venueId && !(hasLocation && event.tzName)) missing.push('location');
  if (tierCount === 0) missing.push('tiers');
  return missing;
}

/** {@link eventMissing} for many events at once: one grouped tier count. */
export async function eventMissingMany(
  exec: Pick<typeof db, 'select'>,
  list: Event[],
): Promise<Map<string, EventMissing[]>> {
  const out = new Map<string, EventMissing[]>();
  if (list.length === 0) return out;
  const counts = await exec
    .select({ eventId: eventTicketTiers.eventId, n: sql<number>`count(*)::int` })
    .from(eventTicketTiers)
    .where(inArray(eventTicketTiers.eventId, list.map((e) => e.id)))
    .groupBy(eventTicketTiers.eventId);
  const byId = new Map(counts.map((c) => [c.eventId, Number(c.n)]));
  for (const ev of list) out.set(ev.id, eventMissingFrom(ev, byId.get(ev.id) ?? 0));
  return out;
}

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

async function insertEventTx(
  tx: Tx,
  ctx: AuditCtx,
  input: CreateEventInput,
  seriesId: string | null,
): Promise<Event> {
  const isStandalone = !input.venueId;
  const byApplication = input.visibility === 'access_code' && input.entryMode === 'application';
  const [row] = await tx
    .insert(events)
    .values({
      tenantId: input.tenantId,
      venueId: input.venueId ?? null,
      addressJson: isStandalone ? (input.addressJson ?? null) : null,
      lat: isStandalone ? (input.lat ?? null) : null,
      lng: isStandalone ? (input.lng ?? null) : null,
      ...(isStandalone
        ? sentCoordsProvenance({
            lat: input.lat ?? null,
            lng: input.lng ?? null,
            coordsPlaceId: input.coordsPlaceId,
            coordsFetchedAt: input.coordsFetchedAt,
          })
        : coordsProvenance(null)),
      tzName: isStandalone ? (input.tzName ?? null) : null,
      name: input.name,
      description: input.description ?? null,
      startsAt: input.startsAt ?? null,
      endsAt: input.endsAt ?? null,
      pricePaise: input.pricePaise ?? 0,
      capacity: input.capacity ?? null,
      maxPerUser: input.maxPerUser ?? null,
      qrTicketConfig: input.qrTicketConfig ?? null,
      postBookingRedirect: input.postBookingRedirect ?? null,
      tierGroups: input.tierGroups ?? [],
      seriesId,
      visibility: input.visibility ?? 'public',
      // The code only exists while the event is access_code and uses one.
      accessCode:
        input.visibility === 'access_code' && !byApplication
          ? normalizeAccessCode(input.accessCode)
          : null,
      entryMode: byApplication ? 'application' : 'code',
      applicationQuestions: byApplication
        ? applicationQuestionsFrom(input.applicationQuestions ?? [])
        : [],
      status: 'draft',
    })
    .returning();
  if (!row) throw new Error('event insert returned no row');

  // A draft may have no tiers yet; replaceTiers insists on one, so it is
  // only called once there is something to write.
  const createdTiers = input.tiers.length > 0 ? await replaceTiers(tx, row.id, input.tenantId, input.tiers) : [];
  if (input.addOns && input.addOns.length > 0) {
    await writeAddOns(tx, { eventId: row.id }, input.tenantId, input.addOns, createdTiers.map((t) => t.id));
  }
  await replaceQuestions(tx, row.id, input.tenantId, input.questions ?? []);

  await writeAudit(tx, ctx, 'event.created', 'event', row.id, null, {
    venueId: row.venueId,
    isStandalone,
    name: row.name,
    // `row` was read before its tiers were written, so its own price is still
    // the column default; the tiers hold the real one.
    pricePaise: createdTiers.length > 0 ? Math.min(...createdTiers.map((t) => t.pricePaise)) : row.pricePaise,
    tiers: auditTierPrices(createdTiers),
    visibility: row.visibility,
    ...(seriesId ? { seriesId } : {}),
  });

  return row;
}

/**
 * Create a draft Event. Venue-scoped when `venueId` is given (location read from
 * the venue); org-scoped when omitted, in which case `addressJson` + `tzName`
 * are required and stored on the event. Validates startsAt < endsAt.
 */
export async function createEvent(ctx: AuditCtx, input: CreateEventInput): Promise<Event> {
  validateCreateEventInput(input);
  canonicalizeStandaloneCities([input]);
  await deriveStandaloneCoords([input]);
  return db.transaction(async (tx) => insertEventTx(tx, ctx, input, null));
}

/** Hard cap on occurrences created per series (a year of twice-weekly dates). */
export const MAX_SERIES_OCCURRENCES = 104;

/**
 * Create a recurring event: one draft Event per occurrence, all sharing a fresh
 * series_id, atomically. Each occurrence is a complete CreateEventInput (the
 * route resolves base fields + per-date overrides), so dates may differ in
 * venue/address, window, and tiers. Returns the created rows sorted by start.
 */
export async function createEventSeries(
  ctx: AuditCtx,
  occurrences: CreateEventInput[],
): Promise<Event[]> {
  if (occurrences.length < 2) {
    throw new BadRequest('A series needs at least 2 occurrences', 'series_too_small');
  }
  if (occurrences.length > MAX_SERIES_OCCURRENCES) {
    throw new BadRequest(
      `A series can have at most ${MAX_SERIES_OCCURRENCES} occurrences`,
      'series_too_large',
    );
  }
  for (const occ of occurrences) validateCreateEventInput(occ);
  canonicalizeStandaloneCities(occurrences);
  await deriveStandaloneCoords(occurrences);

  const seriesId = randomUUID();
  const sorted = [...occurrences].sort(
    (a, b) => (a.startsAt?.getTime() ?? 0) - (b.startsAt?.getTime() ?? 0),
  );
  return db.transaction(async (tx) => {
    const rows: Event[] = [];
    for (const occ of sorted) {
      rows.push(await insertEventTx(tx, ctx, occ, seriesId));
    }
    return rows;
  });
}

/** All occurrences of a series owned by the tenant, soonest first. */
export async function listSeriesEvents(tenantId: string, seriesId: string): Promise<Event[]> {
  return db
    .select()
    .from(events)
    .where(and(eq(events.tenantId, tenantId), eq(events.seriesId, seriesId)))
    .orderBy(sql`${events.startsAt} asc`);
}

/**
 * Submit every draft or rejected occurrence of a series for review (→
 * pending_review) in one transaction. Circls reviews a series as one unit and
 * a rejection covers every date, so sending it again re-submits them all.
 * 404 if the tenant owns no such series; 409 if no occurrence is a draft or
 * rejected.
 */
export async function publishEventSeries(ctx: AuditCtx, seriesId: string): Promise<Event[]> {
  const submitted = await db.transaction(async (tx) => {
    const existing = await tx
      .select()
      .from(events)
      .where(and(eq(events.tenantId, ctx.tenantId), eq(events.seriesId, seriesId)));
    if (existing.length === 0) throw new NotFound('Series not found', 'series_not_found');
    const drafts = existing.filter(isSubmittableEvent);
    if (drafts.length === 0) {
      throw new Conflict('No draft or rejected occurrences left to submit', 'event_not_draft');
    }
    return submitSeriesDates(tx, ctx, seriesId, drafts);
  });
  // A series is reviewed as one unit: one alert for the batch.
  if (submitted[0]?.status === 'pending_review') await onListingSubmitted('event', submitted[0].id);
  return submitted;
}

type SubmittableEvent = Event & { status: SubmittableStatus };

function isSubmittableEvent(e: Event): e is SubmittableEvent {
  return isSubmittable(e.status);
}

/** Send these dates of a series to review together; every one must be complete. */
async function submitSeriesDates(
  tx: Tx,
  ctx: AuditCtx,
  seriesId: string,
  dates: SubmittableEvent[],
): Promise<Event[]> {
  const missingById = await eventMissingMany(tx, dates);
  for (const ev of dates) {
    const missing = missingById.get(ev.id) ?? [];
    if (missing.length > 0) {
      throw new Conflict('A date of this series is not complete yet', 'event_incomplete', {
        eventId: ev.id,
        missing,
      });
    }
  }
  const updated: Event[] = [];
  for (const ev of dates) {
    updated.push(await submitForReview(tx, ctx, 'event', ev.id, ev.status, [], { seriesId }));
  }
  return updated;
}

/**
 * Cancel every non-terminal occurrence of a series (draft/pending_review/
 * published → cancelled) in one transaction, revoking QR tickets per event.
 */
export async function cancelEventSeries(ctx: AuditCtx, seriesId: string): Promise<Event[]> {
  const cancelled = await db.transaction(async (tx) => {
    const existing = await tx
      .select()
      .from(events)
      .where(and(eq(events.tenantId, ctx.tenantId), eq(events.seriesId, seriesId)));
    if (existing.length === 0) throw new NotFound('Series not found', 'series_not_found');
    const cancellable = existing.filter(
      (e) => e.status !== 'cancelled' && e.status !== 'rejected',
    );
    if (cancellable.length === 0) {
      throw new Conflict('No occurrences left to cancel', 'event_not_cancellable');
    }

    const updated: Event[] = [];
    for (const ev of cancellable) {
      const [row] = await tx
        .update(events)
        .set({ status: 'cancelled' })
        .where(eq(events.id, ev.id))
        .returning();
      updated.push(row!);
      await revokeQrTicketsForEvent(ev.id, tx);
      await writeAudit(
        tx,
        ctx,
        'event.cancelled',
        'event',
        ev.id,
        { status: ev.status },
        { status: 'cancelled', seriesId },
      );
    }
    return updated;
  });
  // Tell everyone holding tickets for any of the dates, once committed.
  await onEventCancelled(cancelled.map((e) => e.id));
  return cancelled;
}

export interface UpdateEventPatch {
  name?: string;
  description?: string | null;
  startsAt?: Date;
  endsAt?: Date;
  // Price + capacity are no longer set directly: an event's price is derived
  // from its ticket tiers (events.price_paise is kept in sync as the min tier
  // price by replaceTiers), and capacity is per-tier. Edit via `tiers` below.
  /**
   * Re-scope the event. A venue id makes it venue-scoped (location is read from
   * the venue, so the denormalized standalone fields are cleared). `null` makes
   * it standalone, using `addressJson`/`tzName` below (falling back to whatever
   * the event already carries). Omit to leave the scope unchanged. The caller
   * (route) is responsible for verifying the venue belongs to the tenant.
   */
  venueId?: string | null;
  /** Standalone address — applied when the event is (or becomes) standalone. */
  addressJson?: Record<string, unknown>;
  tzName?: string;
  lat?: number | null;
  lng?: number | null;
  /** The Google place lat/lng came from; read only alongside them. */
  coordsPlaceId?: string | null;
  /** null clears (QR tickets off); omitted = unchanged. */
  qrTicketConfig?: QrTicketConfig | null;
  /** null clears (no post-booking link); omitted = unchanged. */
  postBookingRedirect?: PostBookingRedirect | null;
  /** Per-customer ticket cap for the whole event; null clears, omitted = unchanged. */
  maxPerUser?: number | null;
  /** Consumer discovery; editable on drafts AND live events (it only gates
   *  discovery/entry, not the approved content). */
  visibility?: EventVisibility;
  /** Access code for invite-only events; null clears, omitted = unchanged. */
  accessCode?: string | null;
  /** How people get into an invite-only event; omitted = unchanged. */
  entryMode?: EventEntryMode;
  /** Replaces the questions asked when applying; omitted = unchanged. */
  applicationQuestions?: RegistrationQuestionInput[];
  /** When provided, replaces all ticket tiers (draft-only). */
  tiers?: TierInput[];
  /**
   * When provided, replaces the event's sub-events (draft, or an approved
   * change request). Tiers whose sub-event is gone become ungrouped. A live
   * event regroups through {@link regroupEventTiers} instead.
   */
  tierGroups?: TierGroup[];
  /**
   * When provided, sets the event's add-ons (draft, or an approved change
   * request): sent with an id = updated in place, without = added, left out =
   * removed. Their `tierIndexes` point into the tiers as saved by this patch.
   */
  addOns?: AddOnInput[];
  /** When provided, replaces all registration questions (draft-only; [] clears). */
  questions?: RegistrationQuestionInput[];
  /**
   * Published-only: raise individual tiers' capacity by id. A capped tier can
   * go higher or become unlimited (null); never lower, and an unlimited tier
   * can't become capped — so tickets already sold are never invalidated.
   * Draft events edit capacity through `tiers` instead.
   */
  tierCapacities?: { tierId: string; capacity: number | null }[];
}

/** The patch fields a PUBLISHED event may change freely; name/window/location/
 *  tiers go through the admin-approved change-request flow instead. */
const LIVE_EDITABLE_KEYS = new Set([
  'maxPerUser',
  'tierCapacities',
  'description',
  'qrTicketConfig',
  'postBookingRedirect',
  'questions',
  'visibility',
  'accessCode',
  'entryMode',
  'applicationQuestions',
]);

/**
 * Resolve + validate the visibility/access-code portion of a patch against the
 * event's current values. Returns the columns to set ({} = nothing to change).
 * Throws when the resulting state would be access_code with no code. The code
 * only exists while the event is access_code: any other visibility clears it,
 * so switching back later needs a fresh code rather than quietly reviving one
 * that may have been shared and retired. The entry mode and the application
 * questions follow the same rule: an event takes applications or has a code,
 * never both, and one that takes none keeps no questions.
 */
function resolveVisibilityPatch(
  existing: Event,
  patch: Pick<
    UpdateEventPatch,
    'visibility' | 'accessCode' | 'entryMode' | 'applicationQuestions'
  >,
): Partial<NewEvent> {
  const set: Partial<NewEvent> = {};
  if (patch.visibility !== undefined) set.visibility = patch.visibility;
  if (patch.accessCode !== undefined) set.accessCode = normalizeAccessCode(patch.accessCode);
  const visibility = set.visibility ?? existing.visibility;
  const entryMode =
    visibility === 'access_code' ? (patch.entryMode ?? existing.entryMode) : 'code';
  if (entryMode !== existing.entryMode) set.entryMode = entryMode;
  if (entryMode === 'application') {
    if (patch.applicationQuestions !== undefined) {
      set.applicationQuestions = applicationQuestionsFrom(
        patch.applicationQuestions,
        existing.applicationQuestions,
      );
    }
  } else if (existing.applicationQuestions.length > 0) {
    set.applicationQuestions = [];
  }
  if (visibility !== 'access_code' || entryMode === 'application') {
    if (existing.accessCode != null || set.accessCode != null) set.accessCode = null;
    else delete set.accessCode;
    return set;
  }
  const accessCode = 'accessCode' in set ? set.accessCode : existing.accessCode;
  if (!accessCode) {
    throw new BadRequest('Invite-only events need an access code', 'event_access_code_required');
  }
  return set;
}

/** Ticket prices as the audit log keeps them, in display order. */
function auditTierPrices(tiers: readonly { name: string; pricePaise: number }[]): { name: string; pricePaise: number }[] {
  return tiers.map(({ name, pricePaise }) => ({ name, pricePaise }));
}

/**
 * An event row or patch as the audit log may keep it: the access code is
 * left out (the log is widely readable; the code is the lock), with a flag
 * saying whether this write changed it.
 */
function withoutAccessCode(
  row: Record<string, unknown>,
  changed?: boolean,
): Record<string, unknown> {
  const { accessCode: _accessCode, ...rest } = row;
  return changed ? { ...rest, accessCodeChanged: true } : rest;
}

/**
 * Unconstrained-on-approval-free fields for a published event: the
 * per-customer ticket cap (any change — it only gates future purchases, never
 * existing tickets), increase-only tier capacity, description, QR ticket
 * config, the post-booking redirect (it only affects future bookings'
 * confirmation screens), registration questions (replace-all, like
 * drafts), and visibility / how people get in: the access code, or applying
 * and its questions (they gate discovery and entry, not the reviewed content). Any other field is rejected — name/window/location/tiers change only via an approved
 * change request, so the content the circls team reviewed stays controlled.
 */
async function applyLiveSettings(
  tx: Tx,
  ctx: AuditCtx,
  existing: Event,
  patch: UpdateEventPatch,
): Promise<Event> {
  const disallowed = Object.entries(patch)
    .filter(([k, v]) => v !== undefined && !LIVE_EDITABLE_KEYS.has(k))
    .map(([k]) => k);
  if (disallowed.length > 0) {
    throw new Conflict(
      `These fields need an approved change request on a live event: ${disallowed.join(', ')}. Freely editable: description, QR config, post-booking link, questions, per-customer limit, capacity increases, visibility, access code and applications.`,
      'event_not_draft',
      { fields: disallowed },
    );
  }

  const capacityBefore: Record<string, number | null> = {};
  if (patch.tierCapacities !== undefined) {
    const tiers = await tx
      .select()
      .from(eventTicketTiers)
      .where(and(eq(eventTicketTiers.eventId, existing.id), isNull(eventTicketTiers.deletedAt)));
    const byId = new Map(tiers.map((t) => [t.id, t]));
    for (const { tierId, capacity } of patch.tierCapacities) {
      const tier = byId.get(tierId);
      if (!tier) throw new BadRequest('Unknown ticket tier for this event', 'bad_request');
      // Increase-only (equal = idempotent no-op): unlimited can't shrink to a
      // cap, and a cap can only rise or lift to unlimited.
      const decreases = capacity !== null && (tier.capacity === null || capacity < tier.capacity);
      if (decreases) {
        throw new BadRequest(
          'Capacity can only be increased on a live event',
          'event_capacity_decrease',
          { tierId, current: tier.capacity, requested: capacity },
        );
      }
      if (capacity !== tier.capacity) {
        capacityBefore[tierId] = tier.capacity;
        await tx.update(eventTicketTiers).set({ capacity }).where(eq(eventTicketTiers.id, tierId));
      }
    }
  }

  const set: Partial<NewEvent> = resolveVisibilityPatch(existing, patch);
  if (patch.maxPerUser !== undefined) set.maxPerUser = patch.maxPerUser;
  if (patch.description !== undefined) set.description = patch.description;
  if (patch.qrTicketConfig !== undefined) set.qrTicketConfig = patch.qrTicketConfig;
  if (patch.postBookingRedirect !== undefined) set.postBookingRedirect = patch.postBookingRedirect;
  if (Object.keys(set).length > 0) {
    await tx.update(events).set(set).where(eq(events.id, existing.id));
  }

  if (patch.questions !== undefined) {
    await replaceQuestions(tx, existing.id, ctx.tenantId, patch.questions);
  }

  const [updated] = await tx.select().from(events).where(eq(events.id, existing.id)).limit(1);

  await writeAudit(
    tx,
    ctx,
    'event.live_settings_updated',
    'event',
    existing.id,
    {
      maxPerUser: existing.maxPerUser,
      capacities: capacityBefore,
      ...(patch.description !== undefined ? { description: existing.description } : {}),
      ...(patch.qrTicketConfig !== undefined ? { qrTicketConfig: existing.qrTicketConfig } : {}),
      ...(patch.postBookingRedirect !== undefined
        ? { postBookingRedirect: existing.postBookingRedirect }
        : {}),
      ...(patch.visibility !== undefined ? { visibility: existing.visibility } : {}),
      ...(set.entryMode !== undefined ? { entryMode: existing.entryMode } : {}),
      ...(set.applicationQuestions !== undefined
        ? { applicationQuestions: existing.applicationQuestions }
        : {}),
    },
    {
      ...(patch.maxPerUser !== undefined ? { maxPerUser: patch.maxPerUser } : {}),
      ...(patch.tierCapacities !== undefined ? { tierCapacities: patch.tierCapacities } : {}),
      ...(patch.description !== undefined ? { description: patch.description } : {}),
      ...(patch.qrTicketConfig !== undefined ? { qrTicketConfig: patch.qrTicketConfig } : {}),
      ...(patch.postBookingRedirect !== undefined
        ? { postBookingRedirect: patch.postBookingRedirect }
        : {}),
      ...(patch.questions !== undefined ? { questions: patch.questions } : {}),
      ...(patch.visibility !== undefined ? { visibility: patch.visibility } : {}),
      ...(set.entryMode !== undefined ? { entryMode: set.entryMode } : {}),
      ...(set.applicationQuestions !== undefined
        ? { applicationQuestions: set.applicationQuestions }
        : {}),
      // The code itself never lands in the audit log — only that it changed.
      ...('accessCode' in set && set.accessCode !== existing.accessCode
        ? { accessCodeChanged: true }
        : {}),
    },
  );

  return updated!;
}

/**
 * Pre-transaction patch normalization shared by draft edits and approved
 * change requests: canonicalize the typed city to the gazetteer spelling, and
 * re-derive the map pin from a new address when coordinates weren't hand-set
 * (outside the tx — geocoding may go to the network). A null geocode leaves
 * lat/lng out of the patch so existing coordinates survive.
 */
export async function prepareEventPatch(patch: UpdateEventPatch): Promise<UpdateEventPatch> {
  if (patch.addressJson !== undefined) {
    patch = { ...patch, addressJson: canonicalizeAddressJsonCity(patch.addressJson) };
  }
  // A Google place with no coordinates — how a change request keeps a Google
  // pin (storablePatch) — is resolved now, so its 30 days start today. If
  // Google can't resolve it, the address below is geocoded instead.
  if (patch.coordsPlaceId && patch.lat === undefined && patch.lng === undefined) {
    const fresh = await getGeocoder().resolve(patch.coordsPlaceId);
    if (fresh?.lat != null && fresh.lng != null) {
      patch = { ...patch, lat: fresh.lat, lng: fresh.lng, coordsPlaceId: fresh.placeId };
    } else {
      const { coordsPlaceId: _unresolved, ...rest } = patch;
      patch = rest;
    }
  }
  if (
    hasStreetOrCity(patch.addressJson) &&
    patch.addressJson !== undefined &&
    patch.lat === undefined &&
    patch.lng === undefined
  ) {
    const query = toGeocodeQuery(patch.addressJson);
    if (hasGeocodableAddress(query)) {
      const point = await getGeocoder().geocode(query);
      if (point) patch = { ...patch, lat: point.lat, lng: point.lng, coordsPlaceId: point.placeId ?? null };
    }
  }
  return patch;
}

/**
 * The full-edit body shared by draft edits and approved change requests:
 * window validation, venue-vs-standalone scope resolution, tier + question
 * replacement, and the audit row. `tierMode` picks the tier strategy —
 * 'replace' (draft: regenerate rows via {@link replaceTiers}) or 'live'
 * (published: id-preserving {@link applyLiveTiers}, so sold tickets stay
 * attached to their tiers). Runs inside the caller's transaction; the caller
 * has already routed on event status.
 */
async function applyEventPatchTx(
  tx: Tx,
  ctx: AuditCtx,
  existing: Event,
  patch: UpdateEventPatch,
  opts: { auditAction: string; tierMode: 'replace' | 'live' },
): Promise<Event> {
  const eventId = existing.id;
  // A draft may still lack one or both dates; the window is checked once both
  // are known (and again at submission, which requires them).
  const startsAt = patch.startsAt ?? existing.startsAt;
  const endsAt = patch.endsAt ?? existing.endsAt;
  if (startsAt && endsAt && startsAt >= endsAt) {
    throw new BadRequest('startsAt must be before endsAt', 'invalid_event_window');
  }

  // Sub-events and tier times are checked against what the event will be
  // after this write: the patch's tiers (a live tier sent without times or a
  // sub-event keeps its current ones) or, when none are sent, the current ones.
  const groups = patch.tierGroups ?? existing.tierGroups;
  // An approved change request was checked against the sub-events of when it
  // was filed. Sub-events change at once, without review, so one it names
  // may be gone by approval: its tier is left without one, not refused.
  if (opts.tierMode === 'live' && patch.tiers && patch.tierGroups === undefined) {
    const known = new Set(groups.map((g) => g.key));
    patch = {
      ...patch,
      tiers: patch.tiers.map((t) => (t.groupKey && !known.has(t.groupKey) ? { ...t, groupKey: null } : t)),
    };
  }
  const currentTiers = await listTiers(tx, eventId);
  const currentById = new Map(currentTiers.map((t) => [t.id, t]));
  const nextTiers = patch.tiers
    ? patch.tiers.map((t) => {
        const current = 'id' in t && typeof t.id === 'string' ? currentById.get(t.id) : undefined;
        return {
          name: t.name,
          groupKey: t.groupKey !== undefined ? t.groupKey : (current?.groupKey ?? null),
          startsAt: t.startsAt !== undefined ? t.startsAt : (current?.startsAt ?? null),
          endsAt: t.startsAt !== undefined ? (t.endsAt ?? null) : (current?.endsAt ?? null),
        };
      })
    : currentTiers;
  if (patch.tiers) assertKnownGroupKeys(groups, nextTiers.map((t) => t.groupKey), 'event');
  assertTierTimesFit({ startsAt, endsAt }, nextTiers);

  const set: Partial<NewEvent> = {};
  if (patch.tierGroups !== undefined) set.tierGroups = patch.tierGroups;
  if (patch.name !== undefined) set.name = patch.name;
  if (patch.description !== undefined) set.description = patch.description;
  if (patch.startsAt !== undefined) set.startsAt = patch.startsAt;
  if (patch.endsAt !== undefined) set.endsAt = patch.endsAt;
  if (patch.qrTicketConfig !== undefined) set.qrTicketConfig = patch.qrTicketConfig;
  if (patch.postBookingRedirect !== undefined) set.postBookingRedirect = patch.postBookingRedirect;
  if (patch.maxPerUser !== undefined) set.maxPerUser = patch.maxPerUser;
  Object.assign(set, resolveVisibilityPatch(existing, patch));

  // Resolve the post-update scope: a venue id in the patch wins, otherwise the
  // event keeps whatever scope it already has.
  const targetVenueId =
    patch.venueId !== undefined ? patch.venueId : existing.venueId;
  // A draft may go on without a location: one that has none, and isn't being
  // given one, can still have everything else edited.
  const stillNoLocation =
    !existing.venueId &&
    existing.addressJson == null &&
    patch.addressJson === undefined &&
    patch.lat == null &&
    patch.lng == null;

  if (patch.venueId !== undefined && patch.venueId) {
    // Venue-scoped: location is read from the venue — clear standalone fields.
    set.venueId = patch.venueId;
    set.addressJson = null;
    set.lat = null;
    set.lng = null;
    Object.assign(set, coordsProvenance(null));
    set.tzName = null;
  } else if (!targetVenueId && !stillNoLocation) {
    // Standalone (becoming or staying). Address/tz come from the patch when
    // provided, else from what the event already carries.
    const addressJson = patch.addressJson ?? existing.addressJson;
    const tzName = patch.tzName ?? existing.tzName;
    if (!addressJson || Object.keys(addressJson).length === 0) {
      throw new BadRequest(
        'Standalone events require a non-empty address',
        'event_address_required',
      );
    }
    if (!tzName) {
      throw new BadRequest('Standalone events require a timezone', 'event_tz_required');
    }
    if (patch.venueId !== undefined) set.venueId = null;
    if (patch.addressJson !== undefined) set.addressJson = patch.addressJson;
    if (patch.tzName !== undefined) set.tzName = patch.tzName;
    if (patch.lat !== undefined) set.lat = patch.lat;
    if (patch.lng !== undefined) set.lng = patch.lng;
    if (patch.lat !== undefined || patch.lng !== undefined) {
      Object.assign(
        set,
        sentCoordsProvenance(
          {
            lat: patch.lat !== undefined ? patch.lat : existing.lat,
            lng: patch.lng !== undefined ? patch.lng : existing.lng,
            coordsPlaceId: patch.coordsPlaceId,
          },
          existing,
        ),
      );
    } else if (
      patch.addressJson !== undefined &&
      !hasStreetOrCity(patch.addressJson) &&
      hasStreetOrCity(existing.addressJson)
    ) {
      // The address was taken away: the pin it gave goes with it.
      set.lat = null;
      set.lng = null;
      Object.assign(set, coordsProvenance(null));
    }
  }

  if (Object.keys(set).length > 0) {
    await tx.update(events).set(set).where(eq(events.id, eventId));
  }

  // A moved window re-anchors the settlement hold on every ticket already paid
  // for. The hold is computed from `events.ends_at`, but only at capture — so
  // without this the money for a rescheduled event releases against the old end
  // date: paid out before the event happened (moved later, nothing left to claw
  // back on a refund) or held past its settlement week (moved earlier). Same tx
  // as the `ends_at` write, so the two can't diverge.
  if (set.endsAt != null && set.endsAt.getTime() !== existing.endsAt?.getTime()) {
    await reholdForEvent(eventId, tx);
  }

  if (patch.tiers !== undefined) {
    if (opts.tierMode === 'live') {
      await applyLiveTiers(tx, eventId, ctx.tenantId, patch.tiers);
    } else {
      await replaceTiers(tx, eventId, ctx.tenantId, patch.tiers);
    }
  }
  // Add-ons pick tiers by position in the tier list sent with them (or, with
  // no tiers sent, the list as it stands); tiers replaced without the add-ons
  // re-sent drop out of their tier lists. A live event keeps its tiers' own
  // order, so the sent list is mapped by id: kept tiers by theirs, new ones
  // in the order they were added.
  if (patch.addOns !== undefined || patch.tiers !== undefined) {
    const live = await listTiers(tx, eventId);
    let tierIds = live.map((t) => t.id);
    if (patch.tiers) {
      const sentId = (t: (typeof patch.tiers)[number]) => ('id' in t && typeof t.id === 'string' ? t.id : null);
      const kept = new Set(patch.tiers.map(sentId).filter((id): id is string => id !== null));
      const added = live.filter((t) => !kept.has(t.id));
      let next = 0;
      tierIds = patch.tiers.map((t) => sentId(t) ?? added[next++]!.id);
    }
    if (patch.addOns !== undefined) {
      await writeAddOns(tx, { eventId }, ctx.tenantId, patch.addOns, tierIds);
    } else {
      await pruneAddOnTiers(tx, { eventId }, tierIds);
    }
  }
  if (patch.tierGroups !== undefined) {
    // Tiers re-sent above already point at known sub-events; this catches the
    // ones left as they were when a sub-event they sat under was removed.
    await ungroupMissingTierKeys(tx, eventId, patch.tierGroups.map((g) => g.key));
  }

  // Passes already issued carry the window they were sold for. On a live
  // event, a moved event window or changed tier times move them too, so the
  // door admits people at the new time rather than the old one.
  if (
    opts.tierMode === 'live' &&
    (patch.tiers !== undefined || patch.startsAt !== undefined || patch.endsAt !== undefined)
  ) {
    await rewindowEventPasses(tx, eventId);
  }

  if (patch.questions !== undefined) {
    await replaceQuestions(tx, eventId, ctx.tenantId, patch.questions);
  }

  const [updated] = await tx
    .select()
    .from(events)
    .where(eq(events.id, eventId))
    .limit(1);

  // Prices live on the tiers, not in `set`, so a price change has to be added
  // to the row explicitly. `existing` already carries the old lowest price.
  const pricesBefore = patch.tiers !== undefined ? { tiers: auditTierPrices(currentTiers) } : {};
  const pricesAfter =
    patch.tiers !== undefined
      ? { pricePaise: updated!.pricePaise, tiers: auditTierPrices(await listTiers(tx, eventId)) }
      : {};

  await writeAudit(
    tx,
    ctx,
    opts.auditAction,
    'event',
    eventId,
    // Google's coordinates may only be kept 30 days; the audit log keeps
    // everything, so it records the place instead (lib/geocoding/provenance).
    {
      ...withoutAccessCode(withoutGoogleCoords(existing as unknown as Record<string, unknown>)),
      ...pricesBefore,
    },
    {
      ...withoutAccessCode(
        withoutGoogleCoords(set as Record<string, unknown>, existing.coordsPlaceId),
        'accessCode' in set && set.accessCode !== existing.accessCode,
      ),
      ...pricesAfter,
    },
  );

  return updated!;
}

/**
 * Update an Event. Drafts are fully editable, and so are rejected events: the
 * partner fixes what Circls asked for in place and sends it back with
 * {@link publishEvent}. Published events accept ONLY the live settings
 * (per-customer ticket limit, increase-only tier capacity, description, QR
 * config, registration questions) via {@link applyLiveSettings};
 * pending_review/cancelled/completed stay immutable. Published events change
 * their approval-gated fields (name/window/location/tiers) through
 * {@link applyApprovedChangePatch} instead, driven by the change-request flow.
 */
export async function updateEvent(
  ctx: AuditCtx,
  eventId: string,
  patch: UpdateEventPatch,
): Promise<Event> {
  patch = await prepareEventPatch(patch);
  return db.transaction(async (tx) => {
    const [existing] = await tx
      .select()
      .from(events)
      .where(and(eq(events.id, eventId), eq(events.tenantId, ctx.tenantId)))
      .limit(1);

    if (!existing) throw new NotFound('Event not found', 'event_not_found');
    if (existing.status === 'published') {
      return applyLiveSettings(tx, ctx, existing, patch);
    }
    if (!isSubmittable(existing.status)) {
      throw new Conflict('Only draft or rejected events can be edited', 'event_not_draft');
    }
    if (patch.tierCapacities !== undefined) {
      // Draft tiers are replace-all via `tiers`; the by-id path is live-only.
      throw new BadRequest('Edit a draft event’s tiers via `tiers`', 'bad_request');
    }

    return applyEventPatchTx(tx, ctx, existing, patch, {
      auditAction: 'event.updated',
      tierMode: 'replace',
    });
  });
}

/**
 * Apply an APPROVED change request's patch to a still-published event, inside
 * the approver's transaction. Reuses the draft-edit validation wholesale
 * (window, scope/address, geocoded pin already prepared by the caller via
 * {@link prepareEventPatch}) with the id-preserving live tier strategy.
 */
/**
 * When each confirmed booking of an event starts (ms): the earliest of its
 * tiers' own starts, else the event's. Compared before and after an
 * approved change, it says whose booking moved, so they can be told and
 * their reminders re-queued.
 */
export async function eventBookingStarts(database: Tx, eventId: string): Promise<Map<string, number>> {
  const rows = (await database.execute(sql`
    select b.id as id, min(coalesce(tt.starts_at, e.starts_at)) as starts_at
    from bookings b
    join event_booking_tickets ebt on ebt.booking_id = b.id
    join event_ticket_tiers tt on tt.id = ebt.tier_id
    join events e on e.id = tt.event_id
    where tt.event_id = ${eventId} and b.status = 'confirmed'
    group by b.id
  `)) as unknown as { id: string; starts_at: string | Date | null }[];
  const out = new Map<string, number>();
  for (const r of rows) if (r.starts_at) out.set(r.id, new Date(r.starts_at).getTime());
  return out;
}

export async function applyApprovedChangePatch(
  tx: Tx,
  ctx: AuditCtx,
  existing: Event,
  patch: UpdateEventPatch,
): Promise<Event> {
  return applyEventPatchTx(tx, ctx, existing, patch, {
    auditAction: 'event.updated',
    tierMode: 'live',
  });
}

/**
 * Rename, reorder or regroup an event's sub-events. Allowed in every status,
 * live included, like a membership's plan groups: it touches only the
 * sub-events and each tier's sub-event and order — never a price, time or
 * capacity — and keeps the tiers' ids, so sold tickets are unaffected.
 * `tiers` lists every live tier once, in display order.
 */
export async function regroupEventTiers(
  ctx: AuditCtx,
  eventId: string,
  input: { tierGroups: TierGroup[]; tiers: { id: string; groupKey: string | null }[] },
): Promise<Event> {
  return db.transaction(async (tx) => {
    const [existing] = await tx
      .select()
      .from(events)
      .where(and(eq(events.id, eventId), eq(events.tenantId, ctx.tenantId)))
      .limit(1)
      .for('update');
    if (!existing) throw new NotFound('Event not found', 'event_not_found');
    if (existing.status === 'cancelled') {
      throw new Conflict('A cancelled event cannot be changed', 'event_not_editable', { status: existing.status });
    }
    assertKnownGroupKeys(input.tierGroups, input.tiers.map((t) => t.groupKey), 'event');
    await regroupTiers(tx, eventId, input.tiers);
    const [updated] = await tx
      .update(events)
      .set({ tierGroups: input.tierGroups })
      .where(eq(events.id, eventId))
      .returning();
    await writeAudit(
      tx,
      ctx,
      'event.tiers_regrouped',
      'event',
      eventId,
      { tierGroups: existing.tierGroups },
      { tierGroups: input.tierGroups, tiers: input.tiers },
    );
    return updated!;
  });
}

/**
 * Submit an event for Circls review: draft → pending_review, or rejected →
 * pending_review once the partner has fixed what Circls asked for. (Listing
 * approval, subproject B — the partner's "publish" action hands off to ops, who
 * approve pending_review → published via the admin listings workflow.)
 */
export async function publishEvent(ctx: AuditCtx, eventId: string): Promise<Event> {
  const submitted = await db.transaction(async (tx) => {
    const [existing] = await tx
      .select()
      .from(events)
      .where(and(eq(events.id, eventId), eq(events.tenantId, ctx.tenantId)))
      .limit(1);
    if (!existing) throw new NotFound('Event not found', 'event_not_found');
    if (!isSubmittableEvent(existing)) {
      throw new Conflict('Only draft or rejected events can be submitted for review', 'event_not_draft');
    }
    // Circls rejects a series as one unit, so one date sent again takes its
    // rejected siblings with it — otherwise an approval (which cascades only
    // to dates in review) would leave the rest rejected.
    if (existing.status === 'rejected' && existing.seriesId) {
      const siblings = await tx
        .select()
        .from(events)
        .where(and(eq(events.seriesId, existing.seriesId), eq(events.tenantId, ctx.tenantId), eq(events.status, 'rejected')));
      const sent = await submitSeriesDates(tx, ctx, existing.seriesId, siblings.filter(isSubmittableEvent));
      return sent.find((e) => e.id === eventId)!;
    }
    // A draft may be saved with gaps; review needs the whole thing.
    return submitForReview(tx, ctx, 'event', eventId, existing.status, await eventMissing(tx, existing));
  });
  if (submitted.status === 'pending_review') await onListingSubmitted('event', submitted.id);
  return submitted;
}

/**
 * Cancel an event (any non-terminal state → cancelled). Idempotent-ish: already
 * cancelled/rejected events are rejected with a 409.
 */
export async function cancelEvent(ctx: AuditCtx, eventId: string): Promise<Event> {
  const cancelled = await db.transaction(async (tx) => {
    const [existing] = await tx
      .select()
      .from(events)
      .where(and(eq(events.id, eventId), eq(events.tenantId, ctx.tenantId)))
      .limit(1);
    if (!existing) throw new NotFound('Event not found', 'event_not_found');
    if (existing.status === 'cancelled' || existing.status === 'rejected') {
      throw new Conflict(`Event is already ${existing.status}`, 'event_not_cancellable', {
        status: existing.status,
      });
    }

    const [updated] = await tx
      .update(events)
      .set({ status: 'cancelled' })
      .where(eq(events.id, eventId))
      .returning();

    await revokeQrTicketsForEvent(eventId, tx);

    await writeAudit(tx, ctx, 'event.cancelled', 'event', eventId, { status: existing.status }, { status: 'cancelled' });

    return updated!;
  });
  // Tell everyone holding tickets, once committed.
  await onEventCancelled([eventId]);
  return cancelled;
}

/**
 * End a live event early: published → completed.
 *
 * Consumers stop seeing it immediately, because every consumer query gates on
 * `status = 'published'`. Unlike cancelling, this does NOT revoke QR entry
 * passes — the event happened, and staff may still be checking in stragglers at
 * the door as the partner closes sales. Cancelling remains the way to kill
 * passes. No refunds either way.
 */
export async function completeEvent(ctx: AuditCtx, eventId: string): Promise<Event> {
  return db.transaction(async (tx) => {
    const [existing] = await tx
      .select()
      .from(events)
      .where(and(eq(events.id, eventId), eq(events.tenantId, ctx.tenantId)))
      .limit(1);
    if (!existing) throw new NotFound('Event not found', 'event_not_found');
    if (existing.status !== 'published') {
      throw new Conflict('Only a published event can be ended', 'event_not_published', {
        status: existing.status,
      });
    }

    const [updated] = await tx
      .update(events)
      .set({ status: 'completed' })
      .where(eq(events.id, eventId))
      .returning();

    await writeAudit(tx, ctx, 'event.completed', 'event', eventId, { status: existing.status }, { status: 'completed' });

    return updated!;
  });
}

/**
 * Undo an end: completed → published.
 *
 * Ending is one click and easy to hit by mistake, so it needs a way back. Only
 * while the event's window is still open, though — reopening one that is
 * already over would put it back in a state consumers can't see anyway (their
 * queries also require `ends_at >= now()`), so the button would lie.
 *
 * Clears `archived_at` on the way through: a published event is never archived,
 * and reopening a shelved one should put it back on the working list rather
 * than leave it live but hidden from the partner.
 */
export async function reopenEvent(ctx: AuditCtx, eventId: string): Promise<Event> {
  return db.transaction(async (tx) => {
    const [existing] = await tx
      .select()
      .from(events)
      .where(and(eq(events.id, eventId), eq(events.tenantId, ctx.tenantId)))
      .limit(1);
    if (!existing) throw new NotFound('Event not found', 'event_not_found');
    if (existing.status !== 'completed') {
      throw new Conflict('Only an ended event can be reopened', 'event_not_completed', {
        status: existing.status,
      });
    }
    if (!existing.endsAt || existing.endsAt.getTime() <= Date.now()) {
      throw new Conflict(
        'This event is already past its end time and cannot be reopened',
        'event_window_passed',
        { endsAt: existing.endsAt?.toISOString() ?? null },
      );
    }

    const [updated] = await tx
      .update(events)
      .set({ status: 'published', archivedAt: null })
      .where(eq(events.id, eventId))
      .returning();

    await writeAudit(
      tx,
      ctx,
      'event.reopened',
      'event',
      eventId,
      { status: existing.status, archived: existing.archivedAt !== null },
      { status: 'published', archived: false },
    );

    return updated!;
  });
}

/** States that may be shelved. A live or in-review event has to reach an end
 *  state first, so archiving can never hide something still selling. */
const ARCHIVABLE_STATUSES = new Set(['draft', 'cancelled', 'rejected', 'completed']);

/**
 * Move an event on or off the partner's archive shelf. Purely partner-side:
 * `archived_at` is never consulted by a consumer query, so archiving cannot
 * change what the public sees.
 */
export async function setEventArchived(
  ctx: AuditCtx,
  eventId: string,
  archived: boolean,
): Promise<Event> {
  return db.transaction(async (tx) => {
    const [existing] = await tx
      .select()
      .from(events)
      .where(and(eq(events.id, eventId), eq(events.tenantId, ctx.tenantId)))
      .limit(1);
    if (!existing) throw new NotFound('Event not found', 'event_not_found');

    if (archived && !ARCHIVABLE_STATUSES.has(existing.status)) {
      throw new Conflict(
        'Cancel or end this event before archiving it',
        'event_not_archivable',
        { status: existing.status },
      );
    }
    if (archived === (existing.archivedAt !== null)) return existing;

    const [updated] = await tx
      .update(events)
      .set({ archivedAt: archived ? new Date() : null })
      .where(eq(events.id, eventId))
      .returning();

    await writeAudit(
      tx,
      ctx,
      archived ? 'event.archived' : 'event.unarchived',
      'event',
      eventId,
      { archived: existing.archivedAt !== null },
      { archived },
    );

    return updated!;
  });
}
