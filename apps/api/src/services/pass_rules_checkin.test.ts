import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const { closeDb, db, pingDb } = await import('../db/client.js');
const { tenants, users } = await import('../db/schema/index.js');
const { sql } = await import('drizzle-orm');
const { addDays, localMoment } = await import('../lib/pass_rules.js');
const { addExternalMember, createMembership } = await import('./memberships_service.js');
const { listTiers, replaceTiers } = await import('./membership_tiers_service.js');
const { validateQrTicket } = await import('./qr_ticket_service.js');

const runIntegration = Boolean(process.env.RUN_INTEGRATION);

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
// A tenant with no venue goes by the default zone.
const TZ = 'Asia/Kolkata';

const hhmm = (minutes: number) => {
  const m = ((minutes % 1440) + 1440) % 1440;
  return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
};

/*
 * The check-in reads the real clock, so each rule here is written relative to
 * "now" (today's weekday, an hours window around this minute), and a later day
 * is staged by moving the pass's own `last_visit_on` back.
 */
describe.skipIf(!runIntegration)('access rules at check-in', () => {
  let tenantId: string;
  let actorUserId: string;
  let planId: string;
  const tierIds: Record<string, string> = {};
  const stamp = Date.now();
  const now = localMoment(new Date(), TZ);
  const otherDay = (now.weekday % 7) + 1;

  beforeAll(async () => {
    await pingDb();
    const [t] = await db.insert(tenants).values({ name: 'Climb Co', slug: `climbco-${stamp}` }).returning();
    tenantId = t!.id;
    const [u] = await db
      .insert(users)
      .values({ firebaseUid: `climb-fb-${stamp}`, email: `climb-${stamp}@x.com` })
      .returning();
    actorUserId = u!.id;

    // QR tickets are left off on the plan: a tier with rules gets a pass anyway.
    const plan = await createMembership({
      tenantId,
      actorUserId,
      name: `Climbing ${stamp}`,
      tiers: [
        { name: 'Monthly', pricePaise: 500000, durationDays: 30, capacity: null },
        { name: 'Wrong day', pricePaise: 50000, durationDays: 1, capacity: null, passRules: { days: [otherDay] } },
        {
          name: 'Wrong hours',
          pricePaise: 50000,
          durationDays: 1,
          capacity: null,
          // A two-hour window that closed an hour ago.
          passRules: { hours: { from: hhmm(now.minutes - 180), to: hhmm(now.minutes - 60) } },
        },
        {
          name: 'Right now',
          pricePaise: 50000,
          durationDays: 1,
          capacity: null,
          passRules: {
            days: [now.weekday],
            hours: { from: hhmm(now.minutes - 60), to: hhmm(now.minutes + 60) },
            doorNote: 'Check student ID, ages 15–24',
          },
        },
        { name: '2 Punch Pass', pricePaise: 100000, durationDays: 180, capacity: null, passRules: { visits: 2 } },
        { name: 'Classes', pricePaise: 300000, durationDays: 30, capacity: null, passRules: { visitsPerWeek: 1 } },
        {
          name: '1 Hr Pass',
          pricePaise: 40000,
          durationDays: 1,
          durationHours: 1,
          capacity: null,
          passRules: { startsOnCheckIn: true },
        },
        { name: 'Day Pass', pricePaise: 65000, durationDays: 1, capacity: null, passRules: { startsOnCheckIn: true } },
      ],
    });
    planId = plan.id;
    for (const tier of await listTiers(db, planId)) tierIds[tier.name] = tier.id;
  });

  afterAll(async () => {
    await closeDb();
  });

  const ctx = () => ({ tenantId, actorUserId });

  async function member(tier: string): Promise<string> {
    const { userMembershipId } = await addExternalMember(ctx(), {
      membershipId: planId,
      name: `${tier} member`,
      membershipTierId: tierIds[tier]!,
    });
    return userMembershipId;
  }

  const scan = (id: string, consume = true) => validateQrTicket(ctx(), { userMembershipId: id }, { consume });

  async function row(id: string) {
    const rows = (await db.execute(sql`
      select starts_at, ends_at, activated_at, visits_used, last_visit_on::text as last_visit_on, week_visits
        from user_memberships where id = ${id}::uuid
    `)) as unknown as {
      starts_at: string;
      ends_at: string;
      activated_at: string | null;
      visits_used: number;
      last_visit_on: string | null;
      week_visits: number;
    }[];
    return rows[0]!;
  }

  /** Make the pass believe its last visit was yesterday, so the next scan is a new day's. */
  async function nextDay(id: string) {
    await db.execute(sql`
      update user_memberships set last_visit_on = ${addDays(now.ymd, -1)}::date where id = ${id}::uuid
    `);
  }

  it('gives a plain tier no pass when the plan has QR off, as before', async () => {
    const id = await member('Monthly');
    expect((await scan(id)).outcome).toBe('not_found');
  });

  it('turns a pass away on a day it is not good for, on a peek as on a scan', async () => {
    const id = await member('Wrong day');
    expect((await scan(id, false)).outcome).toBe('not_valid_today');
    const res = await scan(id);
    expect(res.outcome).toBe('not_valid_today');
    expect(res.ticket?.scanCount).toBe(0);
    expect((await row(id)).visits_used).toBe(0);
  });

  it('turns a pass away outside its hours', async () => {
    const id = await member('Wrong hours');
    expect((await scan(id)).outcome).toBe('outside_hours');
    expect((await row(id)).visits_used).toBe(0);
  });

  it('lets a pass in on its day and in its hours, and shows door staff the note', async () => {
    const id = await member('Right now');
    const res = await scan(id);
    expect(res.outcome).toBe('valid');
    expect(res.ticket?.pass).toMatchObject({
      doorNote: 'Check student ID, ages 15–24',
      visitsUsed: 1,
      visitsTotal: null,
      visitsPerWeek: null,
      awaitingStart: false,
    });
  });

  it('counts a punch pass down, one visit a day, and ends it on the last', async () => {
    const id = await member('2 Punch Pass');

    const first = await scan(id);
    expect(first.outcome).toBe('valid');
    expect(first.ticket?.pass).toMatchObject({ visitsUsed: 1, visitsTotal: 2 });
    // The pass itself has no scan cap: the count lives on the member.
    expect(first.ticket).toMatchObject({ multiUse: true, maxScans: null });

    // Back in the same day: let in, nothing more spent.
    const again = await scan(id);
    expect(again.outcome).toBe('valid');
    expect(again.ticket?.pass?.visitsUsed).toBe(1);

    // A peek never spends a visit either.
    await nextDay(id);
    expect((await scan(id, false)).ticket?.pass?.visitsUsed).toBe(1);

    const last = await scan(id);
    expect(last.outcome).toBe('valid');
    expect(last.ticket?.pass).toMatchObject({ visitsUsed: 2, visitsTotal: 2 });
    // Its 180 days are over tonight, and the pass's own window says so too.
    const after = await row(id);
    const endsIn = new Date(after.ends_at).getTime() - Date.now();
    expect(endsIn).toBeGreaterThan(0);
    expect(endsIn).toBeLessThanOrEqual(DAY);
    expect(new Date(last.ticket!.validUntil!).getTime()).toBe(new Date(after.ends_at).getTime());

    // Still welcome back today; tomorrow there is nothing left.
    expect((await scan(id)).outcome).toBe('valid');
    await nextDay(id);
    expect((await scan(id)).outcome).toBe('no_visits_left');
    expect((await row(id)).visits_used).toBe(2);
  });

  it('holds a class pass to its visits a week', async () => {
    const id = await member('Classes');
    expect((await scan(id)).ticket?.pass).toMatchObject({ visitsThisWeek: 1, visitsPerWeek: 1 });
    await nextDay(id);
    const res = await scan(id);
    expect(res.outcome).toBe('weekly_limit_reached');
    expect((await row(id)).week_visits).toBe(1);
  });

  it('starts an hourly pass at the first check-in, and says so in the audit log', async () => {
    const id = await member('1 Hr Pass');
    const before = await row(id);
    expect(before.activated_at).toBeNull();
    // Until it is used, the end date is only a use-by date, weeks away.
    expect(new Date(before.ends_at).getTime() - Date.now()).toBeGreaterThan(29 * DAY);
    expect((await scan(id, false)).ticket?.pass?.awaitingStart).toBe(true);

    const res = await scan(id);
    expect(res.outcome).toBe('valid');
    expect(res.ticket?.pass).toMatchObject({ awaitingStart: false, startedNow: true });
    const after = await row(id);
    expect(after.activated_at).not.toBeNull();
    const ran = new Date(after.ends_at).getTime() - new Date(after.starts_at).getTime();
    expect(ran).toBe(HOUR);
    expect(Math.abs(new Date(after.starts_at).getTime() - Date.now())).toBeLessThan(60 * 1000);
    expect(new Date(res.ticket!.validUntil!).getTime()).toBe(new Date(after.ends_at).getTime());

    const audit = (await db.execute(sql`
      select after from audit_log
       where entity_id = ${id}::uuid and action = 'membership.member_started'
    `)) as unknown as { after: { via: string } }[];
    expect(audit).toHaveLength(1);
    expect(audit[0]!.after.via).toBe('check_in');

    // A second scan inside the hour does not start it again.
    const again = await scan(id);
    expect(again.ticket?.pass?.startedNow).toBe(false);
    expect((await row(id)).ends_at).toEqual(after.ends_at);
  });

  it('runs a day pass to the end of the day it is first used', async () => {
    const id = await member('Day Pass');
    await scan(id);
    const after = await row(id);
    const end = new Date(after.ends_at);
    expect(localMoment(end, TZ).ymd).toBe(now.ymd);
    expect(localMoment(new Date(end.getTime() + 1), TZ).ymd).toBe(addDays(now.ymd, 1));
  });

  it('runs on the dates the desk typed, without waiting for a check-in', async () => {
    const startsAt = new Date(Date.now() - HOUR);
    const endsAt = new Date(Date.now() + 5 * HOUR);
    const { userMembershipId } = await addExternalMember(ctx(), {
      membershipId: planId,
      name: 'Typed dates',
      membershipTierId: tierIds['1 Hr Pass']!,
      startsAt,
      endsAt,
    });
    const res = await scan(userMembershipId);
    expect(res.ticket?.pass).toMatchObject({ awaitingStart: false, startedNow: false });
    expect(new Date((await row(userMembershipId)).ends_at).getTime()).toBe(endsAt.getTime());
  });

  it('keeps a tier’s rules and hours when an older app saves the plan without them', async () => {
    const saved = await db.transaction((tx) =>
      replaceTiers(tx, planId, tenantId, [
        { name: '2 Punch Pass', pricePaise: 110000, durationDays: 180, capacity: null },
        { name: '1 Hr Pass', pricePaise: 45000, durationDays: 1, capacity: null },
        // Said outright: no rules, and a day long.
        { name: 'Day Pass', pricePaise: 65000, durationDays: 1, durationHours: null, capacity: null, passRules: null },
      ]),
    );
    const by = Object.fromEntries(saved.map((t) => [t.name, t]));
    expect(by['2 Punch Pass']).toMatchObject({ pricePaise: 110000, passRules: { visits: 2 } });
    expect(by['1 Hr Pass']).toMatchObject({ durationHours: 1, passRules: { startsOnCheckIn: true } });
    expect(by['Day Pass']).toMatchObject({ durationHours: null, passRules: null });
  });
});
