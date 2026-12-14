'use client';

import { Button, Input } from '@/lib/ui';
import { type CurrencyCode, currencySymbol, formatMoney } from '@/lib/currency';
import type { AddOn } from '@/lib/api/types';
import { emptyAddOn, type AddOnDraft } from '@/lib/add_ons';

const LABEL = 'text-[11px] font-medium uppercase tracking-wide text-[#475569]';

/**
 * Add-ons on an event or a membership: extras customers can add at checkout
 * (shoe rental, racquet hire, a towel), each with a price, an optional stock
 * and per-purchase cap, and optionally only with some tiers.
 */
export function AddOnsEditor({
  value,
  onChange,
  currency,
  tiers,
  noun,
  disabled,
}: {
  value: AddOnDraft[];
  onChange: (next: AddOnDraft[]) => void;
  currency: CurrencyCode;
  /** The listing's tiers as they stand in the form: key + name. */
  tiers: { key: string; name: string }[];
  /** What customers buy: "tickets" or "passes". */
  noun: 'tickets' | 'passes';
  disabled?: boolean;
}) {
  function update(i: number, patch: Partial<AddOnDraft>) {
    onChange(value.map((a, j) => (j === i ? { ...a, ...patch } : a)));
  }
  const named = tiers.filter((t) => t.name.trim());
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-col gap-0.5">
        <label className={LABEL}>Add-ons</label>
        <p className="text-xs text-[#94a3b8]">
          Optional. Extras customers can add when they buy {noun}, like shoe rental or racquet hire.
        </p>
      </div>
      {value.map((a, i) => (
        <div
          key={a.id ?? `new-${i}`}
          className="grid grid-cols-1 gap-3 rounded-[var(--radius)] border border-[#e5e7eb] bg-slate-50 p-3 sm:grid-cols-12"
        >
          <div className="sm:col-span-5">
            <Input
              label="Add-on name"
              placeholder="e.g. Shoe rental"
              value={a.name}
              maxLength={120}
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
              value={a.priceRupees}
              disabled={disabled}
              onChange={(e) => update(i, { priceRupees: e.target.value })}
            />
          </div>
          <div className="sm:col-span-2">
            <Input
              label="Stock"
              type="number"
              min={0}
              inputMode="numeric"
              placeholder="Unlimited"
              value={a.stock}
              disabled={disabled}
              onChange={(e) => update(i, { stock: e.target.value })}
            />
          </div>
          <div className="sm:col-span-2">
            <Input
              label="Max per purchase"
              type="number"
              min={1}
              inputMode="numeric"
              placeholder="No cap"
              value={a.maxPerOrder}
              disabled={disabled}
              onChange={(e) => update(i, { maxPerOrder: e.target.value })}
            />
          </div>
          <div className="sm:col-span-12">
            <Input
              label="Description"
              placeholder="Optional, e.g. Sizes 6–11, collect at the desk"
              value={a.description}
              maxLength={500}
              disabled={disabled}
              onChange={(e) => update(i, { description: e.target.value })}
            />
          </div>
          {named.length > 1 && (
            <fieldset className="flex flex-col gap-1.5 sm:col-span-12" disabled={disabled}>
              <legend className={LABEL}>Offered with</legend>
              <label className="flex items-center gap-2 text-sm text-[#334155]">
                <input
                  type="radio"
                  checked={a.tierKeys == null}
                  onChange={() => update(i, { tierKeys: null })}
                />
                Every tier
              </label>
              <label className="flex items-center gap-2 text-sm text-[#334155]">
                <input
                  type="radio"
                  checked={a.tierKeys != null}
                  onChange={() => update(i, { tierKeys: a.tierKeys ?? [] })}
                />
                Only these tiers
              </label>
              {a.tierKeys != null && (
                <div className="ml-6 flex flex-wrap gap-x-4 gap-y-1">
                  {named.map((t) => (
                    <label key={t.key} className="flex items-center gap-1.5 text-sm text-[#334155]">
                      <input
                        type="checkbox"
                        checked={a.tierKeys!.includes(t.key)}
                        onChange={(e) =>
                          update(i, {
                            tierKeys: e.target.checked
                              ? [...a.tierKeys!, t.key]
                              : a.tierKeys!.filter((k) => k !== t.key),
                          })
                        }
                      />
                      {t.name.trim()}
                    </label>
                  ))}
                </div>
              )}
            </fieldset>
          )}
          {!disabled && (
            <div className="flex justify-end sm:col-span-12">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="text-red-600 hover:bg-red-50"
                onClick={() => onChange(value.filter((_, j) => j !== i))}
              >
                Remove
              </Button>
            </div>
          )}
        </div>
      ))}
      {!disabled && value.length < 20 && (
        <Button
          type="button"
          variant="secondary"
          size="sm"
          className="self-start"
          onClick={() => onChange([...value, emptyAddOn()])}
        >
          + Add add-on
        </Button>
      )}
    </div>
  );
}

/** A listing's add-ons, read-only: price, what has sold, and the tiers it comes with. */
export function AddOnList({
  addOns,
  tiers,
  currency,
}: {
  addOns: AddOn[];
  tiers: { id: string; name: string }[];
  currency: CurrencyCode;
}) {
  if (addOns.length === 0) return <span className="text-slate-400">None</span>;
  const tierName = new Map(tiers.map((t) => [t.id, t.name]));
  return (
    <div className="flex flex-col gap-1">
      {addOns.map((a) => (
        <div key={a.id} className="flex justify-between gap-4">
          <span>
            {a.name}
            <span className="text-slate-400">
              {' · '}
              {a.stock != null ? `${a.sold} / ${a.stock} sold` : `${a.sold} sold`}
              {a.maxPerOrder != null && ` · max ${a.maxPerOrder} per purchase`}
              {a.tierIds && ` · with ${a.tierIds.map((id) => tierName.get(id) ?? 'a removed tier').join(', ')}`}
            </span>
          </span>
          <span>{a.pricePaise === 0 ? <span className="text-emerald-600">Free</span> : formatMoney(a.pricePaise, currency, { decimals: 2 })}</span>
        </div>
      ))}
    </div>
  );
}
