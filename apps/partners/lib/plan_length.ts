/**
 * How long a membership plan tier runs: whole days, or — for a pass sold by
 * the hour — whole hours. An hourly tier still carries `durationDays` (the
 * same length rounded up to whole days, for apps that only know days);
 * `durationHours`, when set, is the truth. Mirrors apps/api/src/lib/plan_length.ts.
 */

export type PlanLengthUnit = 'days' | 'hours';

/** Longest pass that can be sold by the hour; past this, sell it in days. */
export const MAX_DURATION_HOURS = 72;
export const MAX_DURATION_DAYS = 3650;

export interface PlanLength {
  durationDays: number;
  durationHours?: number | null;
}

/** "2 hours", "1 day", "30 days". */
export function planLengthLabel(l: PlanLength): string {
  if (l.durationHours) return `${l.durationHours} ${l.durationHours === 1 ? 'hour' : 'hours'}`;
  return `${l.durationDays} ${l.durationDays === 1 ? 'day' : 'days'}`;
}

/** "2h", "30d" — for tight lists. */
export function planLengthShort(l: PlanLength): string {
  return l.durationHours ? `${l.durationHours}h` : `${l.durationDays}d`;
}

/**
 * The length a tier form holds (a number typed as text, and its unit) as the
 * API wants it: `durationHours` for an hourly pass, else `durationDays`. A
 * blank or broken number falls back to the unit's usual length, as the form
 * always has for days.
 */
export function planLengthPayload(
  amount: string,
  unit: PlanLengthUnit | undefined,
): { durationDays: number; durationHours: null } | { durationHours: number } {
  const n = parseInt(amount, 10);
  if (unit === 'hours') return { durationHours: Number.isFinite(n) && n > 0 ? n : 1 };
  // `durationHours: null` is said outright, so a tier changed from hours back
  // to days does not keep its hours.
  return { durationDays: Number.isFinite(n) && n > 0 ? n : 30, durationHours: null };
}

/** The whole days an hourly length is shown as to anything that only knows days. */
export function daysForHours(hours: number): number {
  return Math.max(1, Math.ceil(hours / 24));
}

/** A pass this short is shown with its times, not just its dates. */
const SHORT_PASS_MS = 3 * 24 * 60 * 60 * 1000;
export function isShortPass(startsAtIso: string, endsAtIso: string): boolean {
  const span = new Date(endsAtIso).getTime() - new Date(startsAtIso).getTime();
  return Number.isFinite(span) && span < SHORT_PASS_MS;
}
