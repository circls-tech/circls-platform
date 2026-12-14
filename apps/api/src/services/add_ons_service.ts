/**
 * Add-ons on an event or a membership (db/schema/add_ons.ts): reading them
 * with what is left, writing a listing's set, and claiming them in a
 * purchase. The rules of what may be bought together are in lib/add_ons.ts.
 *
 * Writes keep ids (an add-on sent with its id is updated in place), so stock
 * keeps counting what was sold before an edit. Callers decide when a
 * listing's add-ons may change: with its tiers (a draft or rejected event, a
 * membership that isn't live) or through an approved change request.
 */
import { and, eq, inArray, isNull, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { addOns, bookingAddOns, type AddOn } from '../db/schema/add_ons.js';
import { bookings } from '../db/schema/bookings.js';
import { addOnProblem, type AddOnInput, type AddOnLine } from '../lib/add_ons.js';
import { BadRequest, Conflict } from '../lib/errors.js';

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
type Database = typeof db | Tx;

/** Whose add-ons: one event's or one membership's. */
export type AddOnOwner = { eventId: string } | { membershipId: string };

function ownerCond(owner: AddOnOwner) {
  return 'eventId' in owner ? eq(addOns.eventId, owner.eventId) : eq(addOns.membershipId, owner.membershipId);
}

export interface AddOnWithRemaining extends AddOn {
  sold: number;
  /** stock - sold, or null when unlimited. */
  remaining: number | null;
}

/** Live add-ons in display order. */
export async function listAddOns(database: Database, owner: AddOnOwner): Promise<AddOn[]> {
  return database
    .select()
    .from(addOns)
    .where(and(ownerCond(owner), isNull(addOns.deletedAt)))
    .orderBy(addOns.sortOrder, addOns.createdAt);
}

/** Sold counts per add-on (bookings not cancelled). */
export async function soldByAddOn(database: Database, ids: string[]): Promise<Map<string, number>> {
  if (ids.length === 0) return new Map();
  const rows = await database
    .select({
      addOnId: bookingAddOns.addOnId,
      sold: sql<number>`coalesce(sum(${bookingAddOns.quantity}), 0)::int`,
    })
    .from(bookingAddOns)
    .innerJoin(bookings, eq(bookings.id, bookingAddOns.bookingId))
    .where(and(inArray(bookingAddOns.addOnId, ids), sql`${bookings.status} <> 'cancelled'`))
    .groupBy(bookingAddOns.addOnId);
  return new Map(rows.map((r) => [r.addOnId, Number(r.sold)]));
}

export async function listAddOnsWithRemaining(database: Database, owner: AddOnOwner): Promise<AddOnWithRemaining[]> {
  const rows = await listAddOns(database, owner);
  const sold = await soldByAddOn(database, rows.map((a) => a.id));
  return rows.map((a) => {
    const s = sold.get(a.id) ?? 0;
    return { ...a, sold: s, remaining: a.stock == null ? null : Math.max(0, a.stock - s) };
  });
}

/**
 * Write a listing's add-ons: those sent with an id are updated in place
 * (stock never below what was sold), those without one are added, and live
 * ones left out are removed — soft-deleted, so purchases that hold them keep
 * their name. `tierIdsInOrder` is the listing's tiers as just saved, in
 * display order: what each add-on's `tierIndexes` point into.
 */
export async function writeAddOns(
  tx: Tx,
  owner: AddOnOwner,
  tenantId: string,
  inputs: readonly AddOnInput[],
  tierIdsInOrder: readonly string[],
): Promise<void> {
  const live = await listAddOns(tx, owner);
  const liveById = new Map(live.map((a) => [a.id, a]));
  const sold = await soldByAddOn(tx, live.map((a) => a.id));
  const kept = new Set<string>();

  for (const [i, a] of inputs.entries()) {
    const tierIds =
      a.tierIndexes == null
        ? null
        : a.tierIndexes.map((idx) => {
            const id = tierIdsInOrder[idx];
            if (!id) {
              throw new BadRequest(`${a.name} is offered with a ticket tier that doesn't exist`, 'add_on_tier_unknown', {
                tierIndex: idx,
              });
            }
            return id;
          });
    const values = {
      name: a.name,
      description: a.description,
      pricePaise: a.pricePaise,
      stock: a.stock,
      maxPerOrder: a.maxPerOrder,
      tierIds,
      sortOrder: i,
    };
    if (a.id) {
      if (!liveById.has(a.id)) throw new BadRequest('Unknown add-on for this listing', 'bad_request', { addOnId: a.id });
      const s = sold.get(a.id) ?? 0;
      if (a.stock != null && a.stock < s) {
        throw new Conflict(`${a.name}: stock can't go below the ${s} already sold`, 'add_on_stock_below_sold', {
          addOnId: a.id,
          sold: s,
        });
      }
      kept.add(a.id);
      await tx.update(addOns).set(values).where(eq(addOns.id, a.id));
    } else {
      await tx.insert(addOns).values({
        tenantId,
        ...('eventId' in owner ? { eventId: owner.eventId } : { membershipId: owner.membershipId }),
        ...values,
      });
    }
  }
  for (const a of live) {
    if (!kept.has(a.id)) await tx.update(addOns).set({ deletedAt: sql`now()` }).where(eq(addOns.id, a.id));
  }
}

/**
 * Drop removed tiers from add-ons' tier lists, after a listing's tiers were
 * replaced without its add-ons being re-sent. An add-on whose every tier is
 * gone becomes offered with every tier rather than with none.
 */
export async function pruneAddOnTiers(tx: Tx, owner: AddOnOwner, tierIds: readonly string[]): Promise<void> {
  const live = new Set(tierIds);
  for (const a of await listAddOns(tx, owner)) {
    if (!a.tierIds) continue;
    const next = a.tierIds.filter((id) => live.has(id));
    if (next.length !== a.tierIds.length) {
      await tx.update(addOns).set({ tierIds: next.length > 0 ? next : null }).where(eq(addOns.id, a.id));
    }
  }
}

export interface ClaimedAddOn {
  addOnId: string;
  name: string;
  quantity: number;
  unitPricePaise: number;
}

/**
 * Price and check the add-ons of a purchase: they belong to this listing,
 * are offered with a tier in the cart, and fit their caps and stock. With
 * `lock` (inside the purchase's transaction) the add-on rows are locked so
 * two buyers can't both take the last one. Returns their part of the base.
 */
export async function claimAddOns(
  database: Database,
  owner: AddOnOwner,
  lines: readonly AddOnLine[],
  cartTierIds: readonly (string | null)[],
  opts: { lock: boolean },
): Promise<{ basePaise: number; lines: ClaimedAddOn[] }> {
  if (lines.length === 0) return { basePaise: 0, lines: [] };
  const query = database
    .select()
    .from(addOns)
    .where(and(ownerCond(owner), isNull(addOns.deletedAt), inArray(addOns.id, lines.map((l) => l.addOnId))));
  const rows = opts.lock ? await query.for('update') : await query;
  const byId = new Map(rows.map((a) => [a.id, a]));
  for (const l of lines) {
    if (!byId.has(l.addOnId)) throw new BadRequest('Unknown add-on for this listing', 'bad_request', { addOnId: l.addOnId });
  }
  const sold = await soldByAddOn(database, rows.map((a) => a.id));
  const problem = addOnProblem(
    lines.map((l) => {
      const a = byId.get(l.addOnId)!;
      return {
        addOnId: a.id,
        name: a.name,
        quantity: l.quantity,
        stock: a.stock,
        sold: sold.get(a.id) ?? 0,
        maxPerOrder: a.maxPerOrder,
        tierIds: a.tierIds && a.tierIds.length > 0 ? a.tierIds : null,
      };
    }),
    cartTierIds.filter((id): id is string => id != null),
  );
  if (problem) {
    throw problem.status === 400
      ? new BadRequest(problem.message, problem.code, problem.details)
      : new Conflict(problem.message, problem.code, problem.details);
  }
  const claimed = lines.map((l) => {
    const a = byId.get(l.addOnId)!;
    return { addOnId: a.id, name: a.name, quantity: l.quantity, unitPricePaise: a.pricePaise };
  });
  return { basePaise: claimed.reduce((n, l) => n + l.unitPricePaise * l.quantity, 0), lines: claimed };
}

/** Record what a booking bought. */
export async function insertBookingAddOns(tx: Tx, bookingId: string, lines: readonly ClaimedAddOn[]): Promise<void> {
  if (lines.length === 0) return;
  await tx.insert(bookingAddOns).values(
    lines.map((l) => ({ bookingId, addOnId: l.addOnId, quantity: l.quantity, unitPricePaise: l.unitPricePaise })),
  );
}

export interface BookedAddOn {
  addOnId: string;
  name: string;
  quantity: number;
  unitPricePaise: number;
}

/** What each of these bookings bought, by booking id, in the add-ons' order. */
export async function addOnsForBookings(
  database: Database,
  bookingIds: readonly string[],
): Promise<Map<string, BookedAddOn[]>> {
  const out = new Map<string, BookedAddOn[]>();
  if (bookingIds.length === 0) return out;
  const rows = await database
    .select({
      bookingId: bookingAddOns.bookingId,
      addOnId: addOns.id,
      name: addOns.name,
      quantity: bookingAddOns.quantity,
      unitPricePaise: bookingAddOns.unitPricePaise,
    })
    .from(bookingAddOns)
    .innerJoin(addOns, eq(addOns.id, bookingAddOns.addOnId))
    .where(inArray(bookingAddOns.bookingId, [...bookingIds]))
    .orderBy(addOns.sortOrder, addOns.name);
  for (const r of rows) {
    const list = out.get(r.bookingId) ?? [];
    list.push({ addOnId: r.addOnId, name: r.name, quantity: r.quantity, unitPricePaise: Number(r.unitPricePaise) });
    out.set(r.bookingId, list);
  }
  return out;
}

/** "2 × Shoe rental, 1 × Racquet" — a booking's add-ons in a line. */
export function addOnsSummary(list: readonly { name: string; quantity: number }[]): string {
  return list.map((a) => `${a.quantity} × ${a.name}`).join(', ');
}
