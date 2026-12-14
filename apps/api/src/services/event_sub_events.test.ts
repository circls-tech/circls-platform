import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closeDb, db, pingDb } from '../db/client.js';
import { eventTicketTiers, events, qrTickets, tenants, users, venues } from '../db/schema/index.js';
import { addExternalEventRegistration, bookEvent } from './booking_service.js';
import { getMyBookingDetail, getPublicEventById } from './consumer_service.js';
import {
  applyApprovedChangePatch,
  createEvent,
  getEvent,
  listEventBookings,
  regroupEventTiers,
  updateEvent,
} from './events_service.js';
import { listTiers } from './event_tiers_service.js';
import { approveChangeRequest, createChangeRequest } from './event_change_requests_service.js';
import { onBookingConfirmed } from './notification_hooks.js';

const runIntegration = Boolean(process.env.RUN_INTEGRATION);

const HOUR = 3600_000;
const QR_ON = { enabled: true, multiUse: false, maxScans: null, validFromOffsetMin: null, validUntilOffsetMin: null };
const GROUPS = [
  { key: 'a', name: 'Sub-event A', tagline: 'Morning singles' },
  { key: 'b', name: 'Sub-event B', tagline: null },
];

/**
 * Sub-events (tier groups on an event) and per-tier times: how they are
 * stored and checked, what customers see, the sell-by cutoff, and the
 * windows of the passes they issue.
 */
describe.skipIf(!runIntegration)('event sub-events and tier times', () => {
  let tenantId: string;
  let venueId: string;
  let userId: string;
  const ctx = () => ({ tenantId, actorUserId: userId });

  beforeAll(async () => {
    await pingDb();
    const [u] = await db
      .insert(users)
      .values({ firebaseUid: `subev-${Date.now()}`, email: `subev-${Date.now()}@test.x` })
      .returning();
    userId = u!.id;
    const [t] = await db
      .insert(tenants)
      .values({ name: 'SubEv Co', slug: `subev-${Date.now()}`, status: 'active' })
      .returning();
    tenantId = t!.id;
    const [v] = await db
      .insert(venues)
      .values({ tenantId, name: 'SubEv Venue', tzName: 'Asia/Kolkata', status: 'active' })
      .returning();
    venueId = v!.id;
  });

  afterAll(async () => {
    await db.execute(sql`delete from notifications where tenant_id = ${tenantId}`);
    await db.execute(sql`delete from audit_log where tenant_id = ${tenantId}`);
    await db.execute(sql`delete from qr_tickets where tenant_id = ${tenantId}`);
    await db.execute(
      sql`delete from event_booking_tickets where booking_id in (select id from bookings where tenant_id = ${tenantId})`,
    );
    await db.execute(sql`delete from payments where tenant_id = ${tenantId}`);
    await db.execute(sql`delete from bookings where tenant_id = ${tenantId}`);
    await db.execute(sql`delete from event_registration_questions where tenant_id = ${tenantId}`);
    await db.execute(sql`delete from event_ticket_tiers where tenant_id = ${tenantId}`);
    await db.execute(sql`delete from events where tenant_id = ${tenantId}`);
    await db.execute(sql`delete from venues where id = ${venueId}`);
    await db.execute(sql`delete from tenants where id = ${tenantId}`);
    await db.execute(sql`delete from users where id = ${userId}`);
    await closeDb();
  });

  const day = new Date('2032-06-01T00:00:00Z').getTime();
  const at = (h: number) => new Date(day + h * HOUR);

  it('stores sub-events and tier times, and shows them to customers', async () => {
    const ev = await createEvent(ctx(), {
      tenantId,
      venueId,
      name: 'Open day',
      startsAt: at(8),
      endsAt: at(18),
      tierGroups: GROUPS,
      tiers: [
        { name: 'Singles', pricePaise: 0, groupKey: 'a', startsAt: at(9), endsAt: at(11) },
        { name: 'Doubles', pricePaise: 0, groupKey: 'b', startsAt: at(14), endsAt: at(16) },
        { name: 'Spectator', pricePaise: 0 },
      ],
    });
    expect(ev.tierGroups).toEqual(GROUPS);
    await db.update(events).set({ status: 'published' }).where(eq(events.id, ev.id));

    const pub = await getPublicEventById(ev.id);
    expect(pub!.tierGroups.map((g) => g.key)).toEqual(['a', 'b']);
    const singles = pub!.tiers.find((t) => t.name === 'Singles')!;
    expect(singles).toMatchObject({ groupKey: 'a', startsAt: at(9), endsAt: at(11), ended: false });
    expect(pub!.tiers.find((t) => t.name === 'Spectator')).toMatchObject({ groupKey: null, startsAt: null });
  });

  it('refuses an unknown sub-event and a tier outside the event', async () => {
    const base = { tenantId, venueId, name: 'Bad', startsAt: at(8), endsAt: at(18), tierGroups: GROUPS };
    await expect(
      createEvent(ctx(), { ...base, tiers: [{ name: 'X', pricePaise: 0, groupKey: 'zzz' }] }),
    ).rejects.toMatchObject({ code: 'event_tier_group_unknown' });
    await expect(
      createEvent(ctx(), { ...base, tiers: [{ name: 'Late', pricePaise: 0, startsAt: at(17), endsAt: at(19) }] }),
    ).rejects.toMatchObject({ code: 'event_tier_outside_event' });
  });

  it('refuses moving a draft’s window so a tier no longer fits, and ungroups a removed sub-event', async () => {
    const ev = await createEvent(ctx(), {
      tenantId,
      venueId,
      name: 'Draft',
      startsAt: at(8),
      endsAt: at(18),
      tierGroups: GROUPS,
      tiers: [
        { name: 'Morning', pricePaise: 0, groupKey: 'a', startsAt: at(9), endsAt: at(11) },
        { name: 'Later', pricePaise: 0, groupKey: 'b' },
      ],
    });
    await expect(updateEvent(ctx(), ev.id, { startsAt: at(10) })).rejects.toMatchObject({
      code: 'event_tier_outside_event',
    });
    await updateEvent(ctx(), ev.id, { tierGroups: [GROUPS[0]!] });
    const tiers = await listTiers(db, ev.id);
    expect(tiers.map((t) => [t.name, t.groupKey])).toEqual([
      ['Morning', 'a'],
      ['Later', null],
    ]);
  });

  it('regroups a live event without touching its tiers', async () => {
    const ev = await createEvent(ctx(), {
      tenantId,
      venueId,
      name: 'Live regroup',
      startsAt: at(8),
      endsAt: at(18),
      tiers: [
        { name: 'One', pricePaise: 100 },
        { name: 'Two', pricePaise: 200 },
      ],
    });
    await db.update(events).set({ status: 'published' }).where(eq(events.id, ev.id));
    const [one, two] = await listTiers(db, ev.id);
    await regroupEventTiers(ctx(), ev.id, {
      tierGroups: GROUPS,
      tiers: [
        { id: two!.id, groupKey: 'b' },
        { id: one!.id, groupKey: 'a' },
      ],
    });
    const row = await getEvent(ev.id, tenantId);
    expect(row!.tierGroups).toEqual(GROUPS);
    expect(row!.tiers.map((t) => [t.id, t.groupKey, t.pricePaise])).toEqual([
      [two!.id, 'b', 200],
      [one!.id, 'a', 100],
    ]);
    await expect(
      regroupEventTiers(ctx(), ev.id, { tierGroups: GROUPS, tiers: [{ id: one!.id, groupKey: 'a' }] }),
    ).rejects.toMatchObject({ code: 'event_tiers_mismatch' });
  });

  it('stops selling a tier once it ends, issues passes for its own times, and lets the desk record it', async () => {
    // Running now: the morning tier ended an hour ago, the evening one is later.
    const now = Date.now();
    const [ev] = await db
      .insert(events)
      .values({
        tenantId,
        venueId,
        name: 'Running today',
        startsAt: new Date(now - 4 * HOUR),
        endsAt: new Date(now + 8 * HOUR),
        status: 'published',
        qrTicketConfig: QR_ON as never,
        tierGroups: GROUPS,
      })
      .returning();
    const [morning, evening] = await db
      .insert(eventTicketTiers)
      .values([
        { eventId: ev!.id, tenantId, name: 'Morning', pricePaise: 0, groupKey: 'a', startsAt: new Date(now - 3 * HOUR), endsAt: new Date(now - HOUR), sortOrder: 0 },
        { eventId: ev!.id, tenantId, name: 'Evening', pricePaise: 0, groupKey: 'b', startsAt: new Date(now + 2 * HOUR), endsAt: new Date(now + 4 * HOUR), sortOrder: 1 },
      ])
      .returning();

    await expect(
      bookEvent(ev!.id, { userId, name: 'Late' }, null, [{ tierId: morning!.id, quantity: 1 }]),
    ).rejects.toMatchObject({ code: 'event_tier_ended' });

    const pub = await getPublicEventById(ev!.id);
    expect(pub!.tiers.find((t) => t.id === morning!.id)!.ended).toBe(true);

    const res = await bookEvent(ev!.id, { userId, name: 'On time' }, null, [{ tierId: evening!.id, quantity: 2 }]);
    const passes = await db.select().from(qrTickets).where(eq(qrTickets.bookingId, res.booking.id));
    expect(passes).toHaveLength(2);
    for (const p of passes) {
      expect(p.eventTierId).toBe(evening!.id);
      expect(p.validUntil?.getTime()).toBe(evening!.endsAt!.getTime());
    }
    // Door staff see the sub-event first: two sub-events may each sell "Adult".
    expect(passes.map((p) => p.label).sort()).toEqual(['Sub-event B · Evening · 1 of 2', 'Sub-event B · Evening · 2 of 2']);

    // What the customer and the partner see about the booking.
    const detail = await getMyBookingDetail(userId, res.booking.id);
    expect(detail.event!.tickets).toEqual([
      { tierName: 'Evening', quantity: 2, groupName: 'Sub-event B', startsAt: evening!.startsAt!.toISOString(), endsAt: evening!.endsAt!.toISOString() },
    ]);
    const regs = await listEventBookings(tenantId, ev!.id);
    expect(regs[0]!.tickets[0]).toMatchObject({ tierId: evening!.id, groupKey: 'b' });

    // The desk can still record someone who came to the morning session.
    const desk = await addExternalEventRegistration(ctx(), ev!.id, {
      name: 'Paid at the door',
      lines: [{ tierId: morning!.id, quantity: 1 }],
    });
    expect(desk.bookingId).toBeTruthy();

    // An approved change to the evening tier's times moves its passes too.
    const later = { startsAt: new Date(now + 5 * HOUR), endsAt: new Date(now + 7 * HOUR) };
    await db.transaction(async (tx) => {
      const [fresh] = await tx.select().from(events).where(eq(events.id, ev!.id));
      await applyApprovedChangePatch(tx, ctx(), fresh!, {
        tiers: [
          { id: morning!.id, name: 'Morning', pricePaise: 0 },
          { id: evening!.id, name: 'Evening', pricePaise: 0, ...later },
        ] as never,
      });
    });
    const moved = await db.select().from(qrTickets).where(eq(qrTickets.bookingId, res.booking.id));
    for (const p of moved) expect(p.validUntil?.getTime()).toBe(later.endsAt.getTime());
    // The morning tier, sent without times, kept them.
    const [m] = await db.select().from(eventTicketTiers).where(eq(eventTicketTiers.id, morning!.id));
    expect(m!.endsAt?.getTime()).toBe(morning!.endsAt!.getTime());
  });

  async function liveTimedEvent(name: string) {
    const ev = await createEvent(ctx(), {
      tenantId,
      venueId,
      name,
      startsAt: at(8),
      endsAt: at(18),
      tierGroups: GROUPS,
      tiers: [
        { name: 'Morning', pricePaise: 0, groupKey: 'a', startsAt: at(9), endsAt: at(11) },
        { name: 'Day', pricePaise: 0, groupKey: 'b' },
      ],
    });
    await db.update(events).set({ status: 'published' }).where(eq(events.id, ev.id));
    const [morning, dayTier] = await listTiers(db, ev.id);
    return { ev, morning: morning!, dayTier: dayTier! };
  }

  it('refuses a change request that moves the dates past a timed tier, and takes one that moves both', async () => {
    const { ev, morning, dayTier } = await liveTimedEvent('Move dates');
    const nextDay = (h: number) => new Date(day + (24 + h) * HOUR).toISOString();
    await expect(
      createChangeRequest(ctx(), ev.id, { startsAt: nextDay(8), endsAt: nextDay(18) }),
    ).rejects.toMatchObject({ code: 'event_tier_outside_event' });
    const row = await createChangeRequest(ctx(), ev.id, {
      startsAt: nextDay(8),
      endsAt: nextDay(18),
      tiers: [
        { id: morning.id, name: 'Morning', pricePaise: 0, startsAt: nextDay(9), endsAt: nextDay(11) },
        { id: dayTier.id, name: 'Day', pricePaise: 0 },
      ],
    });
    await approveChangeRequest({ id: row.id, actorUserId: userId });
    const [m] = await listTiers(db, ev.id);
    expect(m!.startsAt!.toISOString()).toBe(nextDay(9));
  });

  it('keeps sub-event changes made while a change request waits, and ungroups a removed one', async () => {
    const { ev, morning, dayTier } = await liveTimedEvent('Regroup while pending');
    // Filed without sub-events: a reprice only.
    const row = await createChangeRequest(ctx(), ev.id, {
      tiers: [
        { id: morning.id, name: 'Morning', pricePaise: 500 },
        { id: dayTier.id, name: 'Day', pricePaise: 0 },
      ],
    });
    // Meanwhile the partner swaps the order and moves Morning to B.
    await regroupEventTiers(ctx(), ev.id, {
      tierGroups: GROUPS,
      tiers: [
        { id: dayTier.id, groupKey: 'b' },
        { id: morning.id, groupKey: 'b' },
      ],
    });
    await approveChangeRequest({ id: row.id, actorUserId: userId });
    const tiers = await listTiers(db, ev.id);
    expect(tiers.map((t) => [t.name, t.groupKey, t.pricePaise])).toEqual([
      ['Day', 'b', 0],
      ['Morning', 'b', 500],
    ]);

    // A request naming a sub-event removed before approval leaves the tier in none.
    const row2 = await createChangeRequest(ctx(), ev.id, {
      tiers: [
        { id: morning.id, name: 'Morning', pricePaise: 500, groupKey: 'a' },
        { id: dayTier.id, name: 'Day', pricePaise: 0 },
      ],
    });
    await regroupEventTiers(ctx(), ev.id, {
      tierGroups: [GROUPS[1]!],
      tiers: [
        { id: dayTier.id, groupKey: 'b' },
        { id: morning.id, groupKey: 'b' },
      ],
    });
    await approveChangeRequest({ id: row2.id, actorUserId: userId });
    const after = await listTiers(db, ev.id);
    expect(after.find((t) => t.id === morning.id)!.groupKey).toBeNull();
  });

  it('tells customers whose tier moved and re-queues their reminders', async () => {
    const { ev, morning, dayTier } = await liveTimedEvent('Move a tier');
    const res = await bookEvent(ev.id, { userId, name: 'Rem', contact: '+919999900001' }, null, [
      { tierId: morning.id, quantity: 1 },
    ]);
    const other = await bookEvent(ev.id, { userId, name: 'Day', contact: '+919999900002' }, null, [
      { tierId: dayTier.id, quantity: 1 },
    ]);
    const reminders = async (bookingId: string) =>
      (await db.execute(sql`
        select status, scheduled_for from notifications
        where template_key like 'booking.reminder_%' and payload->>'bookingId' = ${bookingId}
        order by created_at
      `)) as unknown as { status: string; scheduled_for: string }[];
    // Confirmation queues each one's reminders (the route calls this after commit).
    await onBookingConfirmed(res.booking.id);
    await onBookingConfirmed(other.booking.id);
    expect((await reminders(res.booking.id)).length).toBeGreaterThan(0);
    const row = await createChangeRequest(ctx(), ev.id, {
      tiers: [
        { id: morning.id, name: 'Morning', pricePaise: 0, startsAt: at(13).toISOString(), endsAt: at(15).toISOString() },
        { id: dayTier.id, name: 'Day', pricePaise: 0 },
      ],
    });
    await approveChangeRequest({ id: row.id, actorUserId: userId });
    const moved = await reminders(res.booking.id);
    expect(moved.filter((r) => r.status === 'skipped').length).toBeGreaterThan(0);
    const queued = moved.filter((r) => r.status === 'pending');
    expect(queued.length).toBeGreaterThan(0);
    expect(Math.min(...queued.map((r) => new Date(r.scheduled_for).getTime()))).toBe(at(13).getTime() - 24 * HOUR);
    const rescheduled = (await db.execute(sql`
      select count(*)::int as n from notifications
      where template_key = 'booking.rescheduled' and payload->>'bookingId' = ${res.booking.id}
    `)) as unknown as { n: number }[];
    expect(rescheduled[0]!.n).toBeGreaterThan(0);
    // The day-pass booking didn't move: its reminders stay as they were.
    const untouched = await reminders(other.booking.id);
    expect(untouched.length).toBeGreaterThan(0);
    expect(untouched.every((r) => r.status === 'pending')).toBe(true);
  });
});
