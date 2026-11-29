import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

// The paid path needs a payments row but not a gateway: insert a real row so
// `user_memberships.payment_id` satisfies its FK (as memberships_service.test.ts does).
vi.mock('./payments_service.js', async (importOriginal) => {
  const actual = (await importOriginal()) as Record<string, unknown>;
  return {
    ...actual,
    createPaymentOrder: vi.fn(
      async (input: { bookingId: string; tenantId: string; amountPaise: number; provider: string }) => {
        const { db } = await import('../db/client.js');
        const { payments } = await import('../db/schema/index.js');
        const [p] = await db
          .insert(payments)
          .values({
            bookingId: input.bookingId,
            tenantId: input.tenantId,
            provider: 'stub',
            amountPaise: input.amountPaise,
            currency: 'INR',
            status: 'pending',
            kind: 'charge',
            providerOrderId: `order_stub_${input.bookingId}`,
            metadata: { mocked: true },
          })
          .returning();
        return {
          paymentId: p!.id,
          providerOrderId: `order_stub_${input.bookingId}`,
          provider: input.provider,
        };
      },
    ),
  };
});

const { closeDb, db, pingDb } = await import('../db/client.js');
const { tenants, users } = await import('../db/schema/index.js');
const { sql } = await import('drizzle-orm');
const { createMembership, listMembershipPurchases, purchaseMembership, refundMember, updateMember } =
  await import('./memberships_service.js');
const { listTiers } = await import('./membership_tiers_service.js');
const { issueQrTicketsForBooking } = await import('./qr_ticket_service.js');
const { MAX_PASSES_PER_PURCHASE } = await import('../lib/membership_purchase.js');
const { sweepAbandonedCarts } = await import('./booking_service_track_b.js');
const { priceItem } = await import('./coupon_service.js');

const runIntegration = Boolean(process.env.RUN_INTEGRATION);

const QR_ON = {
  enabled: true,
  multiUse: true,
  maxScans: null,
  validFromOffsetMin: null,
  validUntilOffsetMin: null,
};

interface PassRow {
  id: string;
  tier: string | null;
  status: string;
  booking_id: string | null;
  payment_id: string | null;
  tickets: number;
}

describe.skipIf(!runIntegration)('buying several passes in one purchase', () => {
  let tenantId: string;
  let actorUserId: string;
  let buyerId: string;
  const stamp = Date.now();

  beforeAll(async () => {
    await pingDb();
    const [t] = await db.insert(tenants).values({ name: 'Multi Co', slug: `multico-${stamp}` }).returning();
    tenantId = t!.id;
    const [u1] = await db
      .insert(users)
      .values({ firebaseUid: `multi-fb-actor-${stamp}`, email: `multi-actor-${stamp}@x.com` })
      .returning();
    actorUserId = u1!.id;
    const [u2] = await db
      .insert(users)
      .values({ firebaseUid: `multi-fb-buyer-${stamp}`, email: `multi-buyer-${stamp}@x.com` })
      .returning();
    buyerId = u2!.id;
  });

  afterAll(async () => {
    await closeDb();
  });

  async function plan(
    name: string,
    tiers: { name: string; pricePaise: number; capacity?: number | null; minQuantity?: number | null }[],
  ) {
    const m = await createMembership({
      tenantId,
      actorUserId,
      name: `${name} ${stamp}`,
      qrTicketConfig: QR_ON as never,
      tiers: tiers.map((t) => ({ durationDays: 30, capacity: null, ...t })),
    });
    const byName = Object.fromEntries((await listTiers(db, m.id)).map((t) => [t.name, t]));
    return { id: m.id, tier: (n: string) => byName[n]!.id };
  }

  async function passes(ids: string[]): Promise<PassRow[]> {
    const rows = (await db.execute(sql`
      select um.id, mt.name as tier, um.status, um.booking_id, um.payment_id,
             (select count(*)::int from qr_tickets q where q.user_membership_id = um.id) as tickets
        from user_memberships um
        left join membership_tiers mt on mt.id = um.membership_tier_id
       where um.id in (${sql.join(ids.map((id) => sql`${id}::uuid`), sql`, `)})
    `)) as unknown as PassRow[];
    // In the order bought.
    return ids.map((id) => rows.find((r) => r.id === id)!);
  }

  it('a single pass is bought exactly as before', async () => {
    const p = await plan('Solo', [{ name: 'Day Pass', pricePaise: 0 }]);
    const res = await purchaseMembership({ membershipId: p.id, userId: buyerId, membershipTierId: p.tier('Day Pass') });
    expect(res.userMembershipIds).toEqual([res.userMembershipId]);
    const [row] = await passes(res.userMembershipIds);
    expect(row).toMatchObject({ tier: 'Day Pass', status: 'active', tickets: 1 });
  });

  it('free: several tiers and quantities become one pass each, every one with its own QR', async () => {
    const p = await plan('Free mix', [
      { name: 'Day Pass', pricePaise: 0 },
      { name: 'Monthly', pricePaise: 0 },
    ]);
    const res = await purchaseMembership({
      membershipId: p.id,
      userId: buyerId,
      lines: [
        { membershipTierId: p.tier('Day Pass'), quantity: 2 },
        { membershipTierId: p.tier('Monthly'), quantity: 1 },
      ],
    });
    expect(res.userMembershipIds).toHaveLength(3);
    expect(res.userMembershipId).toBe(res.userMembershipIds[0]);
    const rows = await passes(res.userMembershipIds);
    expect(rows.map((r) => r.tier)).toEqual(['Day Pass', 'Day Pass', 'Monthly']);
    expect(rows.every((r) => r.status === 'active' && r.tickets === 1)).toBe(true);
    // No money, no coupon: no booking stands behind a plain free sign-up.
    expect(rows.every((r) => r.booking_id === null && r.payment_id === null)).toBe(true);
  });

  it('paid: one booking and one payment cover every pass, priced as the sum', async () => {
    const p = await plan('Paid mix', [
      { name: 'Day Pass', pricePaise: 65000 },
      { name: 'Monthly', pricePaise: 500000 },
    ]);
    const res = await purchaseMembership({
      membershipId: p.id,
      userId: buyerId,
      lines: [
        { membershipTierId: p.tier('Day Pass'), quantity: 3 },
        { membershipTierId: p.tier('Monthly'), quantity: 1 },
      ],
    });
    expect(res.userMembershipIds).toHaveLength(4);
    expect(res.paymentId).toBeTruthy();

    const rows = await passes(res.userMembershipIds);
    const bookingId = rows[0]!.booking_id!;
    expect(bookingId).toBeTruthy();
    expect(rows.every((r) => r.booking_id === bookingId && r.payment_id === res.paymentId)).toBe(true);

    const [b] = (await db.execute(sql`
      select base_paise::int as base, status, item_data from bookings where id = ${bookingId}::uuid
    `)) as unknown as {
      base: number;
      status: string;
      item_data: { userMembershipId: string; userMembershipIds: string[]; lines: unknown[] };
    }[];
    expect(b!.base).toBe(3 * 65000 + 500000);
    expect(b!.status).toBe('pending');
    // Older readers still find the first pass; the rest are listed beside it.
    expect(b!.item_data.userMembershipId).toBe(res.userMembershipIds[0]);
    expect(b!.item_data.userMembershipIds).toEqual(res.userMembershipIds);
    expect(b!.item_data.lines).toEqual([
      { tierId: p.tier('Day Pass'), quantity: 3, unitPricePaise: 65000 },
      { tierId: p.tier('Monthly'), quantity: 1, unitPricePaise: 500000 },
    ]);

    // Nothing is issued until the payment lands…
    expect(rows.every((r) => r.tickets === 0)).toBe(true);
    // …and until then the partner's list says so, and offers no refund.
    const unpaid = await listMembershipPurchases(tenantId, p.id);
    expect(unpaid).toHaveLength(4);
    expect(unpaid.every((m) => m.awaitingPayment && !m.refundable)).toBe(true);
    // The customer is paying for all four: none can be ended, re-dated or
    // refunded from under them, whichever app asks.
    const one = res.userMembershipIds[1]!;
    const awaiting = { code: 'membership_awaiting_payment' };
    await expect(
      updateMember({ tenantId, actorUserId }, one, p.id, { status: 'cancelled' }),
    ).rejects.toMatchObject(awaiting);
    await expect(
      updateMember({ tenantId, actorUserId }, one, p.id, { endsAt: new Date(Date.now() + 90 * 86_400_000) }),
    ).rejects.toMatchObject(awaiting);
    await expect(refundMember({ tenantId, actorUserId }, one, p.id, 'too soon')).rejects.toMatchObject(awaiting);
    expect((await passes(res.userMembershipIds)).every((r) => r.status === 'active')).toBe(true);
    // …and then every pass gets its own QR, once, however often the capture is replayed.
    await db.execute(sql`update bookings set status = 'confirmed' where id = ${bookingId}::uuid`);
    expect(await issueQrTicketsForBooking(bookingId)).toHaveLength(4);
    await issueQrTicketsForBooking(bookingId);
    expect((await passes(res.userMembershipIds)).map((r) => r.tickets)).toEqual([1, 1, 1, 1]);

    // The partner's member list shows each pass, and that four share a payment.
    const listed = await listMembershipPurchases(tenantId, p.id);
    expect(listed).toHaveLength(4);
    expect(listed.every((m) => m.purchasePasses === 4 && m.refundable && !m.awaitingPayment)).toBe(true);
    // Paid for, they are the partner's to manage again.
    await updateMember({ tenantId, actorUserId }, one, p.id, { status: 'cancelled' });
    const after = await listMembershipPurchases(tenantId, p.id, 'active');
    expect(after).toHaveLength(3);
    expect(after.every((m) => m.purchasePasses === 3)).toBe(true);
  });

  it('offers no refund once the booking behind a pass is cancelled', async () => {
    const p = await plan('Back again', [{ name: 'Monthly', pricePaise: 500000 }]);
    const res = await purchaseMembership({ membershipId: p.id, userId: buyerId, membershipTierId: p.tier('Monthly') });
    const [row] = await passes(res.userMembershipIds);
    // A refunded member the partner reactivated, or a pass left standing by a
    // checkout that was dropped: active, with the booking behind it cancelled.
    await db.execute(sql`update bookings set status = 'cancelled' where id = ${row!.booking_id}::uuid`);
    const [listed] = await listMembershipPurchases(tenantId, p.id);
    expect(listed).toMatchObject({ status: 'active', refundable: false, awaitingPayment: false });
  });

  it('a refund hands the whole payment back, so every pass of the purchase ends', async () => {
    const p = await plan('Refund all', [{ name: 'Group Pass', pricePaise: 50000, minQuantity: 5 }]);
    const res = await purchaseMembership({
      membershipId: p.id,
      userId: buyerId,
      lines: [{ membershipTierId: p.tier('Group Pass'), quantity: 5 }],
    });
    const [first] = await passes([res.userMembershipIds[0]!]);
    await db.execute(sql`update bookings set status = 'confirmed' where id = ${first!.booking_id}::uuid`);
    // Refund the third pass; all five came from one payment.
    const out = await refundMember({ tenantId, actorUserId }, res.userMembershipIds[2]!, p.id, 'Group cancelled');
    expect(out.passesEnded).toBe(5);
    expect((await passes(res.userMembershipIds)).every((r) => r.status === 'cancelled')).toBe(true);
    // Nothing is left to refund twice.
    await expect(
      refundMember({ tenantId, actorUserId }, res.userMembershipIds[0]!, p.id, 'again'),
    ).rejects.toMatchObject({ code: 'member_already_cancelled' });
  });

  it('holds a group pass to its minimum', async () => {
    const p = await plan('Group', [{ name: 'Group Pass', pricePaise: 0, minQuantity: 5 }]);
    const tierId = p.tier('Group Pass');
    await expect(
      purchaseMembership({ membershipId: p.id, userId: buyerId, lines: [{ membershipTierId: tierId, quantity: 4 }] }),
    ).rejects.toMatchObject({ code: 'membership_min_quantity', details: { minQuantity: 5 } });
    // The old single-pass request is a quantity of one, and is refused the same way.
    await expect(
      purchaseMembership({ membershipId: p.id, userId: buyerId, membershipTierId: tierId }),
    ).rejects.toMatchObject({ code: 'membership_min_quantity' });
    const ok = await purchaseMembership({
      membershipId: p.id,
      userId: buyerId,
      lines: [{ membershipTierId: tierId, quantity: 5 }],
    });
    expect(ok.userMembershipIds).toHaveLength(5);
  });

  it('counts the whole quantity against a tier’s capacity', async () => {
    const p = await plan('Capped', [{ name: 'Classes', pricePaise: 0, capacity: 3 }]);
    const tierId = p.tier('Classes');
    await expect(
      purchaseMembership({ membershipId: p.id, userId: buyerId, lines: [{ membershipTierId: tierId, quantity: 4 }] }),
    ).rejects.toMatchObject({ code: 'membership_tier_sold_out', details: { remaining: 3 } });
    await purchaseMembership({ membershipId: p.id, userId: buyerId, lines: [{ membershipTierId: tierId, quantity: 3 }] });
    await expect(
      purchaseMembership({ membershipId: p.id, userId: buyerId, membershipTierId: tierId }),
    ).rejects.toMatchObject({ code: 'membership_tier_sold_out', message: 'This tier is sold out' });
  });

  it('an order nobody pays for gives its passes, and its seats, back', async () => {
    const p = await plan('Abandoned', [{ name: 'Classes', pricePaise: 30000, capacity: 3 }]);
    const tierId = p.tier('Classes');
    const order = { membershipId: p.id, userId: buyerId, lines: [{ membershipTierId: tierId, quantity: 3 }] };
    const res = await purchaseMembership(order);
    // While the checkout is open the seats are held.
    await expect(purchaseMembership(order)).rejects.toMatchObject({ code: 'membership_tier_sold_out' });

    // Nobody pays, and the order ages past the sweep's grace window.
    const [first] = await passes([res.userMembershipIds[0]!]);
    await db.execute(sql`
      update bookings set created_at = now() - interval '3 hours' where id = ${first!.booking_id}::uuid
    `);
    await db.execute(sql`
      update payments set created_at = now() - interval '3 hours' where booking_id = ${first!.booking_id}::uuid
    `);
    await sweepAbandonedCarts();

    expect((await passes(res.userMembershipIds)).every((r) => r.status === 'cancelled')).toBe(true);
    // The tier can be bought again.
    expect((await purchaseMembership(order)).userMembershipIds).toHaveLength(3);
  });

  it('prices a quote, and so a coupon, on the whole purchase', async () => {
    const p = await plan('Priced', [
      { name: 'Day Pass', pricePaise: 65000 },
      { name: 'Monthly', pricePaise: 500000 },
    ]);
    const other = await plan('Priced elsewhere', [{ name: 'Day Pass', pricePaise: 1 }]);
    const priced = await priceItem({
      itemType: 'membership',
      membershipId: p.id,
      lines: [
        { membershipTierId: p.tier('Day Pass'), quantity: 3 },
        { membershipTierId: p.tier('Monthly'), quantity: 1 },
      ],
    });
    expect(priced.basePaise).toBe(3 * 65000 + 500000);
    // One tier alone still prices as it did.
    expect(
      (await priceItem({ itemType: 'membership', membershipId: p.id, membershipTierId: p.tier('Monthly') })).basePaise,
    ).toBe(500000);
    // A tier of another plan is not part of this one.
    await expect(
      priceItem({
        itemType: 'membership',
        membershipId: p.id,
        lines: [{ membershipTierId: other.tier('Day Pass'), quantity: 1 }],
      }),
    ).rejects.toMatchObject({ code: 'bad_request' });
  });

  it('refuses a tier named twice, a tier of another plan, and too many passes', async () => {
    const p = await plan('Rules', [{ name: 'Day Pass', pricePaise: 0 }]);
    const other = await plan('Other', [{ name: 'Day Pass', pricePaise: 0 }]);
    const tierId = p.tier('Day Pass');
    await expect(
      purchaseMembership({
        membershipId: p.id,
        userId: buyerId,
        lines: [
          { membershipTierId: tierId, quantity: 1 },
          { membershipTierId: tierId, quantity: 2 },
        ],
      }),
    ).rejects.toMatchObject({ code: 'bad_request' });
    await expect(
      purchaseMembership({
        membershipId: p.id,
        userId: buyerId,
        lines: [{ membershipTierId: other.tier('Day Pass'), quantity: 1 }],
      }),
    ).rejects.toMatchObject({ code: 'membership_tier_not_found' });
    await expect(
      purchaseMembership({
        membershipId: p.id,
        userId: buyerId,
        lines: [{ membershipTierId: tierId, quantity: MAX_PASSES_PER_PURCHASE + 1 }],
      }),
    ).rejects.toMatchObject({ code: 'bad_request' });
  });
});
