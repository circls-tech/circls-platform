import type { FastifyInstance } from 'fastify';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.mock('../lib/firebase_admin.js', () => ({
  verifyIdToken: vi.fn(async (token: string) => {
    const map: Record<string, Record<string, unknown>> = {
      door: { uid: 'fbuid_qr_door', email: 'qr-door@x.com', email_verified: true },
      outsider: { uid: 'fbuid_qr_outsider', email: 'qr-outsider@x.com', email_verified: true },
    };
    const u = map[token];
    if (!u) throw new Error('bad token');
    return u;
  }),
}));

const { closeDb, db } = await import('../db/client.js');
const { buildServer } = await import('../server.js');

const runIntegration = Boolean(process.env.RUN_INTEGRATION);
const bearer = (t: string) => ({ authorization: `Bearer ${t}` });

/*
 * The passes of one booking, for checking a party in together. It is a read
 * any member may make — and nobody else: the list is what tells door staff
 * which pass ids to check in.
 */
describe.skipIf(!runIntegration)('GET /v1/tenants/:tenantId/bookings/:bookingId/qr-tickets', () => {
  let app: FastifyInstance;
  let tenantId: string;
  let bookingId: string;
  const stamp = Date.now();
  const url = () => `/v1/tenants/${tenantId}/bookings/${bookingId}/qr-tickets`;

  beforeAll(async () => {
    app = await buildServer();
    await app.ready();

    const me = await app.inject({ method: 'GET', url: '/v1/me', headers: bearer('door') });
    expect(me.statusCode).toBe(200);
    const doorUserId = (me.json() as { id: string }).id;
    // The outsider has an account, but no place in this organisation.
    expect((await app.inject({ method: 'GET', url: '/v1/me', headers: bearer('outsider') })).statusCode).toBe(200);

    const tRows = (await db.execute(sql`
      INSERT INTO tenants (name, slug) VALUES ('Door Co', ${`doorco-${stamp}`}) RETURNING id
    `)) as unknown as { id: string }[];
    tenantId = tRows[0]!.id;
    // Read-only is enough: checking in needs no capability.
    await db.execute(sql`
      INSERT INTO tenant_members (tenant_id, user_id, role)
      VALUES (${tenantId}::uuid, ${doorUserId}::uuid, 'readonly')
    `);
    const bRows = (await db.execute(sql`
      INSERT INTO bookings (tenant_id, item_type, channel, payment_method, status, item_data)
      VALUES (${tenantId}::uuid, 'event', 'circls', 'free', 'confirmed', '{}'::jsonb)
      RETURNING id
    `)) as unknown as { id: string }[];
    bookingId = bRows[0]!.id;
    await db.execute(sql`
      INSERT INTO qr_tickets (tenant_id, booking_id, item_type, code, label, status)
      VALUES (${tenantId}::uuid, ${bookingId}::uuid, 'event', ${`secret-a-${stamp}`}, 'General · 1 of 3', 'active'),
             (${tenantId}::uuid, ${bookingId}::uuid, 'event', ${`secret-b-${stamp}`}, 'General · 2 of 3', 'active'),
             (${tenantId}::uuid, ${bookingId}::uuid, 'event', ${`secret-c-${stamp}`}, 'General · 3 of 3', 'revoked')
    `);
  });

  afterAll(async () => {
    await app.close();
    await closeDb();
  });

  it('lists the booking’s live passes to a member, without their codes', async () => {
    const res = await app.inject({ method: 'GET', url: url(), headers: bearer('door') });
    expect(res.statusCode).toBe(200);
    const { rows } = res.json() as { rows: Record<string, unknown>[] };
    expect(rows.map((r) => r['label'])).toEqual(['General · 1 of 3', 'General · 2 of 3']);
    expect(Object.keys(rows[0]!).sort()).toEqual([
      'id',
      'label',
      'lastScannedAt',
      'maxScans',
      'multiUse',
      'scanCount',
      'sharedWith',
      'status',
      'validFrom',
      'validUntil',
    ]);
    // The code is the credential: it must not be anywhere in the response.
    expect(res.body).not.toContain(`secret-a-${stamp}`);
    expect(res.body).not.toContain('code');
  });

  it('checks one of them in by its id, and says how many are left', async () => {
    const list = await app.inject({ method: 'GET', url: url(), headers: bearer('door') });
    const first = (list.json() as { rows: { id: string }[] }).rows[0]!;
    const res = await app.inject({
      method: 'POST',
      url: `/v1/tenants/${tenantId}/qr-tickets/validate`,
      headers: bearer('door'),
      payload: { ticketId: first.id },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({
      outcome: 'valid',
      ticket: { id: first.id, bookingPasses: { total: 2, waiting: 1 } },
    });
  });

  it('lets a Manager undo a check-in, but not the Read-only or Staff member who can make one', async () => {
    const list = await app.inject({ method: 'GET', url: url(), headers: bearer('door') });
    const inside = (list.json() as { rows: { id: string; scanCount: number }[] }).rows.find((r) => r.scanCount === 1)!;
    const undo = (payload: Record<string, unknown>, token = 'door') =>
      app.inject({
        method: 'POST',
        url: `/v1/tenants/${tenantId}/qr-tickets/${inside.id}/undo-check-in`,
        headers: bearer(token),
        payload,
      });
    const setRole = (role: string) =>
      db.execute(sql`update tenant_members set role = ${role}::tenant_role where tenant_id = ${tenantId}::uuid`);

    expect((await undo({ scanCount: 1 })).statusCode).toBe(403);
    await setRole('staff');
    expect((await undo({ scanCount: 1 })).statusCode).toBe(403);
    expect((await undo({ scanCount: 1 }, 'outsider')).statusCode).toBe(403);
    await setRole('manager');
    expect((await undo({})).statusCode).toBe(400);
    const ok = await undo({ scanCount: 1 });
    expect(ok.statusCode).toBe(200);
    expect(ok.json()).toMatchObject({ id: inside.id, scanCount: 0, status: 'active' });
    expect(ok.body).not.toContain('secret-');
    expect((await undo({ scanCount: 1 })).statusCode).toBe(409);
    await setRole('readonly');
  });

  it('refuses someone who is not in the organisation, and a caller with no token', async () => {
    const outsider = await app.inject({ method: 'GET', url: url(), headers: bearer('outsider') });
    expect(outsider.statusCode).toBe(403);
    expect(outsider.body).not.toContain('General');
    expect((await app.inject({ method: 'GET', url: url() })).statusCode).toBe(401);
  });

  it('looks a friend up by phone for members only, and wants a whole number', async () => {
    const find = (phone: string, headers: Record<string, string>) =>
      app.inject({ method: 'POST', url: `/v1/tenants/${tenantId}/qr-tickets/find-friend`, headers, payload: { phone } });
    const ok = await find('+91 90000 22222', bearer('door'));
    expect(ok.statusCode).toBe(200);
    expect(ok.json()).toEqual({ rows: [] });
    expect((await find('9000', bearer('door'))).statusCode).toBe(400);
    expect((await find('+91 90000 22222', bearer('outsider'))).statusCode).toBe(403);
    expect((await find('+91 90000 22222', {})).statusCode).toBe(401);
  });

  it('answers 400 for an id that is not a uuid', async () => {
    const res = await app.inject({
      method: 'GET',
      url: `/v1/tenants/${tenantId}/bookings/not-a-uuid/qr-tickets`,
      headers: bearer('door'),
    });
    expect(res.statusCode).toBe(400);
  });

  it('lists nothing for a booking that is not this organisation’s', async () => {
    const res = await app.inject({
      method: 'GET',
      url: `/v1/tenants/${tenantId}/bookings/00000000-0000-7000-8000-000000000000/qr-tickets`,
      headers: bearer('door'),
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ rows: [] });
  });
});
