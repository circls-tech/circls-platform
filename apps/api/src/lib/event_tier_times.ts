/**
 * Per-tier times on an event. A tier may run at its own time inside the
 * event's window (sub-event A at 9am, B at 2pm); a tier without times runs
 * for the whole event. Everything that asks "when is this ticket for?" — the
 * sell-by cutoff, QR pass windows, reminders, the cancellation window — goes
 * through {@link tierWindow}, so an untimed tier behaves exactly as before.
 *
 * No database in here; the services apply these rules.
 */

export interface Window {
  startsAt: Date | null;
  endsAt: Date | null;
}

export interface TimedTier {
  name: string;
  startsAt: Date | null;
  endsAt: Date | null;
}

/** When a ticket of this tier is for: the tier's own times, else the event's. */
export function tierWindow(tier: Pick<TimedTier, 'startsAt' | 'endsAt'>, event: Window): Window {
  return tier.startsAt && tier.endsAt
    ? { startsAt: tier.startsAt, endsAt: tier.endsAt }
    : { startsAt: event.startsAt, endsAt: event.endsAt };
}

/**
 * Whether this tier has stopped selling: it sells until it ends (its own end,
 * else the event's). An event with no end yet (a draft) never has.
 */
export function tierSaleEnded(
  tier: Pick<TimedTier, 'startsAt' | 'endsAt'>,
  event: Window,
  now: Date = new Date(),
): boolean {
  const { endsAt } = tierWindow(tier, event);
  return endsAt != null && endsAt.getTime() <= now.getTime();
}

export interface TierTimeProblem {
  code: 'event_tier_window_invalid' | 'event_tier_outside_event';
  message: string;
  details: { tierName: string };
}

/**
 * Why these tiers' times don't fit, or null when they do: a timed tier needs
 * both times, start first, and must sit inside the event's window. When the
 * event has no dates yet (a draft) only the tiers' own order is checked; the
 * rest is checked again once the dates are set and at submission.
 */
export function tierTimesProblem(
  event: Window,
  tiers: readonly Pick<TimedTier, 'name' | 'startsAt' | 'endsAt'>[],
): TierTimeProblem | null {
  for (const t of tiers) {
    if (!t.startsAt && !t.endsAt) continue;
    if (!t.startsAt || !t.endsAt || t.startsAt.getTime() >= t.endsAt.getTime()) {
      return {
        code: 'event_tier_window_invalid',
        message: `${t.name}: set both a start and an end time, with the start first`,
        details: { tierName: t.name },
      };
    }
    if (
      event.startsAt &&
      event.endsAt &&
      (t.startsAt.getTime() < event.startsAt.getTime() || t.endsAt.getTime() > event.endsAt.getTime())
    ) {
      return {
        code: 'event_tier_outside_event',
        message: `${t.name} must run inside the event's start and end`,
        details: { tierName: t.name },
      };
    }
  }
  return null;
}

/**
 * The same tier times moved by `deltaMs`: how a recurring event's base tiers,
 * set against its first date, land on each later date.
 */
export function shiftTierTimes<T extends { startsAt?: Date | null | undefined; endsAt?: Date | null | undefined }>(
  tier: T,
  deltaMs: number,
): T {
  if (!tier.startsAt || !tier.endsAt || deltaMs === 0) return tier;
  return {
    ...tier,
    startsAt: new Date(tier.startsAt.getTime() + deltaMs),
    endsAt: new Date(tier.endsAt.getTime() + deltaMs),
  };
}
