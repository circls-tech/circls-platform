/**
 * Ticket-tier service. Tiers belong to an event; per-tier sold counts come from
 * event_booking_tickets. Writes are replace-all and only valid while the event
 * is draft (the caller — events_service — enforces draft). All write helpers take
 * a transaction handle so they compose inside the event create/update tx.
 */
import { and, eq, inArray, isNull, notInArray, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { eventBookingTickets } from '../db/schema/event_booking_tickets.js';
import { eventTicketTiers, type EventTicketTier } from '../db/schema/event_ticket_tiers.js';
import { events } from '../db/schema/events.js';
import { bookings } from '../db/schema/bookings.js';
import type { QrTicketConfig } from '../db/schema/qr_ticket_config.js';
import { BadRequest, Conflict } from '../lib/errors.js';

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
type Database = typeof db | Tx;

export interface TierInput {
  name: string;
  description?: string | null;
  pricePaise: number;
  capacity?: number | null;
  /** Per-tier QR override: null/omitted = inherit the event's config;
   *  `{ enabled: false }` = off for this tier; enabled = custom rules. */
  qrTicketConfig?: QrTicketConfig | null;
  /** The sub-event (event `tierGroups` key) this tier sits under; null =
   *  ungrouped. Omitted on a live edit = keep the tier's current one. */
  groupKey?: string | null;
  /** When this tier runs, inside the event's window; both null = the whole
   *  event. Omitted on a live edit = keep the tier's current times. */
  startsAt?: Date | null;
  endsAt?: Date | null;
}

export interface TierWithRemaining extends EventTicketTier {
  sold: number;
  /** capacity - sold, or null when the tier is uncapped. */
  remaining: number | null;
}

/**
 * Rename, reorder or regroup an event's tiers into sub-events: every live
 * tier listed once, in display order, with its sub-event. Touches only each
 * tier's group and order, never a price, time or capacity, and keeps the ids,
 * so it is allowed on a live event.
 */
export async function regroupTiers(
  tx: Tx,
  eventId: string,
  order: readonly { id: string; groupKey: string | null }[],
): Promise<void> {
  const live = await listTiers(tx, eventId);
  const liveIds = new Set(live.map((t) => t.id));
  const sentIds = new Set(order.map((t) => t.id));
  if (sentIds.size !== order.length || sentIds.size !== liveIds.size || [...sentIds].some((id) => !liveIds.has(id))) {
    throw new BadRequest(
      "List every one of the event's ticket tiers exactly once",
      'event_tiers_mismatch',
      { expected: liveIds.size, received: order.length },
    );
  }
  for (const [i, t] of order.entries()) {
    await tx
      .update(eventTicketTiers)
      .set({ groupKey: t.groupKey, sortOrder: i })
      .where(eq(eventTicketTiers.id, t.id));
  }
}

/** Ungroup the live tiers whose sub-event is no longer among `keys`. */
export async function ungroupMissingTierKeys(tx: Tx, eventId: string, keys: readonly string[]): Promise<void> {
  await tx
    .update(eventTicketTiers)
    .set({ groupKey: null })
    .where(
      and(
        eq(eventTicketTiers.eventId, eventId),
        isNull(eventTicketTiers.deletedAt),
        keys.length > 0 ? notInArray(eventTicketTiers.groupKey, [...keys]) : sql`true`,
      ),
    );
}

/** Live (non-deleted) tiers for an event, ordered for display. */
export async function listTiers(database: Database, eventId: string): Promise<EventTicketTier[]> {
  return database
    .select()
    .from(eventTicketTiers)
    .where(and(eq(eventTicketTiers.eventId, eventId), isNull(eventTicketTiers.deletedAt)))
    .orderBy(eventTicketTiers.sortOrder, eventTicketTiers.createdAt);
}

/** Per-tier sold counts for the given tier ids (non-cancelled bookings only). */
export async function soldByTier(database: Database, tierIds: string[]): Promise<Map<string, number>> {
  if (tierIds.length === 0) return new Map();
  const rows = await database
    .select({
      tierId: eventBookingTickets.tierId,
      sold: sql<number>`coalesce(sum(${eventBookingTickets.quantity}), 0)::int`,
    })
    .from(eventBookingTickets)
    .innerJoin(bookings, eq(bookings.id, eventBookingTickets.bookingId))
    .where(and(inArray(eventBookingTickets.tierId, tierIds), sql`${bookings.status} <> 'cancelled'`))
    .groupBy(eventBookingTickets.tierId);
  const map = new Map<string, number>();
  for (const r of rows) map.set(r.tierId, r.sold);
  return map;
}

/** Live tiers enriched with sold/remaining (for consumer + partner reads). */
export async function listTiersWithRemaining(database: Database, eventId: string): Promise<TierWithRemaining[]> {
  const tiers = await listTiers(database, eventId);
  const sold = await soldByTier(database, tiers.map((t) => t.id));
  return tiers.map((t) => {
    const s = sold.get(t.id) ?? 0;
    return { ...t, sold: s, remaining: t.capacity == null ? null : Math.max(0, t.capacity - s) };
  });
}

/**
 * Replace an event's tiers (draft-only; caller enforces). Soft-deletes tiers no
 * longer present and inserts the provided set fresh. Draft-only means there are no
 * bookings yet, so a clean soft-delete + insert is safe. Returns the new live set.
 */
export async function replaceTiers(tx: Tx, eventId: string, tenantId: string, tiers: TierInput[]): Promise<EventTicketTier[]> {
  if (tiers.length === 0) {
    throw new BadRequest('An event needs at least one ticket tier', 'event_tiers_required');
  }
  await tx
    .update(eventTicketTiers)
    .set({ deletedAt: sql`now()` })
    .where(and(eq(eventTicketTiers.eventId, eventId), isNull(eventTicketTiers.deletedAt)));

  const inserted = await tx
    .insert(eventTicketTiers)
    .values(
      tiers.map((t, i) => ({
        eventId,
        tenantId,
        name: t.name,
        description: t.description ?? null,
        pricePaise: t.pricePaise,
        capacity: t.capacity ?? null,
        qrTicketConfig: t.qrTicketConfig ?? null,
        groupKey: t.groupKey ?? null,
        startsAt: t.startsAt ?? null,
        endsAt: t.endsAt ?? null,
        sortOrder: i,
      })),
    )
    .returning();

  const minPrice = Math.min(...tiers.map((t) => t.pricePaise));
  await tx.update(events).set({ pricePaise: minPrice }).where(eq(events.id, eventId));

  return inserted;
}

/** A tier row in an approved change request: `id` = update that live tier in
 *  place, no `id` = add a new tier. Live tiers absent from the set are removals. */
export interface LiveTierInput extends TierInput {
  id?: string;
}

/**
 * Apply an approved tier change to a PUBLISHED event. Unlike {@link replaceTiers}
 * this never regenerates ids — sold tickets reference tiers by id
 * (event_booking_tickets.tier_id), so live tiers are updated in place, new ones
 * inserted, and removals allowed only when nothing was sold. Capacity may
 * decrease (an admin approved it) but never below the tier's sold count.
 * Renames show up in past-registration displays too — tier names are read live.
 */
export async function applyLiveTiers(
  tx: Tx,
  eventId: string,
  tenantId: string,
  tiers: LiveTierInput[],
): Promise<EventTicketTier[]> {
  if (tiers.length === 0) {
    throw new BadRequest('An event needs at least one ticket tier', 'event_tiers_required');
  }

  const live = await listTiers(tx, eventId);
  const liveById = new Map(live.map((t) => [t.id, t]));
  const sold = await soldByTier(tx, live.map((t) => t.id));

  // Kept tiers keep their place: the order is set in the Sub-events panel,
  // which applies at once, so a change request filed before a reorder must
  // not undo it on approval. New tiers go after the existing ones.
  let nextSort = live.reduce((max, t) => Math.max(max, t.sortOrder), -1) + 1;
  const keptIds = new Set<string>();
  for (const t of tiers) {
    if (t.id) {
      const current = liveById.get(t.id);
      if (!current) throw new BadRequest('Unknown ticket tier for this event', 'bad_request', { tierId: t.id });
      keptIds.add(t.id);
      const capacity = t.capacity ?? null;
      const soldCount = sold.get(t.id) ?? 0;
      if (capacity !== null && capacity < soldCount) {
        throw new Conflict(
          'Tier capacity cannot go below tickets already sold',
          'tier_capacity_below_sold',
          { tierId: t.id, sold: soldCount, requested: capacity },
        );
      }
      await tx
        .update(eventTicketTiers)
        .set({
          name: t.name,
          description: t.description ?? null,
          pricePaise: t.pricePaise,
          capacity,
          qrTicketConfig: t.qrTicketConfig ?? null,
          ...(t.groupKey !== undefined ? { groupKey: t.groupKey } : {}),
          ...(t.startsAt !== undefined ? { startsAt: t.startsAt, endsAt: t.endsAt ?? null } : {}),
        })
        .where(eq(eventTicketTiers.id, t.id));
    } else {
      await tx.insert(eventTicketTiers).values({
        eventId,
        tenantId,
        name: t.name,
        description: t.description ?? null,
        pricePaise: t.pricePaise,
        capacity: t.capacity ?? null,
        qrTicketConfig: t.qrTicketConfig ?? null,
        groupKey: t.groupKey ?? null,
        startsAt: t.startsAt ?? null,
        endsAt: t.endsAt ?? null,
        sortOrder: nextSort++,
      });
    }
  }

  for (const t of live) {
    if (keptIds.has(t.id)) continue;
    const soldCount = sold.get(t.id) ?? 0;
    if (soldCount > 0) {
      throw new Conflict(
        'Cannot remove a tier that already has registrations',
        'tier_has_bookings',
        { tierId: t.id, sold: soldCount },
      );
    }
    await tx
      .update(eventTicketTiers)
      .set({ deletedAt: sql`now()` })
      .where(eq(eventTicketTiers.id, t.id));
  }

  const minPrice = Math.min(...tiers.map((t) => t.pricePaise));
  await tx.update(events).set({ pricePaise: minPrice }).where(eq(events.id, eventId));

  return listTiers(tx, eventId);
}
