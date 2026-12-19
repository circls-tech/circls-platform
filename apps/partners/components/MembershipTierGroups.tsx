'use client';

import { useState } from 'react';
import { Button, Input } from '@/lib/ui';
import type { Membership, MembershipTier, MembershipTierGroup } from '@/lib/api/types';
import { useRegroupMembership } from '@/lib/api/memberships';
import { placeTier, placeTierInGroup, stepTier, tierSections } from '@/lib/tier_order';
import { DRAG_ROW, ReorderControls, SectionHeading, useDragOrder } from './ReorderControls';
import {
  MAX_TIER_GROUPS,
  emptyTierGroup,
  moveItem,
  resolveTierGroups,
  tierGroupDraftsFrom,
  type TierGroupDraft,
} from '@/lib/tier_groups';

/**
 * Tier groups: the partner names a few groups ("Day Passes", "Punch Passes")
 * and puts each tier in one, so customers choose from a tab per group instead
 * of one long list. Groups are presentation only, which is why a live plan
 * can be regrouped (see {@link RegroupPanel}) while its prices stay locked.
 */

const LABEL = 'text-[11px] font-medium uppercase tracking-wide text-[#475569]';

/**
 * The words a group editor uses. A membership groups its tiers ("Tier
 * groups"); an event's groups are its sub-events. Same fields, same rules.
 */
export interface GroupCopy {
  title: string;
  hint: string;
  nameLabel: string;
  namePlaceholder: string;
  taglinePlaceholder: string;
  add: string;
  /** Label of the per-tier picker. */
  select: string;
  /** The picker's "none" option. */
  none: string;
  /** One group, many groups: "group" / "sub-event". */
  noun: string;
  /** Heading over tiers in no group, and what becomes of them. */
  loose: string;
  looseNote: string;
  /** Beside a group with no tiers in it. */
  noTiers: string;
  empty: string;
  startLabel: string;
  editLabel: string;
  saveLabel: string;
}

export const MEMBERSHIP_GROUP_COPY: GroupCopy = {
  title: 'Tier groups',
  hint: 'Optional. With many tiers, group them (e.g. Day passes, Punch passes, Memberships) and customers pick from a tab per group.',
  nameLabel: 'Group name',
  namePlaceholder: 'e.g. Punch passes',
  taglinePlaceholder: 'e.g. For occasional climbers who want flexibility.',
  add: '+ Add group',
  select: 'Group',
  none: 'No group',
  noun: 'group',
  loose: 'Not in a group',
  looseNote: 'Customers see these last, under “More options”.',
  noTiers: 'No tiers yet, so customers don’t see it.',
  empty: 'No groups yet: customers see every tier in one list.',
  startLabel: 'Group tiers',
  editLabel: 'Edit groups',
  saveLabel: 'Save groups',
};

export const EVENT_GROUP_COPY: GroupCopy = {
  title: 'Sub-events',
  hint: 'Optional. Split one event into sub-events (e.g. Singles, Doubles, Kids’ clinic), each with its own tiers and prices. Customers pick a sub-event from a tab, then its tickets.',
  nameLabel: 'Sub-event name',
  namePlaceholder: 'e.g. Doubles',
  taglinePlaceholder: 'e.g. Pairs of any level, 2pm on court 3.',
  add: '+ Add sub-event',
  select: 'Sub-event',
  none: 'None (main event)',
  noun: 'sub-event',
  loose: 'Not in a sub-event',
  looseNote: 'Customers see these last, under “More options”.',
  noTiers: 'No tiers yet, so customers don’t see it.',
  empty: 'No sub-events: customers see every tier in one list.',
  startLabel: 'Reorder tiers or add sub-events',
  editLabel: 'Reorder or edit',
  saveLabel: 'Save changes',
};
const SELECT =
  'w-full rounded-[var(--radius)] border border-[#e5e7eb] bg-white px-3 py-1.5 text-sm text-[#0f172a] hover:border-slate-300';

/** Name, tagline and order of each group. */
export function TierGroupsFields({
  value,
  onChange,
  disabled,
  copy = MEMBERSHIP_GROUP_COPY,
}: {
  value: TierGroupDraft[];
  /** `removed` is the local id of a group just removed, so the caller can
   *  ungroup its tiers in the same update. */
  onChange: (next: TierGroupDraft[], removed?: string) => void;
  disabled?: boolean;
  copy?: GroupCopy;
}) {
  function update(i: number, patch: Partial<TierGroupDraft>) {
    onChange(value.map((g, j) => (j === i ? { ...g, ...patch } : g)));
  }
  const drag = useDragOrder((dragged, target, after) => {
    const from = value.findIndex((g) => g.localId === dragged);
    const beside = value.findIndex((g) => g.localId === target);
    if (from < 0 || beside < 0) return;
    // Counted with the dragged one already lifted out.
    onChange(moveItem(value, from, beside - (from < beside ? 1 : 0) + (after ? 1 : 0)));
  });
  return (
    <div className="flex flex-col gap-2" {...drag.list}>
      <div className="flex flex-col gap-0.5">
        <label className={LABEL}>{copy.title}</label>
        <p className="text-xs text-[#94a3b8]">{copy.hint}</p>
      </div>
      {value.map((g, i) => (
        <div
          key={g.localId}
          {...DRAG_ROW}
          {...(disabled ? {} : drag.target(g.localId))}
          className={`grid grid-cols-1 gap-2 rounded-[var(--radius)] border border-[#e5e7eb] bg-slate-50 p-2.5 sm:grid-cols-12 ${drag.line(g.localId)}`}
        >
          <div className="sm:col-span-4">
            <Input
              label={copy.nameLabel}
              placeholder={copy.namePlaceholder}
              value={g.name}
              maxLength={40}
              disabled={disabled}
              onChange={(e) => update(i, { name: e.target.value })}
            />
          </div>
          <div className="sm:col-span-4">
            <Input
              label="Who it's for"
              placeholder={copy.taglinePlaceholder}
              value={g.tagline}
              maxLength={140}
              disabled={disabled}
              onChange={(e) => update(i, { tagline: e.target.value })}
            />
          </div>
          {!disabled && (
            <div className="flex items-end gap-1 sm:col-span-4 sm:justify-end">
              <ReorderControls
                label={g.name || copy.noun}
                grip={drag.grip(g.localId)}
                onUp={i === 0 ? undefined : () => onChange(moveItem(value, i, i - 1))}
                onDown={i === value.length - 1 ? undefined : () => onChange(moveItem(value, i, i + 1))}
              />
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="text-red-600 hover:bg-red-50"
                onClick={() => onChange(value.filter((_, j) => j !== i), g.localId)}
              >
                Remove
              </Button>
            </div>
          )}
        </div>
      ))}
      {!disabled && value.length < MAX_TIER_GROUPS && (
        <Button type="button" variant="secondary" size="sm" className="self-start" onClick={() => onChange([...value, emptyTierGroup()])}>
          {copy.add}
        </Button>
      )}
    </div>
  );
}

/** Which group a tier is in. Hidden until the plan has a named group. */
export function TierGroupSelect({
  groups,
  value,
  onChange,
  disabled,
  copy = MEMBERSHIP_GROUP_COPY,
}: {
  groups: readonly TierGroupDraft[];
  value: string | null;
  onChange: (localId: string | null) => void;
  disabled?: boolean;
  copy?: GroupCopy;
}) {
  const named = groups.filter((g) => g.name.trim());
  if (named.length === 0) return null;
  return (
    <div className="flex flex-col gap-1">
      <label className={LABEL}>{copy.select}</label>
      <select className={SELECT} value={value ?? ''} disabled={disabled} onChange={(e) => onChange(e.target.value || null)}>
        <option value="">{copy.none}</option>
        {named.map((g) => (
          <option key={g.localId} value={g.localId}>
            {g.name.trim()}
          </option>
        ))}
      </select>
    </div>
  );
}

/** Drop-target id of a section's heading: this, then the group's local id ('' for loose tiers). */
export const SECTION = 'section:';

interface RegroupRow {
  id: string;
  name: string;
  groupLocalId: string | null;
}

/**
 * Regroup a listing's tiers, live or not: rename, reorder or add groups, move
 * a tier between groups, and change the tiers' order. Prices, durations and
 * times stay in the listing's own editor. A membership uses
 * {@link RegroupPanel}; an event passes its own save and copy.
 */
export function TierRegroupPanel<T extends { id: string; name: string; groupKey: string | null }>({
  savedGroups,
  tiers,
  describeTier,
  onSave,
  saving,
  copy,
}: {
  savedGroups: readonly MembershipTierGroup[];
  tiers: readonly T[];
  describeTier: (t: T) => string;
  onSave: (input: { tierGroups: MembershipTierGroup[]; tiers: { id: string; groupKey: string | null }[] }) => Promise<unknown>;
  saving: boolean;
  copy: GroupCopy;
}) {
  const [editing, setEditing] = useState(false);
  const [groups, setGroups] = useState<TierGroupDraft[]>([]);
  const [rows, setRows] = useState<RegroupRow[]>([]);
  const [err, setErr] = useState<string | null>(null);
  const drag = useDragOrder((dragged, target, after) =>
    setRows((rs) => {
      const from = rs.findIndex((r) => r.id === dragged);
      if (from < 0) return rs;
      if (target.startsWith(SECTION)) return placeTierInGroup(groups, rs, from, target.slice(SECTION.length) || null);
      const beside = rs.findIndex((r) => r.id === target);
      return beside < 0 ? rs : placeTier(groups, rs, from, beside, after);
    }),
  );

  function start() {
    setGroups(tierGroupDraftsFrom(savedGroups));
    setRows(tiers.map((t) => ({ id: t.id, name: t.name, groupLocalId: t.groupKey })));
    setErr(null);
    setEditing(true);
  }

  async function save() {
    setErr(null);
    const { groups: tierGroups, keyOf } = resolveTierGroups(groups);
    try {
      await onSave({ tierGroups, tiers: rows.map((r) => ({ id: r.id, groupKey: keyOf(r.groupLocalId) })) });
      setEditing(false);
    } catch (e) {
      setErr((e as Error).message);
    }
  }

  if (!editing) {
    return (
      <div className="flex flex-wrap items-center gap-3">
        <p className="text-sm text-slate-500">
          {savedGroups.length > 0
            ? `${savedGroups.length} ${copy.noun}${savedGroups.length === 1 ? '' : 's'}: ${savedGroups.map((g) => g.name).join(', ')}.`
            : copy.empty}
        </p>
        <Button type="button" variant="secondary" size="sm" disabled={tiers.length === 0} onClick={start}>
          {savedGroups.length > 0 ? copy.editLabel : copy.startLabel}
        </Button>
      </div>
    );
  }

  const tiersById = new Map(tiers.map((t) => [t.id, t]));
  const sections = tierSections(groups, rows);
  return (
    <div className="flex max-w-2xl flex-col gap-3">
      <TierGroupsFields
        value={groups}
        copy={copy}
        onChange={(next, removed) => {
          setGroups(next);
          if (removed) setRows((rs) => rs.map((r) => (r.groupLocalId === removed ? { ...r, groupLocalId: null } : r)));
        }}
      />
      <div className="flex flex-col gap-1.5" {...drag.list}>
        <label className={LABEL}>Tiers, in the order customers see them</label>
        {sections.flatMap(({ group, rows: inGroup }) => [
          ...(sections.length > 1 || group
            ? [
                <SectionHeading
                  key={SECTION + (group?.localId ?? '')}
                  id={SECTION + (group?.localId ?? '')}
                  name={group ? group.name.trim() : copy.loose}
                  note={!group ? copy.looseNote : inGroup.length === 0 ? copy.noTiers : undefined}
                  drag={drag}
                />,
              ]
            : []),
          ...inGroup.map(({ tier: r, index: i }, at) => (
            <div
              key={r.id}
              {...DRAG_ROW}
              {...drag.target(r.id)}
              className={`grid grid-cols-1 items-end gap-2 rounded-[var(--radius)] border border-[#e5e7eb] bg-white p-2.5 sm:grid-cols-12 ${drag.line(r.id)}`}
            >
              <div className="sm:col-span-5">
                <p className="text-sm font-medium text-slate-700">{r.name}</p>
                <p className="text-xs text-slate-500">{describeTier(tiersById.get(r.id)!)}</p>
              </div>
              <div className="sm:col-span-4">
                <TierGroupSelect
                  groups={groups}
                  copy={copy}
                  value={r.groupLocalId}
                  onChange={(localId) => setRows((rs) => rs.map((x, j) => (j === i ? { ...x, groupLocalId: localId } : x)))}
                />
              </div>
              <div className="flex sm:col-span-3 sm:justify-end">
                <ReorderControls
                  label={r.name}
                  grip={drag.grip(r.id)}
                  onUp={at === 0 ? undefined : () => setRows((rs) => stepTier(groups, rs, i, -1))}
                  onDown={at === inGroup.length - 1 ? undefined : () => setRows((rs) => stepTier(groups, rs, i, 1))}
                />
              </div>
            </div>
          )),
        ])}
      </div>
      {err && <p className="text-sm text-red-600">{err}</p>}
      <div className="flex justify-end gap-2">
        <Button type="button" variant="secondary" size="sm" onClick={() => setEditing(false)}>
          Cancel
        </Button>
        <Button type="button" size="sm" loading={saving} onClick={() => void save()}>
          {copy.saveLabel}
        </Button>
      </div>
    </div>
  );
}

/** Regroup a membership plan's tiers (see {@link TierRegroupPanel}). */
export function RegroupPanel({
  tenantId,
  membership,
  describeTier,
}: {
  tenantId: string;
  membership: Membership;
  describeTier: (t: MembershipTier) => string;
}) {
  const regroup = useRegroupMembership(tenantId);
  return (
    <TierRegroupPanel
      // Absent from an API that predates tier groups.
      savedGroups={membership.tierGroups ?? []}
      tiers={membership.tiers}
      describeTier={describeTier}
      onSave={(input) => regroup.mutateAsync({ id: membership.id, ...input })}
      saving={regroup.isPending}
      copy={MEMBERSHIP_GROUP_COPY}
    />
  );
}
