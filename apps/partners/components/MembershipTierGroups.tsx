'use client';

import { useState } from 'react';
import { Button, Input } from '@/lib/ui';
import type { Membership, MembershipTier, MembershipTierGroup } from '@/lib/api/types';
import { useRegroupMembership } from '@/lib/api/memberships';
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
  empty: 'No sub-events: customers see every tier in one list.',
  startLabel: 'Add sub-events',
  editLabel: 'Edit sub-events',
  saveLabel: 'Save sub-events',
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
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-col gap-0.5">
        <label className={LABEL}>{copy.title}</label>
        <p className="text-xs text-[#94a3b8]">{copy.hint}</p>
      </div>
      {value.map((g, i) => (
        <div key={g.localId} className="grid grid-cols-1 gap-2 rounded-[var(--radius)] border border-[#e5e7eb] bg-slate-50 p-2.5 sm:grid-cols-12">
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
          <div className="sm:col-span-5">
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
            <div className="flex items-end gap-1 sm:col-span-3 sm:justify-end">
              <Button type="button" variant="ghost" size="sm" aria-label={`Move ${g.name || copy.noun} up`} disabled={i === 0} onClick={() => onChange(moveItem(value, i, i - 1))}>
                ↑
              </Button>
              <Button type="button" variant="ghost" size="sm" aria-label={`Move ${g.name || copy.noun} down`} disabled={i === value.length - 1} onClick={() => onChange(moveItem(value, i, i + 1))}>
                ↓
              </Button>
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
      <div className="flex flex-col gap-1.5">
        <label className={LABEL}>Tiers, in the order customers see them</label>
        {rows.map((r, i) => (
          <div key={r.id} className="grid grid-cols-1 items-end gap-2 rounded-[var(--radius)] border border-[#e5e7eb] p-2.5 sm:grid-cols-12">
            <div className="sm:col-span-5">
              <p className="text-sm font-medium text-slate-700">{r.name}</p>
              <p className="text-xs text-slate-500">{describeTier(tiersById.get(r.id)!)}</p>
            </div>
            <div className="sm:col-span-5">
              <TierGroupSelect
                groups={groups}
                copy={copy}
                value={r.groupLocalId}
                onChange={(localId) => setRows((rs) => rs.map((x, j) => (j === i ? { ...x, groupLocalId: localId } : x)))}
              />
            </div>
            <div className="flex gap-1 sm:col-span-2 sm:justify-end">
              <Button type="button" variant="ghost" size="sm" aria-label={`Move ${r.name} up`} disabled={i === 0} onClick={() => setRows((rs) => moveItem(rs, i, i - 1))}>
                ↑
              </Button>
              <Button type="button" variant="ghost" size="sm" aria-label={`Move ${r.name} down`} disabled={i === rows.length - 1} onClick={() => setRows((rs) => moveItem(rs, i, i + 1))}>
                ↓
              </Button>
            </div>
          </div>
        ))}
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
