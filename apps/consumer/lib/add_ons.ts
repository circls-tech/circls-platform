import type { PublicAddOn } from '@/lib/api/types';
import type { CheckoutAddOn } from '@/lib/checkout/types';

/** Most of one add-on a purchase can hold (the API's cap). */
export const MAX_ADD_ON_QUANTITY = 100;

/**
 * The add-ons to list beside the tiers in view: on a page with sub-event tabs,
 * only those offered with a tier of the open tab (one offered with every tier
 * shows under each); otherwise all of them. `viewTierIds` null = no tabs.
 */
export function addOnsInView(addOns: readonly PublicAddOn[], viewTierIds: readonly string[] | null): PublicAddOn[] {
  if (!viewTierIds) return [...addOns];
  const inView = new Set(viewTierIds);
  return addOns.filter((a) => !a.tierIds || a.tierIds.some((id) => inView.has(id)));
}

/** Whether this add-on can go in the order: a tier it comes with is picked. */
export function addOnAvailable(a: PublicAddOn, pickedTierIds: readonly string[]): boolean {
  if (pickedTierIds.length === 0) return false;
  return !a.tierIds || a.tierIds.some((id) => pickedTierIds.includes(id));
}

/** The add-ons on offer with the tiers picked so far. */
export function addOnsOnOffer(addOns: readonly PublicAddOn[], pickedTierIds: readonly string[]): PublicAddOn[] {
  return addOns.filter((a) => addOnAvailable(a, pickedTierIds));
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
  return addOnsOnOffer(addOns, pickedTierIds).flatMap((a) => {
    const n = Math.min(qty[a.id] ?? 0, addOnMax(a));
    return n > 0 ? [{ addOnId: a.id, name: a.name, quantity: n, unitPricePaise: a.pricePaise }] : [];
  });
}
