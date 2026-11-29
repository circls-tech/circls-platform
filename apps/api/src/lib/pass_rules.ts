import { z } from 'zod';
import { planLengthMs, type PlanLength } from './plan_length.js';

/**
 * Access rules for a membership tier: what the tier's description used to
 * promise in words ("Mon–Fri, 11 AM–4 PM", "5 visits", "2× per week") and
 * nothing checked. A tier carries them (`membership_tiers.pass_rules`); a
 * purchase copies them, with the tier's length, onto the member's own row
 * (`user_memberships.pass_rules`), so editing a tier never changes a pass that
 * is already sold. They are enforced in one place, at check-in
 * (qr_ticket_service.validateQrTicket), which every door goes through: a
 * scanned code, a typed code, Find by name, the partner app and the API.
 *
 * This module is the rules themselves, with no database in it: `checkIn`
 * takes a pass's rules and what has happened on it so far, and says whether
 * the member gets in and what the pass looks like afterwards.
 */

export interface PassRules {
  /** The pass's clock starts at the first check-in, not at purchase. */
  startsOnCheckIn?: boolean | undefined;
  /** Days it is good on: ISO weekdays, 1 = Monday … 7 = Sunday. Omitted = every day. */
  days?: number[] | undefined;
  /** Hours it is good in, venue-local "HH:MM" (24h). `to` may be past midnight. */
  hours?: { from: string; to: string } | undefined;
  /** A punch pass: how many visits it is good for in all. */
  visits?: number | undefined;
  /** How many visits it is good for in one Monday–Sunday week. */
  visitsPerWeek?: number | undefined;
  /** Shown to door staff at check-in, and to the buyer: "Check student ID, ages 15–24". */
  doorNote?: string | undefined;
}

/** A member's own copy: the rules, plus the length the pass was sold with. */
export interface MemberPassRules extends PassRules, PlanLength {}

const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;

/** What a client may send for a tier's rules. Empty rules are the same as none. */
export const passRulesSchema = z
  .object({
    startsOnCheckIn: z.boolean().optional(),
    days: z.array(z.number().int().min(1).max(7)).max(7).optional(),
    hours: z
      .object({ from: z.string().regex(HHMM), to: z.string().regex(HHMM) })
      .strict()
      .refine((h) => h.from !== h.to, { message: 'The hours need a start and a different end' })
      .optional(),
    visits: z.number().int().min(1).max(1000).optional(),
    visitsPerWeek: z.number().int().min(1).max(7).optional(),
    doorNote: z.string().trim().max(200).optional(),
  })
  .strict();

/** Drop what says nothing (no days ticked, every day ticked, a blank note). */
export function cleanPassRules(r: PassRules | null | undefined): PassRules | null {
  if (!r) return null;
  const out: PassRules = {};
  if (r.startsOnCheckIn) out.startsOnCheckIn = true;
  const days = [...new Set(r.days ?? [])].sort((a, b) => a - b);
  if (days.length > 0 && days.length < 7) out.days = days;
  if (r.hours) out.hours = { from: r.hours.from, to: r.hours.to };
  if (r.visits != null) out.visits = r.visits;
  if (r.visitsPerWeek != null) out.visitsPerWeek = r.visitsPerWeek;
  const note = r.doorNote?.trim();
  if (note) out.doorNote = note;
  return Object.keys(out).length > 0 ? out : null;
}

/** Visits are counted on the member's row, so the pass itself must not cap scans. */
export function countsVisits(r: PassRules | null | undefined): boolean {
  return r?.visits != null || r?.visitsPerWeek != null;
}

// ── Local time ───────────────────────────────────────────────────────────────

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
const ISO_WEEKDAY: Record<string, number> = { Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6, Sun: 7 };

export interface LocalMoment {
  /** The local calendar date, YYYY-MM-DD. */
  ymd: string;
  /** ISO weekday, 1 = Monday … 7 = Sunday. */
  weekday: number;
  /** Minutes since local midnight. */
  minutes: number;
}

const formatters = new Map<string, Intl.DateTimeFormat>();
function formatter(tz: string): Intl.DateTimeFormat {
  let f = formatters.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      weekday: 'short',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    });
    formatters.set(tz, f);
  }
  return f;
}

/** `at` as the venue's own calendar reads it. */
export function localMoment(at: Date, tz: string): LocalMoment {
  const p: Record<string, string> = {};
  for (const part of formatter(tz).formatToParts(at)) p[part.type] = part.value;
  return {
    ymd: `${p['year']}-${p['month']}-${p['day']}`,
    weekday: ISO_WEEKDAY[p['weekday'] ?? ''] ?? 1,
    minutes: Number(p['hour']) * 60 + Number(p['minute']),
  };
}

function ymdToUtcMs(ymd: string): number {
  return Date.UTC(Number(ymd.slice(0, 4)), Number(ymd.slice(5, 7)) - 1, Number(ymd.slice(8, 10)));
}

/** The date `days` calendar days after `ymd`. */
export function addDays(ymd: string, days: number): string {
  return new Date(ymdToUtcMs(ymd) + days * DAY_MS).toISOString().slice(0, 10);
}

/** The Monday of the week `ymd` falls in. */
export function weekStart(ymd: string): string {
  const weekday = new Date(ymdToUtcMs(ymd)).getUTCDay() || 7; // 1 = Mon … 7 = Sun
  return addDays(ymd, 1 - weekday);
}

/** The instant local midnight begins `ymd` in `tz`. */
function startOfLocalDay(ymd: string, tz: string): Date {
  // Start from midnight-as-UTC and correct by how far the zone's wall clock is
  // from it; twice, so a daylight-saving change on the way is absorbed.
  let guess = ymdToUtcMs(ymd);
  for (let i = 0; i < 2; i++) {
    const m = localMoment(new Date(guess), tz);
    const wall = ymdToUtcMs(m.ymd) + m.minutes * 60_000;
    guess -= wall - ymdToUtcMs(ymd);
  }
  return new Date(guess);
}

/** The last instant of the local day `at` falls in, `plusDays` days on. */
export function endOfLocalDay(at: Date, tz: string, plusDays = 0): Date {
  const next = addDays(localMoment(at, tz).ymd, plusDays + 1);
  return new Date(startOfLocalDay(next, tz).getTime() - 1);
}

const toMinutes = (hhmm: string): number => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));

/** Whether `minutes` (since local midnight) falls in the rule's hours. */
export function withinHours(hours: { from: string; to: string }, minutes: number): boolean {
  const from = toMinutes(hours.from);
  const to = toMinutes(hours.to);
  // "22:00–02:00" wraps past midnight.
  return from < to ? minutes >= from && minutes < to : minutes >= from || minutes < to;
}

// ── A new member's terms ─────────────────────────────────────────────────────

/** How long a pass that starts at check-in may wait for that first check-in. */
export const ACTIVATION_WINDOW_MS = 30 * DAY_MS;

export interface TierTerms extends PlanLength {
  passRules?: PassRules | null | undefined;
}

export interface MemberTerms {
  startsAt: Date;
  /** The end of the pass, or — while it waits for a first check-in — its use-by date. */
  endsAt: Date;
  /** Null when the tier has no rules: a plain membership, exactly as before. */
  passRules: MemberPassRules | null;
  /** Set when the clock is already running although the tier starts at check-in. */
  activatedAt: Date | null;
}

/**
 * What a new member's row gets from the tier they bought. `clockSetByHand`:
 * the desk typed the dates, so the pass runs on those and does not wait.
 */
export function memberTerms(
  tier: TierTerms,
  from: Date,
  opts: { clockSetByHand?: boolean } = {},
): MemberTerms {
  const rules = cleanPassRules(tier.passRules);
  const passRules: MemberPassRules | null = rules
    ? { ...rules, durationDays: tier.durationDays, durationHours: tier.durationHours ?? null }
    : null;
  const waits = Boolean(rules?.startsOnCheckIn) && !opts.clockSetByHand;
  return {
    startsAt: from,
    endsAt: new Date(from.getTime() + (waits ? ACTIVATION_WINDOW_MS : planLengthMs(tier))),
    passRules,
    activatedAt: rules?.startsOnCheckIn && opts.clockSetByHand ? from : null,
  };
}

// ── Check-in ─────────────────────────────────────────────────────────────────

/** What has happened on a pass so far (the member row's own columns). */
export interface PassState {
  startsAt: Date;
  endsAt: Date;
  /** When the first check-in started the clock; null while it waits (or never needed to). */
  activatedAt: Date | null;
  visitsUsed: number;
  /** Local date of the last visit that was counted. */
  lastVisitOn: string | null;
  /** Monday of the week `weekVisits` counts. */
  weekOf: string | null;
  weekVisits: number;
}

/** Why the rules turn a member away. */
export type PassRefusal = 'not_valid_today' | 'outside_hours' | 'no_visits_left' | 'weekly_limit_reached';

export type CheckInResult =
  | { ok: false; refusal: PassRefusal }
  | {
      ok: true;
      /** The pass after this check-in. */
      next: PassState;
      /** This check-in started the pass's clock. */
      started: boolean;
      /** A new visit was counted (false = they were already in today). */
      newVisit: boolean;
      /** That visit was the pass's last. */
      usedUp: boolean;
    };

/** Whether the pass is still waiting for the check-in that starts it. */
export function awaitingStart(rules: PassRules | null | undefined, activatedAt: Date | null): boolean {
  return Boolean(rules?.startsOnCheckIn) && activatedAt == null;
}

/** The visits a pass has left this week, and in all, as of `now`. */
export function visitsThisWeek(state: PassState, now: Date, tz: string): number {
  return state.weekOf === weekStart(localMoment(now, tz).ymd) ? state.weekVisits : 0;
}

/**
 * A member turns up at `now`. Says whether the rules let them in, and what the
 * pass looks like afterwards. Nothing is written here; the caller applies
 * `next` (or, for a peek, throws it away).
 *
 * One visit a day: someone who has already been counted today walks back in
 * without spending another punch or another of the week's visits.
 */
export function checkIn(rules: MemberPassRules, state: PassState, now: Date, tz: string): CheckInResult {
  const local = localMoment(now, tz);
  if (rules.days && !rules.days.includes(local.weekday)) return { ok: false, refusal: 'not_valid_today' };
  if (rules.hours && !withinHours(rules.hours, local.minutes)) return { ok: false, refusal: 'outside_hours' };

  const newVisit = state.lastVisitOn !== local.ymd;
  const week = weekStart(local.ymd);
  const weekVisits = state.weekOf === week ? state.weekVisits : 0;
  if (newVisit) {
    if (rules.visits != null && state.visitsUsed >= rules.visits) {
      return { ok: false, refusal: 'no_visits_left' };
    }
    if (rules.visitsPerWeek != null && weekVisits >= rules.visitsPerWeek) {
      return { ok: false, refusal: 'weekly_limit_reached' };
    }
  }

  const next: PassState = { ...state };
  const started = awaitingStart(rules, state.activatedAt);
  if (started) {
    next.activatedAt = now;
    next.startsAt = now;
    // Sold by the hour: that many hours from now. Sold by the day: to the end
    // of the last day, so a day pass is good until closing, not for 24 hours.
    next.endsAt = rules.durationHours
      ? new Date(now.getTime() + rules.durationHours * HOUR_MS)
      : endOfLocalDay(now, tz, Math.max(0, rules.durationDays - 1));
  }
  let usedUp = false;
  if (newVisit) {
    next.visitsUsed = state.visitsUsed + 1;
    next.lastVisitOn = local.ymd;
    next.weekOf = week;
    next.weekVisits = weekVisits + 1;
    if (rules.visits != null && next.visitsUsed >= rules.visits) {
      // The last punch ends the pass at the close of today — not this
      // instant, or stepping out for a coffee would lock them out.
      usedUp = true;
      const tonight = endOfLocalDay(now, tz);
      if (next.endsAt.getTime() > tonight.getTime()) next.endsAt = tonight;
    }
  }
  return { ok: true, next, started, newVisit, usedUp };
}

/** A tier's rules in a line, for lists and emails: "Mon–Fri · 11:00–16:00 · 5 visits". */
export function passRulesSummary(r: PassRules | null | undefined): string | null {
  if (!r) return null;
  const parts: string[] = [];
  if (r.days) parts.push(daysLabel(r.days));
  if (r.hours) parts.push(`${r.hours.from}–${r.hours.to}`);
  if (r.visits != null) parts.push(`${r.visits} ${r.visits === 1 ? 'visit' : 'visits'}`);
  if (r.visitsPerWeek != null) parts.push(`${r.visitsPerWeek}× a week`);
  if (r.startsOnCheckIn) parts.push('starts at first check-in');
  return parts.length > 0 ? parts.join(' · ') : null;
}

const DAY_NAMES = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

/** "Mon–Fri", "Sat, Sun", "Mon, Wed, Fri". */
export function daysLabel(days: number[]): string {
  const d = [...new Set(days)].sort((a, b) => a - b);
  const run = d.length > 2 && d.every((v, i) => i === 0 || v === (d[i - 1] ?? 0) + 1);
  const name = (n: number) => DAY_NAMES[n - 1] ?? '';
  return run ? `${name(d[0] ?? 1)}–${name(d[d.length - 1] ?? 7)}` : d.map(name).join(', ');
}
