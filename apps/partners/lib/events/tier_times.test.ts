import { describe, expect, it } from 'vitest';
import { emptyTier, tierDraftFromApi, tierTimesError, tiersToPayload } from '@/components/TiersEditor';
import { tiersForDate } from '@/components/RecurrenceEditor';
import { isoToTzLocal, localToTzIso } from '@/lib/time';
import { resolveTierGroups, tierGroupDraftsFrom } from '@/lib/tier_groups';

const TZ = 'Asia/Kolkata';
const timed = (startsLocal: string, endsLocal: string) => ({
  ...emptyTier(),
  name: 'Singles',
  ownTime: true,
  startsLocal,
  endsLocal,
});

describe('tier own times', () => {
  it('sends a timed tier’s times on the event’s clock, and nulls for the rest', () => {
    const [singles, day] = tiersToPayload(
      [timed('2032-06-01T09:00', '2032-06-01T11:00'), { ...emptyTier(), name: 'Day pass' }],
      { tz: TZ },
    );
    expect(singles).toMatchObject({ startsAt: '2032-06-01T03:30:00.000Z', endsAt: '2032-06-01T05:30:00.000Z' });
    expect(day).toMatchObject({ startsAt: null, endsAt: null });
  });

  it('leaves times out without a timezone, so a caller that never shows them changes nothing', () => {
    const [t] = tiersToPayload([timed('2032-06-01T09:00', '2032-06-01T11:00')]);
    expect(t).not.toHaveProperty('startsAt');
  });

  it('refuses a half-set or backwards time, naming the tier', () => {
    expect(tierTimesError([timed('2032-06-01T09:00', '')])).toMatch(/^Singles: set both/);
    expect(tierTimesError([timed('2032-06-01T11:00', '2032-06-01T09:00')])).toMatch(/start time must be before/);
    expect(tierTimesError([timed('2032-06-01T09:00', '2032-06-01T11:00')])).toBeNull();
  });

  it('round-trips a saved tier through the form', () => {
    const draft = tierDraftFromApi(
      {
        name: 'Singles',
        description: null,
        pricePaise: 0,
        capacity: null,
        qrTicketConfig: null,
        groupKey: 'a',
        startsAt: localToTzIso('2032-06-01T09:00', TZ),
        endsAt: localToTzIso('2032-06-01T11:00', TZ),
      },
      TZ,
    );
    expect(draft).toMatchObject({ ownTime: true, startsLocal: '2032-06-01T09:00', groupLocalId: 'a' });
    const { keyOf } = resolveTierGroups(tierGroupDraftsFrom([{ key: 'a', name: 'A', tagline: null }]));
    expect(tiersToPayload([draft], { tz: TZ, keyOf })[0]).toMatchObject({
      groupKey: 'a',
      startsAt: '2032-06-01T03:30:00.000Z',
    });
  });

  it('reads midnight as 00:00, not 24:00', () => {
    expect(isoToTzLocal('2032-06-01T18:30:00.000Z', TZ)).toBe('2032-06-02T00:00');
  });
});

describe('tiersForDate', () => {
  it('moves a tier’s own times to another date of a weekly event', () => {
    const [moved] = tiersForDate([timed('2032-06-01T09:00', '2032-06-01T11:00')], '2032-06-01', '2032-06-08');
    expect(moved).toMatchObject({ startsLocal: '2032-06-08T09:00', endsLocal: '2032-06-08T11:00' });
  });
});
