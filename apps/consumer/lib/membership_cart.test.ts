import { describe, expect, it } from 'vitest';
import {
  MAX_PASSES_PER_PURCHASE,
  canAdd,
  cartFromLines,
  cartLines,
  cartPayload,
  cartTitle,
  cartTotals,
  maxFor,
  minFor,
  reconcileCart,
  stepTier,
  toggleTier,
  type CartTier,
} from './membership_cart';

const day: CartTier = { id: 'day', name: 'Day Pass', pricePaise: 65000, remaining: null };
const monthly: CartTier = { id: 'monthly', name: 'Monthly', pricePaise: 500000, remaining: 2 };
const group: CartTier = { id: 'group', name: 'Group Pass', pricePaise: 50000, remaining: null, minQuantity: 5 };
const tiers = [day, monthly, group];

describe('a plan page’s cart', () => {
  it('taps a tier in at one, and out again', () => {
    const cart = toggleTier({}, day);
    expect(cart).toEqual({ day: 1 });
    expect(toggleTier(cart, day)).toEqual({});
  });

  it('holds several tiers at once', () => {
    const cart = toggleTier(toggleTier({}, day), monthly);
    expect(cart).toEqual({ day: 1, monthly: 1 });
    expect(cartLines(cart, tiers).map((l) => l.tier.name)).toEqual(['Day Pass', 'Monthly']);
  });

  it('puts a group pass in at its minimum, and takes it out below it', () => {
    expect(minFor(group)).toBe(5);
    const cart = toggleTier({}, group);
    expect(cart).toEqual({ group: 5 });
    expect(stepTier(cart, group, 1)).toEqual({ group: 6 });
    // Four of a five-minimum pass is not a thing: stepping down removes it.
    expect(stepTier(cart, group, -1)).toEqual({});
  });

  it('never goes past what is left', () => {
    let cart = toggleTier({}, monthly);
    cart = stepTier(cart, monthly, 1);
    expect(cart).toEqual({ monthly: 2 });
    expect(stepTier(cart, monthly, 1)).toEqual({ monthly: 2 });
    expect(maxFor(monthly, cart)).toBe(2);
    // Sold out: tapping does nothing.
    const gone = { ...monthly, remaining: 0 };
    expect(canAdd(gone, {})).toBe(false);
    expect(toggleTier({}, gone)).toEqual({});
  });

  it('never goes past the purchase cap, counting the other tiers', () => {
    const full = { day: MAX_PASSES_PER_PURCHASE - 2 };
    expect(maxFor(monthly, full)).toBe(2);
    expect(maxFor(day, full)).toBe(MAX_PASSES_PER_PURCHASE);
    // No room for a group of five beside eighteen day passes.
    expect(canAdd(group, full)).toBe(false);
    expect(toggleTier(full, group)).toEqual(full);
    expect(stepTier({ day: MAX_PASSES_PER_PURCHASE }, day, 1)).toEqual({ day: MAX_PASSES_PER_PURCHASE });
  });

  it('adds it up', () => {
    const lines = cartLines({ day: 3, monthly: 1 }, tiers);
    expect(cartTotals(lines)).toEqual({ passes: 4, totalPaise: 3 * 65000 + 500000 });
    expect(cartPayload(lines)).toEqual([
      { membershipTierId: 'day', quantity: 3 },
      { membershipTierId: 'monthly', quantity: 1 },
    ]);
    expect(cartTotals([])).toEqual({ passes: 0, totalPaise: 0 });
  });

  it('titles the checkout', () => {
    expect(cartTitle('Boulder Co', cartLines({ day: 1 }, tiers))).toBe('Boulder Co — Day Pass');
    expect(cartTitle('Boulder Co', cartLines({ group: 5 }, tiers))).toBe('Boulder Co — 5 × Group Pass');
    expect(cartTitle('Boulder Co', cartLines({ day: 3, monthly: 1 }, tiers))).toBe('Boulder Co — 4 passes');
    expect(cartTitle('Boulder Co', [])).toBe('Boulder Co');
  });

  it('follows the plan when it reloads', () => {
    const cart = { day: 2, monthly: 2, group: 5 };
    // Nothing changed: the very same object comes back.
    expect(reconcileCart(cart, tiers)).toBe(cart);
    // One monthly sold elsewhere: trimmed to what is left.
    expect(reconcileCart(cart, [day, { ...monthly, remaining: 1 }, group])).toEqual({ day: 2, monthly: 1, group: 5 });
    // Sold out, or no longer on the plan: gone.
    expect(reconcileCart(cart, [day, { ...monthly, remaining: 0 }, group])).toEqual({ day: 2, group: 5 });
    expect(reconcileCart(cart, [day, group])).toEqual({ day: 2, group: 5 });
    // Trimmed below a group pass's minimum is not an order of it at all.
    expect(reconcileCart(cart, [day, monthly, { ...group, remaining: 4 }])).toEqual({ day: 2, monthly: 2 });
    expect(reconcileCart({}, tiers)).toEqual({});
  });

  it('drops a tier the plan no longer has, and rebuilds from checkout lines', () => {
    expect(cartLines({ gone: 2, day: 1 }, tiers)).toHaveLength(1);
    expect(cartFromLines([{ membershipTierId: 'day', quantity: 2 }, { membershipTierId: 'x', quantity: 0 }])).toEqual({
      day: 2,
    });
  });
});
