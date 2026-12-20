import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import { BadRequest, NotFound } from '../lib/errors.js';
import { withIdempotency } from '../lib/idempotency.js';
import { currentUser } from '../middleware/current_user.js';
import { requireAuth } from '../middleware/require_auth.js';
import { assertCap } from '../middleware/require_cap.js';
import { requireTenantMembership } from '../middleware/tenant_context.js';
import {
  MAX_LINES_PER_EVENT_BOOKING,
  MAX_SLOTS_PER_BOOKING,
  MAX_TICKETS_PER_LINE,
} from '../lib/booking_limits.js';
import { withAccessCodeAttempt } from '../lib/access_code_attempts.js';
import { perIdentityRateLimit } from '../lib/rate_limit.js';
import { getArenaById } from '../services/arena_service.js';
import { getVenueById } from '../services/venue_service.js';
import { getBookingById } from '../services/inventory_service.js';
import {
  bookEvent,
  bookSlots,
  prepareOnlineBookingWithPayment,
} from '../services/booking_service.js';
import { getBookingDetail, listBookings } from '../services/bookings_read_service.js';
import { assertEventBookable } from '../services/consumer_service.js';
import { eq } from 'drizzle-orm';
import { db } from '../db/client.js';
import { slots } from '../db/schema/index.js';

const bookSlotsSchema = z.object({
  slotIds: z.array(z.string().uuid()).min(1).max(MAX_SLOTS_PER_BOOKING),
  customer: z.object({
    name: z.string().min(1),
    contact: z.string().min(1),
    note: z.string().optional(),
  }),
  // Phase 12: when 'razorpay_route', the request creates a pending booking +
  // Razorpay Route order and returns the order id for the client checkout.
  // Default 'external' keeps the walk-in path the existing tests exercise.
  paymentMethod: z.enum(['external', 'razorpay_route']).optional().default('external'),
});

const bookEventSchema = z.object({
  customer: z
    .object({
      name: z.string().optional(),
      contact: z.string().optional(),
      note: z.string().optional(),
    })
    .optional(),
  lines: z
    .array(
      z.object({
        tierId: z.string().uuid(),
        quantity: z.number().int().min(1).max(MAX_TICKETS_PER_LINE),
      }),
    )
    .min(1)
    .max(MAX_LINES_PER_EVENT_BOOKING),
  /** Needed for an invite-only (access_code) event, unless the caller is on
   *  the organiser's team. */
  accessCode: z.string().trim().min(1).max(64).optional(),
});

const listBookingsQuerySchema = z.object({
  from: z.string().datetime(),
  to: z.string().datetime(),
  arenaId: z.string().uuid().optional(),
  status: z.enum(['pending', 'confirmed', 'cancelled', 'completed', 'no_show']).optional(),
  q: z.string().optional(),
});

export const bookingRoutes: FastifyPluginAsync = async (app) => {
  // Multi-slot walk-in booking (Channel D): created confirmed, paid externally.
  app.post('/v1/bookings', { preHandler: requireAuth }, async (req, reply) => {
    const idemKey = req.headers['idempotency-key'];
    if (typeof idemKey !== 'string' || idemKey.length < 8) {
      throw new BadRequest('Idempotency-Key header required', 'idempotency_key_required');
    }

    const parsed = bookSlotsSchema.safeParse(req.body);
    if (!parsed.success) {
      throw new BadRequest('Invalid booking payload', 'bad_request', { issues: parsed.error.issues });
    }
    const { slotIds, customer, paymentMethod } = parsed.data;

    // Resolve venue/tenant from the first slot
    const firstSlotRows = await db
      .select()
      .from(slots)
      .where(eq(slots.id, slotIds[0]!))
      .limit(1);

    if (firstSlotRows.length === 0) throw new NotFound('Slot not found', 'slot_not_found');

    const arena = await getArenaById(firstSlotRows[0]!.arenaId);
    if (!arena) throw new NotFound('Arena not found', 'arena_not_found');

    const venue = await getVenueById(arena.venueId);
    if (!venue) throw new NotFound('Venue not found', 'venue_not_found');

    const user = await currentUser(req);
    const { tenantId } = venue;
    const ctx = await requireTenantMembership(user.id, tenantId);
    assertCap(ctx, 'bookings.create');

    if (paymentMethod === 'razorpay_route') {
      const result = await withIdempotency(idemKey, tenantId, async () => ({
        status: 201,
        body: await prepareOnlineBookingWithPayment(
          { tenantId, actorUserId: user.id },
          venue.id,
          {
            slotIds,
            customerName: customer.name,
            customerContact: customer.contact,
            note: customer.note ?? null,
          },
        ),
      }));
      return reply.status(result.status).send(result.body);
    }

    const result = await withIdempotency(idemKey, tenantId, async () => ({
      status: 201,
      body: await bookSlots(
        { tenantId, actorUserId: user.id },
        venue.id,
        {
          slotIds,
          customerName: customer.name,
          customerContact: customer.contact,
          note: customer.note ?? null,
        },
      ),
    }));

    return reply.status(result.status).send(result.body);
  });

  // List a venue's bookings overlapping a [from,to) window, with optional filters.
  app.get('/v1/venues/:venueId/bookings', { preHandler: requireAuth }, async (req) => {
    const { venueId } = req.params as { venueId: string };
    const parsed = listBookingsQuerySchema.safeParse(req.query);
    if (!parsed.success) {
      throw new BadRequest('Invalid bookings query', 'bad_request', { issues: parsed.error.issues });
    }
    const venue = await getVenueById(venueId);
    if (!venue) throw new NotFound('Venue not found', 'venue_not_found');
    const user = await currentUser(req);
    await requireTenantMembership(user.id, venue.tenantId);

    const { from, to, arenaId, status, q } = parsed.data;
    return listBookings(venue.tenantId, venueId, {
      fromIso: from,
      toIso: to,
      ...(arenaId !== undefined ? { arenaId } : {}),
      ...(status !== undefined ? { status } : {}),
      ...(q !== undefined ? { q } : {}),
    });
  });

  // Single booking detail (with its non-deleted slots).
  app.get('/v1/bookings/:id', { preHandler: requireAuth }, async (req) => {
    const { id } = req.params as { id: string };
    const booking = await getBookingById(id);
    if (!booking) throw new NotFound('Booking not found', 'booking_not_found');
    const user = await currentUser(req);
    await requireTenantMembership(user.id, booking.tenantId);
    return getBookingDetail(booking.tenantId, id);
  });

  // Cancel route lives in routes/cancellations.ts (Phase 14) — handles both
  // walk-in and paid bookings via the cancellation engine.

  // Book a published event (Phase 15). Open to any authenticated user — the
  // tenant scope comes from the event row, not the caller — on the same on-sale
  // rules as /v1/consumer/events/:eventId/book. (The Flutter partner app records
  // door registrations through here.)
  app.post('/v1/events/:eventId/book', { preHandler: [requireAuth, perIdentityRateLimit(app)] }, async (req) => {
    const { eventId } = req.params as { eventId: string };
    const user = await currentUser(req);
    const parsed = bookEventSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      throw new BadRequest('Invalid event booking payload', 'bad_request', {
        issues: parsed.error.issues,
      });
    }
    // An invite-only event needs its code here too, so this route is no way
    // round the gate; the organiser's own team (the door desk) is exempt.
    // Wrong codes are counted per caller per event.
    await withAccessCodeAttempt(req, eventId, parsed.data.accessCode, () =>
      assertEventBookable(eventId, {
        accessCode: parsed.data.accessCode,
        userId: user.id,
        staffUserId: user.id,
      }),
    );
    return bookEvent(
      eventId,
      {
        userId: user.id,
        name: parsed.data.customer?.name ?? null,
        contact: parsed.data.customer?.contact ?? null,
        note: parsed.data.customer?.note ?? null,
      },
      null,
      parsed.data.lines,
    );
  });
};

