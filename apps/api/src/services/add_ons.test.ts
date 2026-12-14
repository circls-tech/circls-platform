import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closeDb, db, pingDb } from '../db/client.js';
import { bookings, events, tenants, users, venues } from '../db/schema/index.js';
import { bookEvent } from './booking_service.js';
import { getMyBookingDetail, getPublicEventById } from './consumer_service.js';
import { priceItem } from './coupon_service.js';
import { createEvent, getEvent, listEventBookings, regroupEventTiers, updateEvent } from './events_service.js';
import { approveChangeRequest, createChangeRequest } from './event_change_requests_service.js';
import { listTiers } from './event_tiers_service.js';
import { createMembership, getMembership, purchaseMembership } from './memberships_service.js';

const runIntegration = Boolean(process.env.RUN_INTEGRATION);

const addOn = (o: { name: string; pricePaise: number } & Record<string, unknown>) => ({
  description: null,
  stock: null,
  maxPerOrder: null,
  tierIndexes: null,
  ...o,
});

/**
 * Add-ons on events and memberships: how they are stored against the
 * listing's tiers, what customers see, what a purchase may hold and pays, and
 * where a booking's add-ons show afterwards.
 */
describe.skipIf(!runIntegration)('add-ons', () => {
  let tenantId: string;
  let venueId: string;
  let userId: string;
  const ctx = () => ({ tenantId, actorUserId: userId });
  const stamp = Date.now();

  beforeAll(async () => {
    await pingDb();
    const [u] = await db.insert(users).values({ firebaseUid: `addon-${stamp}`, email: `addon-${stamp}@test.x` }).returning();
    userId = u!.id;
    const [t] = await db.insert(tenants).values({ name: 'AddOn Co', slug: `addon-${stamp}`, status: 'active' }).returning();
    tenantId = t!.id;
    const [v] = await db
      .insert(venues)
      .values({ tenantId, name: 'AddOn Venue', tzName: 'Asia/Kolkata', status: 'active' })
      .returning();
    venueId = v!.id;
  });

  afterAll(async () => {
    await closeDb();
  });

  async function liveEvent(addOns: ReturnType<typeof addOn>[]) {
    const ev = await createEvent(ctx(), {
      tenantId,
      venueId,
      name: `Add-on event ${Math.random()}`,
      startsAt: new Date('2032-06-01T08:00:00Z'),
      endsAt: new Date('2032-06-01T18:00:00Z'),
      tiers: [
        { name: 'Spectator', pricePaise: 0 },
        { name: 'Player', pricePaise: 0 },
      ],
      addOns,
    });
    await db.update(events).set({ status: 'published' }).where(eq(events.id, ev.id));
    const [spectator, player] = await listTiers(db, ev.id);
    const full = await getEvent(ev.id, tenantId);
    return { ev, spectator: spectator!, player: player!, addOns: full!.addOns };
  }

  it('stores an add-on against the tiers it is offered with, and shows it to customers', async () => {
    const { ev, player, addOns } = await liveEvent([
      addOn({ name: 'Shoe rental', pricePaise: 5000, tierIndexes: [1], stock: 10, maxPerOrder: 4 }),
    ]);
    expect(addOns).toHaveLength(1);
    expect(addOns[0]).toMatchObject({ name: 'Shoe rental', tierIds: [player.id], sold: 0, remaining: 10 });
    const pub = await getPublicEventById(ev.id);
    expect(pub!.addOns).toEqual([
      expect.objectContaining({ name: 'Shoe rental', pricePaise: 5000, remaining: 10, maxPerOrder: 4, tierIds: [player.id] }),
    ]);
  });

  it('prices add-ons into the base and refuses ones not offered, over the cap, or sold out', async () => {
    const { ev, spectator, player, addOns } = await liveEvent([
      addOn({ name: 'Shoes', pricePaise: 5000, tierIndexes: [1], stock: 2, maxPerOrder: 2 }),
    ]);
    const shoes = addOns[0]!.id;
    const priced = await priceItem({
      itemType: 'event',
      eventId: ev.id,
      lines: [{ tierId: player.id, quantity: 1 }],
      addOns: [{ addOnId: shoes, quantity: 2 }],
    });
    expect(priced.basePaise).toBe(10000);

    await expect(
      bookEvent(ev.id, { userId }, null, [{ tierId: spectator.id, quantity: 1 }], [], [{ addOnId: shoes, quantity: 1 }]),
    ).rejects.toMatchObject({ code: 'add_on_not_offered' });
    await expect(
      bookEvent(ev.id, { userId }, null, [{ tierId: player.id, quantity: 1 }], [], [{ addOnId: shoes, quantity: 3 }]),
    ).rejects.toMatchObject({ code: 'add_on_max_per_order' });

    // Two in stock: the first booking takes both, so the next is refused.
    const first = await bookEvent(ev.id, { userId, name: 'First' }, null, [{ tierId: player.id, quantity: 1 }], [], [
      { addOnId: shoes, quantity: 2 },
    ]);
    expect(first.booking.basePaise).toBe(10000);
    await expect(
      bookEvent(ev.id, { userId }, null, [{ tierId: player.id, quantity: 1 }], [], [{ addOnId: shoes, quantity: 1 }]),
    ).rejects.toMatchObject({ code: 'add_on_sold_out' });

    // A cancelled booking gives its add-ons back.
    await db.update(bookings).set({ status: 'cancelled' }).where(eq(bookings.id, first.booking.id));
    const again = await priceItem({
      itemType: 'event',
      eventId: ev.id,
      lines: [{ tierId: player.id, quantity: 1 }],
      addOns: [{ addOnId: shoes, quantity: 1 }],
    });
    expect(again.basePaise).toBe(5000);
  });

  it('shows what a booking bought to the customer and the partner', async () => {
    const { ev, spectator, addOns } = await liveEvent([addOn({ name: 'Towel', pricePaise: 0 })]);
    const res = await bookEvent(ev.id, { userId, name: 'Towel taker' }, null, [{ tierId: spectator.id, quantity: 1 }], [], [
      { addOnId: addOns[0]!.id, quantity: 2 },
    ]);
    const detail = await getMyBookingDetail(userId, res.booking.id);
    expect(detail.addOns).toEqual([{ name: 'Towel', quantity: 2, unitPricePaise: 0 }]);
    const regs = await listEventBookings(tenantId, ev.id);
    expect(regs.find((r) => r.id === res.booking.id)!.addOns).toEqual([{ name: 'Towel', quantity: 2 }]);
  });

  it('keeps an add-on’s sales across an edit and refuses stock below them', async () => {
    const ev = await createEvent(ctx(), {
      tenantId,
      venueId,
      name: 'Draft add-ons',
      startsAt: new Date('2032-06-01T08:00:00Z'),
      endsAt: new Date('2032-06-01T18:00:00Z'),
      tiers: [{ name: 'Only', pricePaise: 0 }],
      addOns: [addOn({ name: 'Racquet', pricePaise: 1000, stock: 5 })],
    });
    const [racquet] = (await getEvent(ev.id, tenantId))!.addOns;
    await db.update(events).set({ status: 'published' }).where(eq(events.id, ev.id));
    const [only] = await listTiers(db, ev.id);
    await bookEvent(ev.id, { userId, name: 'R' }, null, [{ tierId: only!.id, quantity: 1 }], [], [
      { addOnId: racquet!.id, quantity: 3 },
    ]).catch(() => undefined); // paid: stays pending, which still holds the stock
    await db.update(events).set({ status: 'draft' }).where(eq(events.id, ev.id));
    await expect(
      updateEvent(ctx(), ev.id, { addOns: [addOn({ id: racquet!.id, name: 'Racquet', pricePaise: 1000, stock: 2 })] }),
    ).rejects.toMatchObject({ code: 'add_on_stock_below_sold' });
    await updateEvent(ctx(), ev.id, { addOns: [addOn({ id: racquet!.id, name: 'Racquet hire', pricePaise: 1200, stock: 4 })] });
    const [after] = (await getEvent(ev.id, tenantId))!.addOns;
    expect(after).toMatchObject({ id: racquet!.id, name: 'Racquet hire', sold: 3, remaining: 1 });
  });

  it('sells add-ons with membership passes, on a booking even when everything is free', async () => {
    const m = await createMembership({
      tenantId,
      actorUserId: userId,
      name: `Add-on plan ${stamp}`,
      tiers: [
        { name: 'Day', pricePaise: 0, durationDays: 1, capacity: null },
        { name: 'Month', pricePaise: 0, durationDays: 30, capacity: null },
      ],
      addOns: [addOn({ name: 'Locker', pricePaise: 0, tierIndexes: [1] })],
    });
    const full = await getMembership(m.id, tenantId);
    const locker = full!.addOns![0]!;
    const [day, month] = full!.tiers;
    expect(locker.tierIds).toEqual([month!.id]);
    await expect(
      purchaseMembership({ membershipId: m.id, userId, membershipTierId: day!.id, addOns: [{ addOnId: locker.id, quantity: 1 }] }),
    ).rejects.toMatchObject({ code: 'add_on_not_offered' });
    await purchaseMembership({ membershipId: m.id, userId, membershipTierId: month!.id, addOns: [{ addOnId: locker.id, quantity: 1 }] });
    const rows = (await db.execute(sql`
      select ba.quantity from booking_add_ons ba join add_ons a on a.id = ba.add_on_id where a.id = ${locker.id}
    `)) as unknown as { quantity: number }[];
    expect(rows.map((r) => r.quantity)).toEqual([1]);
  });

  it('keeps a change request’s add-on on the tier it named after the tiers are reordered', async () => {
    const { ev, spectator, player } = await liveEvent([]);
    const row = await createChangeRequest(ctx(), ev.id, {
      tiers: [
        { id: spectator.id, name: 'Spectator', pricePaise: 0 },
        { id: player.id, name: 'Player', pricePaise: 0 },
      ],
      addOns: [addOn({ name: 'Cushion', pricePaise: 100, tierIndexes: [0] })],
    });
    // Before approval the partner puts Player first in the Sub-events panel.
    await regroupEventTiers(ctx(), ev.id, {
      tierGroups: [],
      tiers: [
        { id: player.id, groupKey: null },
        { id: spectator.id, groupKey: null },
      ],
    });
    await approveChangeRequest({ id: row.id, actorUserId: userId });
    const full = await getEvent(ev.id, tenantId);
    expect(full!.tiers.map((t) => t.name)).toEqual(['Player', 'Spectator']);
    expect(full!.addOns[0]!.tierIds).toEqual([spectator.id]);
  });
});
