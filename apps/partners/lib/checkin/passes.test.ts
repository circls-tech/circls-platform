import { describe, expect, it } from 'vitest';
import type { BookingPass, QrScanResult } from '@/lib/api/types';
import {
  checkInButtonLabel,
  checkInSummary,
  sharedWithLabel,
  defaultSelection,
  isWaiting,
  passName,
  passState,
  passStateLabel,
  passSummary,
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

  it('starts with everyone who can be checked in now ticked', () => {
    const now = new Date('2030-01-01T12:00:00Z');
    expect(defaultSelection(party, now)).toEqual(['a', 'c']);
    expect(defaultSelection([], now)).toEqual([]);
    // Run out, or not open yet: still to come, but not ticked.
    const mixed = [
      pass({ id: 'late', validUntil: '2030-01-01T11:00:00Z' }),
      pass({ id: 'now', validFrom: '2030-01-01T11:00:00Z', validUntil: '2030-01-01T13:00:00Z' }),
      pass({ id: 'early', validFrom: '2030-01-01T13:00:00Z' }),
    ];
    expect(defaultSelection(mixed, now)).toEqual(['now']);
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

describe('how a booking’s tickets stand right now', () => {
  const tz = 'Asia/Kolkata';
  /** 5:30 pm in Kolkata. */
  const now = new Date('2030-01-01T12:00:00Z');
  const ready = pass({ id: 'r' });
  const expired = pass({ id: 'x', validUntil: '2030-01-01T05:30:00Z' });
  const evening = pass({ id: 'e', validFrom: '2030-01-01T12:30:00Z' });
  const tomorrow = pass({ id: 't', validFrom: '2030-01-02T12:30:00Z' });
  const used = pass({ id: 'u', status: 'used', scanCount: 1, lastScannedAt: '2030-01-01T11:30:00Z' });

  it('reads the state off the window and the scans', () => {
    expect([ready, expired, evening, used].map((p) => passState(p, now))).toEqual([
      'ready',
      'expired',
      'not_open',
      'in',
    ]);
    // A ticket already scanned is in, even once its window is over.
    expect(passState({ ...used, validUntil: '2030-01-01T11:45:00Z' }, now)).toBe('in');
    // The window's own ends count as inside it, as on the server.
    const edge = now.toISOString();
    expect(passState(pass({ id: 'edge', validFrom: edge, validUntil: edge }), now)).toBe('ready');
  });

  it('lets a multi-use ticket with scans left back in', () => {
    const multi = pass({ id: 'm', multiUse: true, scanCount: 1, lastScannedAt: '2030-01-01T11:30:00Z' });
    expect(passState(multi, now)).toBe('reentry');
    expect(passStateLabel(multi, tz, now)).toBe('In · 5:00 pm · can re-enter');
    expect(line([multi, used])).toBe('2 tickets · 1 already in, can re-enter · 1 already in');
    // Never ticked to start with: they are in already.
    expect(defaultSelection([multi], now)).toEqual([]);
    // Out of scans, or outside its window, it is not.
    expect(passState({ ...multi, status: 'used' }, now)).toBe('in');
    expect(passState({ ...multi, validUntil: '2030-01-01T11:45:00Z' }, now)).toBe('in');
  });

  it('counts tickets sold without a QR pass', () => {
    const { total, parts } = passSummary([ready], tz, now, 3);
    expect([total, ...parts.map((p) => p.text)]).toEqual([
      '3 tickets',
      '1 can be checked in now',
      '2 without a QR pass',
    ]);
  });

  it('labels each ticket, with the date only when it is not today', () => {
    expect([ready, expired, evening, tomorrow, used].map((p) => passStateLabel(p, tz, now))).toEqual([
      'Ready',
      'Expired 11:00 am',
      'Opens 6:00 pm',
      'Opens 02 Jan, 6:00 pm',
      'In · 5:00 pm',
    ]);
  });

  const line = (passes: BookingPass[]) => {
    const s = passSummary(passes, tz, now);
    return [s.total, ...s.parts.map((p) => p.text)].join(' · ');
  };

  it('says how many tickets there are and which can be checked in now', () => {
    expect(line([used, evening, ready])).toBe(
      '3 tickets · 1 can be checked in now · 1 opens 6:00 pm · 1 already in',
    );
    expect(line([evening, { ...evening, id: 'e2' }, tomorrow, expired])).toBe(
      '4 tickets · 2 open 6:00 pm · 1 opens 02 Jan, 6:00 pm · 1 expired',
    );
  });

  it('is brief for one ticket, a whole party, or none', () => {
    expect(line([ready])).toBe('1 ticket · can be checked in now');
    expect(line([evening])).toBe('1 ticket · opens 6:00 pm');
    expect(line([ready, { ...ready, id: 'r2' }])).toBe('2 tickets · all can be checked in now');
    expect(line([used, { ...used, id: 'u2' }])).toBe('2 tickets · all already in');
    expect(line([])).toBe('No QR pass');
  });
});

describe('tickets shared with a friend', () => {
  const now = new Date('2026-12-30T12:00:00Z');
  const rows = [
    pass({ id: 'a' }),
    pass({ id: 'b', sharedWith: { name: 'Ravi' } }),
    pass({ id: 'c', sharedWith: { name: null }, validUntil: '2026-12-30T10:00:00Z' }),
  ];

  it('says whose ticket it is', () => {
    expect(rows.map(sharedWithLabel)).toEqual([null, 'Shared with Ravi', 'Shared with a friend']);
  });

  it('ticks only the friend looked up, and only if they can come in now', () => {
    expect(defaultSelection(rows, now)).toEqual(['a', 'b']);
    expect(defaultSelection(rows, now, ['b'])).toEqual(['b']);
    expect(defaultSelection(rows, now, ['c'])).toEqual([]);
  });
});
