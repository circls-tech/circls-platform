import type { FastifyInstance } from 'fastify';
import { and, eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

// Apply to attend: an invite-only event people apply to instead of using a
// code. Integration (RUN_INTEGRATION + a real Postgres), over HTTP.
const RUN = vi.hoisted(() => Date.now());
vi.mock('../lib/firebase_admin.js', () => ({
  verifyIdToken: vi.fn(async (token: string) => {
    const known = ['owner', 'staff', 'outsider', 'ana', 'ben', 'cy'];
    if (!known.includes(token)) throw new Error('bad token');
    return { uid: `fbuid_${token}_ea_${RUN}`, email: `${token}_ea_${RUN}@x.com`, email_verified: true };
  }),
  deleteFirebaseUser: vi.fn(async () => {}),
}));

const { closeDb, db } = await import('../db/client.js');
const { buildServer } = await import('../server.js');
const {
  eventApplications,
  events,
  notifications,
  tenantMembers,
  tenants,
  users,
} = await import('../db/schema/index.js');
const { applicationQuestionsFrom } = await import('../services/event_applications_service.js');

const runIntegration = Boolean(process.env.RUN_INTEGRATION);

describe('applicationQuestionsFrom', () => {
  const q = (label: string) => ({ label, type: 'text' as const, required: false });

  it('keeps the id of a question whose wording is unchanged', () => {
    const before = applicationQuestionsFrom([q('Age?'), q('Why?')]);
    const after = applicationQuestionsFrom([q('Why?'), q('Age group?')], before);
    expect(after[0]!.id).toBe(before[1]!.id);
    expect(after[1]!.id).not.toBe(before[0]!.id);
  });

  it('gives two questions with the same wording different ids', () => {
    const before = applicationQuestionsFrom([q('Name?')]);
    const after = applicationQuestionsFrom([q('Name?'), q('Name?')], before);
    expect(new Set(after.map((x) => x.id)).size).toBe(2);
  });
});

describe.skipIf(!runIntegration)('applications to attend an event', () => {
  let app: FastifyInstance;
  let tenantId: string;
  let eventId: string;
  let tierId: string;
  const ids: Record<string, string> = {};

  async function call(
    method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
    url: string,
    token: string | null,
    payload?: Record<string, unknown>,
  ) {
    const res = await app.inject({
      method,
      url,
      headers: token ? { authorization: `Bearer ${token}` } : {},
      ...(payload ? { payload } : {}),
    });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return { status: res.statusCode, body: res.json() as any };
  }

  const adult = { label: 'Are you 18 or over?', type: 'select', required: true, options: ['Yes', 'No'] };
  const why = { label: 'Why do you want to come?', type: 'text', required: false };

  const apply = async (token: string, age = 'Yes') => {
    const ev = await call('GET', `/v1/consumer/events/${eventId}`, null);
    return call('POST', `/v1/consumer/events/${eventId}/applications`, token, {
      answers: [{ questionId: ev.body.applicationQuestions[0].id, answer: age }],
    });
  };
  const book = (token: string) =>
    call('POST', `/v1/consumer/events/${eventId}/book`, token, { lines: [{ tierId, quantity: 1 }] });
  const list = (token = 'owner') =>
    call('GET', `/v1/tenants/${tenantId}/events/${eventId}/applications`, token);
  const decide = (who: string[], decision: string, token = 'owner') =>
    call('POST', `/v1/tenants/${tenantId}/events/${eventId}/applications/decide`, token, {
      ids: who,
      decision,
    });
  const mailTo = async (who: string) =>
    (
      await db
        .select({ key: notifications.templateKey })
        .from(notifications)
        .where(eq(notifications.recipient, `${who}_ea_${RUN}@x.com`))
        .orderBy(notifications.createdAt)
    ).map((n) => n.key);

  beforeAll(async () => {
    app = await buildServer();
    const [t] = await db
      .insert(tenants)
      .values({ name: 'Apply Org', slug: `apply-org-${RUN}`, status: 'active' })
      .returning();
    tenantId = t!.id;
    for (const who of ['owner', 'staff', 'outsider', 'ana', 'ben', 'cy']) {
      const [u] = await db
        .insert(users)
        .values({
          firebaseUid: `fbuid_${who}_ea_${RUN}`,
          email: `${who}_ea_${RUN}@x.com`,
          emailVerified: true,
          displayName: who,
        })
        .returning();
      ids[who] = u!.id;
    }
    await db.insert(tenantMembers).values([
      { tenantId, userId: ids['owner']!, role: 'owner' },
      { tenantId, userId: ids['staff']!, role: 'staff' },
    ]);
    const { createEvent } = await import('../services/events_service.js');
    const ev = await createEvent(
      { tenantId, actorUserId: ids['owner']! },
      {
        tenantId,
        addressJson: { line1: '5 Lake Rd', city: 'Pune' },
        tzName: 'Asia/Kolkata',
        name: 'Members Night',
        startsAt: new Date('2032-08-01T10:00:00Z'),
        endsAt: new Date('2032-08-01T12:00:00Z'),
        tiers: [{ name: 'General', pricePaise: 0 }],
        visibility: 'access_code',
        entryMode: 'application',
        accessCode: 'LEFT-OVER',
        applicationQuestions: [adult, why] as never,
      },
    );
    eventId = ev.id;
    await db.update(events).set({ status: 'published' }).where(eq(events.id, eventId));
    const tiers = (await db.execute(
      sql`select id from event_ticket_tiers where event_id = ${eventId}`,
    )) as unknown as { id: string }[];
    tierId = tiers[0]!.id;
  });

  afterAll(async () => {
    for (const table of ['qr_tickets', 'notifications', 'audit_log']) {
      await db.execute(sql`delete from ${sql.identifier(table)} where tenant_id = ${tenantId}`);
    }
    await db.execute(
      sql`delete from event_booking_tickets where booking_id in (select id from bookings where tenant_id = ${tenantId})`,
    );
    for (const table of ['bookings', 'event_ticket_tiers', 'events', 'tenant_members']) {
      await db.execute(sql`delete from ${sql.identifier(table)} where tenant_id = ${tenantId}`);
    }
    await db.execute(sql`delete from tenants where id = ${tenantId}`);
    await db.execute(sql`delete from users where firebase_uid like ${`fbuid_%_ea_${RUN}`}`);
    await app.close();
    await closeDb();
  });

  it('stores no code, and shows the event locked with its questions', async () => {
    const [row] = await db.select().from(events).where(eq(events.id, eventId));
    expect(row!.accessCode).toBeNull();

    const ev = await call('GET', `/v1/consumer/events/${eventId}`, null);
    expect(ev.status).toBe(200);
    expect(ev.body).toMatchObject({ locked: true, entryMode: 'application', tiers: [] });
    expect(ev.body.applicationQuestions.map((q: { label: string }) => q.label)).toEqual([
      adult.label,
      why.label,
    ]);
    // The old code opens nothing, read or booking.
    const coded = await app.inject({
      method: 'GET',
      url: `/v1/consumer/events/${eventId}`,
      headers: { 'x-circls-access-code': 'LEFT-OVER' },
    });
    expect(coded.json()).toMatchObject({ locked: true });
  });

  it('refuses bad applications', async () => {
    const url = `/v1/consumer/events/${eventId}/applications`;
    expect((await call('POST', url, null, {})).status).toBe(401);
    const blank = await call('POST', url, 'ana', { answers: [] });
    expect(blank).toMatchObject({ status: 400, body: { error: { code: 'answer_required' } } });
    expect((await apply('ana', 'Maybe')).body.error.code).toBe('invalid_answer_option');
    expect((await list()).body.rows).toHaveLength(0);
  });

  it('takes one application per person and tells the organiser', async () => {
    const first = await apply('ana');
    expect(first).toMatchObject({ status: 201, body: { status: 'pending' } });
    expect((await apply('ana')).body.error.code).toBe('event_application_exists');
    await apply('ben', 'No');

    const got = await list();
    expect(got.body.counts).toEqual({ pending: 2, approved: 0, declined: 0 });
    expect(got.body.rows[1]).toMatchObject({
      name: 'ana',
      email: `ana_ea_${RUN}@x.com`,
      booked: false,
      answers: [{ label: adult.label, answer: 'Yes' }],
    });
    expect(await mailTo('owner')).toEqual(['application.received', 'application.received']);
  });

  it('lets nobody book before approval', async () => {
    expect((await book('ana')).body.error.code).toBe('event_application_required');
    const other = await call('POST', `/v1/events/${eventId}/book`, 'ana', {
      lines: [{ tierId, quantity: 1 }],
    });
    expect(other.body.error.code).toBe('event_application_required');
    const mine = await call('GET', `/v1/consumer/me/events/${eventId}/application`, 'ana');
    expect(mine.body).toMatchObject({ application: { status: 'pending' }, event: null });
  });

  it('keeps applications to the team, and decisions to Owners and Managers', async () => {
    expect((await list('outsider')).status).toBeGreaterThanOrEqual(403);
    expect((await list('staff')).status).toBe(200);
    const anyId = (await list()).body.rows[0].id;
    expect((await decide([anyId], 'approved', 'staff')).status).toBe(403);
  });

  it('approved people can book, declined people cannot', async () => {
    const rows = (await list()).body.rows as { id: string; name: string }[];
    const id = (name: string) => rows.find((r) => r.name === name)!.id;
    expect((await decide([id('ana')], 'approved')).body).toEqual({ changed: 1 });
    // Again: nothing changes, so nobody is emailed twice.
    expect((await decide([id('ana')], 'approved')).body).toEqual({ changed: 0 });
    await decide([id('ben')], 'declined');
    expect(await mailTo('ana')).toEqual(['application.approved']);
    expect(await mailTo('ben')).toEqual(['application.declined']);

    const mine = await call('GET', `/v1/consumer/me/events/${eventId}/application`, 'ana');
    expect(mine.body.event).toMatchObject({ locked: false });
    expect(mine.body.event.tiers).toHaveLength(1);

    expect((await book('ana')).status).toBe(200);
    expect((await book('ben')).body.error.code).toBe('event_application_required');
    expect((await book('cy')).body.error.code).toBe('event_application_required');
    const after = (await list()).body.rows as { name: string; booked: boolean }[];
    expect(after.find((r) => r.name === 'ana')!.booked).toBe(true);
  });

  it('can change its mind about someone', async () => {
    const ben = (await list()).body.rows.find((r: { name: string }) => r.name === 'ben').id;
    await decide([ben], 'approved');
    expect((await book('ben')).status).toBe(200);
  });

  it('clears the questions and takes no more applications once it uses a code', async () => {
    const url = `/v1/tenants/${tenantId}/events/${eventId}`;
    const noCode = await call('PATCH', url, 'owner', { entryMode: 'code' });
    expect(noCode.body.error.code).toBe('event_access_code_required');

    const coded = await call('PATCH', url, 'owner', { entryMode: 'code', accessCode: 'CLUB-NIGHT' });
    expect(coded.body).toMatchObject({ entryMode: 'code', applicationQuestions: [] });
    const refused = await call('POST', `/v1/consumer/events/${eventId}/applications`, 'cy', {});
    expect(refused.body.error.code).toBe('event_not_taking_applications');
    const anyId = (await list()).body.rows[0].id;
    expect((await decide([anyId], 'declined')).body.error.code).toBe('event_not_taking_applications');

    // Back to applications: the code goes, and earlier decisions still stand.
    const back = await call('PATCH', url, 'owner', {
      entryMode: 'application',
      applicationQuestions: [adult],
    });
    expect(back.body).toMatchObject({ entryMode: 'application', accessCode: null });
    expect((await list()).body.counts.approved).toBe(2);
  });

  it('goes public: the gate is gone', async () => {
    const url = `/v1/tenants/${tenantId}/events/${eventId}`;
    const pub = await call('PATCH', url, 'owner', { visibility: 'public' });
    expect(pub.body).toMatchObject({ entryMode: 'code', applicationQuestions: [] });
    expect((await book('cy')).status).toBe(200);
  });

  it('forgets an applicant who deletes their account', async () => {
    const { deleteMyAccount } = await import('../services/consumer_service.js');
    const aboutApplicants = () =>
      db
        .select({ status: notifications.status, payload: notifications.payload })
        .from(notifications)
        .where(
          and(eq(notifications.tenantId, tenantId), eq(notifications.templateKey, 'application.received')),
        );
    const before = await aboutApplicants();
    expect(JSON.stringify(before)).toContain('ben');
    await deleteMyAccount(`fbuid_ben_ea_${RUN}`);
    // The organiser's copy of the answers goes too, and isn't sent if waiting;
    // other people's stay.
    const after = await aboutApplicants();
    expect(after).toHaveLength(before.length);
    expect(JSON.stringify(after)).not.toContain('ben');
    expect(after.filter((n) => n.status === 'skipped')).toEqual([{ status: 'skipped', payload: {} }]);
    expect(after.some((n) => (n.payload as { applicantName?: string }).applicantName === 'ana')).toBe(true);
    const left = await db
      .select()
      .from(eventApplications)
      .where(eq(eventApplications.userId, ids['ben']!));
    expect(left).toHaveLength(0);
  });
});
