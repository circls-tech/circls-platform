import { describe, expect, it } from 'vitest';
import {
  ACTIVATION_WINDOW_MS,
  addDays,
  checkIn,
  cleanPassRules,
  daysLabel,
  endOfLocalDay,
  localMoment,
  memberTerms,
  passRulesSchema,
  passRulesSummary,
  weekStart,
  withinHours,
  type MemberPassRules,
  type PassState,
} from './pass_rules.js';

const IST = 'Asia/Kolkata';
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

/** A venue-local wall-clock time in IST (UTC+5:30, no daylight saving). */
const ist = (ymd: string, hhmm: string) => new Date(`${ymd}T${hhmm}:00+05:30`);

// 2026-11-30 is a Monday.
const MON = '2026-11-30';
const TUE = '2026-12-01';
const SAT = '2026-12-05';
const SUN = '2026-12-06';
const NEXT_MON = '2026-12-07';

function fresh(over: Partial<PassState> = {}): PassState {
  return {
    startsAt: ist('2026-11-25', '10:00'),
    endsAt: ist('2027-05-24', '10:00'),
    activatedAt: null,
    visitsUsed: 0,
    lastVisitOn: null,
    weekOf: null,
    weekVisits: 0,
    ...over,
  };
}

const rules = (r: Partial<MemberPassRules>): MemberPassRules => ({ durationDays: 180, ...r });

/** Check in and carry the pass forward, failing loudly on a refusal. */
function admit(r: MemberPassRules, state: PassState, at: Date) {
  const res = checkIn(r, state, at, IST);
  if (!res.ok) throw new Error(`refused: ${res.refusal}`);
  return res;
}

describe('local time', () => {
  it('reads an instant as the venue’s calendar does', () => {
    // 20:00 UTC on Sunday is already 01:30 on Monday in India.
    expect(localMoment(new Date('2026-11-29T20:00:00Z'), IST)).toEqual({ ymd: MON, weekday: 1, minutes: 90 });
    expect(localMoment(ist(SUN, '23:59'), IST).weekday).toBe(7);
  });

  it('finds the Monday of a week, and the end of a local day', () => {
    expect(weekStart(MON)).toBe(MON);
    expect(weekStart(SUN)).toBe(MON);
    expect(weekStart(NEXT_MON)).toBe(NEXT_MON);
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    // Monday ends at midnight in India, which is 18:30 UTC.
    expect(endOfLocalDay(ist(MON, '09:00'), IST).toISOString()).toBe('2026-11-30T18:29:59.999Z');
    expect(endOfLocalDay(ist(MON, '09:00'), IST, 1).toISOString()).toBe('2026-12-01T18:29:59.999Z');
    // A zone with daylight saving: the day New York's clocks go back is 25 hours long.
    const end = endOfLocalDay(new Date('2026-11-01T12:00:00Z'), 'America/New_York');
    expect(end.toISOString()).toBe('2026-11-02T04:59:59.999Z');
  });

  it('knows hours that wrap past midnight', () => {
    expect(withinHours({ from: '11:00', to: '16:00' }, 11 * 60)).toBe(true);
    expect(withinHours({ from: '11:00', to: '16:00' }, 16 * 60)).toBe(false);
    expect(withinHours({ from: '22:00', to: '02:00' }, 23 * 60)).toBe(true);
    expect(withinHours({ from: '22:00', to: '02:00' }, 60)).toBe(true);
    expect(withinHours({ from: '22:00', to: '02:00' }, 12 * 60)).toBe(false);
  });
});

describe('the rules a tier may carry', () => {
  it('accepts the climbing gym’s tiers and refuses nonsense', () => {
    expect(passRulesSchema.safeParse({ days: [1, 2, 3, 4, 5], hours: { from: '11:00', to: '16:00' } }).success).toBe(true);
    expect(passRulesSchema.safeParse({ visits: 5 }).success).toBe(true);
    expect(passRulesSchema.safeParse({ visitsPerWeek: 2, doorNote: 'Check student ID' }).success).toBe(true);
    expect(passRulesSchema.safeParse({ days: [0] }).success).toBe(false);
    expect(passRulesSchema.safeParse({ hours: { from: '11:00', to: '11:00' } }).success).toBe(false);
    expect(passRulesSchema.safeParse({ hours: { from: '25:00', to: '11:00' } }).success).toBe(false);
    expect(passRulesSchema.safeParse({ visits: 0 }).success).toBe(false);
    expect(passRulesSchema.safeParse({ somethingElse: true }).success).toBe(false);
  });

  it('treats rules that say nothing as no rules', () => {
    expect(cleanPassRules(null)).toBeNull();
    expect(cleanPassRules({})).toBeNull();
    expect(cleanPassRules({ startsOnCheckIn: false, days: [], doorNote: '  ' })).toBeNull();
    // Every day ticked is the same as none ticked.
    expect(cleanPassRules({ days: [7, 1, 2, 3, 4, 5, 6] })).toBeNull();
    expect(cleanPassRules({ days: [5, 1, 1, 3], doorNote: ' ID ' })).toEqual({ days: [1, 3, 5], doorNote: 'ID' });
  });

  it('sums them up in a line', () => {
    expect(daysLabel([1, 2, 3, 4, 5])).toBe('Mon–Fri');
    expect(daysLabel([6, 7])).toBe('Sat, Sun');
    expect(daysLabel([1, 3, 5])).toBe('Mon, Wed, Fri');
    expect(passRulesSummary({ days: [1, 2, 3, 4, 5], hours: { from: '11:00', to: '16:00' } })).toBe(
      'Mon–Fri · 11:00–16:00',
    );
    expect(passRulesSummary({ visits: 5 })).toBe('5 visits');
    expect(passRulesSummary({ visitsPerWeek: 2, startsOnCheckIn: true })).toBe('2× a week · starts at first check-in');
    expect(passRulesSummary({ doorNote: 'ID' })).toBeNull();
    expect(passRulesSummary(null)).toBeNull();
  });
});

describe('what a new member gets from their tier', () => {
  const from = ist(MON, '10:00');

  it('is a plain membership when the tier has no rules', () => {
    const t = memberTerms({ durationDays: 30 }, from);
    expect(t.passRules).toBeNull();
    expect(t.endsAt.getTime() - from.getTime()).toBe(30 * DAY);
  });

  it('runs for hours when the tier is sold by the hour', () => {
    const t = memberTerms({ durationDays: 1, durationHours: 2 }, from);
    expect(t.endsAt.getTime() - from.getTime()).toBe(2 * HOUR);
  });

  it('keeps the rules and the length on the pass', () => {
    const t = memberTerms({ durationDays: 180, passRules: { visits: 5 } }, from);
    expect(t.passRules).toEqual({ visits: 5, durationDays: 180, durationHours: null });
    expect(t.endsAt.getTime() - from.getTime()).toBe(180 * DAY);
  });

  it('gives a pass that starts at check-in a use-by date instead of an end', () => {
    const t = memberTerms({ durationDays: 1, durationHours: 1, passRules: { startsOnCheckIn: true } }, from);
    expect(t.endsAt.getTime() - from.getTime()).toBe(ACTIVATION_WINDOW_MS);
    expect(t.activatedAt).toBeNull();
  });

  it('runs on the desk’s dates when the desk typed them', () => {
    const t = memberTerms({ durationDays: 1, passRules: { startsOnCheckIn: true } }, from, { clockSetByHand: true });
    expect(t.endsAt.getTime() - from.getTime()).toBe(DAY);
    expect(t.activatedAt).toEqual(from);
  });
});

describe('checking in', () => {
  it('lets a plain rule-less day through and counts the visit', () => {
    const res = admit(rules({ doorNote: 'Check student ID, ages 15–24' }), fresh(), ist(MON, '10:00'));
    expect(res).toMatchObject({ started: false, newVisit: true, usedUp: false });
    expect(res.next.visitsUsed).toBe(1);
    expect(res.next.lastVisitOn).toBe(MON);
  });

  it('turns a weekday pass away at the weekend', () => {
    const student = rules({ days: [1, 2, 3, 4, 5] });
    expect(checkIn(student, fresh(), ist(SAT, '10:00'), IST)).toEqual({ ok: false, refusal: 'not_valid_today' });
    expect(checkIn(student, fresh(), ist(MON, '10:00'), IST).ok).toBe(true);
  });

  it('turns a happy-hours pass away outside its hours', () => {
    const happy = rules({ days: [1, 2, 3, 4, 5], hours: { from: '11:00', to: '16:00' } });
    expect(checkIn(happy, fresh(), ist(MON, '10:59'), IST)).toEqual({ ok: false, refusal: 'outside_hours' });
    expect(checkIn(happy, fresh(), ist(MON, '11:00'), IST).ok).toBe(true);
    expect(checkIn(happy, fresh(), ist(MON, '15:59'), IST).ok).toBe(true);
    expect(checkIn(happy, fresh(), ist(MON, '16:00'), IST)).toEqual({ ok: false, refusal: 'outside_hours' });
    // The day is checked first: Saturday at noon is the wrong day, not the wrong hour.
    expect(checkIn(happy, fresh(), ist(SAT, '12:00'), IST)).toEqual({ ok: false, refusal: 'not_valid_today' });
  });

  it('counts one visit a day on a punch pass, and ends it that night when the last is spent', () => {
    const punch = rules({ visits: 2 });
    let state = fresh();

    const first = admit(punch, state, ist(MON, '10:00'));
    expect(first.next.visitsUsed).toBe(1);
    state = first.next;

    // Back in after lunch: the same visit.
    const again = admit(punch, state, ist(MON, '15:00'));
    expect(again).toMatchObject({ newVisit: false, usedUp: false });
    expect(again.next.visitsUsed).toBe(1);

    const last = admit(punch, state, ist(TUE, '10:00'));
    expect(last).toMatchObject({ newVisit: true, usedUp: true });
    expect(last.next.visitsUsed).toBe(2);
    // Good until closing tonight, so stepping out does not lock them out…
    expect(last.next.endsAt).toEqual(endOfLocalDay(ist(TUE, '10:00'), IST));
    expect(checkIn(punch, last.next, ist(TUE, '18:00'), IST).ok).toBe(true);
    // …and gone tomorrow, even if a scan slipped through the pass's own window.
    expect(checkIn(punch, last.next, ist('2026-12-02', '10:00'), IST)).toEqual({
      ok: false,
      refusal: 'no_visits_left',
    });
  });

  it('never extends a punch pass that would have ended sooner anyway', () => {
    const endsSoon = ist(MON, '12:00');
    const last = admit(rules({ visits: 1 }), fresh({ endsAt: endsSoon }), ist(MON, '10:00'));
    expect(last.next.endsAt).toEqual(endsSoon);
  });

  it('allows a class pass its visits each week, Monday to Sunday', () => {
    const classes = rules({ visitsPerWeek: 2, durationDays: 30 });
    let state = fresh();
    state = admit(classes, state, ist(MON, '18:00')).next;
    state = admit(classes, state, ist(TUE, '18:00')).next;
    expect(state.weekVisits).toBe(2);
    expect(checkIn(classes, state, ist(SAT, '18:00'), IST)).toEqual({ ok: false, refusal: 'weekly_limit_reached' });
    // A second scan on a day already counted is still let in.
    expect(checkIn(classes, state, ist(TUE, '20:00'), IST).ok).toBe(true);
    // Sunday is still this week; Monday starts a new one.
    expect(checkIn(classes, state, ist(SUN, '18:00'), IST).ok).toBe(false);
    const next = admit(classes, state, ist(NEXT_MON, '18:00'));
    expect(next.next).toMatchObject({ weekOf: NEXT_MON, weekVisits: 1, visitsUsed: 3 });
  });

  it('starts an hourly pass at the first check-in, for exactly its hours', () => {
    const oneHour = rules({ startsOnCheckIn: true, durationDays: 1, durationHours: 1 });
    const at = ist(MON, '17:20');
    const res = admit(oneHour, fresh(), at);
    expect(res.started).toBe(true);
    expect(res.next.activatedAt).toEqual(at);
    expect(res.next.startsAt).toEqual(at);
    expect(res.next.endsAt.getTime() - at.getTime()).toBe(HOUR);
    // A second scan does not start it again.
    const again = admit(oneHour, res.next, ist(MON, '17:50'));
    expect(again.started).toBe(false);
    expect(again.next.endsAt).toEqual(res.next.endsAt);
  });

  it('runs a day pass to the end of the day it was first used, not for 24 hours', () => {
    const dayPass = rules({ startsOnCheckIn: true, durationDays: 1 });
    const res = admit(dayPass, fresh(), ist(MON, '19:00'));
    expect(res.next.endsAt).toEqual(endOfLocalDay(ist(MON, '19:00'), IST));
    // A three-day pass runs to the end of its third day.
    const three = admit(rules({ startsOnCheckIn: true, durationDays: 3 }), fresh(), ist(MON, '19:00'));
    expect(localMoment(three.next.endsAt, IST).ymd).toBe('2026-12-02');
  });

  it('refuses without changing anything', () => {
    const state = fresh();
    const before = JSON.stringify(state);
    checkIn(rules({ days: [1] }), state, ist(SAT, '10:00'), IST);
    admit(rules({ visits: 3 }), state, ist(MON, '10:00'));
    expect(JSON.stringify(state)).toBe(before);
  });
});
