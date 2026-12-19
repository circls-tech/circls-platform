'use client';

import { useState } from 'react';
import { Button, Input } from '@/lib/ui';
import type { EventTier, QrTicketConfig } from '@/lib/api/types';
import type { TierInput } from '@/lib/api/events';
import { type CurrencyCode, currencySymbol } from '@/lib/currency';
import { isoToTzLocal, localToTzIso } from '@/lib/time';
import { newTierKey, tierKeyOf } from '@/lib/add_ons';
import type { TierGroupDraft } from '@/lib/tier_groups';
import { placeTier, placeTierInGroup, stepTier, tierSections } from '@/lib/tier_order';
import { EVENT_GROUP_COPY, SECTION, TierGroupSelect } from './MembershipTierGroups';
import { DRAG_ROW, ReorderControls, SectionHeading, useDragOrder } from './ReorderControls';
import {
  DEFAULT_QR_CONFIG,
  QrTicketRulesFields,
  TierQrModeControl,
  type TierQrMode,
} from './QrTicketConfigEditor';

/** Form-draft shape: the price input stays a string (major units — rupees or
 *  dollars per the venue currency) and converts to minor units on submit. */
export interface TierDraft {
  /** Live tier id — carried only by change-request drafts seeded from a
   *  published event, so the API can update tiers in place (sold tickets stay
   *  attached). Draft-event editing ignores it (replace-all). */
  id?: string;
  /** Stable while editing, so add-ons can name this tier (lib/add_ons.ts);
   *  absent on a draft autosaved before add-ons. */
  key?: string;
  name: string;
  description?: string;
  priceRupees: string; // form input in major units; converted to minor units on submit
  capacity?: string; // blank = unlimited
  qrMode: TierQrMode;
  /** Custom rules; only sent when qrMode === 'custom'. */
  qrConfig: QrTicketConfig;
  /** The sub-event this tier sits under, by the group draft's local id; null
   *  or absent = none. Absent on a draft autosaved before sub-events. */
  groupLocalId?: string | null;
  /** True when the tier runs at its own time inside the event. */
  ownTime?: boolean;
  /** Its own start and end, as `datetime-local` values on the event's clock. */
  startsLocal?: string;
  endsLocal?: string;
}

export function emptyTier(): TierDraft {
  return {
    key: newTierKey(),
    name: '',
    description: '',
    priceRupees: '0',
    capacity: '',
    qrMode: 'inherit',
    qrConfig: DEFAULT_QR_CONFIG,
  };
}

/** Convert a draft's QR mode + rules to the API's tier `qrTicketConfig` field. */
function tierQrToPayload(t: TierDraft): QrTicketConfig | null {
  if (t.qrMode === 'inherit') return null;
  if (t.qrMode === 'off') return { ...DEFAULT_QR_CONFIG, enabled: false };
  return { ...t.qrConfig, enabled: true };
}

/**
 * How drafts become the API payload: the event's timezone, to read a tier's
 * own times on its clock, and the key each sub-event draft saves under
 * (lib/tier_groups resolveTierGroups). Without `tz` the tiers carry no
 * times; without `keyOf`, no sub-event.
 */
export interface TierPayloadOpts {
  tz?: string;
  keyOf?: (localId: string | null | undefined) => string | null;
}

/** Convert drafts to the API payload shape. */
export function tiersToPayload(tiers: TierDraft[], opts: TierPayloadOpts = {}): TierInput[] {
  return tiers.map((t) => ({
    name: t.name.trim(),
    description: t.description?.trim() ? t.description.trim() : undefined,
    pricePaise: Math.round(parseFloat(t.priceRupees || '0') * 100),
    capacity: t.capacity?.trim() ? parseInt(t.capacity, 10) : null,
    qrTicketConfig: tierQrToPayload(t),
    ...(opts.keyOf ? { groupKey: opts.keyOf(t.groupLocalId) } : {}),
    ...(opts.tz ? tierTimesPayload(t, opts.tz) : {}),
  }));
}

/** A tier's own times as ISO strings on the event's clock, or both null. */
function tierTimesPayload(t: TierDraft, tz: string): Pick<TierInput, 'startsAt' | 'endsAt'> {
  if (!t.ownTime || !t.startsLocal || !t.endsLocal) return { startsAt: null, endsAt: null };
  return { startsAt: localToTzIso(t.startsLocal, tz), endsAt: localToTzIso(t.endsLocal, tz) };
}

/**
 * Why a tier's own times can't be saved, or null: both are needed, start
 * first. Whether they fit inside the event is the API's to say, with the
 * event's final dates in hand.
 */
export function tierTimesError(tiers: TierDraft[]): string | null {
  for (const t of tiers) {
    if (!t.ownTime) continue;
    const label = t.name.trim() || 'A ticket tier';
    if (!t.startsLocal || !t.endsLocal) return `${label}: set both a start and an end time, or untick "Runs at its own time".`;
    if (t.startsLocal >= t.endsLocal) return `${label}: the start time must be before the end time.`;
  }
  return null;
}

/** Like {@link tiersToPayload} but keeps live-tier ids — the change-request
 *  payload shape, where an id means "update that tier in place". */
export function tiersToChangeRequestPayload(
  tiers: TierDraft[],
  opts: TierPayloadOpts = {},
): (TierInput & { id?: string })[] {
  return tiers.map((t) => ({
    ...(t.id ? { id: t.id } : {}),
    ...tiersToPayload([t], opts)[0]!,
  }));
}

/** Hydrate a draft from an event's tier (as returned by GET event); `tz`
 *  shows its own times on the event's clock. */
export function tierDraftFromApi(
  t: Pick<EventTier, 'name' | 'description' | 'pricePaise' | 'capacity' | 'qrTicketConfig'> &
    Partial<Pick<EventTier, 'groupKey' | 'startsAt' | 'endsAt'>> & {
      id?: string;
    },
  tz?: string,
): TierDraft {
  const timed = Boolean(t.startsAt && t.endsAt && tz);
  return {
    ...(t.id ? { id: t.id } : {}),
    // A saved tier's key is its id, which is what its add-ons point at.
    key: t.id ?? newTierKey(),
    name: t.name,
    description: t.description ?? '',
    priceRupees: String(t.pricePaise / 100),
    capacity: t.capacity == null ? '' : String(t.capacity),
    qrMode: t.qrTicketConfig == null ? 'inherit' : t.qrTicketConfig.enabled ? 'custom' : 'off',
    qrConfig: t.qrTicketConfig?.enabled ? t.qrTicketConfig : DEFAULT_QR_CONFIG,
    // A saved sub-event's local id is its key (tierGroupDraftsFrom).
    groupLocalId: t.groupKey ?? null,
    ownTime: timed,
    startsLocal: timed ? isoToTzLocal(t.startsAt!, tz!) : '',
    endsLocal: timed ? isoToTzLocal(t.endsAt!, tz!) : '',
  };
}

export function TiersEditor({
  value,
  onChange,
  currency,
  disabled,
  groups,
  tz,
  timesHint,
  fixedOrder = false,
}: {
  value: TierDraft[];
  onChange: (next: TierDraft[]) => void;
  currency: CurrencyCode;
  disabled?: boolean;
  /** The event's sub-events; each tier picks one when there are any. */
  groups?: readonly TierGroupDraft[];
  /** The event's timezone. Given = each tier may run at its own time. */
  tz?: string;
  /** A line under the time inputs (a recurring event's base tiers say their
   *  times are set against the first date). */
  timesHint?: string;
  /** Leaves the order alone: a change request can't set it, so offering to
   *  would lose the partner's work. */
  fixedOrder?: boolean;
}) {
  function update(i: number, patch: Partial<TierDraft>) {
    onChange(value.map((t, j) => (j === i ? { ...t, ...patch } : t)));
  }

  const subEvents = groups ?? [];
  const sections = tierSections(subEvents, value);
  const movable = !disabled && !fixedOrder && value.length > 1;
  // A tier's full box is most of a screen tall, so dragging one past another
  // happens with each shrunk to a line.
  const [reordering, setReordering] = useState(false);
  const compact = movable && reordering;
  // An old autosaved tier is known to its add-ons by its position, so it
  // takes that as its key before anything moves.
  const keyed = () => value.map((t, i) => ({ ...t, key: tierKeyOf(t, i) }));
  const drag = useDragOrder((dragged, target, after) => {
    const tiers = keyed();
    const at = (key: string) => tiers.findIndex((t) => t.key === key);
    const from = at(dragged);
    if (from < 0) return;
    if (target.startsWith(SECTION)) {
      onChange(placeTierInGroup(subEvents, tiers, from, target.slice(SECTION.length) || null));
    } else if (at(target) >= 0) {
      onChange(placeTier(subEvents, tiers, from, at(target), after));
    }
  });

  return (
    <div className="flex flex-col gap-3" {...drag.list}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-col gap-0.5">
          <label className="text-[11px] font-medium uppercase tracking-wide text-[#475569]">
            Ticket tiers
          </label>
          {movable && (
            <p className="text-xs text-[#94a3b8]">
              {compact
                ? `Drag a tier by its handle, or use the arrows.${
                    sections.length > 1 ? ' Drop it under another sub-event to move it there.' : ''
                  }`
                : 'Customers see them in this order.'}
            </p>
          )}
        </div>
        {movable && (
          <Button type="button" variant="secondary" size="sm" onClick={() => setReordering((v) => !v)}>
            {compact ? 'Done' : 'Reorder tiers'}
          </Button>
        )}
      </div>
      {sections.flatMap(({ group, rows }) => [
        ...(sections.length > 1 || group
          ? [
              <SectionHeading
                key={SECTION + (group?.localId ?? '')}
                id={SECTION + (group?.localId ?? '')}
                name={group ? group.name.trim() : EVENT_GROUP_COPY.loose}
                note={
                  !group ? EVENT_GROUP_COPY.looseNote : rows.length === 0 ? EVENT_GROUP_COPY.noTiers : undefined
                }
                drag={compact ? drag : undefined}
              />,
            ]
          : []),
        ...rows.map(({ tier: t, index: i }, at) => {
          const controls = movable && (
            <ReorderControls
              label={t.name.trim() || 'this tier'}
              {...(compact ? { grip: drag.grip(tierKeyOf(t, i)) } : {})}
              onUp={at === 0 ? undefined : () => onChange(stepTier(subEvents, keyed(), i, -1))}
              onDown={at === rows.length - 1 ? undefined : () => onChange(stepTier(subEvents, keyed(), i, 1))}
            />
          );
          return compact ? (
            <div
              key={tierKeyOf(t, i)}
              {...DRAG_ROW}
              {...drag.target(tierKeyOf(t, i))}
              className={`flex items-center justify-between gap-3 rounded-[var(--radius)] border border-[#e5e7eb] bg-white px-3 py-2 ${drag.line(tierKeyOf(t, i))}`}
            >
              <span className="min-w-0 truncate text-sm font-medium text-slate-700">
                {t.name.trim() || 'Unnamed tier'}
                <span className="font-normal text-slate-500">
                  {' · '}
                  {parseFloat(t.priceRupees || '0') > 0
                    ? `${currencySymbol(currency)}${t.priceRupees}`
                    : 'Free'}
                </span>
              </span>
              {controls}
            </div>
          ) : (
        <div
          key={tierKeyOf(t, i)}
          className="grid grid-cols-1 gap-3 rounded-[var(--radius)] border border-[#e5e7eb] bg-slate-50 p-3 sm:grid-cols-12"
        >
          <div className="sm:col-span-5">
            <Input
              label="Tier name"
              placeholder="e.g. VIP"
              value={t.name}
              disabled={disabled}
              onChange={(e) => update(i, { name: e.target.value })}
            />
          </div>
          <div className="sm:col-span-3">
            <Input
              label={`Price (${currencySymbol(currency)})`}
              type="number"
              min={0}
              step="0.01"
              inputMode="decimal"
              value={t.priceRupees}
              disabled={disabled}
              onChange={(e) => update(i, { priceRupees: e.target.value })}
            />
          </div>
          <div className="sm:col-span-4">
            <Input
              label="Capacity"
              type="number"
              min={1}
              inputMode="numeric"
              placeholder="Blank = unlimited"
              value={t.capacity ?? ''}
              disabled={disabled}
              onChange={(e) => update(i, { capacity: e.target.value })}
            />
          </div>
          <div className="sm:col-span-12">
            <Input
              label="Description"
              placeholder="Optional"
              value={t.description ?? ''}
              disabled={disabled}
              onChange={(e) => update(i, { description: e.target.value })}
            />
          </div>
          {groups && groups.some((g) => g.name.trim()) && (
            <div className="sm:col-span-6">
              <TierGroupSelect
                groups={groups}
                copy={EVENT_GROUP_COPY}
                value={t.groupLocalId ?? null}
                disabled={disabled}
                onChange={(localId) => update(i, { groupLocalId: localId })}
              />
            </div>
          )}
          {tz && (
            <div className="flex flex-col gap-2 sm:col-span-12">
              <label className="flex items-center gap-2 text-sm text-[#334155]">
                <input
                  type="checkbox"
                  checked={Boolean(t.ownTime)}
                  disabled={disabled}
                  onChange={(e) => update(i, { ownTime: e.target.checked })}
                />
                Runs at its own time
                <span className="text-xs text-[#94a3b8]">
                  (inside the event; stops selling when it ends)
                </span>
              </label>
              {t.ownTime && (
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <Input
                    label={`Starts (${tz})`}
                    type="datetime-local"
                    value={t.startsLocal ?? ''}
                    disabled={disabled}
                    onChange={(e) => update(i, { startsLocal: e.target.value })}
                  />
                  <Input
                    label={`Ends (${tz})`}
                    type="datetime-local"
                    value={t.endsLocal ?? ''}
                    disabled={disabled}
                    onChange={(e) => update(i, { endsLocal: e.target.value })}
                  />
                  {timesHint && <p className="text-xs text-[#94a3b8] sm:col-span-2">{timesHint}</p>}
                </div>
              )}
            </div>
          )}
          <div className="sm:col-span-12">
            <TierQrModeControl
              mode={t.qrMode}
              onChange={(mode) => update(i, { qrMode: mode })}
              disabled={disabled}
              parentNoun="event"
            />
          </div>
          {t.qrMode === 'custom' && (
            <div className="sm:col-span-12">
              <QrTicketRulesFields
                cfg={t.qrConfig}
                onPatch={(p) => update(i, { qrConfig: { ...t.qrConfig, enabled: true, ...p } })}
                itemNoun="event"
              />
            </div>
          )}
          {!disabled && (
            <div className="flex items-center justify-end gap-1 sm:col-span-12">
              {controls}
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="text-red-600 hover:bg-red-50"
                disabled={value.length <= 1}
                onClick={() => onChange(value.filter((_, j) => j !== i))}
              >
                Remove
              </Button>
            </div>
          )}
        </div>
          );
        }),
      ])}
      {!disabled && !compact && (
        <Button
          type="button"
          variant="secondary"
          size="sm"
          className="self-start"
          onClick={() => onChange([...value, emptyTier()])}
        >
          + Add tier
        </Button>
      )}
    </div>
  );
}
