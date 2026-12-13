import { describe, expect, it } from 'vitest';
import { addOnMax, addOnsOnOffer, cartAddOns } from './add_ons';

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
  it('shows every add-on until a tier is picked, then only those offered with it', () => {
    const shoes = add('shoes', { tierIds: ['player'] });
    const towel = add('towel');
    expect(addOnsOnOffer([shoes, towel], []).map((a) => a.id)).toEqual(['shoes', 'towel']);
    expect(addOnsOnOffer([shoes, towel], ['spectator']).map((a) => a.id)).toEqual(['towel']);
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
