import type { PublicAddOn } from '@/lib/api/types';
import type { CheckoutAddOn } from '@/lib/checkout/types';

/** Most of one add-on a purchase can hold (the API's cap). */
export const MAX_ADD_ON_QUANTITY = 100;

/**
 * The add-ons on offer with the tiers picked so far: one limited to some
 * tiers shows once one of them is in the cart. With nothing picked yet every
 * add-on shows, so customers can see what's available.
 */
export function addOnsOnOffer(addOns: readonly PublicAddOn[], pickedTierIds: readonly string[]): PublicAddOn[] {
  if (pickedTierIds.length === 0) return [...addOns];
  const picked = new Set(pickedTierIds);
  return addOns.filter((a) => !a.tierIds || a.tierIds.some((id) => picked.has(id)));
}

/** The most of this add-on one purchase can take now. */
export function addOnMax(a: PublicAddOn): number {
  return Math.min(a.maxPerOrder ?? MAX_ADD_ON_QUANTITY, a.remaining ?? MAX_ADD_ON_QUANTITY, MAX_ADD_ON_QUANTITY);
}

/**
 * The add-ons going into checkout: the ones picked that are still on offer
 * with the tiers in the cart, each within what it allows.
 */
export function cartAddOns(
  addOns: readonly PublicAddOn[],
  qty: Readonly<Record<string, number>>,
  pickedTierIds: readonly string[],
): CheckoutAddOn[] {
  if (pickedTierIds.length === 0) return [];
  return addOnsOnOffer(addOns, pickedTierIds).flatMap((a) => {
    const n = Math.min(qty[a.id] ?? 0, addOnMax(a));
    return n > 0 ? [{ addOnId: a.id, name: a.name, quantity: n, unitPricePaise: a.pricePaise }] : [];
  });
}
