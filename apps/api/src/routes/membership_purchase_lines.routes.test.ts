import type { FastifyInstance } from 'fastify';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.mock('../lib/firebase_admin.js', () => ({
  verifyIdToken: vi.fn(async (token: string) => {
    const map: Record<string, Record<string, unknown>> = {
      buyer: { uid: 'fbuid_lines_buyer', email: 'lines-buyer@x.com', email_verified: true },
    };
    const u = map[token];
    if (!u) throw new Error('bad token');
    return u;
  }),
}));

const { closeDb, db } = await import('../db/client.js');
const { buildServer } = await import('../server.js');
const { createMembership } = await import('../services/memberships_service.js');
const { listTiers } = await import('../services/membership_tiers_service.js');

const runIntegration = Boolean(process.env.RUN_INTEGRATION);
const bearer = (t: string) => ({ authorization: `Bearer ${t}` });

/*
 * `lines` — several tiers, a quantity of each — through the routes a customer
 * actually calls: both purchase routes and the checkout quote. Free tiers, so
 * no gateway is involved; the money path is covered at the service.
 */
describe.skipIf(!runIntegration)('buying several passes through the routes', () => {
  let app: FastifyInstance;
  let planId: string;
  let dayId: string;
  let groupId: string;
  const stamp = Date.now();

  beforeAll(async () => {
    app = await buildServer();
    await app.ready();

    const me = await app.inject({ method: 'GET', url: '/v1/me', headers: bearer('buyer') });
    expect(me.statusCode).toBe(200);
    const buyerId = (me.json() as { id: string }).id;

    const tRows = (await db.execute(sql`
      INSERT INTO tenants (name, slug) VALUES ('Lines Co', ${`linesco-${stamp}`}) RETURNING id
    `)) as unknown as { id: string }[];
    const tenantId = tRows[0]!.id;
    const plan = await createMembership({
      tenantId,
      actorUserId: buyerId,
      name: `Lines plan ${stamp}`,
      tiers: [
        { name: 'Day Pass', pricePaise: 0, durationDays: 1, capacity: null },
        { name: 'Group Pass', pricePaise: 0, durationDays: 1, capacity: null, minQuantity: 5 },
      ],
    });
    planId = plan.id;
    // On sale, as it would be once Circls approved it.
    await db.execute(sql`update memberships set status = 'active' where id = ${planId}::uuid`);
    const tiers = Object.fromEntries((await listTiers(db, planId)).map((t) => [t.name, t.id]));
    dayId = tiers['Day Pass']!;
    groupId = tiers['Group Pass']!;
  });

  afterAll(async () => {
    await app.close();
    await closeDb();
  });

  const post = (url: string, payload: unknown) =>
    app.inject({ method: 'POST', url, headers: bearer('buyer'), payload: payload as Record<string, unknown> });

  it('the customer route buys every line, and says which passes it made', async () => {
    const res = await post(`/v1/consumer/memberships/${planId}/purchase`, {
      lines: [
        { membershipTierId: dayId, quantity: 2 },
        { membershipTierId: groupId, quantity: 5 },
      ],
    });
    expect(res.statusCode).toBe(200);
    const body = res.json() as { userMembershipId: string; userMembershipIds: string[] };
    expect(body.userMembershipIds).toHaveLength(7);
    expect(body.userMembershipId).toBe(body.userMembershipIds[0]);

    const rows = (await db.execute(sql`
      select mt.name, count(*)::int as n
        from user_memberships um join membership_tiers mt on mt.id = um.membership_tier_id
       where um.id in (${sql.join(body.userMembershipIds.map((id) => sql`${id}::uuid`), sql`, `)})
       group by mt.name order by mt.name
    `)) as unknown as { name: string; n: number }[];
    expect(rows).toEqual([
      { name: 'Day Pass', n: 2 },
      { name: 'Group Pass', n: 5 },
    ]);
  });

  it('the other purchase route takes lines too, and one tier alone still works', async () => {
    const many = await post(`/v1/memberships/${planId}/purchase`, {
      lines: [{ membershipTierId: dayId, quantity: 3 }],
    });
    expect(many.statusCode).toBe(200);
    expect((many.json() as { userMembershipIds: string[] }).userMembershipIds).toHaveLength(3);

    const one = await post(`/v1/consumer/memberships/${planId}/purchase`, { membershipTierId: dayId });
    expect(one.statusCode).toBe(200);
    expect((one.json() as { userMembershipIds: string[] }).userMembershipIds).toHaveLength(1);
  });

  it('refuses a group pass below its minimum, with the minimum in the answer', async () => {
    const res = await post(`/v1/consumer/memberships/${planId}/purchase`, {
      lines: [{ membershipTierId: groupId, quantity: 4 }],
    });
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({
      error: { code: 'membership_min_quantity', details: { minQuantity: 5 } },
    });
  });

  it('answers 400 for lines that are not a cart', async () => {
    for (const lines of [
      [],
      [{ membershipTierId: dayId, quantity: 0 }],
      [{ membershipTierId: 'day-pass', quantity: 1 }],
      [{ membershipTierId: dayId, quantity: 21 }],
    ]) {
      const res = await post(`/v1/consumer/memberships/${planId}/purchase`, { lines });
      expect(res.statusCode).toBe(400);
    }
  });

  it('the quote prices the lines it is given', async () => {
    const res = await post('/v1/consumer/checkout/quote', {
      itemType: 'membership',
      membershipId: planId,
      lines: [
        { membershipTierId: dayId, quantity: 2 },
        { membershipTierId: groupId, quantity: 5 },
      ],
    });
    expect(res.statusCode).toBe(200);
    // Free tiers: nothing to pay, whatever the quantity.
    expect(res.json()).toMatchObject({ basePaise: 0, totalPaise: 0 });
    const bad = await post('/v1/consumer/checkout/quote', {
      itemType: 'membership',
      membershipId: planId,
      lines: [{ membershipTierId: dayId, quantity: 0 }],
    });
    expect(bad.statusCode).toBe(400);
  });
});
