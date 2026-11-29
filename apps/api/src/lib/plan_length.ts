/**
 * How long a membership plan (tier) runs.
 *
 * A plan is sold in whole days (`durationDays`) or, for a short pass, in whole
 * hours (`durationHours`). An hourly plan still carries `durationDays`: the
 * same length rounded up to whole days, so anything that only knows days (an
 * older app, a partner site on the public API) shows "1 day" rather than
 * breaking. `durationHours`, when set, is the truth.
 */

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

/** Longest pass that can be sold by the hour; past this, sell it in days. */
export const MAX_DURATION_HOURS = 72;

export interface PlanLength {
  durationDays: number;
  durationHours?: number | null | undefined;
}

/** The plan's length in milliseconds: what a purchase adds to its start. */
export function planLengthMs(l: PlanLength): number {
  return l.durationHours ? l.durationHours * HOUR_MS : l.durationDays * DAY_MS;
}

/** The whole days an hourly plan is stored (and shown to older clients) as. */
export function daysForHours(hours: number): number {
  return Math.max(1, Math.ceil(hours / 24));
}

/**
 * Normalise what a client sent for a tier's length. Hours win when given, and
 * the days are derived from them, so the two can never disagree.
 */
export function tierLength(t: {
  durationDays?: number | undefined;
  durationHours?: number | null | undefined;
}): { durationDays: number; durationHours: number | null | undefined } {
  if (t.durationHours != null) {
    return { durationDays: daysForHours(t.durationHours), durationHours: t.durationHours };
  }
  // The request schema requires one or the other; 1 only guards the type.
  // `durationHours` stays undefined when the client never mentioned it: an
  // app that predates hourly passes must not turn one into a day pass.
  return { durationDays: t.durationDays ?? 1, durationHours: t.durationHours };
}

/** "2 hours", "1 day", "30 days". */
export function planLengthLabel(l: PlanLength): string {
  if (l.durationHours) return `${l.durationHours} ${l.durationHours === 1 ? 'hour' : 'hours'}`;
  return `${l.durationDays} ${l.durationDays === 1 ? 'day' : 'days'}`;
}
