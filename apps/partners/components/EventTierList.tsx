'use client';

import type { EventTier, VenueEvent } from '@/lib/api/types';
import { formatMoney, type CurrencyCode } from '@/lib/currency';
import { tiersByGroup } from '@/lib/tier_groups';
import { useRegroupEvent } from '@/lib/api/events';
import { EVENT_GROUP_COPY, TierRegroupPanel } from './MembershipTierGroups';

/**
 * When a tier runs, on the event's clock: "09:00–11:00, 1 Jun" for a tier
 * inside one day, else both ends in full. Null for a tier that runs for the
 * whole event.
 */
export function tierTimeLabel(
  t: Pick<EventTier, 'startsAt' | 'endsAt'>,
  tz: string,
): string | null {
  if (!t.startsAt || !t.endsAt) return null;
  const time = new Intl.DateTimeFormat('en-IN', { timeZone: tz, hour: '2-digit', minute: '2-digit', hour12: false });
  const day = new Intl.DateTimeFormat('en-IN', { timeZone: tz, day: 'numeric', month: 'short' });
  const start = new Date(t.startsAt);
  const end = new Date(t.endsAt);
  return day.format(start) === day.format(end)
    ? `${time.format(start)}–${time.format(end)}, ${day.format(start)}`
    : `${day.format(start)} ${time.format(start)} – ${day.format(end)} ${time.format(end)}`;
}

/**
 * A tier's name with its sub-event in front ("Doubles · Adult"), for the
 * places a tier is picked from a flat list — two sub-events may each have an
 * "Adult" tier.
 */
export function tierDisplayName(
  t: Pick<EventTier, 'name' | 'groupKey'>,
  groups: readonly { key: string; name: string }[] | undefined,
): string {
  const group = t.groupKey ? groups?.find((g) => g.key === t.groupKey) : undefined;
  return group ? `${group.name} · ${t.name}` : t.name;
}

/** An event's tiers as a read-only list, under their sub-events, with their own times. */
export function EventTierList({
  ev,
  currency,
  tz,
}: {
  ev: Pick<VenueEvent, 'tiers' | 'tierGroups'>;
  currency: CurrencyCode;
  tz: string;
}) {
  if (ev.tiers.length === 0) return <span className="text-slate-400">—</span>;
  const sections = tiersByGroup(
    ev.tierGroups ?? [],
    ev.tiers.map((t) => ({ ...t, groupKey: t.groupKey ?? null })),
  );
  const grouped = (ev.tierGroups ?? []).length > 0;
  return (
    <div className="flex flex-col gap-3">
      {sections.map(({ group, tiers }) => (
        <div key={group?.key ?? '_none'} className="flex flex-col gap-1">
          {grouped && (
            <p className="text-xs font-semibold text-slate-600">
              {group ? group.name : 'Not in a sub-event'}
              {group?.tagline && <span className="font-normal text-slate-400"> · {group.tagline}</span>}
            </p>
          )}
          {grouped && tiers.length === 0 && <span className="text-xs text-slate-400">No tiers yet</span>}
          {tiers.map((t) => {
            const when = tierTimeLabel(t, tz);
            return (
              <div key={t.id} className="flex justify-between gap-4">
                <span>
                  {t.name}
                  {when && <span className="text-slate-500"> · {when}</span>}
                  {t.capacity != null && <span className="text-slate-400"> · cap {t.capacity}</span>}
                </span>
                <span>
                  {t.pricePaise === 0 ? (
                    <span className="text-emerald-600">Free</span>
                  ) : (
                    formatMoney(t.pricePaise, currency, { decimals: 2 })
                  )}
                </span>
              </div>
            );
          })}
        </div>
      ))}
    </div>
  );
}

/**
 * Sub-events on an event that is no longer a draft: rename, reorder and
 * regroup the tiers. Prices, times and capacity stay with the change request.
 */
export function EventSubEventsPanel({
  tenantId,
  ev,
  currency,
  tz,
}: {
  tenantId: string;
  ev: VenueEvent;
  currency: CurrencyCode;
  tz: string;
}) {
  const regroup = useRegroupEvent(tenantId);
  return (
    <TierRegroupPanel
      savedGroups={ev.tierGroups ?? []}
      tiers={ev.tiers.map((t) => ({ ...t, groupKey: t.groupKey ?? null }))}
      describeTier={(t) =>
        [
          t.pricePaise === 0 ? 'Free' : formatMoney(t.pricePaise, currency, { decimals: 2 }),
          tierTimeLabel(t, tz),
        ]
          .filter(Boolean)
          .join(' · ')
      }
      onSave={(input) => regroup.mutateAsync({ id: ev.id, ...input })}
      saving={regroup.isPending}
      copy={EVENT_GROUP_COPY}
    />
  );
}
