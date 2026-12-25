import { describe, expect, it } from 'vitest';
import type { BookingPass, QrScanResult } from '@/lib/api/types';
import {
  checkInButtonLabel,
  checkInSummary,
  defaultSelection,
  isWaiting,
  passName,
  undoIsForPicking,
  undoableCheckIn,
} from './passes';

const pass = (over: Partial<BookingPass> & { id: string }): BookingPass => ({
  label: null,
  status: 'active',
  multiUse: false,
  maxScans: null,
  scanCount: 0,
  lastScannedAt: null,
  validFrom: null,
  validUntil: null,
  ...over,
});

const scanned = (outcome: QrScanResult['outcome']): QrScanResult => ({ outcome, ticket: null });

describe('picking which tickets of a booking to check in', () => {
  const party = [
    pass({ id: 'a', label: 'Gold' }),
    pass({ id: 'b', label: 'Bronze · 1 of 2', status: 'used', scanCount: 1 }),
    pass({ id: 'c', label: 'Bronze · 2 of 2' }),
  ];

  it('treats a live, unscanned pass as still to come', () => {
    expect(party.map(isWaiting)).toEqual([true, false, true]);
    // A multi-use pass that has been scanned is in, though it stays active.
    expect(isWaiting(pass({ id: 'm', multiUse: true, scanCount: 1 }))).toBe(false);
  });

  it('starts with everyone still to come ticked', () => {
    expect(defaultSelection(party)).toEqual(['a', 'c']);
    expect(defaultSelection([])).toEqual([]);
  });

  it('names a pass by its label, or its place when it has none', () => {
    expect(passName(party[0]!, 0)).toBe('Gold');
    expect(passName(pass({ id: 'x', label: '  ' }), 2)).toBe('Ticket 3');
  });

  it('words the button for all, some, one or none', () => {
    expect(checkInButtonLabel(3, 3)).toBe('Check in all 3');
    expect(checkInButtonLabel(2, 3)).toBe('Check in 2 of 3');
    expect(checkInButtonLabel(1, 3)).toBe('Check in 1 of 3');
    expect(checkInButtonLabel(1, 1)).toBe('Check in 1 ticket');
    expect(checkInButtonLabel(0, 3)).toBeNull();
  });

  it('sums up a round: who went in, and why anyone did not', () => {
    const nameOf = (id: string) => party.find((p) => p.id === id)?.label ?? id;
    expect(
      checkInSummary(
        [
          { ticketId: 'a', result: scanned('valid') },
          { ticketId: 'c', result: scanned('expired') },
        ],
        nameOf,
      ),
    ).toEqual({ admitted: 1, problems: ['Bronze · 2 of 2: expired'] });
    expect(checkInSummary([{ ticketId: 'a', error: 'Network error' }], nameOf)).toEqual({
      admitted: 0,
      problems: ['Gold: Network error'],
    });
    expect(checkInSummary([], nameOf)).toEqual({ admitted: 0, problems: [] });
  });
});

describe('which check-in can be taken back', () => {
  const result = (
    outcome: QrScanResult['outcome'],
    over: Partial<NonNullable<QrScanResult['ticket']>> = {},
  ): QrScanResult => ({
    outcome,
    ticket: {
      id: 't1',
      itemType: 'event',
      label: 'General',
      bookingId: 'b1',
      customerName: 'Asha',
      validFrom: null,
      validUntil: null,
      multiUse: false,
      maxScans: null,
      scanCount: 1,
      firstScannedAt: null,
      lastScannedAt: null,
      status: 'used',
      ...over,
    },
  });

  it('offers the one just made, and the one behind "already used"', () => {
    expect(undoableCheckIn(result('valid'))?.id).toBe('t1');
    expect(undoableCheckIn(result('already_used', { itemType: 'slot' }))?.id).toBe('t1');
  });

  it('leaves the choice to staff when a used-up booking holds several tickets', () => {
    const party = { bookingPasses: { total: 3, waiting: 0 } };
    expect(undoIsForPicking(result('already_used', party))).toBe(true);
    // The ticket a check-in just used is the right one, party or not.
    expect(undoIsForPicking(result('valid', party))).toBe(false);
    expect(undoIsForPicking(result('already_used', { bookingPasses: { total: 1, waiting: 0 } }))).toBe(false);
    expect(undoIsForPicking(result('already_used'))).toBe(false);
  });

  it('offers nothing for a refusal, a pass nobody scanned, or a member', () => {
    expect(undoableCheckIn(result('expired'))).toBeNull();
    expect(undoableCheckIn(result('revoked'))).toBeNull();
    expect(undoableCheckIn({ outcome: 'not_found', ticket: null })).toBeNull();
    expect(undoableCheckIn(result('valid', { scanCount: 0 }))).toBeNull();
    expect(undoableCheckIn(result('valid', { itemType: 'membership' }))).toBeNull();
    expect(undoableCheckIn(result('valid', { bookingId: null }))).toBeNull();
  });
});
