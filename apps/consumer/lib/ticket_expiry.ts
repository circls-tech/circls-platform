import type { QrTicket } from '@/lib/api/types';

/** Whether `validUntil` has passed: the door refuses the ticket from then on. */
export function pastValidUntil(validUntil: string | null | undefined, now: number = Date.now()): boolean {
  return !!validUntil && now > new Date(validUntil).getTime();
}

/**
 * A ticket nobody used whose own time is over, even if its event is still on
 * (a morning ticket in the afternoon). A used or cancelled ticket says that
 * instead, and a pass that hasn't started has no end yet.
 */
export function ticketExpired(
  t: Pick<QrTicket, 'status' | 'validUntil' | 'pass'>,
  now: number = Date.now(),
): boolean {
  return t.status === 'active' && !t.pass?.awaitingStart && pastValidUntil(t.validUntil, now);
}
