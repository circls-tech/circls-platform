/**
 * The order of a listing's tiers in the portal's forms. Customers see tiers
 * under their sub-event (or tier group), sub-events in the partner's order and
 * tiers outside all of them last, so the forms arrange and move them the same
 * way: a tier trades places with its neighbours in its own sub-event, never
 * with one customers would see on another tab.
 */
import { moveItem, type TierGroupDraft } from './tier_groups';

/** Anything listed under a group: a tier draft, or a live tier's row. */
export interface Groupable {
  groupLocalId?: string | null;
}

export interface TierSection<T> {
  /** Null for tiers in no (named) group. */
  group: TierGroupDraft | null;
  /** The tiers as customers see them, each with its place in the form's list. */
  rows: { tier: T; index: number }[];
}

/**
 * The tiers by group. With no named group it is one plain section; otherwise
 * every named group is there, empty or not, and loose tiers come last.
 */
export function tierSections<T extends Groupable>(
  groups: readonly TierGroupDraft[],
  tiers: readonly T[],
): TierSection<T>[] {
  const named = groups.filter((g) => g.name.trim());
  const known = new Set(named.map((g) => g.localId));
  const rows = tiers.map((tier, index) => ({ tier, index }));
  const loose = rows.filter((r) => !r.tier.groupLocalId || !known.has(r.tier.groupLocalId));
  const sections: TierSection<T>[] = named.map((group) => ({
    group,
    rows: rows.filter((r) => r.tier.groupLocalId === group.localId),
  }));
  if (loose.length > 0 || sections.length === 0) sections.push({ group: null, rows: loose });
  return sections;
}

function flatten<T>(sections: readonly TierSection<T>[]): T[] {
  return sections.flatMap((s) => s.rows.map((r) => r.tier));
}

/** Move the tier at `index` one step up (-1) or down (1) within its group. */
export function stepTier<T extends Groupable>(
  groups: readonly TierGroupDraft[],
  tiers: readonly T[],
  index: number,
  step: -1 | 1,
): T[] {
  return flatten(
    tierSections(groups, tiers).map((s) => {
      const at = s.rows.findIndex((r) => r.index === index);
      return at < 0 ? s : { ...s, rows: moveItem(s.rows, at, at + step) };
    }),
  );
}

/** Put the tier at `index` beside the one at `target`, joining its group. */
export function placeTier<T extends Groupable>(
  groups: readonly TierGroupDraft[],
  tiers: readonly T[],
  index: number,
  target: number,
  after: boolean,
): T[] {
  if (index === target) return [...tiers];
  const moved = tiers[index]!;
  return flatten(
    tierSections(groups, tiers).map((s) => {
      const rows = s.rows.filter((r) => r.index !== index);
      const at = rows.findIndex((r) => r.index === target);
      if (at < 0) return { ...s, rows };
      const tier = { ...moved, groupLocalId: s.group?.localId ?? null };
      rows.splice(after ? at + 1 : at, 0, { tier, index });
      return { ...s, rows };
    }),
  );
}

/** Put the tier at `index` first in a group (null = outside all of them). */
export function placeTierInGroup<T extends Groupable>(
  groups: readonly TierGroupDraft[],
  tiers: readonly T[],
  index: number,
  groupLocalId: string | null,
): T[] {
  const tier = { ...tiers[index]!, groupLocalId };
  return flatten(tierSections(groups, [tier, ...tiers.filter((_, i) => i !== index)]));
}

export interface DropPoint {
  /** The row to drop beside. */
  id: string;
  after: boolean;
}

/** Where a drop at height `y` lands: beside the nearest row, after it when below its middle. */
export function nearestDrop(
  rows: readonly { id: string; top: number; bottom: number }[],
  y: number,
): DropPoint | null {
  let best: DropPoint | null = null;
  let bestGap = Infinity;
  for (const r of rows) {
    const gap = Math.max(r.top - y, y - r.bottom, 0);
    if (gap >= bestGap) continue;
    bestGap = gap;
    best = { id: r.id, after: y > (r.top + r.bottom) / 2 };
  }
  return best;
}
