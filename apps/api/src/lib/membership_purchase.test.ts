import { describe, expect, it } from 'vitest';
import {
  MAX_PASSES_PER_PURCHASE,
  purchaseLinesSchema,
  purchaseProblem,
  tierQuantityProblem,
  type ResolvedLine,
} from './membership_purchase.js';

const uuid = (n: number) => `00000000-0000-7000-8000-00000000000${n}`;

const line = (over: Partial<ResolvedLine> = {}): ResolvedLine => ({
  tierId: uuid(1),
  name: 'Day Pass',
  quantity: 1,
  capacity: null,
  sold: 0,
  minQuantity: null,
  ...over,
});

describe('what a client may send', () => {
  it('takes one or several tiers, each with a quantity', () => {
    expect(purchaseLinesSchema.safeParse([{ membershipTierId: uuid(1), quantity: 5 }]).success).toBe(true);
    expect(
      purchaseLinesSchema.safeParse([
        { membershipTierId: uuid(1), quantity: 2 },
        { membershipTierId: uuid(2), quantity: 1 },
      ]).success,
    ).toBe(true);
  });

  it('refuses an empty cart, a zero quantity, a bad id and stray fields', () => {
    expect(purchaseLinesSchema.safeParse([]).success).toBe(false);
    expect(purchaseLinesSchema.safeParse([{ membershipTierId: uuid(1), quantity: 0 }]).success).toBe(false);
    expect(purchaseLinesSchema.safeParse([{ membershipTierId: uuid(1), quantity: 1.5 }]).success).toBe(false);
    expect(purchaseLinesSchema.safeParse([{ membershipTierId: 'gold', quantity: 1 }]).success).toBe(false);
    expect(
      purchaseLinesSchema.safeParse([{ membershipTierId: uuid(1), quantity: 1, pricePaise: 1 }]).success,
    ).toBe(false);
  });
});

describe('a tier’s own numbers', () => {
  it('refuses a minimum nobody could ever meet', () => {
    expect(tierQuantityProblem({ minQuantity: 5, capacity: 4 })).toMatch(/cannot be more than the capacity/);
    expect(tierQuantityProblem({ minQuantity: 5, capacity: 5 })).toBeNull();
    expect(tierQuantityProblem({ minQuantity: 5, capacity: null })).toBeNull();
    expect(tierQuantityProblem({ minQuantity: null, capacity: 1 })).toBeNull();
    expect(tierQuantityProblem({})).toBeNull();
  });
});

describe('what may be bought together', () => {
  it('lets a plain single pass through, as before', () => {
    expect(purchaseProblem([line()])).toBeNull();
    // A plan from before tiers has no tier id at all.
    expect(purchaseProblem([line({ tierId: null })])).toBeNull();
  });

  it('lets several tiers and quantities through', () => {
    expect(
      purchaseProblem([
        line({ tierId: uuid(1), quantity: 2 }),
        line({ tierId: uuid(2), name: 'Monthly', quantity: 1 }),
      ]),
    ).toBeNull();
  });

  it('wants a tier once, with its quantity, not twice', () => {
    expect(purchaseProblem([line(), line()])).toMatchObject({ status: 400, code: 'bad_request' });
  });

  it('caps one purchase', () => {
    expect(purchaseProblem([line({ quantity: MAX_PASSES_PER_PURCHASE })])).toBeNull();
    expect(
      purchaseProblem([
        line({ tierId: uuid(1), quantity: MAX_PASSES_PER_PURCHASE }),
        line({ tierId: uuid(2), quantity: 1 }),
      ]),
    ).toMatchObject({ status: 400, code: 'bad_request', details: { max: MAX_PASSES_PER_PURCHASE } });
  });

  it('holds a group pass to its minimum', () => {
    const group = { name: 'Group Pass', minQuantity: 5 };
    expect(purchaseProblem([line({ ...group, quantity: 4 })])).toEqual({
      status: 409,
      code: 'membership_min_quantity',
      message: 'Group Pass is sold 5 or more at a time',
      details: { tierId: uuid(1), minQuantity: 5 },
    });
    expect(purchaseProblem([line({ ...group, quantity: 5 })])).toBeNull();
    expect(purchaseProblem([line({ ...group, quantity: 8 })])).toBeNull();
  });

  it('counts the whole quantity against what is left', () => {
    expect(purchaseProblem([line({ capacity: 10, sold: 7, quantity: 3 })])).toBeNull();
    expect(purchaseProblem([line({ capacity: 10, sold: 7, quantity: 4 })])).toEqual({
      status: 409,
      code: 'membership_tier_sold_out',
      message: 'Only 3 left of Day Pass',
      details: { tierId: uuid(1), remaining: 3 },
    });
    // Nothing left reads as it always has.
    expect(purchaseProblem([line({ capacity: 10, sold: 10 })])).toMatchObject({
      code: 'membership_tier_sold_out',
      message: 'This tier is sold out',
    });
    // More sold than capacity (a tier whose cap was lowered) is still just "sold out".
    expect(purchaseProblem([line({ capacity: 5, sold: 9 })])?.details).toEqual({
      tierId: uuid(1),
      remaining: 0,
    });
  });

  it('names the minimum before the stock', () => {
    expect(purchaseProblem([line({ minQuantity: 5, quantity: 2, capacity: 1, sold: 0 })])?.code).toBe(
      'membership_min_quantity',
    );
  });
});
