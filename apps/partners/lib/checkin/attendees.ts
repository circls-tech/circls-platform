import type { EventBooking } from '@/lib/api/types';
import { matchesPerson } from './candidates';

/**
 * Where a registration stands at the door:
 * - `none`: no QR pass was issued (QR tickets are off for its tier), so there
 *   is nothing to check in;
 * - `not_in`: nobody on it has been scanned;
 * - `partial`: some of its tickets have been scanned, some are still to come;
 * - `in`: every ticket has been scanned.
 */
export type AttendeeCheckIn = 'none' | 'not_in' | 'partial' | 'in';

export function checkInStateOf(b: EventBooking): AttendeeCheckIn {
  const c = b.checkIn;
  if (!c || c.issued === 0) return 'none';
  if (c.admitted === 0) return 'not_in';
  return c.admitted >= c.issued ? 'in' : 'partial';
}

/** "2 of 3", or '' when the registration has no passes. */
export function checkInCount(b: EventBooking): string {
  const c = b.checkIn;
  return c && c.issued > 0 ? `${c.admitted} of ${c.issued}` : '';
}

/**
 * The door filter. A part-arrived party is on both lists: someone from it is
 * in (`in`), and someone is still to come (`not_in`). A registration without
 * passes is on neither.
 */
export type CheckInFilter = 'all' | 'in' | 'not_in';

export function matchesCheckInFilter(b: EventBooking, filter: CheckInFilter): boolean {
  if (filter === 'all') return true;
  const state = checkInStateOf(b);
  if (filter === 'in') return state === 'in' || state === 'partial';
  return state === 'not_in' || state === 'partial';
}

/** Rows matching the search (name, email or phone; blank = everyone) and the door filter. */
export function filterAttendees(
  rows: readonly EventBooking[],
  query: string,
  filter: CheckInFilter = 'all',
): EventBooking[] {
  const searching = query.trim() !== '';
  return rows.filter(
    (b) =>
      matchesCheckInFilter(b, filter) &&
      (!searching ||
        matchesPerson(query, b.customerName, [b.customerEmail, b.customerPhone, b.customerContact])),
  );
}

/** Tickets scanned and issued across the rows, for the "12 of 40 checked in" line. */
export function checkInTotals(rows: readonly EventBooking[]): { issued: number; admitted: number } {
  let issued = 0;
  let admitted = 0;
  for (const b of rows) {
    issued += b.checkIn?.issued ?? 0;
    admitted += b.checkIn?.admitted ?? 0;
  }
  return { issued, admitted };
}
