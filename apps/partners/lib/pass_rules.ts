/**
 * Access rules for a membership tier: what the tier's description used to
 * promise in words ("Mon–Fri, 11 AM–4 PM", "5 visits", "2× per week") and
 * nothing checked. Circls enforces them at check-in. The rules themselves live
 * in apps/api/src/lib/pass_rules.ts; this is the portal's copy of the shape,
 * the form's draft of it, and how it is put into words.
 */

export interface PassRules {
  /** The pass's clock starts at the first check-in, not at purchase. */
  startsOnCheckIn?: boolean;
  /** Days it is good on: 1 = Monday … 7 = Sunday. Omitted = every day. */
  days?: number[];
  /** Hours it is good in, venue-local "HH:MM" (24h). */
  hours?: { from: string; to: string };
  /** A punch pass: how many visits it is good for in all. */
  visits?: number;
  /** How many visits it is good for in one Monday–Sunday week. */
  visitsPerWeek?: number;
  /** Shown to door staff at check-in, and to the buyer. */
  doorNote?: string;
}

/** The tier form's copy: text inputs stay text until the plan is saved. */
export interface PassRulesDraft {
  startsOnCheckIn: boolean;
  days: number[];
  hoursFrom: string;
  hoursTo: string;
  visits: string;
  visitsPerWeek: string;
  doorNote: string;
}

export const DAY_NAMES = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'] as const;

export function emptyRulesDraft(): PassRulesDraft {
  return { startsOnCheckIn: false, days: [], hoursFrom: '', hoursTo: '', visits: '', visitsPerWeek: '', doorNote: '' };
}

export function rulesDraftFromApi(r: PassRules | null | undefined): PassRulesDraft {
  return {
    startsOnCheckIn: Boolean(r?.startsOnCheckIn),
    days: r?.days ?? [],
    hoursFrom: r?.hours?.from ?? '',
    hoursTo: r?.hours?.to ?? '',
    visits: r?.visits != null ? String(r.visits) : '',
    visitsPerWeek: r?.visitsPerWeek != null ? String(r.visitsPerWeek) : '',
    doorNote: r?.doorNote ?? '',
  };
}

const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;

function wholeNumber(text: string, max: number): number | undefined {
  const n = parseInt(text, 10);
  return Number.isFinite(n) && n >= 1 ? Math.min(n, max) : undefined;
}

/**
 * The draft as the API wants it, or null when it says nothing (no days
 * ticked, every day ticked, half-typed hours, blanks). Null is sent as null:
 * it clears the tier's rules.
 */
export function rulesToPayload(d: PassRulesDraft | undefined): PassRules | null {
  if (!d) return null;
  const out: PassRules = {};
  if (d.startsOnCheckIn) out.startsOnCheckIn = true;
  const days = [...new Set(d.days)].filter((n) => n >= 1 && n <= 7).sort((a, b) => a - b);
  if (days.length > 0 && days.length < 7) out.days = days;
  if (HHMM.test(d.hoursFrom) && HHMM.test(d.hoursTo) && d.hoursFrom !== d.hoursTo) {
    out.hours = { from: d.hoursFrom, to: d.hoursTo };
  }
  const visits = wholeNumber(d.visits, 1000);
  if (visits) out.visits = visits;
  const perWeek = wholeNumber(d.visitsPerWeek, 7);
  if (perWeek) out.visitsPerWeek = perWeek;
  const note = d.doorNote.trim().slice(0, 200);
  if (note) out.doorNote = note;
  return Object.keys(out).length > 0 ? out : null;
}

/** What the form would lose on save: hours with only one end, or equal ends. */
export function rulesProblem(d: PassRulesDraft | undefined): string | null {
  if (!d) return null;
  const from = d.hoursFrom.trim();
  const to = d.hoursTo.trim();
  if ((from && !to) || (!from && to)) return 'Give the hours both a start and an end, or clear both.';
  if (from && to && from === to) return 'The hours need a different start and end.';
  return null;
}

/** "Mon–Fri", "Sat, Sun", "Mon, Wed, Fri". */
export function daysLabel(days: number[]): string {
  const d = [...new Set(days)].sort((a, b) => a - b);
  const name = (n: number) => DAY_NAMES[n - 1] ?? '';
  const run = d.length > 2 && d.every((v, i) => i === 0 || v === (d[i - 1] ?? 0) + 1);
  return run ? `${name(d[0] ?? 1)}–${name(d[d.length - 1] ?? 7)}` : d.map(name).join(', ');
}

/** "11:00" → "11 AM", "16:30" → "4:30 PM". */
export function clockLabel(hhmm: string): string {
  const h = Number(hhmm.slice(0, 2));
  const m = hhmm.slice(3, 5);
  const twelve = h % 12 === 0 ? 12 : h % 12;
  return `${twelve}${m === '00' ? '' : `:${m}`} ${h < 12 ? 'AM' : 'PM'}`;
}

/** A tier's rules in a line: "Mon–Fri · 11 AM–4 PM · 5 visits". Null when it has none worth a line. */
export function rulesSummary(r: PassRules | null | undefined): string | null {
  if (!r) return null;
  const parts: string[] = [];
  if (r.days) parts.push(daysLabel(r.days));
  if (r.hours) parts.push(`${clockLabel(r.hours.from)}–${clockLabel(r.hours.to)}`);
  if (r.visits != null) parts.push(`${r.visits} ${r.visits === 1 ? 'visit' : 'visits'}`);
  if (r.visitsPerWeek != null) parts.push(`${r.visitsPerWeek}× a week`);
  if (r.startsOnCheckIn) parts.push('starts at first check-in');
  return parts.length > 0 ? parts.join(' · ') : null;
}

/** Where a member's visits stand: "3 of 5 visits", "2 of 3 this week"; null when nothing is counted. */
export function visitsLabel(p: {
  visitsUsed?: number | null;
  visitsTotal?: number | null;
  visitsThisWeek?: number | null;
  visitsPerWeek?: number | null;
}): string | null {
  const parts: string[] = [];
  if (p.visitsTotal != null) parts.push(`${p.visitsUsed ?? 0} of ${p.visitsTotal} visits`);
  if (p.visitsPerWeek != null && p.visitsThisWeek != null) {
    parts.push(`${p.visitsThisWeek} of ${p.visitsPerWeek} this week`);
  }
  return parts.length > 0 ? parts.join(' · ') : null;
}
