'use client';

import type { PublicAddOn } from '@/lib/api/types';
import { addOnMax, addOnsOnOffer } from '@/lib/add_ons';
import { formatPaiseExact } from '@/lib/format';

const STEP =
  'flex h-7 w-7 items-center justify-center rounded-full border-2 border-ink bg-white text-sm font-bold leading-none text-ink transition-colors hover:bg-surface-2 disabled:cursor-not-allowed disabled:opacity-30';

/**
 * Extras to add to tickets or passes (shoe rental, racquet hire): a stepper
 * each. Only the add-ons offered with the tiers picked so far can be added.
 */
export function AddOnPicker({
  addOns,
  pickedTierIds,
  qty,
  onChange,
  currency,
  noun,
}: {
  addOns: readonly PublicAddOn[];
  pickedTierIds: readonly string[];
  qty: Readonly<Record<string, number>>;
  onChange: (next: Record<string, number>) => void;
  currency: string;
  /** What they're added to: "tickets" or "passes". */
  noun: 'tickets' | 'passes';
}) {
  if (addOns.length === 0) return null;
  const shown = addOnsOnOffer(addOns, pickedTierIds);
  const canAdd = pickedTierIds.length > 0;
  return (
    <div className="flex flex-col gap-2.5">
      <div>
        <h3 className="font-display text-base font-extrabold text-ink">Add-ons</h3>
        <p className="text-xs text-text-secondary">
          {canAdd ? `Optional extras with your ${noun}.` : `Pick your ${noun} first, then add extras.`}
        </p>
      </div>
      {shown.map((a) => {
        const max = addOnMax(a);
        const current = Math.min(qty[a.id] ?? 0, max);
        const soldOut = a.remaining != null && a.remaining <= 0;
        return (
          <div
            key={a.id}
            className={[
              'flex items-center justify-between gap-3 rounded-xl border-[1.5px] border-ink px-3.5 py-2.5',
              current > 0 ? 'bg-pastel-mint/60' : 'bg-surface',
            ].join(' ')}
          >
            <div className="min-w-0">
              <div className="flex flex-wrap items-baseline gap-x-2.5">
                <p className="text-sm font-bold text-ink">{a.name}</p>
                <p className="font-display text-sm font-extrabold text-coral-deep">
                  {a.pricePaise === 0 ? 'Free' : formatPaiseExact(a.pricePaise, currency)}
                </p>
              </div>
              {a.description && <p className="mt-0.5 text-xs text-text-secondary">{a.description}</p>}
              {a.maxPerOrder != null && (
                <p className="mt-0.5 text-xs text-text-secondary">Up to {a.maxPerOrder} per booking</p>
              )}
            </div>
            {soldOut ? (
              <span className="shrink-0 text-xs font-medium text-text-secondary">Sold out</span>
            ) : (
              <div className="flex shrink-0 items-center gap-1.5">
                <button
                  type="button"
                  aria-label={`Remove one ${a.name}`}
                  disabled={current <= 0}
                  onClick={() => onChange({ ...qty, [a.id]: current - 1 })}
                  className={STEP}
                >
                  −
                </button>
                <span className="w-7 text-center font-display text-sm font-extrabold text-ink">{current}</span>
                <button
                  type="button"
                  aria-label={`Add one ${a.name}`}
                  disabled={!canAdd || current >= max}
                  onClick={() => onChange({ ...qty, [a.id]: current + 1 })}
                  className={STEP}
                >
                  +
                </button>
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}
