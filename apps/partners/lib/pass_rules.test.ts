import { describe, expect, it } from 'vitest';
import {
  clockLabel,
  daysLabel,
  emptyRulesDraft,
  rulesDraftFromApi,
  rulesProblem,
  rulesSummary,
  rulesToPayload,
  visitsLabel,
} from './pass_rules';
import { planLengthLabel, planLengthPayload, planLengthShort, isShortPass } from './plan_length';

describe('a tier’s access rules, from the form to the API', () => {
  it('sends nothing for a form that says nothing', () => {
    expect(rulesToPayload(undefined)).toBeNull();
    expect(rulesToPayload(emptyRulesDraft())).toBeNull();
    // Every day ticked is the same as none ticked.
    expect(rulesToPayload({ ...emptyRulesDraft(), days: [1, 2, 3, 4, 5, 6, 7] })).toBeNull();
    expect(rulesToPayload({ ...emptyRulesDraft(), doorNote: '   ' })).toBeNull();
  });

  it('builds the climbing gym’s tiers', () => {
    // Happy Hours: Mon–Fri, 11 AM–4 PM.
    expect(
      rulesToPayload({ ...emptyRulesDraft(), days: [5, 1, 2, 3, 4], hoursFrom: '11:00', hoursTo: '16:00' }),
    ).toEqual({ days: [1, 2, 3, 4, 5], hours: { from: '11:00', to: '16:00' } });
    // 5 Punch Pass.
    expect(rulesToPayload({ ...emptyRulesDraft(), visits: '5' })).toEqual({ visits: 5 });
    // Classes, 2× per week.
    expect(rulesToPayload({ ...emptyRulesDraft(), visitsPerWeek: '2' })).toEqual({ visitsPerWeek: 2 });
    // Student Day Pass: weekdays, an ID check, starting when they walk in.
    expect(
      rulesToPayload({
        ...emptyRulesDraft(),
        days: [1, 2, 3, 4, 5],
        startsOnCheckIn: true,
        doorNote: ' Check student ID, ages 15–24 ',
      }),
    ).toEqual({ days: [1, 2, 3, 4, 5], startsOnCheckIn: true, doorNote: 'Check student ID, ages 15–24' });
  });

  it('drops half-typed hours and says why', () => {
    const half = { ...emptyRulesDraft(), hoursFrom: '11:00' };
    expect(rulesToPayload(half)).toBeNull();
    expect(rulesProblem(half)).toMatch(/both a start and an end/);
    expect(rulesProblem({ ...emptyRulesDraft(), hoursFrom: '11:00', hoursTo: '11:00' })).toMatch(/different/);
    expect(rulesProblem({ ...emptyRulesDraft(), hoursFrom: '11:00', hoursTo: '16:00' })).toBeNull();
    expect(rulesProblem(emptyRulesDraft())).toBeNull();
  });

  it('caps numbers at what the API takes, and ignores nonsense', () => {
    expect(rulesToPayload({ ...emptyRulesDraft(), visits: '5000', visitsPerWeek: '9' })).toEqual({
      visits: 1000,
      visitsPerWeek: 7,
    });
    expect(rulesToPayload({ ...emptyRulesDraft(), visits: '0', visitsPerWeek: 'abc' })).toBeNull();
  });

  it('loads a saved tier back into the form unchanged', () => {
    const saved = { days: [1, 2, 3, 4, 5], hours: { from: '11:00', to: '16:00' }, visits: 5, doorNote: 'ID' };
    expect(rulesToPayload(rulesDraftFromApi(saved))).toEqual(saved);
    expect(rulesDraftFromApi(null)).toEqual(emptyRulesDraft());
  });
});

describe('putting rules into words', () => {
  it('names days and times the way people say them', () => {
    expect(daysLabel([1, 2, 3, 4, 5])).toBe('Mon–Fri');
    expect(daysLabel([6, 7])).toBe('Sat, Sun');
    expect(daysLabel([1, 3, 5])).toBe('Mon, Wed, Fri');
    expect(clockLabel('11:00')).toBe('11 AM');
    expect(clockLabel('16:30')).toBe('4:30 PM');
    expect(clockLabel('00:00')).toBe('12 AM');
    expect(clockLabel('12:00')).toBe('12 PM');
  });

  it('sums a tier up in a line', () => {
    expect(rulesSummary({ days: [1, 2, 3, 4, 5], hours: { from: '11:00', to: '16:00' } })).toBe(
      'Mon–Fri · 11 AM–4 PM',
    );
    expect(rulesSummary({ visits: 1 })).toBe('1 visit');
    expect(rulesSummary({ visitsPerWeek: 3, startsOnCheckIn: true })).toBe('3× a week · starts at first check-in');
    // A note alone is not a rule worth a line.
    expect(rulesSummary({ doorNote: 'ID' })).toBeNull();
    expect(rulesSummary(null)).toBeNull();
  });

  it('says where a member’s visits stand', () => {
    expect(visitsLabel({ visitsUsed: 3, visitsTotal: 5 })).toBe('3 of 5 visits');
    expect(visitsLabel({ visitsThisWeek: 1, visitsPerWeek: 2 })).toBe('1 of 2 this week');
    expect(visitsLabel({ visitsUsed: 3, visitsTotal: 10, visitsThisWeek: 1, visitsPerWeek: 2 })).toBe(
      '3 of 10 visits · 1 of 2 this week',
    );
    // The member list knows the weekly limit but not this week's count.
    expect(visitsLabel({ visitsUsed: 4, visitsTotal: null, visitsPerWeek: 2 })).toBeNull();
    expect(visitsLabel({})).toBeNull();
  });
});

describe('a tier’s length', () => {
  it('reads in hours or days', () => {
    expect(planLengthLabel({ durationDays: 1, durationHours: 1 })).toBe('1 hour');
    expect(planLengthLabel({ durationDays: 1, durationHours: 2 })).toBe('2 hours');
    expect(planLengthLabel({ durationDays: 1 })).toBe('1 day');
    expect(planLengthLabel({ durationDays: 30, durationHours: null })).toBe('30 days');
    expect(planLengthShort({ durationDays: 1, durationHours: 2 })).toBe('2h');
    expect(planLengthShort({ durationDays: 180 })).toBe('180d');
  });

  it('is sent as hours, or as days with the hours cleared', () => {
    expect(planLengthPayload('2', 'hours')).toEqual({ durationHours: 2 });
    expect(planLengthPayload('30', 'days')).toEqual({ durationDays: 30, durationHours: null });
    // A draft from before hourly passes has no unit: days.
    expect(planLengthPayload('90', undefined)).toEqual({ durationDays: 90, durationHours: null });
    expect(planLengthPayload('', 'days')).toEqual({ durationDays: 30, durationHours: null });
    expect(planLengthPayload('', 'hours')).toEqual({ durationHours: 1 });
  });

  it('knows a pass short enough to need its times shown', () => {
    expect(isShortPass('2026-11-29T10:00:00Z', '2026-11-29T12:00:00Z')).toBe(true);
    expect(isShortPass('2026-11-29T10:00:00Z', '2026-12-29T10:00:00Z')).toBe(false);
  });
});
