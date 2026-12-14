import { describe, expect, it } from 'vitest';
import { addOnAvailable, addOnMax, addOnsInView, addOnsOnOffer, cartAddOns } from './add_ons';

const add = (id: string, o: Partial<{ tierIds: string[] | null; remaining: number | null; maxPerOrder: number | null }> = {}) => ({
  id,
  name: id,
  description: null,
  pricePaise: 5000,
  remaining: null,
  maxPerOrder: null,
  tierIds: null,
  ...o,
});

describe('add-ons on the listing page', () => {
  it('lists only the open sub-event’s add-ons, plus those offered with every tier', () => {
    const shoes = add('shoes', { tierIds: ['doubles-adult'] });
    const towel = add('towel');
    expect(addOnsInView([shoes, towel], ['singles-adult']).map((a) => a.id)).toEqual(['towel']);
    expect(addOnsInView([shoes, towel], ['doubles-adult', 'doubles-kid']).map((a) => a.id)).toEqual(['shoes', 'towel']);
    expect(addOnsInView([shoes, towel], null).map((a) => a.id)).toEqual(['shoes', 'towel']);
  });

  it('lets an add-on be added once a tier it comes with is picked', () => {
    const shoes = add('shoes', { tierIds: ['player'] });
    const towel = add('towel');
    expect(addOnAvailable(towel, [])).toBe(false);
    expect(addOnAvailable(towel, ['spectator'])).toBe(true);
    expect(addOnAvailable(shoes, ['spectator'])).toBe(false);
    expect(addOnsOnOffer([shoes, towel], ['player']).map((a) => a.id)).toEqual(['shoes', 'towel']);
  });

  it('caps a quantity at the per-purchase limit and what is left', () => {
    expect(addOnMax(add('a', { maxPerOrder: 2, remaining: 5 }))).toBe(2);
    expect(addOnMax(add('a', { remaining: 1 }))).toBe(1);
    expect(addOnMax(add('a'))).toBe(100);
  });

  it('drops picked add-ons no longer offered with the tiers in the cart', () => {
    const shoes = add('shoes', { tierIds: ['player'], maxPerOrder: 2 });
    expect(cartAddOns([shoes], { shoes: 3 }, ['player'])).toEqual([
      { addOnId: 'shoes', name: 'shoes', quantity: 2, unitPricePaise: 5000 },
    ]);
    expect(cartAddOns([shoes], { shoes: 1 }, ['spectator'])).toEqual([]);
    expect(cartAddOns([shoes], { shoes: 1 }, [])).toEqual([]);
  });
});
