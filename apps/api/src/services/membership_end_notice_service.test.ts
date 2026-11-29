import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const { closeDb, db, pingDb } = await import('../db/client.js');
const { platformSettings, tenants, users } = await import('../db/schema/index.js');
const { eq, sql } = await import('drizzle-orm');
const { renderTemplate } = await import('../lib/notifications/templates.js');
const { renderEmail } = await import('../lib/notifications/email_designs/index.js');
const { stripZeroWidth } = await import('../lib/notifications/email_format.js');
const { MEMBERSHIP_END_NOTICE_CURSOR, membershipEndedPayload, notifyEndedMemberships } = await import(
  './membership_end_notice_service.js'
);
const { addExternalMember, createMembership, updateMember } = await import('./memberships_service.js');
const { updateTenantProfile } = await import('./tenant_service.js');

const runIntegration = Boolean(process.env.RUN_INTEGRATION);

const MIN = 60 * 1000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

interface Notice {
  channel: string;
  recipient: string;
  template_key: string;
  status: string;
}

/*
 * The sweep is global and keeps one cursor for the whole platform. API test
 * files run one at a time, each test here sets the cursor it needs, and every
 * assertion reads back this file's own members, so rows left by other files
 * (which the sweep may also pick up) don't matter.
 */
describe.skipIf(!runIntegration)('pass-ended notices', () => {
  let tenantId: string;
  let actorUserId: string;
  let planId: string;
  const stamp = Date.now();
  const orgInbox = `desk-${stamp}@passco.test`;

  beforeAll(async () => {
    await pingDb();
    const [t] = await db
      .insert(tenants)
      .values({ name: 'Pass Co', slug: `passco-${stamp}`, contactEmail: orgInbox })
      .returning();
    tenantId = t!.id;
    const [u] = await db
      .insert(users)
      .values({ firebaseUid: `pass-fb-${stamp}`, email: `pass-${stamp}@x.com` })
      .returning();
    actorUserId = u!.id;
    const plan = await createMembership({
      tenantId,
      actorUserId,
      name: `Day pass ${stamp}`,
      pricePaise: 0,
      durationDays: 1,
    });
    planId = plan.id;
  });

  afterAll(async () => {
    await closeDb();
  });

  async function setCursor(at: Date | null): Promise<void> {
    await db.delete(platformSettings).where(eq(platformSettings.key, MEMBERSHIP_END_NOTICE_CURSOR));
    if (at) {
      await db
        .insert(platformSettings)
        .values({ key: MEMBERSHIP_END_NOTICE_CURSOR, value: { at: at.toISOString() } });
    }
  }

  async function member(name: string, startsAt: Date, endsAt: Date, contact?: string): Promise<string> {
    const { userMembershipId } = await addExternalMember(
      { tenantId, actorUserId },
      { membershipId: planId, name, startsAt, endsAt, ...(contact ? { contact } : {}) },
    );
    return userMembershipId;
  }

  async function noticesFor(id: string): Promise<Notice[]> {
    return (await db.execute(sql`
      select channel, recipient, template_key, status
        from notifications
       where payload->>'userMembershipId' = ${id}
       order by template_key, channel
    `)) as unknown as Notice[];
  }

  it('tells the member and the organiser once a pass ends, and only once', async () => {
    const now = new Date();
    await setCursor(new Date(now.getTime() - 10 * MIN));
    const email = `asha-${stamp}@x.com`;
    const ended = await member('Asha', new Date(now.getTime() - DAY), new Date(now.getTime() - 5 * MIN), email);
    const running = await member('Bala', new Date(now.getTime() - HOUR), new Date(now.getTime() + HOUR), email);

    await notifyEndedMemberships(now);

    expect(await noticesFor(ended)).toEqual([
      { channel: 'email', recipient: email, template_key: 'membership.ended', status: 'pending' },
      { channel: 'email', recipient: orgInbox, template_key: 'partner.membership_ended', status: 'pending' },
    ]);
    expect(await noticesFor(running)).toEqual([]);

    // The next run starts where this one stopped.
    await notifyEndedMemberships(new Date(now.getTime() + MIN));
    expect(await noticesFor(ended)).toHaveLength(2);
  });

  it('goes by the end time, not the length: a one-hour pass is told when its hour is up', async () => {
    const now = new Date();
    await setCursor(now);
    const id = await member('Hourly Hari', now, new Date(now.getTime() + HOUR), `hari-${stamp}@x.com`);

    await notifyEndedMemberships(new Date(now.getTime() + 59 * MIN));
    expect(await noticesFor(id)).toEqual([]);

    await notifyEndedMemberships(new Date(now.getTime() + HOUR));
    expect((await noticesFor(id)).map((n) => n.template_key)).toEqual([
      'membership.ended',
      'partner.membership_ended',
    ]);
  });

  it('texts a member known only by phone, and tells only the organiser when there is no contact', async () => {
    const now = new Date();
    await setCursor(new Date(now.getTime() - 10 * MIN));
    const start = new Date(now.getTime() - DAY);
    const end = new Date(now.getTime() - MIN);
    const byPhone = await member('Phone Priya', start, end, '+919000012345');
    const noContact = await member('Nobody Nikhil', start, end);

    await notifyEndedMemberships(now);

    expect(await noticesFor(byPhone)).toEqual([
      { channel: 'sms', recipient: '+919000012345', template_key: 'membership.ended', status: 'pending' },
      { channel: 'email', recipient: orgInbox, template_key: 'partner.membership_ended', status: 'pending' },
    ]);
    expect((await noticesFor(noContact)).map((n) => n.template_key)).toEqual(['partner.membership_ended']);
  });

  it('says nothing about a cancelled membership', async () => {
    const now = new Date();
    await setCursor(new Date(now.getTime() - 10 * MIN));
    const id = await member(
      'Cancelled Chitra',
      new Date(now.getTime() - DAY),
      new Date(now.getTime() - MIN),
      `chitra-${stamp}@x.com`,
    );
    await updateMember({ tenantId, actorUserId }, id, planId, { status: 'cancelled' });

    await notifyEndedMemberships(now);
    expect(await noticesFor(id)).toEqual([]);
  });

  it('still tells the member when the organiser switched their own copy off', async () => {
    const now = new Date();
    await setCursor(new Date(now.getTime() - 10 * MIN));
    const email = `quiet-${stamp}@x.com`;
    const id = await member('Quiet Qadir', new Date(now.getTime() - DAY), new Date(now.getTime() - MIN), email);
    await updateTenantProfile(tenantId, { emailPrefs: { membership: false } }, actorUserId);
    try {
      await notifyEndedMemberships(now);
    } finally {
      await updateTenantProfile(tenantId, { emailPrefs: { membership: true } }, actorUserId);
    }
    expect(await noticesFor(id)).toEqual([
      { channel: 'email', recipient: email, template_key: 'membership.ended', status: 'pending' },
    ]);
  });

  it('starts from now on its first run, and reaches back a day at most after an outage', async () => {
    const now = new Date();
    const start = new Date(now.getTime() - 5 * DAY);
    const before = await member('Before Bina', start, new Date(now.getTime() - 5 * MIN), `bina-${stamp}@x.com`);

    // No cursor yet: nothing that ended before the job existed is told.
    await setCursor(null);
    await notifyEndedMemberships(now);
    expect(await noticesFor(before)).toEqual([]);

    // The worker was down for three days: yesterday's is not worth an email
    // any more, this morning's is.
    const stale = await member('Stale Sana', start, new Date(now.getTime() - 2 * DAY), `sana-${stamp}@x.com`);
    const recent = await member('Recent Ravi', start, new Date(now.getTime() - 2 * HOUR), `ravi-${stamp}@x.com`);
    await setCursor(new Date(now.getTime() - 3 * DAY));
    await notifyEndedMemberships(now);
    expect(await noticesFor(stale)).toEqual([]);
    expect(await noticesFor(recent)).toHaveLength(2);
  });
});

describe('pass-ended copy', () => {
  const base = {
    userMembershipId: 'um-1',
    membershipId: 'plan-1',
    tenantId: 't-1',
    tenantName: 'Bandra Sports Club',
    planName: 'Day Passes · 2-hour pass',
    userId: null,
    customerName: 'Asha',
    email: null,
    phone: null,
    startsAt: new Date('2026-11-29T10:30:00Z'),
    endsAt: new Date('2026-11-29T12:30:00Z'),
    tz: 'Asia/Kolkata',
    reason: 'ended' as const,
    visitsUsed: 0,
    visitsTotal: null,
  };
  const payload = membershipEndedPayload(base);

  it('gives the end to the minute, in the venue’s own time', () => {
    // (Invisible characters after each number keep mail apps from linking the date.)
    expect(stripZeroWidth(payload['startedAt'])).toBe('Sun 29 Nov, 4:00 PM');
    expect(stripZeroWidth(payload['endedAt'])).toBe('Sun 29 Nov, 6:00 PM');
  });

  it('renders for the member and for the organiser', () => {
    const sms = renderTemplate('sms', 'membership.ended', payload);
    expect(sms.body).toBe(
      'Circls: Your pass with Bandra Sports Club (Day Passes · 2-hour pass) ended on Sun 29 Nov, 6:00 PM.',
    );
    const mail = renderEmail('membership.ended', payload);
    expect(mail.subject).toBe('Your pass has ended: Day Passes · 2-hour pass');
    expect(mail.text).toContain('Your pass with Bandra Sports Club has ended.');
    expect(mail.text).toContain('Started: Sun 29 Nov, 4:00 PM\nEnded: Sun 29 Nov, 6:00 PM');
    expect(mail.text).not.toContain('Visits used');
    expect(mail.text).toContain('/memberships/plan-1');
    // The branded version says the same, from the same variables.
    expect(mail.html).toContain('Your pass has ended.');
    expect(mail.html).toContain('<strong style="color:#17151D">Bandra Sports Club</strong> has ended.');
    expect(mail.html).not.toContain('Visits used');
    const partner = renderEmail('partner.membership_ended', { ...payload, greetingName: 'Kabir' });
    expect(partner.subject).toBe('Pass ended: Asha · Day Passes · 2-hour pass');
    expect(partner.text).toContain('Hi Kabir,');
    expect(partner.text).toContain('Asha’s pass has ended.');
  });

  it('says a punch pass was used up, with the count', () => {
    const p = membershipEndedPayload({ ...base, reason: 'used_up', visitsUsed: 5, visitsTotal: 5 });
    const mail = renderEmail('membership.ended', p);
    expect(mail.text).toContain('You’ve used all 5 visits on your pass with Bandra Sports Club, so it has ended.');
    expect(mail.text).toContain('Plan: Day Passes · 2-hour pass\nVisits used: 5 of 5\nStarted:');
    const partner = renderEmail('partner.membership_ended', { ...p, greetingName: 'Kabir' });
    expect(partner.text).toContain('Asha has used all 5 visits on their pass, so it has ended.');
    expect(mail.html).toContain('That&rsquo;s all your visits.');
    expect(mail.html).toContain('you&rsquo;ve used all 5 visits on your pass with');
    expect(partner.html).toContain('A pass is all used up.');
    expect(renderTemplate('sms', 'membership.ended', p).body).toBe(
      "Circls: You've used all 5 visits on your pass with Bandra Sports Club (Day Passes · 2-hour pass).",
    );
  });

  it('says a pass that was never started ran out unused', () => {
    const p = membershipEndedPayload({ ...base, reason: 'unused' });
    const mail = renderEmail('membership.ended', p);
    expect(mail.text).toContain('Your pass with Bandra Sports Club ran out before it was used.');
    expect(mail.html).toContain('Your pass ran out.');
    expect(mail.text).toContain('Bought: Sun 29 Nov, 4:00 PM\nUse by: Sun 29 Nov, 6:00 PM');
  });
});
