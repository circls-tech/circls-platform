import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closeDb, db, pingDb } from '../db/client.js';
import {
  arenas,
  eventTicketTiers,
  events,
  membershipTiers,
  memberships,
  qrTickets,
  slots,
  tenants,
  users,
  venues,
} from '../db/schema/index.js';
import { addExternalEventRegistration, bookEvent, prepareOnlineBookingWithPayment } from './booking_service.js';
import { cancelPaidBooking } from './cancellation_service.js';
import { cancelEvent } from './events_service.js';
import { purchaseMembership } from './memberships_service.js';
import {
  issueQrTicketsForBooking,
  listPassesForBooking,
  listPassesForBookings,
  qrTicketDataUrl,
  revokeQrTicketsForBooking,
  rewindowEventPasses,
  undoCheckIn,
  validateQrTicket,
} from './qr_ticket_service.js';
import { rescheduleBooking } from './reschedule_service.js';

const runIntegration = Boolean(process.env.RUN_INTEGRATION);

/**
 * QR tickets end-to-end at the service layer: issuance on the free/inline
 * confirm paths (paid paths reuse the same issuance call from the capture
 * webhook), the per-item ticket shapes, and the door-scan state machine.
 */
describe.skipIf(!runIntegration)('qr_ticket_service', () => {
  let tenantId: string;
  let otherTenantId: string;
  let venueId: string;
  let userId: string;

  const QR_ON = {
    enabled: true,
    multiUse: false,
    maxScans: null,
    validFromOffsetMin: null,
    validUntilOffsetMin: null,
  };

  beforeAll(async () => {
    await pingDb();
    const [u] = await db
      .insert(users)
      .values({ firebaseUid: `qr-fb-${Date.now()}`, email: `qr-${Date.now()}@test.x` })
      .returning();
    userId = u!.id;

    const [t] = await db
      .insert(tenants)
      .values({ name: 'Qr Co', slug: `qrco-${Date.now()}`, status: 'active' })
      .returning();
    tenantId = t!.id;
    const [t2] = await db
      .insert(tenants)
      .values({ name: 'Other Co', slug: `qrother-${Date.now()}`, status: 'active' })
      .returning();
    otherTenantId = t2!.id;

    const [v] = await db
      .insert(venues)
      .values({ tenantId, name: 'QrV', tzName: 'Asia/Kolkata', status: 'active' })
      .returning();
    venueId = v!.id;
  });

  afterAll(async () => {
    for (const tid of [tenantId, otherTenantId]) {
      await db.execute(sql`delete from qr_tickets where tenant_id = ${tid}`);
      await db.execute(sql`delete from notifications where tenant_id = ${tid}`);
      await db.execute(sql`delete from payments where tenant_id = ${tid}`);
      await db.execute(sql`delete from audit_log where tenant_id = ${tid}`);
      await db.execute(
        sql`delete from event_booking_tickets where booking_id in (select id from bookings where tenant_id = ${tid})`,
      );
      await db.execute(
        sql`delete from user_memberships where membership_id in (select id from memberships where tenant_id = ${tid})`,
      );
      await db.execute(sql`update slots set booking_id = null where tenant_id = ${tid}`);
      await db.execute(sql`delete from bookings where tenant_id = ${tid}`);
      await db.execute(sql`delete from slots where tenant_id = ${tid}`);
      await db.execute(sql`delete from event_ticket_tiers where tenant_id = ${tid}`);
      await db.execute(sql`delete from events where tenant_id = ${tid}`);
      await db.execute(sql`delete from memberships where tenant_id = ${tid}`);
    }
    await db.execute(sql`delete from arenas where venue_id = ${venueId}`);
    await db.execute(sql`delete from venues where id = ${venueId}`);
    await db.execute(sql`delete from tenants where id = ${tenantId}`);
    await db.execute(sql`delete from tenants where id = ${otherTenantId}`);
    await db.execute(sql`delete from users where id = ${userId}`);
    await closeDb();
  });

  /** Insert a published event (+1 free tier) with the given QR config. */
  async function makeEvent(
    qrTicketConfig: Record<string, unknown> | null,
    window?: { startsAt: Date; endsAt: Date },
  ) {
    const startsAt = window?.startsAt ?? new Date('2032-06-01T10:00:00Z');
    const endsAt = window?.endsAt ?? new Date('2032-06-01T14:00:00Z');
    const [ev] = await db
      .insert(events)
      .values({
        tenantId,
        venueId,
        name: 'Qr Event',
        startsAt,
        endsAt,
        status: 'published',
        qrTicketConfig: qrTicketConfig as never,
      })
      .returning();
    const [tier] = await db
      .insert(eventTicketTiers)
      .values({ eventId: ev!.id, tenantId, name: 'General', pricePaise: 0 })
      .returning();
    return { event: ev!, tier: tier! };
  }

  it('mints one ticket per seat for a free event booking, with frozen rules', async () => {
    const { event, tier } = await makeEvent({ ...QR_ON, validFromOffsetMin: 120 });
    const res = await bookEvent(event.id, { userId, name: 'Seat Buyer' }, null, [
      { tierId: tier.id, quantity: 3 },
    ]);
    expect(res.booking.status).toBe('confirmed');

    const issued = await db
      .select()
      .from(qrTickets)
      .where(sql`booking_id = ${res.booking.id}`)
      .orderBy(qrTickets.label);
    expect(issued).toHaveLength(3);
    expect(issued.map((t) => t.label)).toEqual([
      'General · 1 of 3',
      'General · 2 of 3',
      'General · 3 of 3',
    ]);
    // validFrom = startsAt − 120min; validUntil = endsAt (no offset).
    expect(issued[0]!.validFrom?.toISOString()).toBe('2032-06-01T08:00:00.000Z');
    expect(issued[0]!.validUntil?.toISOString()).toBe('2032-06-01T14:00:00.000Z');
    expect(issued[0]!.multiUse).toBe(false);
    expect(qrTicketDataUrl(issued[0]!.code)).toContain(`/check-in?code=${issued[0]!.code}`);

    // Idempotent: a replay of the confirm hook mints nothing new.
    const again = await issueQrTicketsForBooking(res.booking.id);
    expect(again).toHaveLength(3);
  });

  it('mints nothing when the event has QR tickets disabled', async () => {
    const { event, tier } = await makeEvent(null);
    const res = await bookEvent(event.id, { userId }, null, [{ tierId: tier.id, quantity: 1 }]);
    const issued = await db
      .select()
      .from(qrTickets)
      .where(sql`booking_id = ${res.booking.id}`);
    expect(issued).toHaveLength(0);
  });

  it('an event-tier QR override beats the event config (custom / off / inherit)', async () => {
    const [ev] = await db
      .insert(events)
      .values({
        tenantId,
        venueId,
        name: 'Tiered Qr Fest',
        startsAt: new Date('2032-07-01T10:00:00Z'),
        endsAt: new Date('2032-07-03T22:00:00Z'),
        status: 'published',
        // Event default: single-use.
        qrTicketConfig: QR_ON as never,
      })
      .returning();
    const [vip] = await db
      .insert(eventTicketTiers)
      .values({
        eventId: ev!.id,
        tenantId,
        name: 'VIP',
        pricePaise: 0,
        sortOrder: 0,
        // Custom override: multi-day pass, capped at 2 scans.
        qrTicketConfig: { ...QR_ON, multiUse: true, maxScans: 2 } as never,
      })
      .returning();
    const [general] = await db
      .insert(eventTicketTiers)
      .values({
        eventId: ev!.id,
        tenantId,
        name: 'General',
        pricePaise: 0,
        sortOrder: 1,
        // No override → inherits the event config.
      })
      .returning();
    const [crew] = await db
      .insert(eventTicketTiers)
      .values({
        eventId: ev!.id,
        tenantId,
        name: 'Crew',
        pricePaise: 0,
        sortOrder: 2,
        // Explicitly off for this tier, despite the event enabling QR.
        qrTicketConfig: { ...QR_ON, enabled: false } as never,
      })
      .returning();

    const res = await bookEvent(ev!.id, { userId, name: 'Mixed Buyer' }, null, [
      { tierId: vip!.id, quantity: 2 },
      { tierId: general!.id, quantity: 1 },
      { tierId: crew!.id, quantity: 1 },
    ]);
    expect(res.booking.status).toBe('confirmed');

    const issued = await db
      .select()
      .from(qrTickets)
      .where(sql`booking_id = ${res.booking.id}`)
      .orderBy(qrTickets.label);
    // Crew mints nothing; VIP mints per-seat passes with its own rules;
    // General inherits the event's single-use config.
    expect(issued.map((t) => t.label)).toEqual(['General', 'VIP · 1 of 2', 'VIP · 2 of 2']);
    expect(issued[0]).toMatchObject({ multiUse: false, maxScans: null });
    expect(issued[1]).toMatchObject({ multiUse: true, maxScans: 2 });
    expect(issued[2]).toMatchObject({ multiUse: true, maxScans: 2 });
  });

  it('a tier with custom rules mints passes even when event-level QR is off', async () => {
    const [ev] = await db
      .insert(events)
      .values({
        tenantId,
        venueId,
        name: 'Qr Off Event',
        startsAt: new Date('2032-08-01T10:00:00Z'),
        endsAt: new Date('2032-08-01T14:00:00Z'),
        status: 'published',
        qrTicketConfig: null,
      })
      .returning();
    const [vip] = await db
      .insert(eventTicketTiers)
      .values({
        eventId: ev!.id,
        tenantId,
        name: 'VIP',
        pricePaise: 0,
        sortOrder: 0,
        qrTicketConfig: QR_ON as never,
      })
      .returning();
    const [general] = await db
      .insert(eventTicketTiers)
      .values({ eventId: ev!.id, tenantId, name: 'General', pricePaise: 0, sortOrder: 1 })
      .returning();

    const res = await bookEvent(ev!.id, { userId }, null, [
      { tierId: vip!.id, quantity: 1 },
      { tierId: general!.id, quantity: 1 },
    ]);
    const issued = await db
      .select()
      .from(qrTickets)
      .where(sql`booking_id = ${res.booking.id}`);
    expect(issued).toHaveLength(1);
    expect(issued[0]!.label).toBe('VIP');
  });

  it('a not-yet-open window scans as not_yet_valid; expired windows as expired', async () => {
    // Far-future event: window opens 60min before start.
    const future = await makeEvent({ ...QR_ON, validFromOffsetMin: 60 });
    const fRes = await bookEvent(future.event.id, { userId }, null, [
      { tierId: future.tier.id, quantity: 1 },
    ]);
    const [fTicket] = await db
      .select()
      .from(qrTickets)
      .where(sql`booking_id = ${fRes.booking.id}`);
    const fScan = await validateQrTicket({ tenantId, actorUserId: userId }, fTicket!.code);
    expect(fScan.outcome).toBe('not_yet_valid');

    // Past event: window closed 30min after it ended, back in 2020.
    const past = await makeEvent(
      { ...QR_ON, validUntilOffsetMin: 30 },
      { startsAt: new Date('2020-01-01T10:00:00Z'), endsAt: new Date('2020-01-01T12:00:00Z') },
    );
    // An ended event no longer sells online, so the desk records this one.
    const pRes = await addExternalEventRegistration({ tenantId, actorUserId: userId }, past.event.id, {
      name: 'Came in 2020',
      lines: [{ tierId: past.tier.id, quantity: 1 }],
    });
    const [pTicket] = await db
      .select()
      .from(qrTickets)
      .where(sql`booking_id = ${pRes.bookingId}`);
    const pScan = await validateQrTicket({ tenantId, actorUserId: userId }, pTicket!.code);
    expect(pScan.outcome).toBe('expired');
  });

  it('single-use: first scan valid (flips to used), replay is already_used; peek does not consume', async () => {
    const { event, tier } = await makeEvent(QR_ON);
    const res = await bookEvent(event.id, { userId, name: 'Door Person' }, null, [
      { tierId: tier.id, quantity: 1 },
    ]);
    const [ticket] = await db
      .select()
      .from(qrTickets)
      .where(sql`booking_id = ${res.booking.id}`);
    const ctx = { tenantId, actorUserId: userId };

    // Peek first: no scan spent.
    const peek = await validateQrTicket(ctx, ticket!.code, { consume: false });
    expect(peek.outcome).toBe('valid');
    expect(peek.ticket?.scanCount).toBe(0);
    expect(peek.ticket?.status).toBe('active');

    const first = await validateQrTicket(ctx, ticket!.code);
    expect(first.outcome).toBe('valid');
    expect(first.ticket?.scanCount).toBe(1);
    expect(first.ticket?.status).toBe('used');
    expect(first.ticket?.customerName).toBe('Door Person');

    const replay = await validateQrTicket(ctx, ticket!.code);
    expect(replay.outcome).toBe('already_used');

    // Cross-tenant probe reads as not_found.
    const foreign = await validateQrTicket(
      { tenantId: otherTenantId, actorUserId: userId },
      ticket!.code,
    );
    expect(foreign.outcome).toBe('not_found');
    expect(await validateQrTicket(ctx, 'no-such-code')).toMatchObject({ outcome: 'not_found' });
  });

  it('multi-use honours the scan cap', async () => {
    const { event, tier } = await makeEvent({ ...QR_ON, multiUse: true, maxScans: 2 });
    const res = await bookEvent(event.id, { userId }, null, [{ tierId: tier.id, quantity: 1 }]);
    const [ticket] = await db
      .select()
      .from(qrTickets)
      .where(sql`booking_id = ${res.booking.id}`);
    const ctx = { tenantId, actorUserId: userId };

    const s1 = await validateQrTicket(ctx, ticket!.code);
    expect(s1).toMatchObject({ outcome: 'valid', ticket: { scanCount: 1, status: 'active' } });
    const s2 = await validateQrTicket(ctx, ticket!.code);
    expect(s2).toMatchObject({ outcome: 'valid', ticket: { scanCount: 2, status: 'used' } });
    const s3 = await validateQrTicket(ctx, ticket!.code);
    expect(s3.outcome).toBe('already_used');
  });

  it('slot bookings mint one ticket per arena, spanning that arena\'s slots', async () => {
    const [aOn] = await db
      .insert(arenas)
      .values({ venueId, name: 'Qr Court', qrTicketConfig: QR_ON as never })
      .returning();
    const [aOff] = await db
      .insert(arenas)
      .values({ venueId, name: 'Plain Court' })
      .returning();

    // Two free slots on the QR arena (one booking) + one on the plain arena
    // (a second booking) — bookings are single-arena on this branch.
    const mkSlot = (arenaId: string, fromIso: string, toIso: string) =>
      db.execute<{ id: string }>(sql`
        insert into slots (tenant_id, arena_id, time_range, price_paise, status)
        values (${tenantId}::uuid, ${arenaId}::uuid,
          tstzrange(${fromIso}::timestamptz, ${toIso}::timestamptz, '[)'), 0, 'open')
        returning id`);
    const [s1] = await mkSlot(aOn!.id, '2032-07-01T05:00:00Z', '2032-07-01T05:30:00Z');
    const [s2] = await mkSlot(aOn!.id, '2032-07-01T05:30:00Z', '2032-07-01T06:00:00Z');
    const [s3] = await mkSlot(aOff!.id, '2032-07-01T05:00:00Z', '2032-07-01T05:30:00Z');

    const ctx = { tenantId, actorUserId: userId };
    const onRes = await prepareOnlineBookingWithPayment(ctx, venueId, {
      slotIds: [(s1 as { id: string }).id, (s2 as { id: string }).id],
      customerName: 'Slot Buyer',
      customerContact: '+15555550111',
    });
    const offRes = await prepareOnlineBookingWithPayment(ctx, venueId, {
      slotIds: [(s3 as { id: string }).id],
      customerName: 'Slot Buyer',
      customerContact: '+15555550111',
    });

    // QR-enabled arena: one ticket spanning both booked slots.
    const issued = await db
      .select()
      .from(qrTickets)
      .where(sql`booking_id = ${onRes.bookingId}`);
    expect(issued).toHaveLength(1);
    expect(issued[0]!.label).toBe('Qr Court');
    expect(issued[0]!.itemType).toBe('slot');
    expect(issued[0]!.validUntil?.toISOString()).toBe('2032-07-01T06:00:00.000Z');

    // Plain arena: nothing minted.
    const plain = await db
      .select()
      .from(qrTickets)
      .where(sql`booking_id = ${offRes.bookingId}`);
    expect(plain).toHaveLength(0);

    // Revoking (cancellation hook) blocks the door.
    await revokeQrTicketsForBooking(onRes.bookingId);
    const scan = await validateQrTicket(ctx, issued[0]!.code);
    expect(scan.outcome).toBe('revoked');
  });

  it('free membership purchases mint a membership pass keyed on the user_membership', async () => {
    const [m] = await db
      .insert(memberships)
      .values({
        tenantId,
        name: 'Qr Club',
        pricePaise: 0,
        durationDays: 30,
        status: 'active',
        qrTicketConfig: { ...QR_ON, multiUse: true, maxScans: null } as never,
      })
      .returning();

    const res = await purchaseMembership({ membershipId: m!.id, userId });
    const issued = await db
      .select()
      .from(qrTickets)
      .where(sql`user_membership_id = ${res.userMembershipId}`);
    expect(issued).toHaveLength(1);
    expect(issued[0]!.itemType).toBe('membership');
    expect(issued[0]!.label).toBe('Qr Club');
    expect(issued[0]!.bookingId).toBeNull();
    expect(issued[0]!.multiUse).toBe(true);
    expect(issued[0]!.maxScans).toBeNull();
    // Window = the membership period (validUntil ≈ startsAt + 30d).
    expect(issued[0]!.validUntil).not.toBeNull();

    // A membership pass scans repeatedly without exhausting.
    const ctx = { tenantId, actorUserId: userId };
    for (let i = 1; i <= 3; i++) {
      const scan = await validateQrTicket(ctx, issued[0]!.code);
      expect(scan).toMatchObject({ outcome: 'valid', ticket: { scanCount: i, status: 'active' } });
    }
  });

  it('a tier QR override beats the plan config (custom / off / inherit)', async () => {
    const [m] = await db
      .insert(memberships)
      .values({
        tenantId,
        name: 'Tiered Qr Club',
        pricePaise: 0,
        durationDays: 30,
        status: 'active',
        // Plan default: unlimited multi-use.
        qrTicketConfig: { ...QR_ON, multiUse: true, maxScans: null } as never,
      })
      .returning();

    const QR_OFF = { ...QR_ON, enabled: false };
    const [gold] = await db
      .insert(membershipTiers)
      .values({
        membershipId: m!.id,
        tenantId,
        name: 'Gold',
        pricePaise: 0,
        durationDays: 90,
        sortOrder: 0,
        // Custom override: capped at 2 scans.
        qrTicketConfig: { ...QR_ON, multiUse: true, maxScans: 2 } as never,
      })
      .returning();
    const [bronze] = await db
      .insert(membershipTiers)
      .values({
        membershipId: m!.id,
        tenantId,
        name: 'Bronze',
        pricePaise: 0,
        durationDays: 30,
        sortOrder: 1,
        // Explicitly off for this tier, despite the plan enabling QR.
        qrTicketConfig: QR_OFF as never,
      })
      .returning();
    const [silver] = await db
      .insert(membershipTiers)
      .values({
        membershipId: m!.id,
        tenantId,
        name: 'Silver',
        pricePaise: 0,
        durationDays: 60,
        sortOrder: 2,
        // No override → inherits the plan config.
      })
      .returning();

    const ctx = { tenantId, actorUserId: userId };

    // Gold: pass minted with the tier's own rules; third scan is refused.
    const goldRes = await purchaseMembership({
      membershipId: m!.id,
      userId,
      membershipTierId: gold!.id,
    });
    const [goldPass] = await db
      .select()
      .from(qrTickets)
      .where(sql`user_membership_id = ${goldRes.userMembershipId}`);
    expect(goldPass).toMatchObject({ multiUse: true, maxScans: 2 });
    expect(goldPass!.label).toBe('Tiered Qr Club — Gold');
    expect((await validateQrTicket(ctx, goldPass!.code)).outcome).toBe('valid');
    expect((await validateQrTicket(ctx, goldPass!.code)).outcome).toBe('valid');
    expect((await validateQrTicket(ctx, goldPass!.code)).outcome).toBe('already_used');

    // Bronze: no pass at all.
    const bronzeRes = await purchaseMembership({
      membershipId: m!.id,
      userId,
      membershipTierId: bronze!.id,
    });
    const bronzePasses = await db
      .select()
      .from(qrTickets)
      .where(sql`user_membership_id = ${bronzeRes.userMembershipId}`);
    expect(bronzePasses).toHaveLength(0);

    // Silver: inherits the plan's unlimited multi-use config.
    const silverRes = await purchaseMembership({
      membershipId: m!.id,
      userId,
      membershipTierId: silver!.id,
    });
    const [silverPass] = await db
      .select()
      .from(qrTickets)
      .where(sql`user_membership_id = ${silverRes.userMembershipId}`);
    expect(silverPass).toMatchObject({ multiUse: true, maxScans: null });
    expect(silverPass!.label).toBe('Tiered Qr Club — Silver');
  });

  it('cancelling a booking via cancelPaidBooking revokes its QR ticket (not just the direct revoke helper)', async () => {
    const [arena] = await db
      .insert(arenas)
      .values({ venueId, name: 'Qr Cancel Court', qrTicketConfig: QR_ON as never })
      .returning();
    const [slotRow] = await db.execute<{ id: string }>(sql`
      insert into slots (tenant_id, arena_id, time_range, price_paise, status)
      values (${tenantId}::uuid, ${arena!.id}::uuid,
        tstzrange('2032-08-01T05:00:00Z'::timestamptz, '2032-08-01T05:30:00Z'::timestamptz, '[)'), 0, 'open')
      returning id`);

    const ctx = { tenantId, actorUserId: userId };
    const res = await prepareOnlineBookingWithPayment(ctx, venueId, {
      slotIds: [(slotRow as { id: string }).id],
      customerName: 'Cancel Buyer',
      customerContact: '+15555550112',
    });

    const [issued] = await db
      .select()
      .from(qrTickets)
      .where(sql`booking_id = ${res.bookingId}`);
    expect(issued).toBeDefined();
    expect((await validateQrTicket(ctx, issued!.code, { consume: false })).outcome).toBe('valid');

    await cancelPaidBooking({
      bookingId: res.bookingId,
      actorUserId: userId,
      reason: 'test cancellation',
      bySelf: true,
    });

    const scan = await validateQrTicket(ctx, issued!.code, { consume: false });
    expect(scan.outcome).toBe('revoked');
  });

  it('cancelling an event via cancelEvent revokes QR tickets already issued for its bookings', async () => {
    const { event, tier } = await makeEvent(QR_ON);
    const res = await bookEvent(event.id, { userId }, null, [{ tierId: tier.id, quantity: 1 }]);
    const [issued] = await db
      .select()
      .from(qrTickets)
      .where(sql`booking_id = ${res.booking.id}`);
    expect(issued).toBeDefined();

    const ctx = { tenantId, actorUserId: userId };
    await cancelEvent(ctx, event.id);

    const scan = await validateQrTicket(ctx, issued!.code, { consume: false });
    expect(scan.outcome).toBe('revoked');
  });

  // ── Desk lookup by name: validate by the booking / membership, not the code ──

  it('validating by bookingId admits one seat per call and then reads already_used', async () => {
    const { event, tier } = await makeEvent(QR_ON);
    const res = await bookEvent(event.id, { userId, name: 'Party Of Two' }, null, [
      { tierId: tier.id, quantity: 2 },
    ]);
    const ctx = { tenantId, actorUserId: userId };
    const subject = { bookingId: res.booking.id };

    // Peek shows the pass without spending it.
    const peek = await validateQrTicket(ctx, subject, { consume: false });
    expect(peek.outcome).toBe('valid');
    expect(peek.ticket?.scanCount).toBe(0);
    expect(peek.ticket?.customerName).toBe('Party Of Two');

    const first = await validateQrTicket(ctx, subject);
    const second = await validateQrTicket(ctx, subject);
    expect(first.outcome).toBe('valid');
    expect(second.outcome).toBe('valid');
    // Two different seats, each spent once.
    expect(first.ticket?.id).not.toBe(second.ticket?.id);
    expect(first.ticket?.status).toBe('used');
    expect(second.ticket?.status).toBe('used');

    // No active seat left: the verdict names a real, spent pass.
    const third = await validateQrTicket(ctx, subject);
    expect(third.outcome).toBe('already_used');
    expect(third.ticket).not.toBeNull();

    // Another tenant's booking id, or an unknown one, reads as not_found.
    const foreign = await validateQrTicket({ tenantId: otherTenantId, actorUserId: userId }, subject);
    expect(foreign).toMatchObject({ outcome: 'not_found', ticket: null });
    const unknown = await validateQrTicket(ctx, {
      bookingId: '00000000-0000-7000-8000-000000000000',
    });
    expect(unknown).toMatchObject({ outcome: 'not_found', ticket: null });
  });

  it('validating by bookingId moves on to the next seat when the passes are multi-use', async () => {
    const { event, tier } = await makeEvent({ ...QR_ON, multiUse: true, maxScans: null });
    const res = await bookEvent(event.id, { userId, name: 'Party Of Three' }, null, [
      { tierId: tier.id, quantity: 3 },
    ]);
    const ctx = { tenantId, actorUserId: userId };
    const subject = { bookingId: res.booking.id };

    // A multi-use pass stays active after its scan; each pick must still
    // admit a different seat, or the party never gets past "1 of 3".
    const seats = new Set<string>();
    for (let i = 0; i < 3; i++) {
      const r = await validateQrTicket(ctx, subject);
      expect(r).toMatchObject({ outcome: 'valid', ticket: { scanCount: 1, status: 'active' } });
      seats.add(r.ticket!.id);
    }
    expect(seats.size).toBe(3);

    // Everyone is in: one more pick re-scans a pass rather than failing.
    const again = await validateQrTicket(ctx, subject);
    expect(again).toMatchObject({ outcome: 'valid', ticket: { scanCount: 2 } });
  });

  it('validating by bookingId goes for a pass that is good right now', async () => {
    const { event, tier } = await makeEvent(QR_ON);
    const res = await bookEvent(event.id, { userId, name: 'All Day Guest' }, null, [
      { tierId: tier.id, quantity: 3 },
    ]);
    const ctx = { tenantId, actorUserId: userId };
    const subject = { bookingId: res.booking.id };
    const [gone, early, good] = await listPassesForBooking(tenantId, res.booking.id);
    const hour = 3_600_000;
    await db
      .update(qrTickets)
      .set({ validUntil: new Date(Date.now() - hour) })
      .where(eq(qrTickets.id, gone!.id));
    await db
      .update(qrTickets)
      .set({ validFrom: new Date(Date.now() + hour) })
      .where(eq(qrTickets.id, early!.id));

    // Neither the one that has run out nor the one not open yet hides it.
    expect(await validateQrTicket(ctx, subject)).toMatchObject({
      outcome: 'valid',
      ticket: { id: good!.id },
    });
    // With it spent, the one still to open says more than the one that is over.
    expect(await validateQrTicket(ctx, subject)).toMatchObject({
      outcome: 'not_yet_valid',
      ticket: { id: early!.id },
    });

    // The same passes, for many bookings at once; tenant-scoped like the rest.
    const many = await listPassesForBookings(tenantId, [res.booking.id]);
    expect(many.get(res.booking.id)).toEqual(await listPassesForBooking(tenantId, res.booking.id));
    expect((await listPassesForBookings(otherTenantId, [res.booking.id])).size).toBe(0);
    expect((await listPassesForBookings(tenantId, [])).size).toBe(0);
  });

  it('validating by bookingId does not let an early guest in on a pass already scanned', async () => {
    const { event, tier } = await makeEvent({ ...QR_ON, multiUse: true, maxScans: null });
    const res = await bookEvent(event.id, { userId, name: 'Early Guest' }, null, [
      { tierId: tier.id, quantity: 2 },
    ]);
    const ctx = { tenantId, actorUserId: userId };
    const subject = { bookingId: res.booking.id };
    const [allDay, evening] = await listPassesForBooking(tenantId, res.booking.id);
    await validateQrTicket(ctx, { ticketId: allDay!.id });
    await db
      .update(qrTickets)
      .set({ validFrom: new Date(Date.now() + 3_600_000) })
      .where(eq(qrTickets.id, evening!.id));

    const early = await validateQrTicket(ctx, subject);
    expect(early).toMatchObject({ outcome: 'not_yet_valid', ticket: { id: evening!.id } });
    // The zone its times are read in.
    expect(early.ticket?.tz).toBe('Asia/Kolkata');

    // With the other one over instead, the scanned pass is still good for re-entry.
    await db
      .update(qrTickets)
      .set({ validFrom: null, validUntil: new Date(Date.now() - 3_600_000) })
      .where(eq(qrTickets.id, evening!.id));
    expect(await validateQrTicket(ctx, subject)).toMatchObject({
      outcome: 'valid',
      ticket: { id: allDay!.id, scanCount: 2 },
    });
  });

  it('lists a booking’s passes and checks in the ones picked, by ticket id', async () => {
    const { event, tier } = await makeEvent(QR_ON);
    const res = await bookEvent(event.id, { userId, name: 'Party Of Three' }, null, [
      { tierId: tier.id, quantity: 3 },
    ]);
    const ctx = { tenantId, actorUserId: userId };

    const passes = await listPassesForBooking(tenantId, res.booking.id);
    expect(passes).toHaveLength(3);
    expect(passes.every((p) => p.status === 'active' && p.scanCount === 0)).toBe(true);
    // The code is the credential: the list never carries it.
    expect(passes.every((p) => !('code' in p))).toBe(true);
    // Another organisation's booking lists nothing.
    expect(await listPassesForBooking(otherTenantId, res.booking.id)).toEqual([]);

    // The second and third arrive together; the first is still to come. Each
    // scan says how many of the booking's passes are left, so the door can
    // offer the rest of the party.
    const left = [1, 1];
    for (const [i, pick] of [passes[1]!, passes[2]!].entries()) {
      const r = await validateQrTicket(ctx, { ticketId: pick.id });
      expect(r).toMatchObject({ outcome: 'valid', ticket: { id: pick.id, status: 'used' } });
      left[i] = r.ticket!.bookingPasses!.waiting;
      expect(r.ticket!.bookingPasses!.total).toBe(3);
    }
    expect(left).toEqual([2, 1]);
    // A peek reports the same without spending anything.
    const peek = await validateQrTicket(ctx, { ticketId: passes[0]!.id }, { consume: false });
    expect(peek.ticket?.bookingPasses).toEqual({ total: 3, waiting: 1 });
    const after = await listPassesForBooking(tenantId, res.booking.id);
    expect(after.map((p) => p.status)).toEqual(['active', 'used', 'used']);
    expect(after[1]!.lastScannedAt).not.toBeNull();

    // The same pass again is spent; from another tenant it does not exist.
    expect((await validateQrTicket(ctx, { ticketId: passes[1]!.id })).outcome).toBe('already_used');
    expect(
      await validateQrTicket({ tenantId: otherTenantId, actorUserId: userId }, { ticketId: passes[0]!.id }),
    ).toMatchObject({ outcome: 'not_found', ticket: null });

    // A revoked pass drops off the list.
    await revokeQrTicketsForBooking(res.booking.id);
    expect((await listPassesForBooking(tenantId, res.booking.id)).map((p) => p.status)).toEqual([
      'used',
      'used',
    ]);
  });

  it('validating by userMembershipId finds the membership pass and consumes it like a scan', async () => {
    const [m] = await db
      .insert(memberships)
      .values({
        tenantId,
        name: 'Qr Desk Club',
        pricePaise: 0,
        durationDays: 30,
        status: 'active',
        qrTicketConfig: { ...QR_ON, multiUse: true, maxScans: 2 } as never,
      })
      .returning();
    const res = await purchaseMembership({ membershipId: m!.id, userId });
    const ctx = { tenantId, actorUserId: userId };
    const subject = { userMembershipId: res.userMembershipId };

    const s1 = await validateQrTicket(ctx, subject);
    const s2 = await validateQrTicket(ctx, subject);
    const s3 = await validateQrTicket(ctx, subject);
    expect(s1).toMatchObject({ outcome: 'valid', ticket: { scanCount: 1, itemType: 'membership' } });
    expect(s2).toMatchObject({ outcome: 'valid', ticket: { scanCount: 2, status: 'used' } });
    expect(s3.outcome).toBe('already_used');

    // Both calls spent the same single pass, and a scan of its code agrees.
    expect(s1.ticket?.id).toBe(s2.ticket?.id);
    const [row] = await db
      .select()
      .from(qrTickets)
      .where(sql`user_membership_id = ${res.userMembershipId}`);
    expect((await validateQrTicket(ctx, row!.code, { consume: false })).outcome).toBe('already_used');
  });

  describe('undoCheckIn', () => {
    const ctx = () => ({ tenantId, actorUserId: userId });
    const book = async (cfg: Record<string, unknown>, quantity = 1) => {
      const { event, tier } = await makeEvent(cfg);
      const res = await bookEvent(event.id, { userId, name: 'Undo Guest' }, null, [
        { tierId: tier.id, quantity },
      ]);
      return { event, bookingId: res.booking.id, passes: await listPassesForBooking(tenantId, res.booking.id) };
    };
    const code = (c: string) => expect.objectContaining({ code: c });

    it('makes a spent single-use pass good again, once, and audits it', async () => {
      const { passes } = await book(QR_ON, 2);
      const id = passes[0]!.id;
      await validateQrTicket(ctx(), { ticketId: id });

      const back = await undoCheckIn(ctx(), id, 1);
      expect(back).toMatchObject({ id, status: 'active', scanCount: 0, lastScannedAt: null });
      const [row] = await db.select().from(qrTickets).where(sql`id = ${id}`);
      expect(row!.firstScannedAt).toBeNull();

      await expect(undoCheckIn(ctx(), id, 1)).rejects.toEqual(code('not_checked_in'));
      const audits = (await db.execute(sql`
        select actor_user_id, before, after from audit_log
         where entity_id = ${id} and action = 'qr_ticket.check_in_undone'
      `)) as unknown as Record<string, unknown>[];
      expect(audits).toHaveLength(1);
      expect(audits[0]).toMatchObject({ actor_user_id: userId, before: { scanCount: 1 }, after: { scanCount: 0 } });

      expect((await validateQrTicket(ctx(), { ticketId: id })).outcome).toBe('valid');
    });

    it('returns only the last scan of a multi-use pass, with the time of the one before', async () => {
      const { passes } = await book({ ...QR_ON, multiUse: true, maxScans: 2 });
      const id = passes[0]!.id;
      const first = await validateQrTicket(ctx(), { ticketId: id });
      await new Promise((r) => setTimeout(r, 30));
      const second = await validateQrTicket(ctx(), { ticketId: id });
      expect(second.ticket?.status).toBe('used');

      // A stale count (another device scanned since) takes nothing back.
      await expect(undoCheckIn(ctx(), id, 1)).rejects.toEqual(code('check_in_changed'));
      const back = await undoCheckIn(ctx(), id, 2);
      expect(back).toMatchObject({ status: 'active', scanCount: 1 });
      const drift = Date.parse(back.lastScannedAt!) - Date.parse(first.ticket!.lastScannedAt!);
      expect(Math.abs(drift)).toBeLessThan(25);
    });

    it('takes back one scan when two people undo at once', async () => {
      const { passes } = await book({ ...QR_ON, multiUse: true, maxScans: null });
      const id = passes[0]!.id;
      await validateQrTicket(ctx(), { ticketId: id });
      await validateQrTicket(ctx(), { ticketId: id });
      const settled = await Promise.allSettled([undoCheckIn(ctx(), id, 2), undoCheckIn(ctx(), id, 2)]);
      expect(settled.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
      const [row] = await db.select().from(qrTickets).where(sql`id = ${id}`);
      expect(row!.scanCount).toBe(1);
    });

    it('gives the pass the event’s new times when they moved while it was spent', async () => {
      const { event, passes } = await book(QR_ON);
      const id = passes[0]!.id;
      await validateQrTicket(ctx(), { ticketId: id });
      await db.execute(sql`
        update events set starts_at = '2032-07-01T10:00:00Z', ends_at = '2032-07-01T14:00:00Z' where id = ${event.id}
      `);
      await db.transaction((tx) => rewindowEventPasses(tx, event.id));
      expect((await undoCheckIn(ctx(), id, 1)).validUntil).toBe('2032-07-01T14:00:00.000Z');
    });

    it('keeps the window the pass was issued with when only the QR rules changed since', async () => {
      const { event, passes } = await book(QR_ON);
      const id = passes[0]!.id;
      await validateQrTicket(ctx(), { ticketId: id });
      await db
        .update(events)
        .set({ qrTicketConfig: { ...QR_ON, validFromOffsetMin: 15, validUntilOffsetMin: 60 } as never })
        .where(sql`id = ${event.id}`);
      expect(await undoCheckIn(ctx(), id, 1)).toMatchObject({
        validFrom: null,
        validUntil: '2032-06-01T14:00:00.000Z',
      });
    });

    it('moves a court pass to the new court and time when the booking was rescheduled while it was spent', async () => {
      const court = async (name: string) =>
        (await db.insert(arenas).values({ venueId, name, qrTicketConfig: QR_ON as never }).returning())[0]!.id;
      const slot = async (arenaId: string, from: string, to: string) => {
        const [r] = await db.execute<{ id: string }>(sql`
          insert into slots (tenant_id, arena_id, time_range, price_paise, status)
          values (${tenantId}::uuid, ${arenaId}::uuid,
            tstzrange(${from}::timestamptz, ${to}::timestamptz, '[)'), 0, 'open')
          returning id`);
        return (r as { id: string }).id;
      };
      const oldSlot = await slot(await court('Old Court'), '2032-08-01T05:00:00Z', '2032-08-01T06:00:00Z');
      const newSlot = await slot(await court('New Court'), '2032-08-03T09:00:00Z', '2032-08-03T10:00:00Z');
      const { bookingId } = await prepareOnlineBookingWithPayment(ctx(), venueId, {
        slotIds: [oldSlot],
        customerName: 'Moved Guest',
        customerContact: '+15555550112',
      });
      const [pass] = await listPassesForBooking(tenantId, bookingId);
      await validateQrTicket(ctx(), { ticketId: pass!.id });
      await rescheduleBooking({ bookingId, slotIds: [newSlot], actorUserId: userId, reason: 'rain' });

      expect(await undoCheckIn(ctx(), pass!.id, 1)).toMatchObject({
        id: pass!.id,
        status: 'active',
        label: 'New Court',
        validUntil: '2032-08-03T10:00:00.000Z',
      });
      expect(await listPassesForBooking(tenantId, bookingId)).toHaveLength(1);
    });

    it('never revives a pass of a cancelled booking or event', async () => {
      const a = await book(QR_ON);
      await validateQrTicket(ctx(), { ticketId: a.passes[0]!.id });
      await db.execute(sql`update bookings set status = 'cancelled' where id = ${a.bookingId}`);
      await expect(undoCheckIn(ctx(), a.passes[0]!.id, 1)).rejects.toEqual(code('booking_cancelled'));

      const b = await book(QR_ON);
      await validateQrTicket(ctx(), { ticketId: b.passes[0]!.id });
      await db.execute(sql`update events set status = 'cancelled' where id = ${b.event.id}`);
      await expect(undoCheckIn(ctx(), b.passes[0]!.id, 1)).rejects.toEqual(code('event_cancelled'));
      const [row] = await db.select().from(qrTickets).where(sql`id = ${b.passes[0]!.id}`);
      expect(row!.status).toBe('used');
    });

    it('refuses a membership pass, and does not see another organisation’s', async () => {
      const [m] = await db
        .insert(memberships)
        .values({
          tenantId,
          name: 'Undo Club',
          pricePaise: 0,
          durationDays: 30,
          status: 'active',
          qrTicketConfig: QR_ON as never,
        })
        .returning();
      const res = await purchaseMembership({ membershipId: m!.id, userId });
      const scan = await validateQrTicket(ctx(), { userMembershipId: res.userMembershipId });
      await expect(undoCheckIn(ctx(), scan.ticket!.id, 1)).rejects.toEqual(code('check_in_undo_unsupported'));

      const { passes } = await book(QR_ON);
      await validateQrTicket(ctx(), { ticketId: passes[0]!.id });
      await expect(
        undoCheckIn({ tenantId: otherTenantId, actorUserId: userId }, passes[0]!.id, 1),
      ).rejects.toEqual(code('qr_ticket_not_found'));
    });
  });
});
