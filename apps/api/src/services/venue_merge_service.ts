/**
 * Merge two venue records of one organisation that are the same real place
 * (a gym that added "The Gym Courts" and "The Gym Climbing" separately).
 *
 * Everything at the retired venue moves to the surviving one, and the retired
 * row stays, closed, with `merged_into_venue_id` pointing at the survivor so
 * old links keep working ({@link resolveMergedVenueId}). Run by Circls through
 * scripts/merge_venues.ts; there is no partner-facing way to do it.
 *
 * Court takings are filed by venue id in payouts (services/item_key.ts), so a
 * venue that has ever sold a slot can't be the one retired: its paid-out
 * bookings would stop matching their payout lines and read as unpaid. Keep
 * the venue with the courts, and retire the other.
 *
 * Two things a merge would change for customers are refused rather than done
 * quietly: a closed or unapproved venue's listings going on sale because the
 * survivor is live, and a venue-wide coupon coming to cover the other venue's
 * things too (unless `widenCoupons` says that is meant).
 *
 * Rows written while it runs follow it: see services/current_venue.ts.
 */
import { and, eq, gt, inArray, isNull, ne, or, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import {
  arenas,
  bookings,
  coupons,
  eventChangeRequests,
  events,
  memberships,
  payoutItems,
  userFeedback,
  venueImages,
  venues,
  wishlistItems,
} from '../db/schema/index.js';
import { writeSystemAudit } from '../lib/audit.js';
import { BadRequest, Conflict, NotFound } from '../lib/errors.js';
import { normalizeCountry } from '../lib/geocoding/gazetteer.js';

export interface MergeVenuesInput {
  /** The venue to retire. */
  fromId: string;
  /** The venue that keeps its id and takes everything over. */
  intoId: string;
  /** The Circls team member doing it, for the audit log; null = a system change. */
  actorUserId?: string | null;
  /** Work out what would move, then undo it all. */
  dryRun?: boolean;
  /** Go ahead though venue-wide coupons will cover the combined venue. */
  widenCoupons?: boolean;
}

/** How many rows moved to the surviving venue. */
export interface MergeVenuesMoved {
  arenas: number;
  events: number;
  memberships: number;
  bookings: number;
  photos: number;
  ratings: number;
  coupons: number;
  changeRequests: number;
  wishlistLikes: number;
}

/** A venue-wide coupon that will cover both venues' things once merged. */
export interface WidenedCoupon {
  code: string;
  /** The venue it covers today. */
  venue: string;
  status: string;
}

export interface MergeVenuesResult {
  from: { id: string; name: string };
  into: { id: string; name: string };
  moved: MergeVenuesMoved;
  widenedCoupons: WidenedCoupon[];
  applied: boolean;
}

/** Thrown to roll a dry run back; carries what it found. */
class DryRun extends Error {
  constructor(readonly result: MergeVenuesResult) {
    super('dry run');
  }
}

export async function mergeVenues(input: MergeVenuesInput): Promise<MergeVenuesResult> {
  const { fromId, intoId } = input;
  if (fromId === intoId) throw new BadRequest('A venue cannot be merged into itself', 'bad_request');
  try {
    return await db.transaction(async (tx) => {
      // What the venue holds is locked before the venue itself: a booking or
      // an edit takes its event (or plan, arena, request) first and the venue
      // second (currentVenueId), and the same order here can't deadlock. "No key
      // update" leaves the foreign-key checks of rows being inserted alone.
      await tx
        .select({ id: eventChangeRequests.id })
        .from(eventChangeRequests)
        .where(and(eq(eventChangeRequests.status, 'pending'), sql`${eventChangeRequests.patch}->>'venueId' = ${fromId}`))
        .for('no key update');
      for (const t of [events, memberships, arenas] as const) {
        await tx.select({ id: t.id }).from(t).where(eq(t.venueId, fromId)).orderBy(t.id).for('no key update');
      }
      // One order for both rows, so two merges can't deadlock.
      const rows = await tx
        .select()
        .from(venues)
        .where(inArray(venues.id, [fromId, intoId]))
        .orderBy(venues.id)
        .for('update');
      const from = rows.find((v) => v.id === fromId);
      const into = rows.find((v) => v.id === intoId);
      if (!from || !into) throw new NotFound('Venue not found', 'venue_not_found');
      if (from.tenantId !== into.tenantId) {
        throw new Conflict('The venues belong to different organisations', 'venue_merge_other_tenant');
      }
      if (from.mergedIntoVenueId || into.mergedIntoVenueId) {
        throw new Conflict('One of these venues has already been merged', 'venue_already_merged');
      }
      // Slots are laid out in the venue's time, and prices are in its
      // country's currency: neither survives a move to a different one.
      if (from.tzName !== into.tzName) {
        throw new Conflict('The venues are in different timezones', 'venue_merge_timezone');
      }
      const fromCountry = normalizeCountry(from.country);
      const intoCountry = normalizeCountry(into.country);
      if (fromCountry !== intoCountry) {
        throw new Conflict('The venues are in different countries, or one has none set', 'venue_merge_country');
      }
      // Everything moved takes on the surviving venue's visibility.
      if (from.status === 'active' && into.status !== 'active') {
        throw new Conflict('The surviving venue is not live, so this would hide live listings', 'venue_merge_not_live', {
          status: into.status,
        });
      }
      // Closing a venue leaves its plans, arenas and events as they were, only
      // out of sight. Under another venue they would be back on sale.
      if (from.status !== 'active') {
        const hidden = {
          arenas: await tx.$count(arenas, and(eq(arenas.venueId, fromId), eq(arenas.status, 'active'))),
          memberships: await tx.$count(
            memberships,
            and(eq(memberships.venueId, fromId), eq(memberships.status, 'active')),
          ),
          events: await tx.$count(
            events,
            and(eq(events.venueId, fromId), eq(events.status, 'published'), gt(events.endsAt, sql`now()`)),
          ),
        };
        if (hidden.arenas + hidden.memberships + hidden.events > 0) {
          throw new Conflict(
            `${from.name} is not live, but it has listings that would go on sale after the merge (${hidden.arenas} arenas, ${hidden.memberships} memberships, ${hidden.events} upcoming events). Close, deactivate or cancel them first, or reopen the venue if they should be on sale.`,
            'venue_merge_would_publish',
            { status: from.status, ...hidden },
          );
        }
      }
      const [slotBooking] = await tx
        .select({ id: bookings.id })
        .from(bookings)
        .where(and(eq(bookings.venueId, fromId), eq(bookings.itemType, 'slot')))
        .limit(1);
      const [payoutLine] = await tx
        .select({ id: payoutItems.id })
        .from(payoutItems)
        .where(and(eq(payoutItems.itemType, 'slot'), eq(payoutItems.itemId, fromId)))
        .limit(1);
      if (slotBooking || payoutLine) {
        throw new Conflict(
          'The venue to retire has court bookings, which payouts file under its id. Retire the other one instead.',
          'venue_merge_has_court_bookings',
        );
      }

      const venueCoupons = await tx
        .select({ code: coupons.code, scopeId: coupons.scopeId, status: coupons.status })
        .from(coupons)
        .where(
          and(
            eq(coupons.scopeType, 'venue'),
            inArray(coupons.scopeId, [fromId, intoId]),
            ne(coupons.status, 'expired'),
            or(isNull(coupons.validUntil), gt(coupons.validUntil, sql`now()`)),
          ),
        );
      const widenedCoupons: WidenedCoupon[] = venueCoupons.map((c) => ({
        code: c.code,
        venue: c.scopeId === fromId ? from.name : into.name,
        status: c.status,
      }));
      if (widenedCoupons.length > 0 && !input.dryRun && !input.widenCoupons) {
        throw new Conflict(
          `These venue coupons would cover everything at the combined venue: ${widenedCoupons.map((c) => `${c.code} (${c.venue})`).join(', ')}. Check with the partner first.`,
          'venue_merge_widens_coupons',
          { coupons: widenedCoupons },
        );
      }

      const to = { venueId: intoId };
      const moved = {
        arenas: (await tx.update(arenas).set(to).where(eq(arenas.venueId, fromId)).returning({ id: arenas.id })).length,
        events: (await tx.update(events).set(to).where(eq(events.venueId, fromId)).returning({ id: events.id })).length,
        memberships: (
          await tx.update(memberships).set(to).where(eq(memberships.venueId, fromId)).returning({ id: memberships.id })
        ).length,
        bookings: (
          await tx.update(bookings).set(to).where(eq(bookings.venueId, fromId)).returning({ id: bookings.id })
        ).length,
        // After the survivor's own, so its cover photo stays the cover.
        photos: (
          await tx
            .update(venueImages)
            .set({
              ...to,
              position: sql`${venueImages.position} + (select coalesce(max(i.position) + 1, 0) from venue_images i where i.venue_id = ${intoId}::uuid)`,
            })
            .where(eq(venueImages.venueId, fromId))
            .returning({ id: venueImages.id })
        ).length,
        ratings: (
          await tx.update(userFeedback).set(to).where(eq(userFeedback.venueId, fromId)).returning({ id: userFeedback.id })
        ).length,
        coupons: (
          await tx
            .update(coupons)
            .set({ scopeId: intoId })
            .where(and(eq(coupons.scopeType, 'venue'), eq(coupons.scopeId, fromId)))
            .returning({ id: coupons.id })
        ).length,
        // A live event's pending request to move there must still be approvable.
        changeRequests: (
          await tx
            .update(eventChangeRequests)
            .set({ patch: sql`jsonb_set(${eventChangeRequests.patch}, '{venueId}', to_jsonb(${intoId}::text))` })
            .where(
              and(eq(eventChangeRequests.status, 'pending'), sql`${eventChangeRequests.patch}->>'venueId' = ${fromId}`),
            )
            .returning({ id: eventChangeRequests.id })
        ).length,
        wishlistLikes: 0,
      } satisfies MergeVenuesMoved;

      // Someone may have liked both, and a like is one row per person per item.
      await tx.execute(sql`
        insert into wishlist_items (user_id, item_type, item_id, created_at)
        select user_id, item_type, ${intoId}::uuid, created_at
          from wishlist_items
         where item_type = 'venue' and item_id = ${fromId}::uuid
        on conflict do nothing
      `);
      moved.wishlistLikes = (
        await tx
          .delete(wishlistItems)
          .where(and(eq(wishlistItems.itemType, 'venue'), eq(wishlistItems.itemId, fromId)))
          .returning({ userId: wishlistItems.userId })
      ).length;

      // Old links to anything merged into the retired venue go straight on.
      await tx.update(venues).set({ mergedIntoVenueId: intoId }).where(eq(venues.mergedIntoVenueId, fromId));
      await tx
        .update(venues)
        .set({ status: 'suspended', statusBeforeClose: null, mergedIntoVenueId: intoId })
        .where(eq(venues.id, fromId));

      await writeSystemAudit(
        tx,
        { tenantId: from.tenantId, actorUserId: input.actorUserId ?? null },
        'venue.merged',
        'venue',
        fromId,
        { name: from.name, status: from.status },
        { mergedIntoVenueId: intoId, mergedInto: into.name, moved },
      );

      const result: MergeVenuesResult = {
        from: { id: from.id, name: from.name },
        into: { id: into.id, name: into.name },
        moved,
        widenedCoupons,
        applied: !input.dryRun,
      };
      if (input.dryRun) throw new DryRun(result);
      return result;
    });
  } catch (err) {
    if (err instanceof DryRun) return err.result;
    throw err;
  }
}

/** The venue an id stands for now: the surviving one when it was merged, else itself. */
export async function resolveMergedVenueId(venueId: string): Promise<string> {
  const [row] = await db
    .select({ mergedInto: venues.mergedIntoVenueId })
    .from(venues)
    .where(eq(venues.id, venueId))
    .limit(1);
  return row?.mergedInto ?? venueId;
}
