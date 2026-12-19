import { describe, expect, it } from 'vitest';
import { nearestDrop, placeTier, placeTierInGroup, stepTier, tierSections } from './tier_order';
import type { TierGroupDraft } from './tier_groups';

const group = (id: string, name = id): TierGroupDraft => ({ localId: id, key: id, name, tagline: '' });
const tier = (name: string, groupLocalId: string | null = null) => ({ name, groupLocalId });
const names = (tiers: { name: string }[]) => tiers.map((t) => t.name);

const GROUPS = [group('singles'), group('doubles'), group('kids')];
/** In the form's own order, which mixes the sub-events up. */
const TIERS = [
  tier('D-adult', 'doubles'),
  tier('Spectator'),
  tier('S-adult', 'singles'),
  tier('D-student', 'doubles'),
  tier('S-student', 'singles'),
];

describe('tierSections', () => {
  it('lists tiers as customers see them: by sub-event, loose ones last', () => {
    expect(tierSections(GROUPS, TIERS).map((s) => [s.group?.localId ?? null, s.rows.map((r) => r.tier.name)])).toEqual([
      ['singles', ['S-adult', 'S-student']],
      ['doubles', ['D-adult', 'D-student']],
      ['kids', []],
      [null, ['Spectator']],
    ]);
  });

  it('is one plain list without a named sub-event', () => {
    const sections = tierSections([group('x', '  ')], [tier('A', 'x'), tier('B')]);
    expect(sections).toHaveLength(1);
    expect(sections[0]!.group).toBeNull();
    expect(sections[0]!.rows.map((r) => r.index)).toEqual([0, 1]);
  });
});

describe('stepTier', () => {
  it('moves a tier in a plain list, and stops at either end', () => {
    const list = [tier('A'), tier('B'), tier('C')];
    expect(names(stepTier([], list, 2, -1))).toEqual(['A', 'C', 'B']);
    expect(names(stepTier([], list, 0, -1))).toEqual(['A', 'B', 'C']);
    expect(names(stepTier([], list, 2, 1))).toEqual(['A', 'B', 'C']);
  });

  it('trades places only within the tier’s own sub-event', () => {
    const next = stepTier(GROUPS, TIERS, 4, -1);
    expect(names(next)).toEqual(['S-student', 'S-adult', 'D-adult', 'D-student', 'Spectator']);
    expect(next.every((t) => TIERS.some((was) => was.name === t.name && was.groupLocalId === t.groupLocalId))).toBe(true);
  });
});

describe('placeTier', () => {
  it('drops a tier before or after another', () => {
    const list = [tier('A'), tier('B'), tier('C')];
    expect(names(placeTier([], list, 0, 2, true))).toEqual(['B', 'C', 'A']);
    expect(names(placeTier([], list, 2, 0, false))).toEqual(['C', 'A', 'B']);
    expect(names(placeTier([], list, 1, 1, true))).toEqual(['A', 'B', 'C']);
  });

  it('joins the sub-event it is dropped in, or leaves them all', () => {
    const joined = placeTier(GROUPS, TIERS, 1, 2, true);
    expect(names(joined)).toEqual(['S-adult', 'Spectator', 'S-student', 'D-adult', 'D-student']);
    expect(joined[1]!.groupLocalId).toBe('singles');
    const left = placeTier(GROUPS, TIERS, 0, 1, false);
    expect(left.find((t) => t.name === 'D-adult')!.groupLocalId).toBeNull();
  });

  it('never loses or repeats a tier', () => {
    for (let from = 0; from < TIERS.length; from++) {
      for (let to = 0; to < TIERS.length; to++) {
        expect(names(placeTier(GROUPS, TIERS, from, to, true)).sort()).toEqual(names(TIERS).sort());
      }
    }
  });
});

describe('placeTierInGroup', () => {
  it('puts a tier first in a sub-event, an empty one included', () => {
    const next = placeTierInGroup(GROUPS, TIERS, 1, 'kids');
    expect(names(next)).toEqual(['S-adult', 'S-student', 'D-adult', 'D-student', 'Spectator']);
    expect(next.at(-1)!.groupLocalId).toBe('kids');
    expect(names(placeTierInGroup(GROUPS, TIERS, 4, 'doubles')).slice(1, 3)).toEqual(['S-student', 'D-adult']);
  });
});

describe('nearestDrop', () => {
  const rows = [
    { id: 'a', top: 0, bottom: 40 },
    { id: 'b', top: 52, bottom: 92 },
  ];

  it('drops before or after the row under the pointer', () => {
    expect(nearestDrop(rows, 60)).toEqual({ id: 'b', after: false });
    expect(nearestDrop(rows, 85)).toEqual({ id: 'b', after: true });
  });

  it('lands between the rows from anywhere in the gap, and past either end', () => {
    expect(nearestDrop(rows, 43)).toEqual({ id: 'a', after: true });
    expect(nearestDrop(rows, 50)).toEqual({ id: 'b', after: false });
    expect(nearestDrop(rows, -30)).toEqual({ id: 'a', after: false });
    expect(nearestDrop(rows, 400)).toEqual({ id: 'b', after: true });
    expect(nearestDrop([], 10)).toBeNull();
  });
});
