import { eq, inArray } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { closeDb, db } from '../db/client.js';
import {
  arenas,
  auditLog,
  bookings,
  coupons,
  events,
  memberships,
  payoutItems,
  payouts,
  tenants,
  users,
  venueImages,
  venues,
  wishlistItems,
} from '../db/schema/index.js';
import { getPublicVenue, listPublicVenues } from './consumer_service.js';
import { mergeVenues, resolveMergedVenueId } from './venue_merge_service.js';
import { listVenues, reopenVenue } from './venue_service.js';

const tag = `merge-${Date.now()}`;
const address = { addressLine1: '15N Ambazari Road', city: 'Nagpur', country: 'India' };

describe.skipIf(!process.env.RUN_INTEGRATION)('mergeVenues', () => {
  let tenantId: string;
  let otherTenantId: string;
  let userIds: string[];
  let keep: string;
  let retire: string;

  const venue = async (name: string, over: Partial<typeof venues.$inferInsert> = {}) => {
    const [v] = await db
      .insert(venues)
      .values({ tenantId, name: `${name} ${tag}`, status: 'active', ...address, ...over })
      .returning();
    return v!.id;
  };

  beforeAll(async () => {
    const ts = await db
      .insert(tenants)
      .values([{ name: tag, slug: tag }, { name: `${tag} other`, slug: `${tag}-other` }])
      .returning();
    tenantId = ts[0]!.id;
    otherTenantId = ts[1]!.id;
    const us = await db
      .insert(users)
      .values([{ firebaseUid: `${tag}-1` }, { firebaseUid: `${tag}-2` }])
      .returning();
    userIds = us.map((u) => u.id);
  });

  beforeEach(async () => {
    keep = await venue('Courts');
    retire = await venue('Climbing');
  });

  afterAll(async () => {
    const ids = [tenantId, otherTenantId];
    const mine = db.select({ id: venues.id }).from(venues).where(inArray(venues.tenantId, ids));
    await db.delete(auditLog).where(inArray(auditLog.tenantId, ids));
    await db.delete(wishlistItems).where(inArray(wishlistItems.userId, userIds));
    await db.delete(coupons).where(inArray(coupons.tenantId, ids));
    await db.delete(bookings).where(inArray(bookings.tenantId, ids));
    await db.delete(events).where(inArray(events.tenantId, ids));
    await db.delete(memberships).where(inArray(memberships.tenantId, ids));
    await db.delete(arenas).where(inArray(arenas.venueId, mine));
    await db.update(venues).set({ mergedIntoVenueId: null }).where(inArray(venues.tenantId, ids));
    await db.delete(venues).where(inArray(venues.tenantId, ids));
    await db.delete(tenants).where(inArray(tenants.id, ids));
    await db.delete(users).where(inArray(users.id, userIds));
    await closeDb();
  });

  async function furnish() {
    const [court] = await db.insert(arenas).values({ venueId: keep, name: 'Court', status: 'active' }).returning();
    await db.insert(bookings).values({
      tenantId, venueId: keep, itemType: 'slot', slotArenaId: court!.id, channel: 'walkin',
      paymentMethod: 'external', status: 'confirmed',
      timeRange: '["2031-01-01T10:00:00Z","2031-01-01T11:00:00Z")',
    });
    const [plan] = await db
      .insert(memberships)
      .values({ tenantId, venueId: retire, name: 'Bouldering', durationDays: 30, status: 'active' })
      .returning();
    const [fest] = await db
      .insert(events)
      .values({
        tenantId, venueId: retire, name: 'Climb Fest', status: 'published',
        startsAt: new Date('2031-01-01T10:00:00Z'), endsAt: new Date('2031-01-01T12:00:00Z'),
      })
      .returning();
    const [ticket] = await db
      .insert(bookings)
      .values({
        tenantId, venueId: retire, itemType: 'event', channel: 'circls', paymentMethod: 'free',
        status: 'confirmed', itemData: { eventId: fest!.id },
      })
      .returning();
    await db.insert(venueImages).values([
      { venueId: keep, tenantId, storageKey: `${keep}/cover`, mimeType: 'image/jpeg', position: 0 },
      { venueId: retire, tenantId, storageKey: `${retire}/a`, mimeType: 'image/jpeg', position: 0 },
      { venueId: retire, tenantId, storageKey: `${retire}/b`, mimeType: 'image/jpeg', position: 1 },
    ]);
    const [coupon] = await db
      .insert(coupons)
      .values({
        ownerType: 'tenant', tenantId, code: `M${retire.slice(-8)}`, scopeType: 'venue', scopeId: retire,
        discountType: 'percent', discountValue: 1000,
      })
      .returning();
    await db.delete(wishlistItems).where(inArray(wishlistItems.userId, userIds));
    // One person liked both, the other only the venue being retired.
    await db.insert(wishlistItems).values([
      { userId: userIds[0]!, itemType: 'venue', itemId: keep },
      { userId: userIds[0]!, itemType: 'venue', itemId: retire },
      { userId: userIds[1]!, itemType: 'venue', itemId: retire },
    ]);
    return { plan: plan!.id, fest: fest!.id, ticket: ticket!.id, coupon: coupon!.id };
  }

  it('a dry run reports what would move and changes nothing', async () => {
    const ids = await furnish();
    const r = await mergeVenues({ fromId: retire, intoId: keep, dryRun: true });
    expect(r.applied).toBe(false);
    expect(r.moved).toMatchObject({ events: 1, memberships: 1, bookings: 1, photos: 2, coupons: 1, wishlistLikes: 2 });
    const [plan] = await db.select().from(memberships).where(eq(memberships.id, ids.plan));
    expect(plan!.venueId).toBe(retire);
    const [v] = await db.select().from(venues).where(eq(venues.id, retire));
    expect(v).toMatchObject({ status: 'active', mergedIntoVenueId: null });
    expect(await db.select().from(wishlistItems).where(eq(wishlistItems.itemId, retire))).toHaveLength(2);
  });

  it('moves everything, and the old id opens the surviving venue', async () => {
    const ids = await furnish();
    await mergeVenues({ fromId: retire, intoId: keep, actorUserId: userIds[0]! });

    const at = async (t: typeof memberships | typeof events | typeof bookings, id: string) =>
      (await db.select({ venueId: t.venueId }).from(t).where(eq(t.id, id)))[0]!.venueId;
    expect(await at(memberships, ids.plan)).toBe(keep);
    expect(await at(events, ids.fest)).toBe(keep);
    expect(await at(bookings, ids.ticket)).toBe(keep);
    const [coupon] = await db.select().from(coupons).where(eq(coupons.id, ids.coupon));
    expect(coupon!.scopeId).toBe(keep);

    const photos = await db.select().from(venueImages).where(eq(venueImages.venueId, keep)).orderBy(venueImages.position);
    expect(photos.map((p) => [p.storageKey, p.position])).toEqual([
      [`${keep}/cover`, 0], [`${retire}/a`, 1], [`${retire}/b`, 2],
    ]);
    const likes = await db.select().from(wishlistItems).where(inArray(wishlistItems.userId, userIds));
    expect(likes.map((l) => [l.userId, l.itemId]).sort()).toEqual(userIds.map((u) => [u, keep]).sort());

    expect(await resolveMergedVenueId(retire)).toBe(keep);
    expect(await resolveMergedVenueId(keep)).toBe(keep);
    expect(await getPublicVenue(retire)).toBeNull();
    expect((await listPublicVenues({ search: tag })).map((v) => v.id)).not.toContain(retire);
    expect((await listVenues(tenantId)).map((v) => v.id)).not.toContain(retire);
    await expect(reopenVenue({ tenantId, actorUserId: userIds[0]! }, retire)).rejects.toMatchObject({
      code: 'venue_merged',
    });
    const [audit] = await db.select().from(auditLog).where(eq(auditLog.entityId, retire));
    expect(audit).toMatchObject({ action: 'venue.merged', actorUserId: userIds[0] });
  });

  it('follows a venue merged twice straight to the last one', async () => {
    const last = await venue('Everything');
    await mergeVenues({ fromId: retire, intoId: keep });
    await mergeVenues({ fromId: keep, intoId: last });
    expect(await resolveMergedVenueId(retire)).toBe(last);
    await expect(mergeVenues({ fromId: retire, intoId: last })).rejects.toMatchObject({ code: 'venue_already_merged' });
  });

  it('won’t retire a venue that has court bookings', async () => {
    await furnish();
    await expect(mergeVenues({ fromId: keep, intoId: retire })).rejects.toMatchObject({
      code: 'venue_merge_has_court_bookings',
    });
  });

  it('refuses venues that aren’t the same organisation, time, country or liveness', async () => {
    const refused = async (over: Partial<typeof venues.$inferInsert>, code: string) =>
      expect(mergeVenues({ fromId: retire, intoId: await venue('Elsewhere', over) })).rejects.toMatchObject({ code });
    await refused({ tenantId: otherTenantId }, 'venue_merge_other_tenant');
    await refused({ tzName: 'America/New_York' }, 'venue_merge_timezone');
    await refused({ country: 'USA' }, 'venue_merge_country');
    await refused({ status: 'pending_review' }, 'venue_merge_not_live');
    await expect(mergeVenues({ fromId: retire, intoId: retire })).rejects.toMatchObject({ code: 'bad_request' });
  });

  it('won’t retire a venue that payouts have filed court money under', async () => {
    const [payout] = await db
      .insert(payouts)
      .values({ tenantId, provider: 'external', amountPaise: 100 })
      .returning();
    const [line] = await db
      .insert(payoutItems)
      .values({ payoutId: payout!.id, tenantId, itemType: 'slot', itemId: retire, amountPaise: 100 })
      .returning();
    await expect(mergeVenues({ fromId: retire, intoId: keep })).rejects.toMatchObject({
      code: 'venue_merge_has_court_bookings',
    });
    await db.delete(payoutItems).where(eq(payoutItems.id, line!.id));
    await db.delete(payouts).where(eq(payouts.id, payout!.id));
  });
});
