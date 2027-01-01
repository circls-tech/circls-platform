import type { BookingPass, QrScanResult, QrScanTicket } from '@/lib/api/types';
import { OUTCOME_META } from './candidates';

/**
 * Checking in a booking that holds several passes — a party of three, a
 * booking across two courts. Door staff see the passes and tick who is here:
 * everyone at once, or any of them, with the rest left for later.
 */

/** What came of checking one pass in. */
export type PassCheckIn =
  | { ticketId: string; result: QrScanResult }
  | { ticketId: string; error: string };

/** Still to come: a live pass nobody has scanned. */
export function isWaiting(p: BookingPass): boolean {
  return p.status === 'active' && p.scanCount === 0;
}

/**
 * Where a pass stands right now, by the same rules the server scans it with:
 * - `in`: it has been scanned, and is not good for another;
 * - `reentry`: it has been scanned, and can be scanned again (multi-use);
 * - `ready`: it can be checked in now;
 * - `not_open`: its window has not started yet;
 * - `expired`: its window is over.
 * The server still has the last word when it is checked in.
 */
export type PassState = 'ready' | 'not_open' | 'expired' | 'in' | 'reentry';

export function passState(p: BookingPass, now: Date): PassState {
  const early = p.validFrom !== null && now.getTime() < Date.parse(p.validFrom);
  const late = p.validUntil !== null && now.getTime() > Date.parse(p.validUntil);
  // A multi-use pass stays active until its last scan is spent.
  if (!isWaiting(p)) return p.status === 'active' && p.multiUse && !early && !late ? 'reentry' : 'in';
  if (early) return 'not_open';
  return late ? 'expired' : 'ready';
}

/** "6:00 pm", or "31 Dec, 6:00 pm" when that is not today in the zone. */
export function doorTime(iso: string, tz: string, now: Date): string {
  const at = new Date(iso);
  const day = new Intl.DateTimeFormat('en-CA', { timeZone: tz });
  const sameDay = day.format(at) === day.format(now);
  return new Intl.DateTimeFormat('en-IN', {
    timeZone: tz,
    ...(sameDay ? {} : { day: '2-digit', month: 'short' }),
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
  }).format(at);
}

/** One ticket's state in words: "Ready", "Opens 6:00 pm", "Expired 11:00 am", "In · 5:52 pm". */
export function passStateLabel(p: BookingPass, tz: string, now: Date): string {
  switch (passState(p, now)) {
    case 'ready':
      return 'Ready';
    case 'not_open':
      return `Opens ${doorTime(p.validFrom!, tz, now)}`;
    case 'expired':
      return `Expired ${doorTime(p.validUntil!, tz, now)}`;
    case 'reentry':
      return p.lastScannedAt
        ? `In · ${doorTime(p.lastScannedAt, tz, now)} · can re-enter`
        : 'In · can re-enter';
    case 'in':
      return p.lastScannedAt ? `In · ${doorTime(p.lastScannedAt, tz, now)}` : 'In';
  }
}

/**
 * How many tickets a booking holds and how they stand, for its line in Find by
 * name: "3 tickets", then "1 can be checked in now", "1 opens 6:00 pm",
 * "1 already in". States nobody is in are left out. `bought` is how many
 * tickets were paid for: some tiers may sell without a QR pass, and those
 * guests count too.
 */
export function passSummary(
  passes: readonly BookingPass[],
  tz: string,
  now: Date,
  bought = 0,
): { total: string; parts: { state: PassState | 'no_pass'; text: string }[] } {
  const n = Math.max(passes.length, bought);
  if (passes.length === 0) return { total: 'No QR pass', parts: [] };
  const by = (state: PassState) => passes.filter((p) => passState(p, now) === state);
  const parts: { state: PassState | 'no_pass'; text: string }[] = [];
  /** "1 already in"; the number says nothing when there is only one ticket. */
  const add = (state: PassState | 'no_pass', count: number, text: string) => {
    if (count > 0) parts.push({ state, text: n === 1 ? text : `${count === n ? 'all' : count} ${text}` });
  };
  add('ready', by('ready').length, 'can be checked in now');
  // One entry per opening time, soonest first: the 6 pm tickets and the 8 pm
  // ones are different answers to "when can they come in?".
  const opening = new Map<number, number>();
  for (const p of by('not_open')) {
    const at = Date.parse(p.validFrom!);
    opening.set(at, (opening.get(at) ?? 0) + 1);
  }
  for (const [at, count] of [...opening].sort((a, b) => a[0] - b[0])) {
    const verb = count === 1 ? 'opens' : 'open';
    add('not_open', count, `${verb} ${doorTime(new Date(at).toISOString(), tz, now)}`);
  }
  add('expired', by('expired').length, 'expired');
  add('reentry', by('reentry').length, 'already in, can re-enter');
  add('in', by('in').length, 'already in');
  add('no_pass', n - passes.length, 'without a QR pass');
  return { total: `${n} ${n === 1 ? 'ticket' : 'tickets'}`, parts };
}

/**
 * The check-in a result is about, if it can be taken back: the one a scan just
 * made, or the earlier one behind "already used" — which is how a mistake is
 * found later, when the real guest arrives. Event and court passes only: a
 * member's check-in also counts a visit, and the server does not undo those.
 */
export function undoableCheckIn(result: QrScanResult): QrScanTicket | null {
  const t = result.ticket;
  if (result.outcome !== 'valid' && result.outcome !== 'already_used') return null;
  if (!t || !t.bookingId || t.itemType === 'membership') return null;
  return t.scanCount > 0 ? t : null;
}

/**
 * Whether the ticket behind "already used" is only one of several: a lookup by
 * name answers for the whole booking, with its first ticket once all are in.
 * That one need not be the mistake, so staff pick from the booking's list.
 */
export function undoIsForPicking(result: QrScanResult): boolean {
  return result.outcome === 'already_used' && (result.ticket?.bookingPasses?.total ?? 0) > 1;
}

/**
 * The passes ticked to start with: everyone who can be checked in now. When
 * staff looked up a friend holding one of the tickets, `only` narrows that to
 * the friend's: the rest of the party may not be here.
 */
export function defaultSelection(
  passes: readonly BookingPass[],
  now: Date,
  only: readonly string[] = [],
): string[] {
  return passes
    .filter((p) => passState(p, now) === 'ready' && (only.length === 0 || only.includes(p.id)))
    .map((p) => p.id);
}

/** "Shared with Ravi": whose ticket it is, once a friend accepted it; else null. */
export function sharedWithLabel(p: BookingPass): string | null {
  return p.sharedWith ? `Shared with ${p.sharedWith.name ?? 'a friend'}` : null;
}

/** What to call a pass: its label, or its place in the list when it has none. */
export function passName(p: BookingPass, index: number): string {
  return p.label?.trim() || `Ticket ${index + 1}`;
}

/** "Check in all 3", "Check in 2 of 3", "Check in 1 ticket"; null when nothing is ticked. */
export function checkInButtonLabel(chosen: number, waiting: number): string | null {
  if (chosen === 0) return null;
  if (waiting > 1 && chosen === waiting) return `Check in all ${waiting}`;
  if (chosen < waiting) return `Check in ${chosen} of ${waiting}`;
  return `Check in ${chosen} ${chosen === 1 ? 'ticket' : 'tickets'}`;
}

/**
 * What a round of check-ins came to: how many went in, and — for each that did
 * not — which pass and why, in the door's own wording.
 */
export function checkInSummary(
  results: readonly PassCheckIn[],
  nameOf: (ticketId: string) => string,
): { admitted: number; problems: string[] } {
  let admitted = 0;
  const problems: string[] = [];
  for (const r of results) {
    if ('error' in r) {
      problems.push(`${nameOf(r.ticketId)}: ${r.error}`);
    } else if (r.result.outcome === 'valid') {
      admitted += 1;
    } else {
      problems.push(`${nameOf(r.ticketId)}: ${OUTCOME_META[r.result.outcome].title.toLowerCase()}`);
    }
  }
  return { admitted, problems };
}
