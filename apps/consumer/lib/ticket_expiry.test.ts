import { describe, expect, it } from 'vitest';
import { pastValidUntil, ticketExpired } from './ticket_expiry';

const NOON = Date.parse('2026-12-30T12:00:00Z');
const MORNING = '2026-12-30T10:00:00Z';
const EVENING = '2026-12-30T18:00:00Z';

describe('ticket expiry', () => {
  it('is over once its end has passed, not at it', () => {
    expect(pastValidUntil(MORNING, NOON)).toBe(true);
    expect(pastValidUntil(EVENING, NOON)).toBe(false);
    expect(pastValidUntil('2026-12-30T12:00:00Z', NOON)).toBe(false);
    expect(pastValidUntil(null, NOON)).toBe(false);
    expect(pastValidUntil(undefined, NOON)).toBe(false);
  });

  it('only calls an unused ticket expired', () => {
    expect(ticketExpired({ status: 'active', validUntil: MORNING }, NOON)).toBe(true);
    expect(ticketExpired({ status: 'active', validUntil: EVENING }, NOON)).toBe(false);
    expect(ticketExpired({ status: 'used', validUntil: MORNING }, NOON)).toBe(false);
    expect(ticketExpired({ status: 'revoked', validUntil: MORNING }, NOON)).toBe(false);
  });
});
