import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import { BadRequest, NotFound } from '../lib/errors.js';
import { assertCap } from '../middleware/require_cap.js';
import { currentUser } from '../middleware/current_user.js';
import { requireAuth } from '../middleware/require_auth.js';
import { assertTermsAccepted } from '../middleware/require_terms.js';
import { requireAnyTenantMembership, requireTenantMembership } from '../middleware/tenant_context.js';
import { perIdentityRateLimit } from '../lib/rate_limit.js';
import { amenitiesSchema, openingHoursSchema } from '../lib/venue_metadata.js';
import { getGeocoder } from '../lib/geocoding/index.js';
import { findGazetteerCity, suggestCity } from '../lib/geocoding/gazetteer.js';
import { placeIdSchema } from '../lib/geocoding/provenance.js';
import { venueMissing } from '../lib/listing_location.js';
import { latestRejection } from '../services/listing_review.js';
import {
  closeVenue,
  submitVenueForReview,
  createVenue,
  getCloseImpact,
  getVenueById,
  listVenues,
  reopenVenue,
  updateVenue,
  type VenueMetadataInput,
} from '../services/venue_service.js';

// Empty strings from form inputs collapse to null so we never persist "".
const nullableTrimmed = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .transform((s) => (s.length === 0 ? null : s))
    .nullable()
    .optional();

// Trust-metadata fields (PR #109) shared by create + update.
const venueMetadataShape = {
  description: nullableTrimmed(2000),
  amenities: amenitiesSchema.optional(),
  openingHours: openingHoursSchema.nullable().optional(),
  contactPhone: nullableTrimmed(40),
  contactEmail: z
    .union([z.string().trim().email().max(200), z.literal('')])
    .transform((s) => (s === '' ? null : s))
    .nullable()
    .optional(),
  addressLine1: nullableTrimmed(200),
  addressLine2: nullableTrimmed(200),
  city: nullableTrimmed(120),
  state: nullableTrimmed(120),
  postalCode: nullableTrimmed(20),
  country: nullableTrimmed(120),
};

const createVenueSchema = z.object({
  name: z.string().min(1).max(200),
  /** Save as a draft instead of sending it to review. */
  draft: z.boolean().optional(),
  tzName: z.string().min(1).max(64).optional(),
  lat: z.number().min(-90).max(90).optional(),
  lng: z.number().min(-180).max(180).optional(),
  /** The Google place lat/lng were picked from, when they were. */
  coordsPlaceId: placeIdSchema.nullable().optional(),
  addressJson: z.record(z.unknown()).optional(),
  tags: z.array(z.string().min(1).max(40)).max(20).optional(),
  ...venueMetadataShape,
});
const updateVenueSchema = createVenueSchema.omit({ draft: true }).partial().extend({
  status: z.enum(['active', 'suspended']).optional(),
});

/** Pull the (already-validated) trust-metadata keys present on a parsed body. */
function pickMetadata(p: z.infer<typeof updateVenueSchema>): VenueMetadataInput {
  return {
    ...(p.description !== undefined && { description: p.description }),
    ...(p.amenities !== undefined && { amenities: p.amenities }),
    ...(p.openingHours !== undefined && { openingHours: p.openingHours }),
    ...(p.contactPhone !== undefined && { contactPhone: p.contactPhone }),
    ...(p.contactEmail !== undefined && { contactEmail: p.contactEmail }),
    ...(p.addressLine1 !== undefined && { addressLine1: p.addressLine1 }),
    ...(p.addressLine2 !== undefined && { addressLine2: p.addressLine2 }),
    ...(p.city !== undefined && { city: p.city }),
    ...(p.state !== undefined && { state: p.state }),
    ...(p.postalCode !== undefined && { postalCode: p.postalCode }),
    ...(p.country !== undefined && { country: p.country }),
  };
}

/** Google autocomplete session token: URL-safe base64, at most 36 characters. */
const sessionTokenSchema = z.string().regex(/^[A-Za-z0-9_-]{1,36}$/);

const geocodeSearchSchema = z.object({
  q: z.string().trim().min(2).max(120),
  country: z.string().trim().max(120).optional(),
  limit: z.coerce.number().int().min(1).max(10).optional(),
  session: sessionTokenSchema.optional(),
});

/** Per-account cap on the address routes that may bill (see venueRoutes). */
const GEOCODE_PER_MINUTE = 60;

const geocodePlaceSchema = z.object({
  placeId: placeIdSchema,
  session: sessionTokenSchema.optional(),
});

const cityCenterSchema = z.object({
  city: z.string().trim().min(1).max(120),
  country: z.string().trim().max(120).optional(),
});

const suggestCitySchema = z.object({
  city: z.string().trim().min(1).max(120),
  country: z.string().trim().max(120).optional(),
});

export const venueRoutes: FastifyPluginAsync = async (app) => {
  // The two address routes that can reach a paid provider (Google bills each
  // request): partners only, and capped per account as well as per IP, so no
  // signed-in account can run up the bill. Typing makes at most a couple of
  // searches a second, and only while typing.
  const geocodeLimit = perIdentityRateLimit(app, GEOCODE_PER_MINUTE);

  // Address autocomplete for the venue form. Partner-only so the upstream
  // geocoder isn't an open proxy; results are normalised + restricted to the
  // countries we serve inside the provider (see lib/geocoding).
  app.get('/v1/venues/geocode/search', { preHandler: [requireAuth, geocodeLimit] }, async (req) => {
    const parsed = geocodeSearchSchema.safeParse(req.query);
    if (!parsed.success) {
      throw new BadRequest('Invalid search query', 'bad_request', { issues: parsed.error.issues });
    }
    const user = await currentUser(req);
    await requireAnyTenantMembership(user.id); // any partner may search
    const { q, country, limit, session } = parsed.data;
    const geocoder = getGeocoder();
    const suggestions = await geocoder.search(q, {
      country: country ?? null,
      limit: limit ?? 5,
      sessionToken: session ?? null,
    });
    // `provider` tells the form whether to credit Google Maps under the results.
    return { suggestions, provider: geocoder.mode };
  });

  // The full address + coordinates of a picked Google suggestion (Google
  // search results arrive without them). Passing the search's `session` ends
  // that autocomplete session, which caps its billed requests. 404 when the
  // place can't be resolved — always so with the free providers, whose
  // suggestions arrive complete.
  //
  // The place ID is a query parameter, not a path segment: a street address's
  // ID runs past 170 characters, and Fastify answers "Route not found" for any
  // path parameter over its 100-character default.
  app.get('/v1/venues/geocode/place', { preHandler: [requireAuth, geocodeLimit] }, async (req) => {
    const parsed = geocodePlaceSchema.safeParse(req.query);
    if (!parsed.success) throw new BadRequest('Invalid place', 'bad_request');
    const user = await currentUser(req);
    await requireAnyTenantMembership(user.id); // any partner, as for search
    const suggestion = await getGeocoder().resolve(parsed.data.placeId, parsed.data.session ?? null);
    if (!suggestion) throw new NotFound('Place not found', 'place_not_found');
    return { suggestion };
  });

  // Where to centre the map for a typed city: the gazetteer's centre for a
  // known city, else null (the form falls back to the country). Offline, so
  // following each pause in typing costs nothing whatever the provider.
  app.get('/v1/venues/geocode/city-center', { preHandler: requireAuth }, async (req) => {
    const parsed = cityCenterSchema.safeParse(req.query);
    if (!parsed.success) {
      throw new BadRequest('Invalid city', 'bad_request', { issues: parsed.error.issues });
    }
    await currentUser(req);
    return { center: findGazetteerCity(parsed.data.city, parsed.data.country ?? null) };
  });

  // "Did you mean" for a hand-typed city: canonical spelling for alias/case
  // variants, or the nearest known city within a small edit distance
  // ("Banagalore" → "Bengaluru"). Purely offline (gazetteer) — no upstream
  // geocoder call. Null when the input is already canonical or unrecognised.
  app.get('/v1/venues/geocode/suggest-city', { preHandler: requireAuth }, async (req) => {
    const parsed = suggestCitySchema.safeParse(req.query);
    if (!parsed.success) {
      throw new BadRequest('Invalid city query', 'bad_request', { issues: parsed.error.issues });
    }
    await currentUser(req); // any authenticated partner
    const { city, country } = parsed.data;
    return { suggestion: suggestCity(city, country ?? null) };
  });

  app.post('/v1/tenants/:tenantId/venues', { preHandler: requireAuth }, async (req) => {
    const { tenantId } = req.params as { tenantId: string };
    const parsed = createVenueSchema.safeParse(req.body);
    if (!parsed.success) {
      throw new BadRequest('Invalid venue payload', 'bad_request', { issues: parsed.error.issues });
    }
    const user = await currentUser(req);
    const ctx = await requireTenantMembership(user.id, tenantId);
    assertCap(ctx, 'venues.write');
    assertTermsAccepted(ctx);
    const { name, tzName, lat, lng, coordsPlaceId, addressJson, tags, draft } = parsed.data;
    const venue = await createVenue(tenantId, {
      name,
      ...(draft !== undefined ? { draft } : {}),
      tzName: tzName ?? 'Asia/Kolkata',
      // Left out when not sent, not nulled: createVenue then works them out
      // from the address.
      ...(lat !== undefined ? { lat } : {}),
      ...(lng !== undefined ? { lng } : {}),
      coordsPlaceId: coordsPlaceId ?? null,
      ...(addressJson !== undefined ? { addressJson } : {}),
      tags: tags ?? [],
      ...pickMetadata(parsed.data),
    });
    // What kept it a draft, when the partner didn't ask for one.
    return { ...venue, missing: venueMissing(venue) };
  });

  app.get('/v1/tenants/:tenantId/venues', { preHandler: requireAuth }, async (req) => {
    const { tenantId } = req.params as { tenantId: string };
    const user = await currentUser(req);
    await requireTenantMembership(user.id, tenantId);
    return (await listVenues(tenantId)).map((v) => ({ ...v, missing: venueMissing(v) }));
  });

  app.get('/v1/venues/:id', { preHandler: requireAuth }, async (req) => {
    const { id } = req.params as { id: string };
    const venue = await getVenueById(id);
    if (!venue) throw new NotFound('Venue not found', 'venue_not_found');
    const user = await currentUser(req);
    await requireTenantMembership(user.id, venue.tenantId);
    // A rejected venue carries why, so the partner knows what to fix before
    // sending it again (POST …/submit).
    return {
      ...venue,
      missing: venueMissing(venue),
      ...(venue.status === 'rejected' ? { rejection: await latestRejection('venue', id) } : {}),
    };
  });

  app.patch('/v1/venues/:id', { preHandler: requireAuth }, async (req) => {
    const { id } = req.params as { id: string };
    const parsed = updateVenueSchema.safeParse(req.body);
    if (!parsed.success) {
      throw new BadRequest('Invalid venue patch', 'bad_request', { issues: parsed.error.issues });
    }
    const venue = await getVenueById(id);
    if (!venue) throw new NotFound('Venue not found', 'venue_not_found');
    const user = await currentUser(req);
    const ctx = await requireTenantMembership(user.id, venue.tenantId);
    assertCap(ctx, 'venues.write');
    const { status, ...p } = parsed.data;

    // `status` is still accepted here so existing callers keep working, but it
    // now moves only through close/reopen. It used to be written straight to
    // the row, so a partner could send `status: 'active'` and publish a venue
    // Circls had never reviewed, or overturn a rejection.
    let result = venue;
    if (status === 'suspended') {
      result = await closeVenue({ tenantId: venue.tenantId, actorUserId: user.id }, id);
    } else if (status === 'active' && venue.status !== 'active') {
      // Only a closed venue can be reopened (409 otherwise), and it comes back
      // to its prior status — which may be review rather than live. The
      // returned row carries the status it actually has.
      result = await reopenVenue({ tenantId: venue.tenantId, actorUserId: user.id }, id);
    }

    const fields = {
      ...(p.name !== undefined ? { name: p.name } : {}),
      ...(p.tzName !== undefined ? { tzName: p.tzName } : {}),
      ...(p.lat !== undefined ? { lat: p.lat } : {}),
      ...(p.lng !== undefined ? { lng: p.lng } : {}),
      ...(p.coordsPlaceId !== undefined ? { coordsPlaceId: p.coordsPlaceId } : {}),
      ...(p.addressJson !== undefined ? { addressJson: p.addressJson } : {}),
      ...(p.tags !== undefined ? { tags: p.tags } : {}),
      ...pickMetadata(p),
    };
    return Object.keys(fields).length > 0 ? updateVenue(venue.tenantId, id, fields) : result;
  });

  // ── Close / reopen ─────────────────────────────────────────────────────────
  // Closing takes a venue off the consumer portal; reopening puts it back to
  // exactly the state it was in. See closeVenue / reopenVenue.
  // What closing would affect: upcoming court bookings, and — for a whole
  // venue — its upcoming events and their registrations. ?arenaId narrows the
  // court count to one arena.
  app.get('/v1/venues/:id/close-impact', { preHandler: requireAuth }, async (req) => {
    const { id } = req.params as { id: string };
    const { arenaId } = req.query as { arenaId?: string };
    if (arenaId !== undefined && !/^[0-9a-f-]{36}$/i.test(arenaId)) {
      throw new BadRequest('Invalid arenaId', 'bad_request');
    }
    const venue = await getVenueById(id);
    if (!venue) throw new NotFound('Venue not found', 'venue_not_found');
    const user = await currentUser(req);
    await requireTenantMembership(user.id, venue.tenantId);
    return getCloseImpact(venue.tenantId, id, arenaId);
  });

  // ── POST /v1/venues/:id/submit — a draft, or a rejected venue the partner
  // has fixed, goes to Circls review ──────────────────────────────────────────
  app.post('/v1/venues/:id/submit', { preHandler: requireAuth }, async (req) => {
    const { id } = req.params as { id: string };
    const venue = await getVenueById(id);
    if (!venue) throw new NotFound('Venue not found', 'venue_not_found');
    const user = await currentUser(req);
    const ctx = await requireTenantMembership(user.id, venue.tenantId);
    assertCap(ctx, 'venues.write');
    return submitVenueForReview({ tenantId: venue.tenantId, actorUserId: user.id }, id);
  });

  app.post('/v1/venues/:id/close', { preHandler: requireAuth }, async (req) => {
    const { id } = req.params as { id: string };
    const venue = await getVenueById(id);
    if (!venue) throw new NotFound('Venue not found', 'venue_not_found');
    const user = await currentUser(req);
    const ctx = await requireTenantMembership(user.id, venue.tenantId);
    assertCap(ctx, 'venues.write');
    return closeVenue({ tenantId: venue.tenantId, actorUserId: user.id }, id);
  });

  app.post('/v1/venues/:id/reopen', { preHandler: requireAuth }, async (req) => {
    const { id } = req.params as { id: string };
    const venue = await getVenueById(id);
    if (!venue) throw new NotFound('Venue not found', 'venue_not_found');
    const user = await currentUser(req);
    const ctx = await requireTenantMembership(user.id, venue.tenantId);
    assertCap(ctx, 'venues.write');
    return reopenVenue({ tenantId: venue.tenantId, actorUserId: user.id }, id);
  });
};
