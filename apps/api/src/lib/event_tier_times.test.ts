import { describe, expect, it } from 'vitest';
import { shiftTierTimes, tierSaleEnded, tierTimesProblem, tierWindow } from './event_tier_times.js';

const at = (iso: string) => new Date(iso);
const EVENT = { startsAt: at('2032-06-01T08:00:00Z'), endsAt: at('2032-06-01T18:00:00Z') };
const MORNING = { name: 'A — Singles', startsAt: at('2032-06-01T09:00:00Z'), endsAt: at('2032-06-01T11:00:00Z') };
const WHOLE = { name: 'Day pass', startsAt: null, endsAt: null };

describe('tierWindow', () => {
  it('uses the tier’s own times, else the event’s', () => {
    expect(tierWindow(MORNING, EVENT)).toEqual({ startsAt: MORNING.startsAt, endsAt: MORNING.endsAt });
    expect(tierWindow(WHOLE, EVENT)).toEqual(EVENT);
  });
});

describe('tierSaleEnded', () => {
  it('stops a timed tier at its own end while the rest of the event sells on', () => {
    const noon = at('2032-06-01T12:00:00Z');
    expect(tierSaleEnded(MORNING, EVENT, noon)).toBe(true);
    expect(tierSaleEnded(WHOLE, EVENT, noon)).toBe(false);
  });

  it('keeps selling a tier that has started but not ended', () => {
    expect(tierSaleEnded(MORNING, EVENT, at('2032-06-01T10:00:00Z'))).toBe(false);
  });

  it('stops an untimed tier when the event ends, and never ends one with no dates yet', () => {
    expect(tierSaleEnded(WHOLE, EVENT, at('2032-06-01T18:00:00Z'))).toBe(true);
    expect(tierSaleEnded(WHOLE, { startsAt: null, endsAt: null }, at('2099-01-01T00:00:00Z'))).toBe(false);
  });
});

describe('tierTimesProblem', () => {
  it('accepts untimed tiers and timed ones inside the event', () => {
    expect(tierTimesProblem(EVENT, [WHOLE, MORNING])).toBeNull();
  });

  it('refuses half-set and backwards times', () => {
    expect(tierTimesProblem(EVENT, [{ ...MORNING, endsAt: null }])?.code).toBe('event_tier_window_invalid');
    expect(
      tierTimesProblem(EVENT, [{ ...MORNING, startsAt: MORNING.endsAt, endsAt: MORNING.startsAt }])?.code,
    ).toBe('event_tier_window_invalid');
  });

  it('refuses a tier that runs outside the event, naming it', () => {
    const late = { ...MORNING, endsAt: at('2032-06-01T19:00:00Z') };
    expect(tierTimesProblem(EVENT, [late])).toMatchObject({
      code: 'event_tier_outside_event',
      details: { tierName: 'A — Singles' },
    });
  });

  it('checks only the order while the event has no dates', () => {
    expect(tierTimesProblem({ startsAt: null, endsAt: null }, [MORNING])).toBeNull();
  });
});

describe('shiftTierTimes', () => {
  it('moves a timed tier by the gap between dates and leaves an untimed one', () => {
    const week = 7 * 24 * 3600_000;
    expect(shiftTierTimes(MORNING, week)).toMatchObject({
      startsAt: at('2032-06-08T09:00:00Z'),
      endsAt: at('2032-06-08T11:00:00Z'),
    });
    expect(shiftTierTimes(WHOLE, week)).toBe(WHOLE);
  });
});
