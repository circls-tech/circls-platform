/**
 * Add-ons: extras sold alongside an event's tickets or a membership's passes
 * (shoe rental, racquet hire). The shapes clients send, and what may be bought
 * together, with no database in here; services/add_ons_service.ts applies
 * these rules.
 */
import { z } from 'zod';

/** Most add-ons one listing can carry. */
export const MAX_ADD_ONS = 20;
/** Most of one add-on a purchase can hold, whatever the add-on's own cap. */
export const MAX_ADD_ON_QUANTITY = 100;

/**
 * An add-on as a partner sends it. `id` = update that add-on in place (it
 * keeps its sales); no `id` = a new one; a live add-on left out is removed.
 * `tierIndexes` picks the tiers it is offered with by their position in the
 * listing's tier list as saved in the same request (tier ids change on every
 * draft save); null or empty = every tier.
 */
export const addOnInputSchema = z.object({
  id: z.string().uuid().optional(),
  name: z.string().trim().min(1).max(120),
  description: z
    .string()
    .trim()
    .max(500)
    .nullable()
    .optional()
    .transform((v) => (v ? v : null)),
  pricePaise: z.number().int().min(0),
  stock: z.number().int().min(0).nullable().optional().transform((v) => v ?? null),
  maxPerOrder: z
    .number()
    .int()
    .min(1)
    .max(MAX_ADD_ON_QUANTITY)
    .nullable()
    .optional()
    .transform((v) => v ?? null),
  tierIndexes: z.array(z.number().int().min(0)).max(50).nullable().optional().transform((v) => (v && v.length > 0 ? [...new Set(v)] : null)),
});
export type AddOnInput = z.infer<typeof addOnInputSchema>;

export const addOnsField = z.array(addOnInputSchema).max(MAX_ADD_ONS);

/** What a buyer sends: the add-ons wanted and how many of each. */
export const addOnLinesSchema = z
  .array(
    z
      .object({
        addOnId: z.string().uuid(),
        quantity: z.number().int().min(1).max(MAX_ADD_ON_QUANTITY),
      })
      .strict(),
  )
  .max(MAX_ADD_ONS);
export type AddOnLine = z.infer<typeof addOnLinesSchema>[number];

/** One line of a purchase, resolved against the add-on it names. */
export interface ResolvedAddOnLine {
  addOnId: string;
  name: string;
  quantity: number;
  /** Null = unlimited. */
  stock: number | null;
  /** Sold so far (bookings not cancelled). */
  sold: number;
  maxPerOrder: number | null;
  /** The tiers it is offered with; null = every tier. */
  tierIds: string[] | null;
}

export interface AddOnProblem {
  status: 400 | 409;
  code: 'bad_request' | 'add_on_not_offered' | 'add_on_max_per_order' | 'add_on_sold_out';
  message: string;
  details?: Record<string, unknown>;
}

/**
 * Why these add-ons can't be bought with these tiers, or null when they can:
 * each add-on once, offered with at least one tier in the cart, within its
 * per-purchase cap and its stock.
 */
export function addOnProblem(lines: readonly ResolvedAddOnLine[], cartTierIds: readonly string[]): AddOnProblem | null {
  const ids = lines.map((l) => l.addOnId);
  if (new Set(ids).size !== ids.length) {
    return { status: 400, code: 'bad_request', message: 'Each add-on can appear once in a purchase' };
  }
  const cart = new Set(cartTierIds);
  for (const l of lines) {
    if (l.tierIds && !l.tierIds.some((id) => cart.has(id))) {
      return {
        status: 409,
        code: 'add_on_not_offered',
        message: `${l.name} isn't offered with the tickets you picked`,
        details: { addOnId: l.addOnId },
      };
    }
    if (l.maxPerOrder != null && l.quantity > l.maxPerOrder) {
      return {
        status: 409,
        code: 'add_on_max_per_order',
        message: `${l.name} is limited to ${l.maxPerOrder} per purchase`,
        details: { addOnId: l.addOnId, maxPerOrder: l.maxPerOrder },
      };
    }
  }
  for (const l of lines) {
    if (l.stock == null) continue;
    const left = Math.max(0, l.stock - l.sold);
    if (l.quantity > left) {
      return {
        status: 409,
        code: 'add_on_sold_out',
        message: left === 0 ? `${l.name} is sold out` : `Only ${left} left of ${l.name}`,
        details: { addOnId: l.addOnId, remaining: left },
      };
    }
  }
  return null;
}
