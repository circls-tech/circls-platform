import { z } from 'zod';

/**
 * Buying several passes of a membership plan in one checkout: a quantity of
 * one tier (a group pass for five), or several tiers at once (two day passes
 * and a monthly). One payment covers them, and every pass lands in the buyer's
 * account as its own membership with its own QR.
 *
 * This module is the rules of what may be bought together, with no database in
 * it; memberships_service.purchaseMembership applies them inside its
 * transaction.
 */

/** Most passes one purchase can hold, across all its lines. */
export const MAX_PASSES_PER_PURCHASE = 20;

/** Largest "at least this many per purchase" a tier can ask for. */
export const MAX_MIN_QUANTITY = MAX_PASSES_PER_PURCHASE;

/** What a client sends: the tiers wanted and how many of each. */
export const purchaseLinesSchema = z
  .array(
    z
      .object({
        membershipTierId: z.string().uuid(),
        quantity: z.number().int().min(1).max(MAX_PASSES_PER_PURCHASE),
      })
      .strict(),
  )
  .min(1)
  .max(MAX_PASSES_PER_PURCHASE);

/**
 * Why a tier's own numbers make it unbuyable, or null: a minimum per
 * purchase larger than the tier's capacity can never be met.
 */
export function tierQuantityProblem(t: {
  minQuantity?: number | null | undefined;
  capacity?: number | null | undefined;
}): string | null {
  if (t.minQuantity != null && t.capacity != null && t.minQuantity > t.capacity) {
    return 'The minimum per purchase cannot be more than the capacity';
  }
  return null;
}

export interface PurchaseLine {
  membershipTierId: string;
  quantity: number;
}

/** One line of a purchase, resolved against the tier it names. */
export interface ResolvedLine {
  /** Null only for a plan that predates tiers. */
  tierId: string | null;
  /** The tier's name, for the message. */
  name: string;
  quantity: number;
  /** Null = unlimited. */
  capacity: number | null;
  /** Passes of this tier already held (not cancelled). */
  sold: number;
  /** The fewest that may be bought in one purchase; null = one. */
  minQuantity: number | null;
}

export interface PurchaseProblem {
  status: 400 | 409;
  code: 'bad_request' | 'membership_min_quantity' | 'membership_tier_sold_out';
  message: string;
  details?: Record<string, unknown>;
}

/**
 * Why these lines cannot be bought together, or null when they can. Checked
 * in the order a buyer would want to hear it: a malformed cart first, then a
 * tier's minimum, then what is left.
 */
export function purchaseProblem(lines: readonly ResolvedLine[]): PurchaseProblem | null {
  const ids = lines.map((l) => l.tierId);
  if (new Set(ids).size !== ids.length) {
    return { status: 400, code: 'bad_request', message: 'Each tier can appear once in a purchase' };
  }
  const total = lines.reduce((n, l) => n + l.quantity, 0);
  if (total > MAX_PASSES_PER_PURCHASE) {
    return {
      status: 400,
      code: 'bad_request',
      message: `One purchase can hold at most ${MAX_PASSES_PER_PURCHASE} passes`,
      details: { max: MAX_PASSES_PER_PURCHASE },
    };
  }
  for (const l of lines) {
    if (l.minQuantity != null && l.quantity < l.minQuantity) {
      return {
        status: 409,
        code: 'membership_min_quantity',
        message: `${l.name} is sold ${l.minQuantity} or more at a time`,
        details: { tierId: l.tierId, minQuantity: l.minQuantity },
      };
    }
  }
  for (const l of lines) {
    if (l.capacity == null) continue;
    const left = Math.max(0, l.capacity - l.sold);
    if (l.quantity > left) {
      return {
        status: 409,
        code: 'membership_tier_sold_out',
        // The old single-pass message when nothing is left; otherwise say how many are.
        message: left === 0 ? 'This tier is sold out' : `Only ${left} left of ${l.name}`,
        details: { tierId: l.tierId, remaining: left },
      };
    }
  }
  return null;
}
