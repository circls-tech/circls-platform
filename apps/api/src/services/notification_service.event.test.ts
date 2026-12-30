import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closeDb, db, pingDb } from '../db/client.js';
import {
  bookings,
  eventBookingTickets,
  eventTicketTiers,
  events,
  notifications,
  qrTickets,
  tenants,
  venues,
} from '../db/schema/index.js';
import { __resetNotificationsForTesting } from '../lib/notifications/index.js';
import { formatWhen, noAutoLink } from '../lib/notifications/email_format.js';
import { ticketForConfirmationEmail } from './qr_ticket_service.js';
import { notifyBookingCancelled, notifyBookingConfirmed, notifyEventCancelled } from './notification_service.js';

const runIntegration = Boolean(process.env.RUN_INTEGRATION);

/**
 * An event booking holds no arena slots: its confirmation must take the time,
 * name and tickets from the event itself (it used to say "your booked time"
 * with an empty Arena line).
 */
describe.skipIf(!runIntegration)('event booking confirmation (integration)', () => {
  let tenantId: string;
  let venueId: string;
  let eventId: string;
  // A week ahead, so the reminders are still in the future.
  const startsAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
  const expectedWhen = formatWhen(startsAt, null, 'Asia/Kolkata');

  beforeAll(async () => {
    await pingDb();
    __resetNotificationsForTesting();
    const [t] = await db
      .insert(tenants)
      .values({ name: 'Tan Coffee Co', slug: `tan-coffee-${Date.now()}` })
      .returning();
    tenantId = t!.id;
    const [v] = await db
      .insert(venues)
      .values({ tenantId, name: 'Tan Coffee', tzName: 'Asia/Kolkata' })
      .returning();
    venueId = v!.id;
    const [e] = await db
      .insert(events)
      .values({
        tenantId,
        venueId,
        name: 'Coffee Tasting',
        startsAt,
        endsAt: new Date(startsAt.getTime() + 2 * 60 * 60 * 1000),
        status: 'published',
      })
      .returning();
    eventId = e!.id;
  });

  afterAll(async () => {
    await db.execute(sql`delete from notifications where tenant_id = ${tenantId}`);
    await db.execute(sql`delete from qr_tickets where tenant_id = ${tenantId}`);
    await db.execute(sql`delete from event_booking_tickets where booking_id in (select id from bookings where tenant_id = ${tenantId})`);
    await db.execute(sql`delete from bookings where tenant_id = ${tenantId}`);
    await db.execute(sql`delete from event_ticket_tiers where event_id = ${eventId}`);
    await db.execute(sql`delete from events where id = ${eventId}`);
    await db.execute(sql`delete from venues where id = ${venueId}`);
    await db.execute(sql`delete from tenants where id = ${tenantId}`);
    await closeDb();
  });

  it('shows the event’s name, place, time and tickets — and no Arena line', async () => {
    const [tier] = await db
      .insert(eventTicketTiers)
      .values({ eventId, tenantId, name: 'General', pricePaise: 0 })
      .returning();
    const [b] = await db
      .insert(bookings)
      .values({
        tenantId,
        venueId,
        itemType: 'event',
        itemData: { eventId, eventName: 'Coffee Tasting' },
        channel: 'circls',
        paymentMethod: 'free',
        status: 'confirmed',
        customerName: 'Shivam Singh',
        customerContactJson: { phone: '+919999900002', email: 'shivam@example.com' },
        totalPaise: 0,
      })
      .returning();
    await db.insert(eventBookingTickets).values({ bookingId: b!.id, tierId: tier!.id, quantity: 2, unitPricePaise: 0 });

    // One pass is over already: the email carries the first that still works.
    const pass = { tenantId, bookingId: b!.id, itemType: 'event' as const };
    await db.insert(qrTickets).values([
      { ...pass, label: 'A · over', code: `over-${b!.id}`, validUntil: new Date(Date.now() - 60_000) },
      { ...pass, label: 'B', code: `one-${b!.id}` },
      { ...pass, label: 'C', code: `two-${b!.id}` },
    ]);

    await notifyBookingConfirmed(b!.id);

    const rows = await db
      .select()
      .from(notifications)
      .where(sql`tenant_id = ${tenantId} and payload->>'bookingId' = ${b!.id}`);
    const email = rows.find((r) => r.channel === 'email' && r.templateKey === 'booking.confirmed');
    expect(email).toBeDefined();
    expect(email!.payload).toMatchObject({
      itemName: 'Coffee Tasting',
      when: expectedWhen,
      details: `Event: Coffee Tasting\nWhere: Tan Coffee\nWhen: ${expectedWhen}\nTickets: 2 × General\nTotal: Free`,
    });
    // …and what the designed email shows: the event, its time, no Arena row.
    expect(email!.payload).toMatchObject({
      placeName: 'Coffee Tasting',
      itemNoun: 'spot',
      heroValue: noAutoLink(expectedWhen),
      totalValue: 'Free',
    });
    const rowLabels = (email!.payload['rows'] as Array<{ label: string; value: string }>).map((r) => r.label);
    expect(rowLabels).toEqual(['Event', 'Where', 'Tickets', 'Booking ref']);
    expect(email!.payload['rows']).toContainEqual({ label: 'Tickets', value: '2 × General' });

    expect(email!.payload['ticketQr']).toMatchObject({
      code: `one-${b!.id}`,
      label: 'B',
      title: 'One of your 3 tickets',
    });
    // No other message carries a ticket: whoever holds one gets in.
    for (const r of rows.filter((x) => x.id !== email!.id)) expect(r.payload['ticketQr']).toBeUndefined();

    // The event's own start time now drives the SMS reminders too.
    const reminders = rows.filter((r) => r.templateKey.startsWith('booking.reminder_'));
    expect(reminders.length).toBeGreaterThan(0);
  });

  it('finds the ticket of a paid booking inside the transaction that confirms it', async () => {
    const [b] = await db
      .insert(bookings)
      .values({
        tenantId,
        venueId,
        itemType: 'event',
        itemData: { eventId },
        channel: 'circls',
        paymentMethod: 'free',
        status: 'confirmed',
        customerName: 'Paid Guest',
        totalPaise: 0,
      })
      .returning();
    await db.transaction(async (tx) => {
      await tx.insert(qrTickets).values({ tenantId, bookingId: b!.id, itemType: 'event', label: 'Solo', code: `tx-${b!.id}` });
      expect(await ticketForConfirmationEmail(b!.id, tx)).toEqual({ code: `tx-${b!.id}`, label: 'Solo', total: 1 });
      expect(await ticketForConfirmationEmail(b!.id)).toBeNull();
    });
  });

  it('an event called off queues its holders’ messages; refunding one later sends only the receipt', async () => {
    const [b] = await db
      .insert(bookings)
      .values({
        tenantId,
        venueId,
        itemType: 'event',
        itemData: { eventId, eventName: 'Coffee Tasting' },
        channel: 'circls',
        paymentMethod: 'razorpay_route',
        status: 'confirmed',
        customerName: 'Priya Rao',
        customerContactJson: { phone: '+919999900003', email: 'priya@example.com' },
        totalPaise: 50000,
      })
      .returning();
    const bookingId = b!.id;
    const forBooking = async () =>
      db.select().from(notifications).where(sql`tenant_id = ${tenantId} and payload->>'bookingId' = ${bookingId}`);

    await db.update(events).set({ status: 'cancelled' }).where(sql`id = ${eventId}`);
    expect(await notifyEventCancelled(eventId)).toBeGreaterThanOrEqual(1);
    const told = await forBooking();
    // Queued for the worker, not sent inside the organiser's request.
    expect(told.map((r) => `${r.channel}:${r.templateKey}:${r.status}`).sort()).toEqual([
      'email:booking.cancelled:pending',
      'sms:booking.event_cancelled:pending',
    ]);

    // The organiser refunds the registration: no second "cancelled" message.
    await notifyBookingCancelled(bookingId, {
      mode: 'venue',
      refundPaise: 50000,
      refund: { amountPaise: 50000, status: 'processed', reason: { kind: 'cancellation', bySelf: false } },
    });
    const after = await forBooking();
    expect(after.filter((r) => r.templateKey === 'booking.cancelled')).toHaveLength(1);
    const receipt = after.find((r) => r.channel === 'email' && r.templateKey === 'booking.refunded');
    expect(receipt).toBeDefined();
    expect(receipt!.payload['rows']).toContainEqual({ label: 'Reason', value: 'Event cancelled by Tan Coffee Co' });
  });
});
