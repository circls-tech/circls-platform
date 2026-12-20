import { describe, expect, it } from 'vitest';
import { occurrencePayloads, tiersForDate } from '@/components/RecurrenceEditor';
import { emptyTier } from '@/components/TiersEditor';
import { addOnDraftFromApi, addOnsError, addOnsToPayload, emptyAddOn, tierKeyOf } from './add_ons';

const draft = (o: Partial<ReturnType<typeof emptyAddOn>>) => ({ ...emptyAddOn(), name: 'Shoes', ...o });

describe('add-ons in the forms', () => {
  it('sends the chosen tiers as positions in the tier list being saved', () => {
    const [a] = addOnsToPayload([draft({ priceRupees: '50', stock: '10', tierKeys: ['k3', 'k1'] })], ['k1', 'k2', 'k3']);
    expect(a).toEqual({
      name: 'Shoes',
      description: null,
      pricePaise: 5000,
      stock: 10,
      maxPerOrder: null,
      tierIndexes: [2, 0],
    });
  });

  it('offers an add-on with every tier once all its tiers are gone, and skips unnamed rows', () => {
    const out = addOnsToPayload([draft({ tierKeys: ['gone'] }), draft({ name: '' })], ['k1']);
    expect(out).toHaveLength(1);
    expect(out[0]!.tierIndexes).toBeNull();
  });

  it('keeps a saved add-on’s id and maps its tier ids to the tier drafts’ keys', () => {
    const d = addOnDraftFromApi(
      { id: 'a1', name: 'Racquet', description: null, pricePaise: 1000, stock: null, maxPerOrder: 2, tierIds: ['t1'], sold: 0, remaining: null },
      (id) => (id === 't1' ? 'key-1' : undefined),
    );
    expect(d).toMatchObject({ id: 'a1', priceRupees: '10', maxPerOrder: '2', tierKeys: ['key-1'] });
    expect(addOnsToPayload([d], ['key-1'])[0]).toMatchObject({ id: 'a1', tierIndexes: [0] });
  });

  it('stays with its tier on a series date that lists its own tiers in another order', () => {
    const adult = { ...emptyTier(), name: 'Adult' };
    const child = { ...emptyTier(), name: 'Child' };
    const addOns = [draft({ tierKeys: [adult.key!] })];
    const date = { startTime: '10:00', endTime: '11:00', timeEdited: false, removed: false };
    const own = tiersForDate([adult, child], '2032-05-06', '2032-05-13').reverse();
    const [first, second] = occurrencePayloads(
      {
        mode: 'weekly',
        weekdays: [4],
        until: '2032-05-13',
        drafts: [
          { ...date, date: '2032-05-06', tiers: null },
          { ...date, date: '2032-05-13', tiers: own },
        ],
      },
      () => 'Asia/Kolkata',
      (local) => local,
      undefined,
      (keys) => addOnsToPayload(addOns, keys),
    );
    // A date on the event's own tiers leaves the add-ons to the event's.
    expect(first).not.toHaveProperty('addOns');
    expect(second!.tiers!.map((t) => t.name)).toEqual(['Child', 'Adult']);
    expect(second!.addOns![0]!.tierIndexes).toEqual([1]);
  });

  it('asks for a name and at least one tier', () => {
    expect(addOnsError([draft({ name: '', priceRupees: '5' })])).toMatch(/name/);
    expect(addOnsError([draft({ tierKeys: [] })])).toMatch(/at least one tier/);
    expect(addOnsError([draft({})])).toBeNull();
  });

  it('names an old tier draft without a key by its position', () => {
    expect(tierKeyOf({}, 2)).toBe('i2');
    expect(tierKeyOf({ key: 'k' }, 2)).toBe('k');
  });
});
