'use client';

import { newTierKey } from '@/lib/add_ons';
import { Button, Input } from '@/lib/ui';
import type { MembershipBenefitItem, MembershipTier, QrTicketConfig } from '@/lib/api/types';
import type { MembershipTierInput } from '@/lib/api/memberships';
import { type CurrencyCode, currencySymbol } from '@/lib/currency';
import {
  MAX_DURATION_DAYS,
  MAX_DURATION_HOURS,
  planLengthPayload,
  type PlanLengthUnit,
} from '@/lib/plan_length';
import { BenefitsEditor, cleanBenefits } from './BenefitsEditor';
import {
  DEFAULT_QR_CONFIG,
  QrTicketRulesFields,
  TierQrModeControl,
  type TierQrMode,
} from './QrTicketConfigEditor';
import { TierGroupSelect } from './MembershipTierGroups';
import { PassRulesFields } from './PassRulesFields';
import { emptyRulesDraft, rulesDraftFromApi, rulesToPayload, type PassRulesDraft } from '@/lib/pass_rules';
import type { TierGroupDraft } from '@/lib/tier_groups';

export type { TierQrMode } from './QrTicketConfigEditor';

/** Form-draft shape: price/number inputs stay strings and convert on submit. */
export interface MembershipTierDraft {
  /** Stable while editing, so add-ons can name this tier (lib/add_ons.ts);
   *  absent on a draft autosaved before add-ons. */
  key?: string;
  name: string;
  description?: string;
  priceRupees: string; // form input in major units; converted to minor units on submit
  /** How long the tier runs, counted in `durationUnit` (the name predates hours). */
  durationDays: string;
  /** Missing (a draft saved before hourly passes) means days. */
  durationUnit?: PlanLengthUnit;
  /** Access rules (missing on a draft saved before they existed = none). */
  rules?: PassRulesDraft;
  /** The fewest a customer can buy at once (a group pass); blank = one. */
  minQuantity?: string;
  capacity?: string; // blank = unlimited
  benefits: MembershipBenefitItem[];
  qrMode: TierQrMode;
  /** Custom rules; only sent when qrMode === 'custom'. */
  qrConfig: QrTicketConfig;
  /** The tier group (its draft `localId`) this tier shows under; null = none. */
  groupLocalId?: string | null;
}

export function emptyMembershipTier(): MembershipTierDraft {
  return {
    key: newTierKey(),
    name: '',
    description: '',
    priceRupees: '0',
    durationDays: '30',
    durationUnit: 'days',
    rules: emptyRulesDraft(),
    minQuantity: '',
    capacity: '',
    benefits: [],
    qrMode: 'inherit',
    qrConfig: DEFAULT_QR_CONFIG,
  };
}

/** Most passes one purchase can hold, so the largest minimum a tier can ask for. */
const MAX_PER_PURCHASE = 20;

/**
 * The form's "Min. per purchase" as the API takes it: a whole number from 2
 * up, or null for "one at a time" (blank, 1, or anything that is not a
 * number). Null is sent outright so clearing the box clears the minimum.
 */
export function minQuantityPayload(text: string | undefined): number | null {
  const n = parseInt(text ?? '', 10);
  return Number.isFinite(n) && n >= 2 ? Math.min(n, MAX_PER_PURCHASE) : null;
}

/** A minimum per purchase larger than the tier's capacity can never be met; the API refuses it. */
export function minAboveCapacity(t: Pick<MembershipTierDraft, 'minQuantity' | 'capacity'>): boolean {
  const min = minQuantityPayload(t.minQuantity);
  const capacity = t.capacity?.trim() ? parseInt(t.capacity, 10) : null;
  return min != null && capacity != null && Number.isFinite(capacity) && min > capacity;
}

/** Convert a draft's QR mode + rules to the API's tier `qrTicketConfig` field. */
function tierQrToPayload(t: MembershipTierDraft): QrTicketConfig | null {
  if (t.qrMode === 'inherit') return null;
  if (t.qrMode === 'off') return { ...DEFAULT_QR_CONFIG, enabled: false };
  return { ...t.qrConfig, enabled: true };
}

/**
 * Convert drafts to the API payload shape. `keyOf` turns a draft's group into
 * its saved key (see resolveTierGroups); every tier then says its group, null
 * included, so the API never has to guess it.
 */
export function membershipTiersToPayload(
  tiers: MembershipTierDraft[],
  keyOf: (localId: string | null | undefined) => string | null = () => null,
): MembershipTierInput[] {
  return tiers.map((t) => ({
    name: t.name.trim(),
    description: t.description?.trim() ? t.description.trim() : undefined,
    pricePaise: Math.round(parseFloat(t.priceRupees || '0') * 100),
    ...planLengthPayload(t.durationDays, t.durationUnit),
    passRules: rulesToPayload(t.rules),
    minQuantity: minQuantityPayload(t.minQuantity),
    benefits: { items: cleanBenefits(t.benefits) },
    capacity: t.capacity?.trim() ? parseInt(t.capacity, 10) : null,
    qrTicketConfig: tierQrToPayload(t),
    groupKey: keyOf(t.groupLocalId),
  }));
}

/** Hydrate a draft from a membership tier (as returned by the API). */
export function membershipTierDraftFromApi(
  t: Pick<
    MembershipTier,
    'name' | 'description' | 'pricePaise' | 'durationDays' | 'capacity' | 'benefits' | 'qrTicketConfig'
  > &
    Partial<Pick<MembershipTier, 'id' | 'groupKey' | 'durationHours' | 'passRules' | 'minQuantity'>>,
): MembershipTierDraft {
  return {
    // A saved tier's key is its id, which is what its add-ons point at.
    key: t.id ?? newTierKey(),
    name: t.name,
    description: t.description ?? '',
    priceRupees: String(t.pricePaise / 100),
    durationDays: String(t.durationHours ?? t.durationDays),
    durationUnit: t.durationHours ? 'hours' : 'days',
    rules: rulesDraftFromApi(t.passRules),
    minQuantity: t.minQuantity != null ? String(t.minQuantity) : '',
    capacity: t.capacity == null ? '' : String(t.capacity),
    benefits: t.benefits?.items ?? [],
    qrMode: t.qrTicketConfig == null ? 'inherit' : t.qrTicketConfig.enabled ? 'custom' : 'off',
    qrConfig: t.qrTicketConfig?.enabled ? t.qrTicketConfig : DEFAULT_QR_CONFIG,
    // A saved group's draft local id is its key (tierGroupDraftsFrom).
    groupLocalId: t.groupKey ?? null,
  };
}

export function MembershipTiersEditor({
  value,
  onChange,
  currency,
  disabled,
  groups = [],
}: {
  value: MembershipTierDraft[];
  onChange: (next: MembershipTierDraft[]) => void;
  currency: CurrencyCode;
  disabled?: boolean;
  /** The plan's tier groups; each tier picks one once any is named. */
  groups?: TierGroupDraft[];
}) {
  function update(i: number, patch: Partial<MembershipTierDraft>) {
    onChange(value.map((t, j) => (j === i ? { ...t, ...patch } : t)));
  }

  return (
    <div className="flex flex-col gap-3">
      <label className="text-[11px] font-medium uppercase tracking-wide text-[#475569]">
        Plan tiers
      </label>
      {value.map((t, i) => (
        <div
          key={i}
          className="flex flex-col gap-3 rounded-[var(--radius)] border border-[#e5e7eb] bg-slate-50 p-3"
        >
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-12">
            <div className="sm:col-span-4">
              <Input
                label="Tier name"
                placeholder="e.g. Gold"
                value={t.name}
                disabled={disabled}
                onChange={(e) => update(i, { name: e.target.value })}
              />
            </div>
            <div className="sm:col-span-2">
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
            <div className="sm:col-span-2">
              <Input
                label="Runs for"
                type="number"
                min={1}
                max={t.durationUnit === 'hours' ? MAX_DURATION_HOURS : MAX_DURATION_DAYS}
                inputMode="numeric"
                value={t.durationDays}
                disabled={disabled}
                onChange={(e) => update(i, { durationDays: e.target.value })}
              />
            </div>
            <div className="flex flex-col gap-1 sm:col-span-2">
              <label className="text-[11px] font-medium uppercase tracking-wide text-[#475569]">Unit</label>
              <select
                aria-label="Length unit"
                className="w-full rounded-[var(--radius)] border border-[#e5e7eb] bg-white px-3 py-1.5 text-sm text-[#0f172a] hover:border-slate-300"
                value={t.durationUnit ?? 'days'}
                disabled={disabled}
                onChange={(e) => update(i, { durationUnit: e.target.value === 'hours' ? 'hours' : 'days' })}
              >
                <option value="days">Days</option>
                <option value="hours">Hours</option>
              </select>
            </div>
            <div className="sm:col-span-2">
              <Input
                label="Capacity"
                type="number"
                min={1}
                inputMode="numeric"
                placeholder="∞"
                value={t.capacity ?? ''}
                disabled={disabled}
                onChange={(e) => update(i, { capacity: e.target.value })}
              />
            </div>
            <div className="sm:col-span-3">
              <Input
                label="Min. per purchase"
                type="number"
                min={2}
                max={MAX_PER_PURCHASE}
                inputMode="numeric"
                placeholder="1"
                title="The fewest a customer can buy at once, e.g. 5 for a group pass. Leave blank for one."
                value={t.minQuantity ?? ''}
                disabled={disabled}
                onChange={(e) => update(i, { minQuantity: e.target.value })}
              />
              {minAboveCapacity(t) && (
                <p role="alert" className="mt-1 text-xs text-red-600">
                  More than the capacity: nobody could buy this tier.
                </p>
              )}
            </div>
            <div className="sm:col-span-9">
              <Input
                label="Description"
                placeholder="Optional"
                value={t.description ?? ''}
                disabled={disabled}
                onChange={(e) => update(i, { description: e.target.value })}
              />
            </div>
            <div className="sm:col-span-12">
              <PassRulesFields
                value={t.rules ?? emptyRulesDraft()}
                disabled={disabled}
                onChange={(rules) => update(i, { rules })}
              />
            </div>
            <div className="sm:col-span-6">
              <TierGroupSelect
                groups={groups}
                value={t.groupLocalId ?? null}
                disabled={disabled}
                onChange={(localId) => update(i, { groupLocalId: localId })}
              />
            </div>
          </div>
          {!disabled && (
            <BenefitsEditor items={t.benefits} onChange={(items) => update(i, { benefits: items })} />
          )}
          <TierQrModeControl
            mode={t.qrMode}
            onChange={(mode) => update(i, { qrMode: mode })}
            disabled={disabled}
            parentNoun="plan"
          />
          {t.qrMode === 'custom' && (
            <QrTicketRulesFields
              cfg={t.qrConfig}
              onPatch={(p) => update(i, { qrConfig: { ...t.qrConfig, enabled: true, ...p } })}
              itemNoun="membership"
            />
          )}
          {!disabled && (
            <div className="flex justify-end">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="text-red-600 hover:bg-red-50"
                disabled={value.length <= 1}
                onClick={() => onChange(value.filter((_, j) => j !== i))}
              >
                Remove tier
              </Button>
            </div>
          )}
        </div>
      ))}
      {!disabled && (
        <Button
          type="button"
          variant="secondary"
          size="sm"
          className="self-start"
          onClick={() => onChange([...value, emptyMembershipTier()])}
        >
          + Add tier
        </Button>
      )}
    </div>
  );
}
