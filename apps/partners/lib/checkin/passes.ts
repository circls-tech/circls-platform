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

/** The passes ticked to start with: everyone who is still to come. */
export function defaultSelection(passes: readonly BookingPass[]): string[] {
  return passes.filter(isWaiting).map((p) => p.id);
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
