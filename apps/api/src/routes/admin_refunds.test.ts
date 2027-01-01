/**
 * Admin out-of-policy refund route authz (M7).
 *
 * Verifies the capability-based authorization on
 * POST /v1/admin/payments/:paymentId/refund:
 *   - a partner tenant owner (has payments.refund) can refund their own
 *     tenant's payment;
 *   - a partner tenant manager (has payments.refund) can too;
 *   - a partner tenant staff / readonly (no payments.refund) get 403;
 *   - the platform-admin path still works;
 *   - once an event, court booking or membership is paid out, only the platform
 *     admin can refund it.
 *
 * Integration-gated (RUN_INTEGRATION) like the other route tests; it self-skips
 * locally and runs in CI against a real Postgres.
 */
import type { FastifyInstance } from 'fastify';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.mock('../lib/firebase_admin.js', () => ({
  verifyIdToken: vi.fn(async (token: string) => {
    const map: Record<string, Record<string, unknown>> = {
      owner:    { uid: 'fbuid_ar_owner', email: 'ar_owner@x.com', email_verified: true },
      manager:  { uid: 'fbuid_ar_manager', email: 'ar_manager@x.com', email_verified: true },
      staff:    { uid: 'fbuid_ar_staff', email: 'ar_staff@x.com', email_verified: true },
      readonly: { uid: 'fbuid_ar_readonly', email: 'ar_readonly@x.com', email_verified: true },
      padmin:   { uid: 'fbuid_ar_padmin', email: 'ar_padmin@x.com', email_verified: true },
      pstaff:   { uid: 'fbuid_ar_pstaff', email: 'ar_pstaff@x.com', email_verified: true },
    };
    const u = map[token];
    if (!u) throw new Error('bad token');
    return u;
  }),
}));

const { closeDb, db } = await import('../db/client.js');
const { buildServer } = await import('../server.js');
const {
  arenas,
  bookings,
  events,
  memberships,
  payments,
  payoutItems,
  payouts,
  userMemberships,
  venues,
} = await import('../db/schema/index.js');
const { getGateway } = await import('../lib/gateway.js');
const { __resetPlatformTenantCacheForTesting } = await import('../lib/authz/platform_tenant.js');

const runIntegration = Boolean(process.env.RUN_INTEGRATION);
const bearer = (t: string) => ({ authorization: `Bearer ${t}` });

describe.skipIf(!runIntegration)('admin refund route authz (M7)', () => {
  let app: FastifyInstance;
  const SUFFIX = Date.now();
  const PLATFORM_SLUG = `circls-internal-ar-${SUFFIX}`;
  let prevSlug: string | undefined;
  let platformTenantId: string;
  let tenantId: string;
  let paymentId: string;
  // user ids by role, resolved via /v1/me.
  const userIds: Record<string, string> = {};

  async function meId(token: string): Promise<string> {
    const res = await app.inject({ method: 'GET', url: '/v1/me', headers: bearer(token) });
    expect(res.statusCode).toBe(200);
    return (res.json() as { id: string }).id;
  }

  beforeAll(async () => {
    prevSlug = process.env['CIRCLS_INTERNAL_TENANT_SLUG'];
    process.env['CIRCLS_INTERNAL_TENANT_SLUG'] = PLATFORM_SLUG;
    __resetPlatformTenantCacheForTesting();

    app = await buildServer();
    await app.ready();

    // Provision all users.
    for (const role of ['owner', 'manager', 'staff', 'readonly', 'padmin', 'pstaff']) {
      userIds[role] = await meId(role);
    }

    // Partner tenant — created via API by `owner`, who becomes its owner.
    const t = await app.inject({
      method: 'POST',
      url: '/v1/tenants',
      headers: bearer('owner'),
      payload: { name: 'Refund Co', slug: `refund-co-${SUFFIX}`, country: 'India', acceptTerms: true },
    });
    expect(t.statusCode).toBe(200);
    tenantId = (t.json() as { id: string }).id;

    // Add manager / staff / readonly members directly.
    for (const role of ['manager', 'staff', 'readonly'] as const) {
      await db.execute(sql`
        INSERT INTO tenant_members (tenant_id, user_id, role)
        VALUES (${tenantId}::uuid, ${userIds[role]}::uuid, ${role})
      `);
    }

    // Platform tenant + a platform manager (padmin) for the admin path, and a
    // platform staff member (pstaff), who may look but not refund.
    const ptRows = await db.execute<{ id: string }>(sql`
      INSERT INTO tenants (name, slug, is_platform, status, subscription_status)
      VALUES ('Circls', ${PLATFORM_SLUG}, TRUE, 'active', 'trial')
      RETURNING id
    `);
    platformTenantId = (ptRows as unknown as { id: string }[])[0]!.id;
    await db.execute(sql`
      INSERT INTO tenant_members (tenant_id, user_id, role)
      VALUES (${platformTenantId}::uuid, ${userIds['padmin']}::uuid, 'manager'),
             (${platformTenantId}::uuid, ${userIds['pstaff']}::uuid, 'staff')
    `);

    // Seed a captured charge to refund.
    const [b] = await db
      .insert(bookings)
      .values({
        tenantId,
        itemType: 'slot',
        channel: 'circls',
        paymentMethod: 'razorpay_route',
        status: 'confirmed',
        totalPaise: 50000,
        createdByUserId: userIds['owner']!,
      })
      .returning();
    const [p] = await db
      .insert(payments)
      .values({
        bookingId: b!.id,
        tenantId,
        provider: 'stub',
        providerPaymentId: null,
        amountPaise: 50000,
        currency: 'INR',
        status: 'captured',
        kind: 'charge',
      })
      .returning();
    paymentId = p!.id;
  });

  afterAll(async () => {
    await db.execute(sql`delete from notifications where tenant_id = ${tenantId}`);
    await db.execute(sql`delete from payout_items where tenant_id = ${tenantId}`);
    await db.execute(sql`delete from payouts where tenant_id = ${tenantId}`);
    await db.execute(sql`
      delete from user_memberships
       where membership_id in (select id from memberships where tenant_id = ${tenantId})
    `);
    await db.execute(sql`delete from payments where tenant_id = ${tenantId}`);
    await db.execute(sql`delete from bookings where tenant_id = ${tenantId}`);
    await db.execute(sql`delete from events where tenant_id = ${tenantId}`);
    await db.execute(sql`delete from memberships where tenant_id = ${tenantId}`);
    await db.execute(sql`
      delete from arenas where venue_id in (select id from venues where tenant_id = ${tenantId})
    `);
    await db.execute(sql`delete from venues where tenant_id = ${tenantId}`);
    await db.execute(sql`delete from tenant_members where tenant_id = ${tenantId}::uuid`);
    await db.execute(sql`delete from tenants where id = ${tenantId}::uuid`);
    if (platformTenantId) {
      await db.execute(sql`delete from tenant_members where tenant_id = ${platformTenantId}::uuid`);
      await db.execute(sql`delete from tenants where id = ${platformTenantId}::uuid`);
    }
    process.env['CIRCLS_INTERNAL_TENANT_SLUG'] = prevSlug ?? 'circls-internal';
    __resetPlatformTenantCacheForTesting();
    await app.close();
    await closeDb();
  });

  const refund = (token: string, amountPaise: number) =>
    app.inject({
      method: 'POST',
      url: `/v1/admin/payments/${paymentId}/refund`,
      headers: bearer(token),
      payload: { amountPaise, reason: 'goodwill' },
    });

  it('partner owner (payments.refund) can refund their tenant payment', async () => {
    const res = await refund('owner', 1000);
    expect(res.statusCode).toBe(200);
  });

  it('partner manager (payments.refund) can refund their tenant payment', async () => {
    const res = await refund('manager', 1000);
    expect(res.statusCode).toBe(200);
  });

  it('partner staff (no payments.refund) is rejected with 403', async () => {
    const res = await refund('staff', 1000);
    expect(res.statusCode).toBe(403);
    expect(res.json().error.code).toBe('admin_required');
  });

  it('partner readonly (no payments.refund) is rejected with 403', async () => {
    const res = await refund('readonly', 1000);
    expect(res.statusCode).toBe(403);
    expect(res.json().error.code).toBe('admin_required');
  });

  it('platform admin (admin.payouts.execute) can refund any tenant payment', async () => {
    const res = await refund('padmin', 1000);
    expect(res.statusCode).toBe(200);
  });

  // A booking can carry more than one charge (a gateway switch, a failover,
  // a duplicate payment): the refund goes to the one in the URL.
  it('refunds the charge in the URL, not another charge of the booking', async () => {
    const [b] = await db
      .insert(bookings)
      .values({
        tenantId,
        itemType: 'slot',
        channel: 'circls',
        paymentMethod: 'razorpay_route',
        status: 'confirmed',
        totalPaise: 30000,
        createdByUserId: userIds['owner']!,
      })
      .returning();
    const charge = (createdAt: Date) =>
      db
        .insert(payments)
        .values({
          bookingId: b!.id,
          tenantId,
          provider: 'stub',
          amountPaise: 30000,
          currency: 'INR',
          status: 'captured',
          kind: 'charge',
          createdAt,
        })
        .returning();
    const [first] = await charge(new Date(Date.now() - 60_000));
    const [second] = await charge(new Date());

    // The older charge: without its id the refund would go to the newest.
    const res = await app.inject({
      method: 'POST',
      url: `/v1/admin/payments/${first!.id}/refund`,
      headers: bearer('padmin'),
      payload: { amountPaise: 30000, reason: 'duplicate' },
    });
    expect(res.statusCode).toBe(200);
    const refunds = await db
      .select()
      .from(payments)
      .where(sql`booking_id = ${b!.id} and kind = 'refund'`);
    expect(refunds).toHaveLength(1);
    expect(refunds[0]!.metadata['chargePaymentId']).toBe(first!.id);
    const [untouched] = await db.select().from(payments).where(sql`id = ${second!.id}`);
    expect(untouched!.status).toBe('captured');
  });

  describe('money paid out to the partner', () => {
    const DAY = 86_400_000;
    let week = 0;

    type Line = 'paid' | 'pending';

    /** Each sale gets its own settlement week: a tenant has one payout a week. */
    function nextWeek() {
      week += 1;
      const periodStart = new Date(Date.now() - (week + 1) * 7 * DAY);
      const periodEnd = new Date(periodStart.getTime() + 7 * DAY);
      return { periodStart, periodEnd, releasedAt: new Date(periodStart.getTime() + DAY) };
    }

    /** A captured charge for `bookingId`, released into its week's payout. */
    async function charge(bookingId: string, amountPaise: number, releasedAt: Date) {
      const [p] = await db
        .insert(payments)
        .values({
          bookingId,
          tenantId,
          provider: 'stub',
          amountPaise,
          currency: 'INR',
          status: 'captured',
          kind: 'charge',
          settlementHoldUntil: releasedAt,
          settlementReleasedAt: releasedAt,
        })
        .returning();
      return p!.id;
    }

    /** The week's payout, with one line for the item in `line` state. */
    async function payOut(
      { periodStart, periodEnd }: { periodStart: Date; periodEnd: Date },
      itemType: 'slot' | 'event' | 'membership',
      itemId: string,
      line: Line,
    ) {
      const [po] = await db
        .insert(payouts)
        .values({ tenantId, provider: 'stub', periodStart, periodEnd, amountPaise: 50000, status: line })
        .returning();
      await db.insert(payoutItems).values({
        payoutId: po!.id,
        tenantId,
        itemType,
        itemId,
        amountPaise: 50000,
        status: line,
        ...(line === 'paid' ? { paidAt: new Date(), paidReference: 'NEFT-1' } : {}),
      });
    }

    /** An event that ended weeks ago with one ₹500 registration. */
    async function seedEvent(line: Line, totalPaise = 50000) {
      const w = nextWeek();
      const [ev] = await db
        .insert(events)
        .values({
          tenantId,
          name: 'Paid Out Cup',
          startsAt: new Date(w.releasedAt.getTime() - 5 * 3_600_000),
          endsAt: new Date(w.releasedAt.getTime() - 3 * 3_600_000),
          status: 'completed',
          pricePaise: totalPaise,
          addressJson: { city: 'Mumbai' },
          tzName: 'Asia/Kolkata',
        })
        .returning();
      const [b] = await db
        .insert(bookings)
        .values({
          tenantId,
          itemType: 'event',
          itemData: { eventId: ev!.id },
          channel: 'circls',
          paymentMethod: totalPaise > 0 ? 'razorpay_route' : 'free',
          status: 'confirmed',
          totalPaise,
          customerName: 'Attendee',
          customerContact: '+919886120034',
          createdByUserId: userIds['owner']!,
        })
        .returning();
      const chargeId = totalPaise > 0 ? await charge(b!.id, totalPaise, w.releasedAt) : '';
      await payOut(w, 'event', ev!.id, line);
      return { eventId: ev!.id, bookingId: b!.id, chargeId };
    }

    /** A court booking played weeks ago, paid ₹500 online. */
    async function seedCourt(line: Line) {
      const w = nextWeek();
      const [v] = await db.insert(venues).values({ tenantId, name: 'Paid Out Arena' }).returning();
      const [a] = await db
        .insert(arenas)
        .values({ venueId: v!.id, name: 'Court 1' })
        .returning();
      const start = new Date(w.releasedAt.getTime() - 4 * 3_600_000);
      const end = new Date(start.getTime() + 3_600_000);
      const [b] = await db
        .insert(bookings)
        .values({
          tenantId,
          venueId: v!.id,
          slotArenaId: a!.id,
          timeRange: `[${start.toISOString()},${end.toISOString()})`,
          itemType: 'slot',
          channel: 'circls',
          paymentMethod: 'razorpay_route',
          status: 'completed',
          totalPaise: 50000,
          customerName: 'Player',
          customerContact: 'player@x.com',
          createdByUserId: userIds['owner']!,
        })
        .returning();
      await charge(b!.id, 50000, w.releasedAt);
      await payOut(w, 'slot', v!.id, line);
      const window = new URLSearchParams({
        from: new Date(start.getTime() - DAY).toISOString(),
        to: new Date(end.getTime() + DAY).toISOString(),
      }).toString();
      return { venueId: v!.id, bookingId: b!.id, window };
    }

    /** Two passes bought in one ₹500 payment, still running. */
    async function seedMembers(line: Line) {
      const w = nextWeek();
      const [plan] = await db
        .insert(memberships)
        .values({ tenantId, name: 'Annual', durationDays: 365, pricePaise: 25000 })
        .returning();
      const [b] = await db
        .insert(bookings)
        .values({
          tenantId,
          itemType: 'membership',
          itemData: { membershipId: plan!.id },
          channel: 'circls',
          paymentMethod: 'razorpay_route',
          status: 'confirmed',
          totalPaise: 50000,
          customerName: 'Member',
          createdByUserId: userIds['owner']!,
        })
        .returning();
      const paymentId = await charge(b!.id, 50000, w.releasedAt);
      const passes = await db
        .insert(userMemberships)
        .values(
          [1, 2].map(() => ({
            userId: userIds['readonly']!,
            membershipId: plan!.id,
            paymentId,
            bookingId: b!.id,
            startsAt: w.releasedAt,
            endsAt: new Date(Date.now() + 300 * DAY),
          })),
        )
        .returning();
      await payOut(w, 'membership', plan!.id, line);
      return { planId: plan!.id, bookingId: b!.id, passId: passes[0]!.id };
    }

    const passStates = async (planId: string) =>
      (await db.select().from(userMemberships).where(sql`membership_id = ${planId}`)).map(
        (m) => m.status,
      );

    const get = (url: string, token: string) =>
      app.inject({ method: 'GET', url, headers: bearer(token) });
    const post = (url: string, token: string, payload: Record<string, unknown>) =>
      app.inject({ method: 'POST', url, headers: bearer(token), payload });

    async function state(bookingId: string) {
      const [b] = await db.select().from(bookings).where(sql`id = ${bookingId}`);
      const refunds = await db
        .select()
        .from(payments)
        .where(sql`booking_id = ${bookingId} and kind = 'refund'`);
      return { status: b!.status, refunded: refunds.map((r) => Number(r.amountPaise)) };
    }

    it('is marked paid out for the partner, whose refund is refused', async () => {
      const { eventId, bookingId, chargeId } = await seedEvent('paid');

      const list = await get(`/v1/tenants/${tenantId}/events/${eventId}/bookings`, 'owner');
      expect(list.json().rows[0]).toMatchObject({ id: bookingId, paidOut: true });
      const preview = await get(`/v1/bookings/${bookingId}/refund-preview`, 'owner');
      expect(preview.json()).toMatchObject({ refundPaise: 50000, paidOut: true });

      const cancel = await post(`/v1/bookings/${bookingId}/cancel`, 'owner', { reason: 'x' });
      expect(cancel.statusCode).toBe(409);
      expect(cancel.json().error.code).toBe('already_paid_out');
      // Nor by going at the payment itself.
      const direct = await post(`/v1/admin/payments/${chargeId}/refund`, 'owner', {
        amountPaise: 1000,
        reason: 'x',
      });
      expect(direct.statusCode).toBe(409);
      expect(direct.json().error.code).toBe('already_paid_out');
      expect(await state(bookingId)).toEqual({ status: 'confirmed', refunded: [] });
    });

    it('can still be refunded by Circls from the admin portal', async () => {
      const { eventId, bookingId } = await seedEvent('paid');
      const list = await get(`/v1/admin/events/${eventId}/bookings`, 'padmin');
      expect(list.json().rows[0]).toMatchObject({ id: bookingId, paidOut: true });
      const preview = await get(`/v1/admin/bookings/${bookingId}/refund-preview`, 'padmin');
      expect(preview.json()).toMatchObject({ refundPaise: 50000, paidOut: true });

      const noReason = await post(`/v1/admin/bookings/${bookingId}/refund`, 'padmin', { reason: ' ' });
      expect(noReason.statusCode).toBe(400);
      const res = await post(`/v1/admin/bookings/${bookingId}/refund`, 'padmin', { reason: 'goodwill' });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toMatchObject({
        status: 'cancelled',
        refundPaise: 50000,
        refundStatus: 'processed',
      });
      expect(await state(bookingId)).toEqual({ status: 'cancelled', refunded: [-50000] });
    });

    it('says so when the gateway refuses the refund', async () => {
      const { bookingId, chargeId } = await seedEvent('paid');
      await db.execute(sql`
        update payments set provider = 'stripe', provider_payment_id = ${`pi_${bookingId}`}
         where id = ${chargeId}
      `);
      const refused = vi
        .spyOn(getGateway('stripe'), 'refundPayment')
        .mockResolvedValue({ id: 're_1', status: 'failed', amountMinor: 50000 });
      try {
        const res = await post(`/v1/admin/bookings/${bookingId}/refund`, 'padmin', { reason: 'x' });
        expect(res.statusCode).toBe(200);
        expect(res.json()).toMatchObject({ refundPaise: 50000, refundStatus: 'failed' });
      } finally {
        refused.mockRestore();
      }
    });

    it('hides contact details from Circls staff, in the lists and the search', async () => {
      const event = await seedEvent('paid');
      const court = await seedCourt('paid');
      const { planId } = await seedMembers('paid');
      const eventUrl = `/v1/admin/events/${event.eventId}/bookings`;
      const courtUrl = `/v1/admin/venues/${court.venueId}/bookings?${court.window}`;
      const planUrl = `/v1/admin/memberships/${planId}/members`;
      const first = async (url: string, token: string) => (await get(url, token)).json().rows[0];

      expect(await first(eventUrl, 'padmin')).toMatchObject({ customerPhone: '+919886120034' });
      expect(await first(courtUrl, 'padmin')).toMatchObject({ customerContact: 'player@x.com' });
      expect(await first(planUrl, 'padmin')).toMatchObject({ buyerContact: 'ar_readonly@x.com' });

      expect(await first(eventUrl, 'pstaff')).toMatchObject({
        customerName: 'Attendee',
        customerContact: null,
        customerEmail: null,
        customerPhone: null,
        answers: [],
      });
      expect(await first(courtUrl, 'pstaff')).toMatchObject({ customerContact: null, note: null });
      expect(await first(planUrl, 'pstaff')).toMatchObject({ buyerContact: null, note: null });

      const found = async (url: string, q: string, token: string) =>
        (await get(`${url}?${new URLSearchParams({ q })}`, token)).json().rows.length;
      expect(await found(eventUrl, 'attend', 'pstaff')).toBe(1);
      expect(await found(eventUrl, 'nobody', 'padmin')).toBe(0);
      expect(await found(eventUrl, '%', 'padmin')).toBe(0);
      expect(await found(eventUrl, '98861 20034', 'padmin')).toBe(1);
      expect(await found(eventUrl, '98861 20034', 'pstaff')).toBe(0);
      expect(await found(planUrl, 'ar_readonly@', 'padmin')).toBe(2);
      expect(await found(planUrl, 'ar_readonly@', 'pstaff')).toBe(0);
    });

    it('gives each sale its own currency', async () => {
      const { eventId, bookingId } = await seedEvent('paid');
      await db.execute(sql`update bookings set currency = 'USD' where id = ${bookingId}`);
      const list = await get(`/v1/admin/events/${eventId}/bookings`, 'padmin');
      expect(list.json().rows[0]).toMatchObject({ currency: 'USD' });
    });

    it('keeps the admin refund to the Circls team', async () => {
      const { eventId, bookingId } = await seedEvent('paid');
      for (const res of [
        await get(`/v1/admin/events/${eventId}/bookings`, 'owner'),
        await get(`/v1/admin/bookings/${bookingId}/refund-preview`, 'owner'),
        await post(`/v1/admin/bookings/${bookingId}/refund`, 'owner', { reason: 'x' }),
      ]) {
        expect(res.statusCode).toBe(403);
      }
      expect(await state(bookingId)).toEqual({ status: 'confirmed', refunded: [] });
    });

    it('stays refundable by the partner while the payout is only pending', async () => {
      const { eventId, bookingId } = await seedEvent('pending');
      const list = await get(`/v1/tenants/${tenantId}/events/${eventId}/bookings`, 'owner');
      expect(list.json().rows[0]).toMatchObject({ paidOut: false });
      const res = await post(`/v1/bookings/${bookingId}/cancel`, 'owner', { reason: 'x' });
      expect(res.statusCode).toBe(200);
      expect(await state(bookingId)).toEqual({ status: 'cancelled', refunded: [-50000] });
    });

    it('lets the partner cancel a free registration, which returns no money', async () => {
      const { bookingId } = await seedEvent('paid', 0);
      const res = await post(`/v1/bookings/${bookingId}/cancel`, 'owner', { reason: 'x' });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toMatchObject({ refundPaise: 0 });
    });

    it('covers a court booking: refused to the partner, open to Circls', async () => {
      const { venueId, bookingId, window } = await seedCourt('paid');
      const list = await get(`/v1/venues/${venueId}/bookings?${window}`, 'owner');
      expect(list.json()).toMatchObject([{ id: bookingId, paidOut: true }]);
      const preview = await get(`/v1/bookings/${bookingId}/refund-preview`, 'owner');
      expect(preview.json()).toMatchObject({ refundPaise: 50000, paidOut: true });
      const cancel = await post(`/v1/bookings/${bookingId}/cancel`, 'owner', { reason: 'x' });
      expect(cancel.statusCode).toBe(409);
      expect(cancel.json().error.code).toBe('already_paid_out');
      expect(await state(bookingId)).toEqual({ status: 'completed', refunded: [] });

      const adminUrl = `/v1/admin/venues/${venueId}/bookings`;
      expect((await get(`${adminUrl}?${window}`, 'owner')).statusCode).toBe(403);
      expect((await get(adminUrl, 'padmin')).statusCode).toBe(400);
      const adminList = await get(`${adminUrl}?${window}`, 'padmin');
      expect(adminList.json().rows).toMatchObject([
        { id: bookingId, arenaName: 'Court 1', paidOut: true },
      ]);
      const res = await post(`/v1/admin/bookings/${bookingId}/refund`, 'padmin', { reason: 'x' });
      expect(res.statusCode).toBe(200);
      expect(await state(bookingId)).toEqual({ status: 'cancelled', refunded: [-50000] });
    });

    it('leaves a court booking to the partner while the payout is pending', async () => {
      const { venueId, bookingId, window } = await seedCourt('pending');
      const list = await get(`/v1/venues/${venueId}/bookings?${window}`, 'owner');
      expect(list.json()).toMatchObject([{ id: bookingId, paidOut: false }]);
      const res = await post(`/v1/bookings/${bookingId}/cancel`, 'owner', { reason: 'x' });
      expect(res.statusCode).toBe(200);
      expect(await state(bookingId)).toEqual({ status: 'cancelled', refunded: [-50000] });
    });

    it('covers a membership, and the Circls refund ends every pass it paid for', async () => {
      const { planId, bookingId, passId } = await seedMembers('paid');
      const partnerUrl = `/v1/tenants/${tenantId}/memberships/${planId}`;
      const list = await get(`${partnerUrl}/purchases`, 'owner');
      expect(list.json().rows).toHaveLength(2);
      expect(list.json().rows[0]).toMatchObject({ refundable: true, paidOut: true });
      const refused = await post(`${partnerUrl}/members/${passId}/refund`, 'owner', { reason: 'x' });
      expect(refused.statusCode).toBe(409);
      expect(refused.json().error.code).toBe('already_paid_out');
      expect(await passStates(planId)).toEqual(['active', 'active']);

      const adminUrl = `/v1/admin/memberships/${planId}/members`;
      expect((await get(adminUrl, 'owner')).statusCode).toBe(403);
      const adminList = await get(adminUrl, 'padmin');
      expect(adminList.json().rows[0]).toMatchObject({ bookingId, purchasePasses: 2, paidOut: true });
      const res = await post(`/v1/admin/bookings/${bookingId}/refund`, 'padmin', { reason: 'x' });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toMatchObject({ status: 'cancelled', refundPaise: 50000 });
      expect(await state(bookingId)).toEqual({ status: 'cancelled', refunded: [-50000] });
      expect(await passStates(planId)).toEqual(['cancelled', 'cancelled']);
    });

    it('still lets Circls refund a member the partner has already ended', async () => {
      const { planId, bookingId } = await seedMembers('paid');
      await db.execute(sql`
        update user_memberships set status = 'cancelled' where membership_id = ${planId}
      `);
      const list = await get(`/v1/admin/memberships/${planId}/members`, 'padmin');
      expect(list.json().rows[0]).toMatchObject({ bookingId, refundable: false, paidOut: true });
      const res = await post(`/v1/admin/bookings/${bookingId}/refund`, 'padmin', { reason: 'x' });
      expect(res.statusCode).toBe(200);
      expect(await state(bookingId)).toEqual({ status: 'cancelled', refunded: [-50000] });
    });

    it('says how many other passes a refund ends, from an ended one too', async () => {
      const { planId, passId } = await seedMembers('paid');
      await db.execute(sql`update user_memberships set status = 'cancelled' where id = ${passId}`);
      const rows = (await get(`/v1/admin/memberships/${planId}/members`, 'padmin')).json().rows as {
        userMembershipId: string;
        otherPasses: number;
      }[];
      const others = Object.fromEntries(
        rows.map((r) => [r.userMembershipId === passId ? 'ended' : 'standing', r.otherPasses]),
      );
      expect(others).toEqual({ ended: 1, standing: 0 });
    });

    it('leaves a membership to the partner while the payout is pending', async () => {
      const { planId, bookingId, passId } = await seedMembers('pending');
      const res = await post(
        `/v1/tenants/${tenantId}/memberships/${planId}/members/${passId}/refund`,
        'owner',
        { reason: 'x' },
      );
      expect(res.statusCode).toBe(200);
      expect(await state(bookingId)).toEqual({ status: 'cancelled', refunded: [-50000] });
      expect(await passStates(planId)).toEqual(['cancelled', 'cancelled']);
    });
  });
});
