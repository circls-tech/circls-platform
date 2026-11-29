/**
 * The cart on a membership plan's page: which tiers the buyer wants and how
 * many of each. One checkout and one payment cover them, and every pass lands
 * in their account with its own QR. The server has the final say
 * (apps/api/src/lib/membership_purchase.ts); this keeps the page from
 * offering what it would refuse.
 */

/** Most passes one purchase can hold, across all its tiers. */
export const MAX_PASSES_PER_PURCHASE = 20;

/** Tier id → how many. A tier that is not in the cart has no key. */
export type Cart = Record<string, number>;

export interface CartTier {
  id: string;
  name: string;
  pricePaise: number;
  /** Passes left to sell; null = unlimited. */
  remaining: number | null;
  /** The fewest that may be bought at once (a group pass); null/absent = one. */
  minQuantity?: number | null;
}

export interface CartLine<T extends CartTier = CartTier> {
  tier: T;
  quantity: number;
}

/** The fewest of this tier one purchase may hold. */
export function minFor(t: CartTier): number {
  return Math.max(1, t.minQuantity ?? 1);
}

/** The most of this tier the cart can hold: what is left, and room under the purchase cap. */
export function maxFor(t: CartTier, cart: Cart): number {
  const others = Object.entries(cart).reduce((n, [id, q]) => (id === t.id ? n : n + q), 0);
  const room = MAX_PASSES_PER_PURCHASE - others;
  return Math.max(0, Math.min(room, t.remaining ?? room));
}

/** Whether this tier can go into the cart at all (its minimum fits). */
export function canAdd(t: CartTier, cart: Cart): boolean {
  return maxFor(t, cart) >= minFor(t);
}

/** Tap a tier: put it in at its minimum, or take it out. */
export function toggleTier(cart: Cart, t: CartTier): Cart {
  if (cart[t.id]) {
    const { [t.id]: _removed, ...rest } = cart;
    return rest;
  }
  return canAdd(t, cart) ? { ...cart, [t.id]: minFor(t) } : cart;
}

/** One more or one fewer. Dropping below the tier's minimum takes it out. */
export function stepTier(cart: Cart, t: CartTier, delta: 1 | -1): Cart {
  const next = (cart[t.id] ?? 0) + delta;
  if (next < minFor(t)) {
    const { [t.id]: _removed, ...rest } = cart;
    return rest;
  }
  return { ...cart, [t.id]: Math.min(next, maxFor(t, cart)) };
}

/**
 * The cart brought in line with the plan as it now stands: a tier the plan no
 * longer sells is dropped, a quantity is trimmed to what is left, and one
 * trimmed below its tier's minimum is dropped too. Returns the same object
 * when nothing changed, so it is safe to run on every reload.
 */
export function reconcileCart(cart: Cart, tiers: readonly CartTier[]): Cart {
  const next: Cart = {};
  let changed = false;
  for (const tier of tiers) {
    const wanted = cart[tier.id];
    if (!wanted) continue;
    // Room under the cap is judged against what has been kept so far.
    const quantity = Math.min(wanted, maxFor(tier, next));
    if (quantity >= minFor(tier)) next[tier.id] = quantity;
    if (next[tier.id] !== wanted) changed = true;
  }
  if (Object.keys(cart).some((id) => !tiers.some((t) => t.id === id))) changed = true;
  return changed ? next : cart;
}

/** The cart as lines, in the order the plan lists its tiers; unknown ids are dropped. */
export function cartLines<T extends CartTier>(cart: Cart, tiers: readonly T[]): CartLine<T>[] {
  return tiers.flatMap((tier) => {
    const quantity = cart[tier.id] ?? 0;
    return quantity > 0 ? [{ tier, quantity }] : [];
  });
}

export function cartTotals(lines: readonly CartLine[]): { passes: number; totalPaise: number } {
  return {
    passes: lines.reduce((n, l) => n + l.quantity, 0),
    totalPaise: lines.reduce((n, l) => n + l.quantity * l.tier.pricePaise, 0),
  };
}

/** What the purchase API takes. */
export function cartPayload(lines: readonly CartLine[]): { membershipTierId: string; quantity: number }[] {
  return lines.map((l) => ({ membershipTierId: l.tier.id, quantity: l.quantity }));
}

/** The checkout's title: the one tier bought, or how many passes. */
export function cartTitle(planName: string, lines: readonly CartLine[]): string {
  const { passes } = cartTotals(lines);
  if (lines.length === 1 && passes === 1) return `${planName} — ${lines[0]!.tier.name}`;
  if (lines.length === 1) return `${planName} — ${passes} × ${lines[0]!.tier.name}`;
  return passes > 0 ? `${planName} — ${passes} passes` : planName;
}

/** A cart rebuilt from checkout lines (a purchase resumed after signing in). */
export function cartFromLines(lines: readonly { membershipTierId: string; quantity: number }[]): Cart {
  const cart: Cart = {};
  for (const l of lines) if (l.quantity > 0) cart[l.membershipTierId] = l.quantity;
  return cart;
}
