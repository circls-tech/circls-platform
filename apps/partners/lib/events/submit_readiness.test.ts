import { describe, expect, it } from 'vitest';
import { missingToSubmit, missingWords, type CreateFormState } from './submit_readiness';

const complete: CreateFormState = {
  weekly: false,
  weeklyUntil: '',
  startsAtLocal: '2026-12-06T07:00',
  endsAtLocal: '2026-12-06T09:00',
  scope: 'venue',
  venueId: 'venue-1',
  address: [],
  namedTiers: 1,
};

describe('whether the New event form can go straight to review', () => {
  it('is ready with dates, a venue and a named tier', () => {
    expect(missingToSubmit(complete)).toEqual([]);
  });

  it('asks for what a bare draft lacks, in order', () => {
    expect(
      missingToSubmit({ ...complete, startsAtLocal: '', endsAtLocal: '', venueId: '', namedTiers: 0 }),
    ).toEqual(['dates', 'location', 'tiers']);
  });

  it('needs both dates, the right way round', () => {
    expect(missingToSubmit({ ...complete, endsAtLocal: '' })).toEqual(['dates']);
    expect(missingToSubmit({ ...complete, endsAtLocal: '2026-12-06T06:00' })).toEqual(['dates']);
    expect(missingToSubmit({ ...complete, endsAtLocal: complete.startsAtLocal })).toEqual(['dates']);
  });

  it('takes a weekly series’ dates from its last date', () => {
    const weekly = { ...complete, weekly: true, startsAtLocal: '', endsAtLocal: '' };
    expect(missingToSubmit({ ...weekly, weeklyUntil: '' })).toEqual(['dates']);
    expect(missingToSubmit({ ...weekly, weeklyUntil: '2027-01-31' })).toEqual([]);
  });

  it('takes a standalone event’s location from any part of its address', () => {
    const standalone = { ...complete, scope: 'standalone' as const, venueId: '' };
    expect(missingToSubmit({ ...standalone, address: ['', '  ', ''] })).toEqual(['location']);
    expect(missingToSubmit({ ...standalone, address: ['', 'Bengaluru', ''] })).toEqual([]);
    // A venue left over from before the switch to standalone does not count.
    expect(missingToSubmit({ ...standalone, venueId: 'venue-1', address: [] })).toEqual(['location']);
  });

  it('puts what is missing into words', () => {
    expect(missingWords([])).toBeNull();
    expect(missingWords(['tiers'])).toBe('a ticket tier');
    expect(missingWords(['dates', 'tiers'])).toBe('a start and an end time and a ticket tier');
    expect(missingWords(['dates', 'location', 'tiers'])).toBe(
      'a start and an end time, a location and a ticket tier',
    );
  });
});
