import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import { BadRequest, NotFound } from '../lib/errors.js';
import { currentUser } from '../middleware/current_user.js';
import { addExternalEventRegistration } from '../services/booking_service.js';
import { MAX_LINES_PER_EVENT_BOOKING, MAX_TICKETS_PER_LINE } from '../lib/booking_limits.js';
import { requireAuth } from '../middleware/require_auth.js';
import { assertCap } from '../middleware/require_cap.js';
import { assertTermsAccepted } from '../middleware/require_terms.js';
import { requireTenantMembership } from '../middleware/tenant_context.js';
import {
  cancelEvent,
  cancelEventSeries,
  completeEvent,
  createEvent,
  createEventSeries,
  getEvent,
  listEventBookings,
  listEventsForTenant,
  listEventsForVenue,
  listSeriesEvents,
  MAX_SERIES_OCCURRENCES,
  publishEvent,
  publishEventSeries,
  regroupEventTiers,
  reopenEvent,
  setEventArchived,
  updateEvent,
  type CreateEventInput,
} from '../services/events_service.js';
import { decideApplications, listEventApplications } from '../services/event_applications_service.js';
import { EVENT_ENTRY_MODES } from '../db/schema/events.js';
import { getVenueById } from '../services/venue_service.js';
import { placeIdSchema } from '../lib/geocoding/provenance.js';
import {
  createChangeRequest,
  listChangeRequests,
  withdrawChangeRequest,
} from '../services/event_change_requests_service.js';
import type { EventChangeRequestPatch } from '../db/schema/event_change_requests.js';
import type { TierInput } from '../services/event_tiers_service.js';
import { tierGroupKeySchema, tierGroupsField } from '../lib/membership_tier_groups.js';
import { shiftTierTimes } from '../lib/event_tier_times.js';
import { addOnsField } from '../lib/add_ons.js';
import {
  MAX_EVENT_QUESTIONS,
  MAX_OPTION_LENGTH,
  MAX_QUESTION_OPTIONS,
  registrationAnswersField,
} from '../lib/registration_answers_schema.js';
import {
  postBookingRedirectSchema,
  toPostBookingRedirect,
} from '../lib/post_booking_redirect_schema.js';
import {
  qrTicketConfigSchema,
  toQrTicketConfig,
  toTierQrTicketConfig,
} from '../lib/qr_ticket_config_schema.js';

/**
 * Names are stored trimmed. Without this a stray leading/trailing space
 * survives the round-trip, and every later "has this changed?" comparison
 * against a trimmed client value reports a phantom edit — which, on a
 * published event, means a change request whose diff looks identical to the
 * reviewer.
 */
const eventNameField = (max: number) => z.string().trim().min(1).max(max);

const tierSchema = z.object({
  name: eventNameField(120),
  description: z
    .string()
    .max(2000)
    .optional()
    .transform((v) => v ?? null),
  pricePaise: z.number().int().min(0),
  capacity: z
    .number()
    .int()
    .min(1)
    .nullable()
    .optional()
    .transform((v) => v ?? null),
  // Per-tier QR override: omitted/null = inherit the event's config;
  // enabled:false = explicitly off for this tier; enabled:true = custom rules.
  qrTicketConfig: qrTicketConfigSchema.optional(),
  // The sub-event (a key of the event's `tierGroups`) this tier sits under;
  // null = ungrouped. Omitted = ungrouped on a draft, unchanged on a live edit.
  groupKey: tierGroupKeySchema.nullable().optional(),
  // When this tier runs, inside the event's window; both null = the whole
  // event. Omitted = the whole event on a draft, unchanged on a live edit.
  startsAt: z.string().datetime({ offset: true }).nullable().optional(),
  endsAt: z.string().datetime({ offset: true }).nullable().optional(),
});
const tiersField = z.array(tierSchema).min(1).max(20);
/** On create a draft may have no tiers yet; submission for review asks for one. */
const createTiersField = z.array(tierSchema).max(20);

/** Map a parsed tier payload to the service input, normalising its QR override. */
function tierToInput(t: z.infer<typeof tierSchema>): TierInput {
  return {
    name: t.name,
    description: t.description,
    pricePaise: t.pricePaise,
    capacity: t.capacity,
    qrTicketConfig: t.qrTicketConfig !== undefined ? toTierQrTicketConfig(t.qrTicketConfig) : null,
    ...(t.groupKey !== undefined ? { groupKey: t.groupKey } : {}),
    ...tierTimesInput(t),
  };
}

/** A tier's times as the service takes them: both, or neither (whole event). */
function tierTimesInput(t: Pick<z.infer<typeof tierSchema>, 'startsAt' | 'endsAt'>): Pick<TierInput, 'startsAt' | 'endsAt'> {
  if (t.startsAt === undefined && t.endsAt === undefined) return {};
  return {
    startsAt: t.startsAt ? new Date(t.startsAt) : null,
    endsAt: t.endsAt ? new Date(t.endsAt) : null,
  };
}

const regroupSchema = z.object({
  tierGroups: tierGroupsField,
  tiers: z
    .array(z.object({ id: z.string().uuid(), groupKey: tierGroupKeySchema.nullable() }))
    .min(1)
    .max(20),
});

// Custom registration questions the consumer answers when booking. Free-text
// by default; 'select' (pick one) and 'multiselect' (pick any) questions carry
// the choices in `options`.
const questionSchema = z
  .object({
    label: z.string().min(1).max(300),
    type: z.enum(['text', 'select', 'multiselect']).default('text'),
    required: z.boolean().default(false),
    // Trimmed and de-duplicated: answers are matched by exact text, and a
    // multi-select answer is stored as the ticked options joined with ", ",
    // so an option may not contain a comma either.
    options: z
      .array(z.string().trim().min(1).max(MAX_OPTION_LENGTH))
      .max(MAX_QUESTION_OPTIONS)
      .transform((opts) => [...new Set(opts)])
      .optional(),
  })
  .refine((q) => !q.options?.some((o) => o.includes(',')), {
    message: "Options can't contain commas",
    path: ['options'],
  })
  .refine((q) => q.type === 'text' || (q.options?.length ?? 0) >= 2, {
    message: 'Choice questions need at least 2 options',
  });
const questionsField = z.array(questionSchema).max(MAX_EVENT_QUESTIONS);

/**
 * One date of a recurring event. Omitted fields inherit the base payload;
 * `venueId: <uuid>` moves that date to another venue, `venueId: null` makes it
 * standalone at `addressJson`/`tzName` (falling back to the base address).
 */
const occurrenceSchema = z.object({
  startsAt: z.string().datetime(),
  endsAt: z.string().datetime(),
  venueId: z.string().uuid().nullable().optional(),
  addressJson: z.record(z.unknown()).optional(),
  lat: z.number().optional(),
  lng: z.number().optional(),
  coordsPlaceId: placeIdSchema.nullable().optional(),
  coordsFetchedAt: z.string().datetime({ offset: true }).optional(),
  tzName: z.string().min(1).optional(),
  tiers: tiersField.optional(),
  /** The base add-ons again, with `tierIndexes` pointing into this date's own
   *  `tiers`, which can be in another order. Read only alongside `tiers`. */
  addOns: addOnsField.optional(),
});
const occurrencesField = z.array(occurrenceSchema).min(2).max(MAX_SERIES_OCCURRENCES);

// Per-customer ticket cap for the whole event (all tiers); null = no limit.
const maxPerUserField = z.number().int().min(1).nullable().optional();

// Consumer discovery: public (default) / unlisted (direct link only) /
// access_code (listed, but entry gated behind `accessCode`).
const visibilityField = z.enum(['public', 'unlisted', 'access_code']).optional();
const accessCodeField = z.string().trim().min(6).max(64).nullable().optional();

// How people get into an access_code event: the shared code (default), or by
// applying, answering `applicationQuestions`, and being approved.
const entryModeField = z.enum(EVENT_ENTRY_MODES).optional();

/** access_code events entered with a code must carry it in the same payload. */
function visibilityNeedsCode(d: {
  visibility?: string | undefined;
  accessCode?: string | null | undefined;
  entryMode?: string | undefined;
}) {
  return d.visibility !== 'access_code' || d.entryMode === 'application' || Boolean(d.accessCode);
}
const NEEDS_CODE_MSG = 'Invite-only (access code) events require accessCode';

const createEventSchema = z
  .object({
    name: eventNameField(200),
    description: z.string().optional(),
    startsAt: z.string().datetime().optional(),
    endsAt: z.string().datetime().optional(),
    tiers: createTiersField,
    tierGroups: tierGroupsField.optional(),
    addOns: addOnsField.optional(),
    questions: questionsField.optional(),
    maxPerUser: maxPerUserField,
    qrTicketConfig: qrTicketConfigSchema.optional(),
    postBookingRedirect: postBookingRedirectSchema.optional(),
    visibility: visibilityField,
    accessCode: accessCodeField,
    entryMode: entryModeField,
    applicationQuestions: questionsField.optional(),
    /** ≥2 dates makes this a recurring series; omit for a one-off event. */
    occurrences: occurrencesField.optional(),
  })
  .refine(visibilityNeedsCode, { message: NEEDS_CODE_MSG })
  // A one-off draft may be saved without dates (submission requires them);
  // one date without the other is a slip, not a draft.
  .refine((d) => d.occurrences !== undefined || Boolean(d.startsAt) === Boolean(d.endsAt), {
    message: 'Provide both startsAt and endsAt, or neither for a draft',
  });

const createTenantEventSchema = z
  .object({
    venueId: z.string().uuid().optional(),
    addressJson: z.record(z.unknown()).optional(),
    lat: z.number().optional(),
    lng: z.number().optional(),
    /** The Google place lat/lng were picked from, when they were. */
    coordsPlaceId: placeIdSchema.nullable().optional(),
    /** When Google returned them (a saved draft, a duplicated event). */
    coordsFetchedAt: z.string().datetime({ offset: true }).optional(),
    tzName: z.string().min(1).optional(),
    name: eventNameField(200),
    description: z.string().optional(),
    startsAt: z.string().datetime().optional(),
    endsAt: z.string().datetime().optional(),
    tiers: createTiersField,
    tierGroups: tierGroupsField.optional(),
    addOns: addOnsField.optional(),
    questions: questionsField.optional(),
    maxPerUser: maxPerUserField,
    qrTicketConfig: qrTicketConfigSchema.optional(),
    postBookingRedirect: postBookingRedirectSchema.optional(),
    visibility: visibilityField,
    accessCode: accessCodeField,
    entryMode: entryModeField,
    applicationQuestions: questionsField.optional(),
    /** ≥2 dates makes this a recurring series; omit for a one-off event. */
    occurrences: occurrencesField.optional(),
  })
  .refine(visibilityNeedsCode, { message: NEEDS_CODE_MSG })
  .refine((d) => d.occurrences !== undefined || Boolean(d.startsAt) === Boolean(d.endsAt), {
    message: 'Provide both startsAt and endsAt, or neither for a draft',
  })
  // At most one scope: a venue OR a standalone address. Neither is allowed on
  // a draft — submission for review asks for a location.
  .refine((d) => !(d.venueId && d.addressJson), {
    message: 'Provide at most one of venueId or addressJson',
  })
  // A standalone address, when given, is a real one with a timezone.
  .refine((d) => d.addressJson === undefined || Boolean(d.tzName), {
    message: 'Standalone events require tzName',
  })
  .refine((d) => d.addressJson === undefined || Object.keys(d.addressJson).length > 0, {
    message: 'Standalone events require a non-empty address',
  });

const updateEventSchema = z.object({
  name: eventNameField(200).optional(),
  description: z.string().nullable().optional(),
  startsAt: z.string().datetime().optional(),
  endsAt: z.string().datetime().optional(),
  // Re-scope the event: a venue id makes it venue-scoped; null makes it
  // standalone. When going standalone, the address/tz below are used (falling
  // back to any address the event already carries). Absent venueId = no change.
  venueId: z.string().uuid().nullable().optional(),
  addressJson: z.record(z.unknown()).optional(),
  lat: z.number().nullable().optional(),
  lng: z.number().nullable().optional(),
  coordsPlaceId: placeIdSchema.nullable().optional(),
  tzName: z.string().min(1).optional(),
  tiers: tiersField.optional(),
  // Draft-only, like `tiers`: replaces the sub-events. A live event regroups
  // through PUT …/tier-groups.
  tierGroups: tierGroupsField.optional(),
  // Draft-only, like `tiers`; a live event changes its add-ons through a
  // change request.
  addOns: addOnsField.optional(),
  questions: questionsField.optional(),
  maxPerUser: maxPerUserField,
  qrTicketConfig: qrTicketConfigSchema.optional(),
  postBookingRedirect: postBookingRedirectSchema.optional(),
  // Visibility/access code are editable on drafts AND live events (the service
  // validates that access_code events always end up with a code, or taking
  // applications).
  visibility: visibilityField,
  accessCode: accessCodeField,
  entryMode: entryModeField,
  applicationQuestions: questionsField.optional(),
  // Published-only: raise individual tiers' capacity by id (null = unlimited).
  // The service rejects decreases and any use on drafts.
  tierCapacities: z
    .array(
      z.object({
        tierId: z.string().uuid(),
        capacity: z.number().int().min(1).nullable(),
      }),
    )
    .max(20)
    .optional(),
});

// Approval-gated fields of a PUBLISHED event, proposed as a change request and
// applied only after circls review. Tiers carry an optional `id`: present =
// update that live tier in place (sold tickets keep their tier), absent = add;
// live tiers missing from the set are removals (blocked if anything sold).
const liveTierSchema = tierSchema.extend({ id: z.string().uuid().optional() });
const changeRequestSchema = z
  .object({
    name: eventNameField(200).optional(),
    startsAt: z.string().datetime().optional(),
    endsAt: z.string().datetime().optional(),
    venueId: z.string().uuid().nullable().optional(),
    addressJson: z.record(z.unknown()).optional(),
    lat: z.number().nullable().optional(),
    lng: z.number().nullable().optional(),
    coordsPlaceId: placeIdSchema.nullable().optional(),
    tzName: z.string().min(1).optional(),
    tiers: z.array(liveTierSchema).min(1).max(20).optional(),
    addOns: addOnsField.optional(),
  })
  .refine((d) => Object.values(d).some((v) => v !== undefined), {
    message: 'A change request needs at least one field',
  });

const decideApplicationsSchema = z.object({
  ids: z.array(z.string().uuid()).min(1).max(200),
  decision: z.enum(['approved', 'declined']),
});

type OccurrenceInput = z.infer<typeof occurrenceSchema>;

type Coords = Pick<CreateEventInput, 'lat' | 'lng' | 'coordsPlaceId' | 'coordsFetchedAt'>;

const NO_COORDS: Coords = { lat: undefined, lng: undefined, coordsPlaceId: undefined, coordsFetchedAt: undefined };

/**
 * A standalone date's coordinates, with the Google place and fetch time that
 * travel with them. A date naming its own coordinates keeps them; one naming
 * only its own address gets none, so that address is geocoded on create
 * rather than pinned at the base event's spot; otherwise it inherits the base.
 */
export function occurrenceCoords(
  occ: Pick<OccurrenceInput, 'addressJson' | 'lat' | 'lng' | 'coordsPlaceId' | 'coordsFetchedAt'>,
  base: Coords,
): Coords {
  if (occ.lat !== undefined || occ.lng !== undefined) {
    return {
      lat: occ.lat,
      lng: occ.lng,
      coordsPlaceId: occ.coordsPlaceId,
      coordsFetchedAt: occ.coordsFetchedAt ? new Date(occ.coordsFetchedAt) : undefined,
    };
  }
  if (occ.addressJson !== undefined) return NO_COORDS;
  return { lat: base.lat, lng: base.lng, coordsPlaceId: base.coordsPlaceId, coordsFetchedAt: base.coordsFetchedAt };
}

/**
 * Resolve base payload + per-date overrides into one CreateEventInput per date.
 * Any override venue must belong to the tenant (checked once per distinct id).
 */
async function resolveOccurrences(
  tenantId: string,
  base: Omit<CreateEventInput, 'startsAt' | 'endsAt'>,
  occurrences: OccurrenceInput[],
  /** The base payload's start, when it sent one (ms). */
  baseStartsAt?: number,
): Promise<CreateEventInput[]> {
  const overrideVenueIds = new Set<string>();
  for (const occ of occurrences) if (occ.venueId) overrideVenueIds.add(occ.venueId);
  for (const vid of overrideVenueIds) {
    const venue = await getVenueById(vid);
    if (!venue || venue.tenantId !== tenantId)
      throw new NotFound('Venue not found', 'venue_not_found');
  }
  // Tier times on the base payload are set against the first date (the base
  // window when one is sent, else the earliest occurrence); every other date
  // gets the same times moved by its distance from that one. A date with its
  // own tiers carries its own times.
  const anchor = baseStartsAt ?? Math.min(...occurrences.map((o) => new Date(o.startsAt).getTime()));
  return occurrences.map((occ) => {
    const delta = new Date(occ.startsAt).getTime() - anchor;
    // undefined = inherit the base scope; uuid = that venue; null = standalone.
    const venueId = occ.venueId === undefined ? base.venueId : (occ.venueId ?? undefined);
    const standalone = !venueId;
    return {
      ...base,
      venueId,
      addressJson: standalone ? (occ.addressJson ?? base.addressJson) : undefined,
      // Explicit undefineds: these keys must override the spread `base`.
      ...(standalone ? occurrenceCoords(occ, base) : NO_COORDS),
      tzName: standalone ? (occ.tzName ?? base.tzName) : undefined,
      startsAt: new Date(occ.startsAt),
      endsAt: new Date(occ.endsAt),
      tiers: occ.tiers ? occ.tiers.map(tierToInput) : base.tiers.map((t) => shiftTierTimes(t, delta)),
      // A date with its own tiers: its add-ons come pointed at them. From a
      // client that doesn't send them, the base's positions are used: an add-on
      // limited to tiers the date doesn't have keeps the ones it does, else is
      // offered with every tier of that date.
      ...(occ.tiers && base.addOns
        ? {
            addOns: occ.addOns ?? base.addOns.map((a) => {
              const kept = a.tierIndexes?.filter((i) => i < occ.tiers!.length) ?? null;
              return { ...a, tierIndexes: kept && kept.length > 0 ? kept : null };
            }),
          }
        : {}),
    };
  });
}

/**
 * A registration the partner took off-platform. Ticket lines mirror the
 * consumer payload so per-tier capacity is claimed identically; answers carry
 * the event's required registration questions, which are validated server-side.
 */
const externalRegistrationSchema = z.object({
  name: z.string().min(1).max(200),
  contact: z.string().max(200).optional(),
  note: z.string().max(1000).optional(),
  lines: z
    .array(
      z.object({
        tierId: z.string().uuid(),
        quantity: z.number().int().positive().max(MAX_TICKETS_PER_LINE),
      }),
    )
    .min(1)
    .max(MAX_LINES_PER_EVENT_BOOKING),
  answers: registrationAnswersField.optional(),
});

/** Which shelf of a tenant's events to list; absent means the working list. */
const eventsShelfQuerySchema = z.object({
  archived: z.enum(['true', 'all']).optional(),
});

export const eventRoutes: FastifyPluginAsync = async (app) => {
  app.get('/v1/venues/:venueId/events', { preHandler: requireAuth }, async (req) => {
    const { venueId } = req.params as { venueId: string };
    const venue = await getVenueById(venueId);
    if (!venue) throw new NotFound('Venue not found', 'venue_not_found');
    const user = await currentUser(req);
    await requireTenantMembership(user.id, venue.tenantId);
    return listEventsForVenue(venueId);
  });

  app.post('/v1/venues/:venueId/events', { preHandler: requireAuth }, async (req) => {
    const { venueId } = req.params as { venueId: string };
    const venue = await getVenueById(venueId);
    if (!venue) throw new NotFound('Venue not found', 'venue_not_found');
    const user = await currentUser(req);
    const memberCtx = await requireTenantMembership(user.id, venue.tenantId);
    assertCap(memberCtx, 'events.write');
    assertTermsAccepted(memberCtx);
    const parsed = createEventSchema.safeParse(req.body);
    if (!parsed.success)
      throw new BadRequest('Invalid event payload', 'bad_request', {
        issues: parsed.error.issues,
      });
    const ctx = { tenantId: venue.tenantId, actorUserId: user.id };
    const base = {
      tenantId: venue.tenantId,
      venueId,
      name: parsed.data.name,
      description: parsed.data.description,
      tiers: parsed.data.tiers.map(tierToInput),
      tierGroups: parsed.data.tierGroups ?? [],
      addOns: parsed.data.addOns ?? [],
      questions: parsed.data.questions ?? [],
      maxPerUser: parsed.data.maxPerUser ?? null,
      visibility: parsed.data.visibility,
      accessCode: parsed.data.accessCode,
      entryMode: parsed.data.entryMode,
      applicationQuestions: parsed.data.applicationQuestions,
      ...(parsed.data.qrTicketConfig !== undefined
        ? { qrTicketConfig: toQrTicketConfig(parsed.data.qrTicketConfig) }
        : {}),
      ...(parsed.data.postBookingRedirect !== undefined
        ? { postBookingRedirect: toPostBookingRedirect(parsed.data.postBookingRedirect) }
        : {}),
    };
    if (parsed.data.occurrences) {
      const occs = await resolveOccurrences(
        venue.tenantId,
        base,
        parsed.data.occurrences,
        parsed.data.startsAt ? new Date(parsed.data.startsAt).getTime() : undefined,
      );
      const rows = await createEventSeries(ctx, occs);
      return { seriesId: rows[0]!.seriesId, count: rows.length, events: rows };
    }
    return createEvent(ctx, {
      ...base,
      startsAt: parsed.data.startsAt ? new Date(parsed.data.startsAt) : null,
      endsAt: parsed.data.endsAt ? new Date(parsed.data.endsAt) : null,
    });
  });

  app.get('/v1/tenants/:tenantId/events/:id', { preHandler: requireAuth }, async (req) => {
    const { tenantId, id } = req.params as { tenantId: string; id: string };
    const user = await currentUser(req);
    await requireTenantMembership(user.id, tenantId);
    const row = await getEvent(id, tenantId);
    if (!row) throw new NotFound('Event not found', 'event_not_found');
    return row;
  });

  app.get('/v1/tenants/:tenantId/events', { preHandler: requireAuth }, async (req) => {
    const { tenantId } = req.params as { tenantId: string };
    const user = await currentUser(req);
    await requireTenantMembership(user.id, tenantId);
    // Default to the working list; ?archived=true is the shelf, ?archived=all
    // returns both. Parsed rather than compared loosely: an unrecognised value
    // used to fall through to the active list, so a typo answered a question
    // the caller didn't ask.
    const query = eventsShelfQuerySchema.safeParse(req.query);
    if (!query.success) {
      throw new BadRequest('Invalid query', 'bad_request', { issues: query.error.issues });
    }
    const { archived } = query.data;
    const opts = archived === 'all' ? {} : { archived: archived === 'true' };
    return listEventsForTenant(tenantId, opts);
  });

  app.post('/v1/tenants/:tenantId/events', { preHandler: requireAuth }, async (req) => {
    const { tenantId } = req.params as { tenantId: string };
    const user = await currentUser(req);
    const memberCtx = await requireTenantMembership(user.id, tenantId);
    assertCap(memberCtx, 'events.write');
    assertTermsAccepted(memberCtx);
    const parsed = createTenantEventSchema.safeParse(req.body);
    if (!parsed.success)
      throw new BadRequest('Invalid event payload', 'bad_request', {
        issues: parsed.error.issues,
      });

    // Venue-scoped: the venue must belong to this tenant.
    if (parsed.data.venueId) {
      const venue = await getVenueById(parsed.data.venueId);
      if (!venue || venue.tenantId !== tenantId)
        throw new NotFound('Venue not found', 'venue_not_found');
    }

    const ctx = { tenantId, actorUserId: user.id };
    const base = {
      tenantId,
      venueId: parsed.data.venueId,
      addressJson: parsed.data.addressJson,
      lat: parsed.data.lat,
      lng: parsed.data.lng,
      coordsPlaceId: parsed.data.coordsPlaceId,
      coordsFetchedAt: parsed.data.coordsFetchedAt ? new Date(parsed.data.coordsFetchedAt) : undefined,
      tzName: parsed.data.tzName,
      name: parsed.data.name,
      description: parsed.data.description,
      tiers: parsed.data.tiers.map(tierToInput),
      tierGroups: parsed.data.tierGroups ?? [],
      addOns: parsed.data.addOns ?? [],
      questions: parsed.data.questions ?? [],
      maxPerUser: parsed.data.maxPerUser ?? null,
      visibility: parsed.data.visibility,
      accessCode: parsed.data.accessCode,
      entryMode: parsed.data.entryMode,
      applicationQuestions: parsed.data.applicationQuestions,
      ...(parsed.data.qrTicketConfig !== undefined
        ? { qrTicketConfig: toQrTicketConfig(parsed.data.qrTicketConfig) }
        : {}),
      ...(parsed.data.postBookingRedirect !== undefined
        ? { postBookingRedirect: toPostBookingRedirect(parsed.data.postBookingRedirect) }
        : {}),
    };
    if (parsed.data.occurrences) {
      const occs = await resolveOccurrences(
        tenantId,
        base,
        parsed.data.occurrences,
        parsed.data.startsAt ? new Date(parsed.data.startsAt).getTime() : undefined,
      );
      const rows = await createEventSeries(ctx, occs);
      return { seriesId: rows[0]!.seriesId, count: rows.length, events: rows };
    }
    return createEvent(ctx, {
      ...base,
      startsAt: parsed.data.startsAt ? new Date(parsed.data.startsAt) : null,
      endsAt: parsed.data.endsAt ? new Date(parsed.data.endsAt) : null,
    });
  });

  app.patch('/v1/tenants/:tenantId/events/:id', { preHandler: requireAuth }, async (req) => {
    const { tenantId, id } = req.params as { tenantId: string; id: string };
    const user = await currentUser(req);
    const ctx = await requireTenantMembership(user.id, tenantId);
    assertCap(ctx, 'events.write');
    const parsed = updateEventSchema.safeParse(req.body);
    if (!parsed.success)
      throw new BadRequest('Invalid event patch', 'bad_request', {
        issues: parsed.error.issues,
      });
    const patch: Parameters<typeof updateEvent>[2] = {};
    if (parsed.data.name !== undefined) patch.name = parsed.data.name;
    if (parsed.data.description !== undefined) patch.description = parsed.data.description;
    if (parsed.data.startsAt !== undefined) patch.startsAt = new Date(parsed.data.startsAt);
    if (parsed.data.endsAt !== undefined) patch.endsAt = new Date(parsed.data.endsAt);
    if (parsed.data.tiers !== undefined) patch.tiers = parsed.data.tiers.map(tierToInput);
    if (parsed.data.tierGroups !== undefined) patch.tierGroups = parsed.data.tierGroups;
    if (parsed.data.addOns !== undefined) patch.addOns = parsed.data.addOns;
    if (parsed.data.questions !== undefined) patch.questions = parsed.data.questions;
    if (parsed.data.maxPerUser !== undefined) patch.maxPerUser = parsed.data.maxPerUser;
    if (parsed.data.visibility !== undefined) patch.visibility = parsed.data.visibility;
    if (parsed.data.accessCode !== undefined) patch.accessCode = parsed.data.accessCode;
    if (parsed.data.entryMode !== undefined) patch.entryMode = parsed.data.entryMode;
    if (parsed.data.applicationQuestions !== undefined)
      patch.applicationQuestions = parsed.data.applicationQuestions;
    if (parsed.data.tierCapacities !== undefined) patch.tierCapacities = parsed.data.tierCapacities;
    if (parsed.data.qrTicketConfig !== undefined)
      patch.qrTicketConfig = toQrTicketConfig(parsed.data.qrTicketConfig);
    if (parsed.data.postBookingRedirect !== undefined)
      patch.postBookingRedirect = toPostBookingRedirect(parsed.data.postBookingRedirect);
    if (parsed.data.venueId !== undefined) {
      // Re-scoping to a venue: the venue must belong to this tenant.
      if (parsed.data.venueId) {
        const venue = await getVenueById(parsed.data.venueId);
        if (!venue || venue.tenantId !== tenantId)
          throw new NotFound('Venue not found', 'venue_not_found');
      }
      patch.venueId = parsed.data.venueId;
    }
    // Standalone address/location — used when going (or staying) standalone.
    if (parsed.data.addressJson !== undefined) patch.addressJson = parsed.data.addressJson;
    if (parsed.data.tzName !== undefined) patch.tzName = parsed.data.tzName;
    if (parsed.data.lat !== undefined) patch.lat = parsed.data.lat;
    if (parsed.data.lng !== undefined) patch.lng = parsed.data.lng;
    if (parsed.data.coordsPlaceId !== undefined) patch.coordsPlaceId = parsed.data.coordsPlaceId;
    return updateEvent({ tenantId, actorUserId: user.id }, id, patch);
  });

  app.post(
    '/v1/tenants/:tenantId/events/:id/publish',
    { preHandler: requireAuth },
    async (req) => {
      const { tenantId, id } = req.params as { tenantId: string; id: string };
      const user = await currentUser(req);
      const ctx = await requireTenantMembership(user.id, tenantId);
      assertCap(ctx, 'events.write');
      return publishEvent({ tenantId, actorUserId: user.id }, id);
    },
  );

  app.post(
    '/v1/tenants/:tenantId/events/:id/cancel',
    { preHandler: requireAuth },
    async (req) => {
      const { tenantId, id } = req.params as { tenantId: string; id: string };
      const user = await currentUser(req);
      const ctx = await requireTenantMembership(user.id, tenantId);
      assertCap(ctx, 'events.write');
      return cancelEvent({ tenantId, actorUserId: user.id }, id);
    },
  );

  // End a live event early — it stops selling and leaves consumer listings at
  // once. Distinct from cancel: the event happened, and entry passes stay valid
  // for stragglers still being checked in at the door.
  app.post(
    '/v1/tenants/:tenantId/events/:id/complete',
    { preHandler: requireAuth },
    async (req) => {
      const { tenantId, id } = req.params as { tenantId: string; id: string };
      const user = await currentUser(req);
      const ctx = await requireTenantMembership(user.id, tenantId);
      assertCap(ctx, 'events.write');
      return completeEvent({ tenantId, actorUserId: user.id }, id);
    },
  );

  // Register someone who signed up off-platform. Counts against capacity and
  // must answer the event's required questions, but never reaches payouts.
  app.post(
    '/v1/tenants/:tenantId/events/:id/registrations',
    { preHandler: requireAuth },
    async (req, reply) => {
      const { tenantId, id } = req.params as { tenantId: string; id: string };
      const user = await currentUser(req);
      const memberCtx = await requireTenantMembership(user.id, tenantId);
      assertCap(memberCtx, 'bookings.create');
      assertTermsAccepted(memberCtx);
      const parsed = externalRegistrationSchema.safeParse(req.body);
      if (!parsed.success) {
        throw new BadRequest('Invalid registration', 'bad_request', {
          issues: parsed.error.issues,
        });
      }
      const result = await addExternalEventRegistration(
        { tenantId, actorUserId: user.id },
        id,
        {
          name: parsed.data.name,
          ...(parsed.data.contact ? { contact: parsed.data.contact } : {}),
          ...(parsed.data.note ? { note: parsed.data.note } : {}),
          lines: parsed.data.lines,
          ...(parsed.data.answers ? { answers: parsed.data.answers } : {}),
        },
      );
      return reply.code(201).send(result);
    },
  );

  // Who applied to an invite-only event that takes applications, with their
  // answers and contact details: the same audience as its registrations.
  app.get(
    '/v1/tenants/:tenantId/events/:id/applications',
    { preHandler: requireAuth },
    async (req) => {
      const { tenantId, id } = req.params as { tenantId: string; id: string };
      const user = await currentUser(req);
      const ctx = await requireTenantMembership(user.id, tenantId);
      assertCap(ctx, 'bookings.read');
      return listEventApplications(tenantId, id);
    },
  );

  // Approve or decline one or many; each person is emailed the answer.
  app.post(
    '/v1/tenants/:tenantId/events/:id/applications/decide',
    { preHandler: requireAuth },
    async (req) => {
      const { tenantId, id } = req.params as { tenantId: string; id: string };
      const user = await currentUser(req);
      const ctx = await requireTenantMembership(user.id, tenantId);
      assertCap(ctx, 'events.write');
      const parsed = decideApplicationsSchema.safeParse(req.body);
      if (!parsed.success)
        throw new BadRequest('Invalid decision', 'bad_request', { issues: parsed.error.issues });
      return decideApplications(
        { tenantId, actorUserId: user.id },
        id,
        parsed.data.ids,
        parsed.data.decision,
      );
    },
  );

  // Undo an accidental end, while the event's window is still open.
  app.post(
    '/v1/tenants/:tenantId/events/:id/reopen',
    { preHandler: requireAuth },
    async (req) => {
      const { tenantId, id } = req.params as { tenantId: string; id: string };
      const user = await currentUser(req);
      const ctx = await requireTenantMembership(user.id, tenantId);
      assertCap(ctx, 'events.write');
      return reopenEvent({ tenantId, actorUserId: user.id }, id);
    },
  );

  app.post(
    '/v1/tenants/:tenantId/events/:id/archive',
    { preHandler: requireAuth },
    async (req) => {
      const { tenantId, id } = req.params as { tenantId: string; id: string };
      const user = await currentUser(req);
      const ctx = await requireTenantMembership(user.id, tenantId);
      assertCap(ctx, 'events.write');
      return setEventArchived({ tenantId, actorUserId: user.id }, id, true);
    },
  );

  app.post(
    '/v1/tenants/:tenantId/events/:id/unarchive',
    { preHandler: requireAuth },
    async (req) => {
      const { tenantId, id } = req.params as { tenantId: string; id: string };
      const user = await currentUser(req);
      const ctx = await requireTenantMembership(user.id, tenantId);
      assertCap(ctx, 'events.write');
      return setEventArchived({ tenantId, actorUserId: user.id }, id, false);
    },
  );

  // Sub-events, each tier's sub-event and the tiers' order. Unlike PATCH this
  // works on a live event: it never changes a price, time, capacity or tier id.
  app.put('/v1/tenants/:tenantId/events/:id/tier-groups', { preHandler: requireAuth }, async (req) => {
    const { tenantId, id } = req.params as { tenantId: string; id: string };
    const user = await currentUser(req);
    const ctx = await requireTenantMembership(user.id, tenantId);
    assertCap(ctx, 'events.write');
    const parsed = regroupSchema.safeParse(req.body);
    if (!parsed.success)
      throw new BadRequest('Invalid sub-events', 'bad_request', { issues: parsed.error.issues });
    await regroupEventTiers({ tenantId, actorUserId: user.id }, id, parsed.data);
    return getEvent(id, tenantId);
  });

  // Change requests: approval-gated edits (name/window/location/tiers) to a
  // PUBLISHED event. Free live edits go through PATCH above; these wait for
  // circls review. One pending request per event.
  app.post(
    '/v1/tenants/:tenantId/events/:id/change-requests',
    { preHandler: requireAuth },
    async (req) => {
      const { tenantId, id } = req.params as { tenantId: string; id: string };
      const user = await currentUser(req);
      const ctx = await requireTenantMembership(user.id, tenantId);
      assertCap(ctx, 'events.write');
      const parsed = changeRequestSchema.safeParse(req.body);
      if (!parsed.success)
        throw new BadRequest('Invalid change request', 'bad_request', {
          issues: parsed.error.issues,
        });

      const d = parsed.data;
      const patch: EventChangeRequestPatch = {};
      if (d.name !== undefined) patch.name = d.name;
      if (d.startsAt !== undefined) patch.startsAt = d.startsAt;
      if (d.endsAt !== undefined) patch.endsAt = d.endsAt;
      if (d.venueId !== undefined) {
        // Re-scoping to a venue: the venue must belong to this tenant.
        if (d.venueId) {
          const venue = await getVenueById(d.venueId);
          if (!venue || venue.tenantId !== tenantId)
            throw new NotFound('Venue not found', 'venue_not_found');
        }
        patch.venueId = d.venueId;
      }
      if (d.addressJson !== undefined) patch.addressJson = d.addressJson;
      if (d.lat !== undefined) patch.lat = d.lat;
      if (d.lng !== undefined) patch.lng = d.lng;
      if (d.coordsPlaceId !== undefined) patch.coordsPlaceId = d.coordsPlaceId;
      if (d.tzName !== undefined) patch.tzName = d.tzName;
      if (d.tiers !== undefined) {
        // Stored as jsonb, so times travel as ISO strings (both, or neither).
        patch.tiers = d.tiers.map((t) => {
          const { startsAt, endsAt, ...rest } = tierToInput(t);
          return {
            ...rest,
            ...(startsAt !== undefined
              ? { startsAt: startsAt?.toISOString() ?? null, endsAt: endsAt?.toISOString() ?? null }
              : {}),
            ...(t.id ? { id: t.id } : {}),
          };
        });
      }

      if (d.addOns !== undefined) patch.addOns = d.addOns;

      return createChangeRequest({ tenantId, actorUserId: user.id }, id, patch);
    },
  );

  app.get(
    '/v1/tenants/:tenantId/events/:id/change-requests',
    { preHandler: requireAuth },
    async (req) => {
      const { tenantId, id } = req.params as { tenantId: string; id: string };
      const user = await currentUser(req);
      await requireTenantMembership(user.id, tenantId);
      return { rows: await listChangeRequests(tenantId, id) };
    },
  );

  app.post(
    '/v1/tenants/:tenantId/events/:id/change-requests/:requestId/withdraw',
    { preHandler: requireAuth },
    async (req) => {
      const { tenantId, id, requestId } = req.params as {
        tenantId: string;
        id: string;
        requestId: string;
      };
      const user = await currentUser(req);
      const ctx = await requireTenantMembership(user.id, tenantId);
      assertCap(ctx, 'events.write');
      return withdrawChangeRequest({ tenantId, actorUserId: user.id }, id, requestId);
    },
  );

  // Series (recurring event) reads + bulk lifecycle actions.
  app.get(
    '/v1/tenants/:tenantId/event-series/:seriesId',
    { preHandler: requireAuth },
    async (req) => {
      const { tenantId, seriesId } = req.params as { tenantId: string; seriesId: string };
      const user = await currentUser(req);
      await requireTenantMembership(user.id, tenantId);
      const rows = await listSeriesEvents(tenantId, seriesId);
      if (rows.length === 0) throw new NotFound('Series not found', 'series_not_found');
      return { seriesId, events: rows };
    },
  );

  app.post(
    '/v1/tenants/:tenantId/event-series/:seriesId/publish',
    { preHandler: requireAuth },
    async (req) => {
      const { tenantId, seriesId } = req.params as { tenantId: string; seriesId: string };
      const user = await currentUser(req);
      const ctx = await requireTenantMembership(user.id, tenantId);
      assertCap(ctx, 'events.write');
      const rows = await publishEventSeries({ tenantId, actorUserId: user.id }, seriesId);
      return { seriesId, count: rows.length, events: rows };
    },
  );

  app.post(
    '/v1/tenants/:tenantId/event-series/:seriesId/cancel',
    { preHandler: requireAuth },
    async (req) => {
      const { tenantId, seriesId } = req.params as { tenantId: string; seriesId: string };
      const user = await currentUser(req);
      const ctx = await requireTenantMembership(user.id, tenantId);
      assertCap(ctx, 'events.write');
      const rows = await cancelEventSeries({ tenantId, actorUserId: user.id }, seriesId);
      return { seriesId, count: rows.length, events: rows };
    },
  );

  // Partner-facing: registrations for an event.
  app.get('/v1/tenants/:tenantId/events/:id/bookings', { preHandler: requireAuth }, async (req) => {
    const { tenantId, id } = req.params as { tenantId: string; id: string };
    const user = await currentUser(req);
    await requireTenantMembership(user.id, tenantId);
    return { rows: await listEventBookings(tenantId, id) };
  });
};
