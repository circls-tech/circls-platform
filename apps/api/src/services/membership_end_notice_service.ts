import { eq, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { platformSettings } from '../db/schema/index.js';
import { env } from '../config/env.js';
import { logger } from '../lib/logger.js';
import { DEFAULT_TZ, formatWhen, noAutoLink } from '../lib/notifications/email_format.js';
import { partnerPortalUrl } from '../lib/notifications/partner_links.js';
import { awaitingStart, type MemberPassRules } from '../lib/pass_rules.js';
import { isEmail, isPhone } from './notification_payloads.js';
import { notifyMembershipEnded } from './notification_service.js';

/**
 * Tells the customer and the organiser the moment a membership pass ends.
 *
 * It goes by the clock on the member's own row (`user_memberships.ends_at`),
 * not by the plan's length, so a pass that ran for an hour and one that ran
 * for a year are told the same way, within a minute of ending. (The `expired`
 * status is a different, slower job — lifecycle_sweeps.ts flips it a day
 * later — and says nothing to anyone.)
 *
 * Each run handles the passes that ended since the last run. Where the last
 * run stopped is kept in `platform_settings`, so a pass is told once however
 * often the job fires, and a worker that was down picks up what it missed —
 * up to MAX_LOOKBACK_MS back; older than that is not worth an email.
 *
 * A pass ends in one of three ways, and the notice says which: its time ran
 * out; its last visit was used (a punch pass — the check-in that spends it
 * moves `ends_at` to that night, so it lands here like any other); or it was
 * never used before its use-by date (a pass that starts at first check-in).
 *
 * Only `active` rows are told: a cancelled membership was ended by a person,
 * who already knows. Moving a member's end date needs nothing here — the new
 * date is simply what the clock reaches (or has already passed, when someone
 * ends a pass early by hand, which again is a person's doing).
 */

/** platform_settings key: `{ at: <ISO instant the last run covered up to> }`. */
export const MEMBERSHIP_END_NOTICE_CURSOR = 'membership_end_notice_cursor';

/** How far back a run reaches after the worker has been down. */
export const MAX_LOOKBACK_MS = 24 * 60 * 60 * 1000;

/** One pass that has ended, with everything its two notices say. */
export interface EndedMembership {
  userMembershipId: string;
  membershipId: string;
  tenantId: string;
  tenantName: string;
  /** "Plan · Tier", or the plan alone. */
  planName: string;
  userId: string | null;
  customerName: string;
  email: string | null;
  phone: string | null;
  startsAt: Date;
  endsAt: Date;
  tz: string;
  /** Why it ended: time ran out, every visit was used, or it was never started. */
  reason: 'ended' | 'used_up' | 'unused';
  visitsUsed: number;
  /** A punch pass: the visits it was sold with. */
  visitsTotal: number | null;
}

type Row = Record<string, unknown>;
const str = (v: unknown): string | null => (typeof v === 'string' && v.trim().length > 0 ? v.trim() : null);

function toEnded(r: Row): EndedMembership {
  // A member the desk added has no account: their one contact is whatever the
  // partner wrote down, a phone or an email.
  const external = str(r['external_contact']);
  const accountEmail = str(r['user_email']);
  const accountPhone = str(r['user_phone']);
  const email =
    accountEmail && isEmail(accountEmail) ? accountEmail : external && isEmail(external) ? external : null;
  const phone =
    accountPhone && isPhone(accountPhone) ? accountPhone : external && isPhone(external) ? external : null;
  const rules = (r['pass_rules'] as MemberPassRules | null) ?? null;
  const visitsUsed = Number(r['visits_used'] ?? 0);
  const visitsTotal = rules?.visits ?? null;
  const reason: EndedMembership['reason'] = awaitingStart(rules, r['activated_at'] ? new Date(String(r['activated_at'])) : null)
    ? 'unused'
    : visitsTotal != null && visitsUsed >= visitsTotal
      ? 'used_up'
      : 'ended';
  const plan = str(r['plan_name']) ?? 'Membership';
  const tier = str(r['tier_name']);
  return {
    userMembershipId: String(r['id']),
    membershipId: String(r['membership_id']),
    tenantId: String(r['tenant_id']),
    tenantName: str(r['tenant_name']) ?? 'the organiser',
    planName: tier && tier !== plan ? `${plan} · ${tier}` : plan,
    userId: str(r['user_id']),
    customerName: str(r['user_name']) ?? str(r['external_name']) ?? 'A member',
    email,
    phone,
    startsAt: new Date(String(r['starts_at'])),
    endsAt: new Date(String(r['ends_at'])),
    tz: str(r['tz']) ?? DEFAULT_TZ,
    reason,
    visitsUsed,
    visitsTotal,
  };
}

const trimSlash = (u: string): string => u.replace(/\/+$/, '');

/** The variables both `membership.ended` and `partner.membership_ended` render. */
export function membershipEndedPayload(m: EndedMembership): Record<string, unknown> {
  const endedAt = formatWhen(m.endsAt, null, m.tz);
  const visits = `${m.visitsTotal} ${m.visitsTotal === 1 ? 'visit' : 'visits'}`;
  // What happened, said three ways: to the member, to the organiser, by SMS.
  const said = {
    ended: {
      customerLine: `Your pass with ${m.tenantName} has ended.`,
      partnerLine: `${m.customerName}’s pass has ended.`,
      smsLine: `Your pass with ${m.tenantName} (${m.planName}) ended on ${endedAt}.`,
    },
    used_up: {
      customerLine: `You’ve used all ${visits} on your pass with ${m.tenantName}, so it has ended.`,
      partnerLine: `${m.customerName} has used all ${visits} on their pass, so it has ended.`,
      smsLine: `You've used all ${visits} on your pass with ${m.tenantName} (${m.planName}).`,
    },
    unused: {
      customerLine: `Your pass with ${m.tenantName} ran out before it was used.`,
      partnerLine: `${m.customerName}’s pass ran out before it was used.`,
      smsLine: `Your pass with ${m.tenantName} (${m.planName}) ran out unused on ${endedAt}.`,
    },
  }[m.reason];
  return {
    ...said,
    reason: m.reason,
    // The same, as the switches the designed emails branch on (their templates
    // can only test a value for being set, not compare it).
    usedUp: m.reason === 'used_up',
    unused: m.reason === 'unused',
    // A punch pass: "5 visits" for the sentence, "3 of 5" for the card, and a
    // line of its own in the plain text. All blank for a pass that counts none.
    visitsText: m.visitsTotal != null ? visits : '',
    visitsUsedText: m.visitsTotal != null ? `${m.visitsUsed} of ${m.visitsTotal}` : '',
    visitsLine: m.visitsTotal != null ? `Visits used: ${m.visitsUsed} of ${m.visitsTotal}\n` : '',
    // A pass that never started has no start: it was bought, then lapsed.
    startLabel: m.reason === 'unused' ? 'Bought' : 'Started',
    endLabel: m.reason === 'unused' ? 'Use by' : 'Ended',
    userMembershipId: m.userMembershipId,
    membershipId: m.membershipId,
    planName: m.planName,
    tenantName: m.tenantName,
    customerName: m.customerName,
    // Shown in the email's card, where a mail app would otherwise turn a date
    // into a calendar link. (The SMS line above is built from the plain one.)
    startedAt: noAutoLink(formatWhen(m.startsAt, null, m.tz)),
    endedAt: noAutoLink(endedAt),
    endsAtIso: m.endsAt.toISOString(),
    link: `${trimSlash(env.CONSUMER_BASE_URL)}/memberships/${m.membershipId}`,
    portalUrl: partnerPortalUrl(m.tenantId, `/memberships/${m.membershipId}`),
  };
}

/**
 * Queue the notices for every pass that ended since the last run. Returns how
 * many passes were handled (whether or not anyone could be reached).
 */
export async function notifyEndedMemberships(now: Date = new Date()): Promise<number> {
  return db.transaction(async (tx) => {
    // The first run starts from "now": nothing that ended before this job
    // existed is told. The row lock makes overlapping runs take turns.
    await tx
      .insert(platformSettings)
      .values({ key: MEMBERSHIP_END_NOTICE_CURSOR, value: { at: now.toISOString() } })
      .onConflictDoNothing();
    const [cursor] = await tx
      .select()
      .from(platformSettings)
      .where(eq(platformSettings.key, MEMBERSHIP_END_NOTICE_CURSOR))
      .limit(1)
      .for('update');
    const stored = new Date(String((cursor?.value as { at?: unknown } | undefined)?.at ?? ''));
    const last = Number.isNaN(stored.getTime()) ? now : stored;
    // A clock that went backwards (or a test's `now`) never re-opens a window.
    if (last.getTime() >= now.getTime()) return 0;
    const from = new Date(Math.max(last.getTime(), now.getTime() - MAX_LOOKBACK_MS));

    const rows = (await tx.execute(sql`
      select um.id, um.user_id, um.starts_at, um.ends_at, um.external_name, um.external_contact,
             um.pass_rules, um.activated_at, um.visits_used,
             m.id          as membership_id,
             m.name        as plan_name,
             m.tenant_id   as tenant_id,
             mt.name       as tier_name,
             tn.name       as tenant_name,
             u.email       as user_email,
             u.phone_e164  as user_phone,
             u.display_name as user_name,
             coalesce(v.tz_name,
                      (select v2.tz_name from venues v2
                        where v2.tenant_id = m.tenant_id
                        order by v2.created_at asc limit 1)) as tz
        from user_memberships um
        join memberships m  on m.id = um.membership_id
        join tenants tn     on tn.id = m.tenant_id
        left join membership_tiers mt on mt.id = um.membership_tier_id
        left join users u   on u.id = um.user_id and u.deleted_at is null
        left join venues v  on v.id = m.venue_id
       where um.status = 'active'
         and tn.status = 'active'
         and um.ends_at >  ${from.toISOString()}::timestamptz
         and um.ends_at <= ${now.toISOString()}::timestamptz
       order by um.ends_at asc
    `)) as unknown as Row[];

    for (const r of rows) {
      const ended = toEnded(r);
      try {
        await notifyMembershipEnded(ended, membershipEndedPayload(ended));
      } catch (err) {
        // One bad row must not hold the rest back, or stall the cursor.
        logger.warn({ err, userMembershipId: ended.userMembershipId }, 'membership_end_notice_failed');
      }
    }

    await tx
      .update(platformSettings)
      .set({ value: { at: now.toISOString() }, updatedAt: new Date() })
      .where(eq(platformSettings.key, MEMBERSHIP_END_NOTICE_CURSOR));
    return rows.length;
  });
}
