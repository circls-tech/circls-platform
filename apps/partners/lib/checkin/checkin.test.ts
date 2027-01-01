import { describe, expect, it } from 'vitest';
import type { BookingListItem, BookingPass, EventBooking, MembershipPurchase } from '@/lib/api/types';
import {
  checkInCount,
  checkInStateOf,
  checkInTotals,
  filterAttendees,
} from './attendees';
import {
  eventCandidates,
  matchesPerson,
  memberCandidates,
  overlapsDay,
  foundByFriend,
  friendNames,
  searchCandidates,
  slotCandidates,
  ticketCount,
  wholePhoneQuery,
} from './candidates';

function booking(over: Partial<EventBooking>): EventBooking {
  return {
    id: over.id ?? 'b1',
    customerName: 'Asha Rao',
    customerContact: null,
    customerEmail: 'asha@example.com',
    customerPhone: '+91 90000 22222',
    status: 'confirmed',
    totalPaise: 0,
    createdAt: '2030-01-01T00:00:00.000Z',
    paymentMethod: 'free',
    tickets: [],
    answers: [],
    ...over,
  };
}

const courtPass = (id: string): BookingPass => ({
  id,
  label: 'Court',
  status: 'active',
  multiUse: false,
  maxScans: null,
  scanCount: 0,
  lastScannedAt: null,
  validFrom: null,
  validUntil: null,
});

const pass = (issued: number, admitted: number) => ({ issued, admitted, lastScannedAt: null });

describe('matchesPerson', () => {
  it('matches part of a name, whatever the case', () => {
    expect(matchesPerson('ash', 'Asha Rao')).toBe(true);
    expect(matchesPerson('RAO', 'Asha Rao')).toBe(true);
    expect(matchesPerson('zed', 'Asha Rao')).toBe(false);
  });

  it('finds a phone number however it was spaced or prefixed', () => {
    expect(matchesPerson('9000022222', 'Asha', ['+91 90000 22222'])).toBe(true);
    expect(matchesPerson('90000 222', 'Asha', ['+919000022222'])).toBe(true);
    expect(matchesPerson('12345', 'Asha', ['+91 90000 22222'])).toBe(false);
  });

  it('matches an email, and nobody on a blank query', () => {
    expect(matchesPerson('example.com', 'Asha', [null, 'asha@example.com'])).toBe(true);
    expect(matchesPerson('   ', 'Asha', ['asha@example.com'])).toBe(false);
  });

  it('does not let a name with no digits match every contact', () => {
    expect(matchesPerson('bob', 'Asha', ['+91 90000 22222'])).toBe(false);
  });

  it('compares digits alone only for a query that reads as a phone number', () => {
    // A digit inside a name or an email is not a phone number.
    expect(matchesPerson('asha2', 'Bala', ['+91 90000 22222'])).toBe(false);
    expect(matchesPerson('court 1', 'Bala', ['+91 91111 11111'])).toBe(false);
    expect(matchesPerson('asha1@x.com', 'Bala', ['+91 91111 11111'])).toBe(false);
    // …but still matches where it is really there.
    expect(matchesPerson('asha2', 'Asha2 Rao', [])).toBe(true);
    expect(matchesPerson('asha1@x.com', 'Bala', ['asha1@x.com'])).toBe(true);
    // One or two digits match only where they stand as written: compared
    // as digits alone they would match nearly every number on file.
    expect(matchesPerson('0 2', 'Bala', ['+91 90000 22222'])).toBe(true);
    expect(matchesPerson('02', 'Bala', ['+91 90000 22222'])).toBe(false);
    expect(matchesPerson('002', 'Bala', ['+91 90000 22222'])).toBe(true);
    // Phone punctuation is fine.
    expect(matchesPerson('+91-90000', 'Bala', ['919000022222'])).toBe(true);
    expect(matchesPerson('(900) 002', 'Bala', ['+91 90000 22222'])).toBe(true);
  });
});

describe('attendee check-in', () => {
  const rows = [
    booking({ id: 'none', customerName: 'No Pass' }),
    booking({ id: 'out', customerName: 'Not Yet', checkIn: pass(1, 0) }),
    booking({ id: 'part', customerName: 'Party Of Three', checkIn: pass(3, 1) }),
    booking({ id: 'in', customerName: 'All In', checkIn: pass(2, 2) }),
  ];

  it('reads the state off the pass counts', () => {
    expect(rows.map(checkInStateOf)).toEqual(['none', 'not_in', 'partial', 'in']);
    expect(rows.map(checkInCount)).toEqual(['', '0 of 1', '1 of 3', '2 of 2']);
  });

  it('puts a part-arrived party on both lists, and a pass-less one on neither', () => {
    expect(filterAttendees(rows, '', 'in').map((b) => b.id)).toEqual(['part', 'in']);
    expect(filterAttendees(rows, '', 'not_in').map((b) => b.id)).toEqual(['out', 'part']);
    expect(filterAttendees(rows, '', 'all')).toHaveLength(4);
  });

  it('searches within the filter', () => {
    expect(filterAttendees(rows, 'party', 'in').map((b) => b.id)).toEqual(['part']);
    expect(filterAttendees(rows, 'all in', 'not_in')).toEqual([]);
    expect(filterAttendees(rows, '9000022222').length).toBe(4);
  });

  it('totals tickets, not registrations', () => {
    expect(checkInTotals(rows)).toEqual({ issued: 6, admitted: 3 });
  });
});

describe('check-in candidates', () => {
  it('lists standing court bookings with a name, and their passes', () => {
    const base: BookingListItem = {
      id: 'bk1',
      customerName: 'Asha',
      customerContact: '+91 90000 22222',
      note: null,
      status: 'confirmed',
      channel: 'walk_in',
      totalPaise: 0,
      createdAt: '2030-01-01T00:00:00.000Z',
      arenaId: 'a1',
      arenaName: 'Court 1',
      firstStartAt: '2030-01-01T10:00:00.000Z',
      lastEndAt: '2030-01-01T11:00:00.000Z',
      slotCount: 1,
    };
    const out = slotCandidates({ name: 'Indiranagar', tzName: 'Asia/Kolkata' }, [
      base,
      // A booking across two courts is one row, holding a pass for each.
      { ...base, id: 'bk4', arenaName: 'Multiple courts', passes: [courtPass('p1'), courtPass('p2')] },
      { ...base, id: 'bk2', status: 'cancelled' },
      { ...base, id: 'bk3', customerName: '  ' },
    ]);
    expect(out.map((c) => c.key)).toEqual(['slot:bk1:a1', 'slot:bk4:a1']);
    expect(out.map(ticketCount)).toEqual([0, 2]);
    expect(out[0]).toMatchObject({
      holding: 'Indiranagar · Court 1',
      subject: { bookingId: 'bk1' },
      contacts: ['+91 90000 22222'],
    });
  });

  it('lists registrations with their door progress, skipping cancelled ones', () => {
    const out = eventCandidates({ name: 'Summer Cup', tzName: 'Asia/Kolkata' }, [
      booking({ id: 'e1', checkIn: pass(2, 1) }),
      booking({ id: 'e2', status: 'cancelled' }),
      booking({ id: 'e3', customerName: 'Walk In', customerEmail: null, customerPhone: null }),
    ]);
    expect(out.map((c) => c.key)).toEqual(['event:e1', 'event:e3']);
    expect(out[0]?.progress).toEqual({ issued: 2, admitted: 1 });
    expect(out[0]?.contacts).toEqual(['+91 90000 22222', 'asha@example.com']);
    expect(out[1]?.progress).toBeUndefined();
  });

  it('tells two bookings under one name apart by their tickets', () => {
    const line = (tierName: string, quantity: number, groupKey: string | null = null) => ({
      tierName,
      quantity,
      groupKey,
    });
    const out = eventCandidates(
      {
        name: 'Summer Cup',
        tzName: 'Asia/Kolkata',
        tierGroups: [{ key: 'am', name: 'Morning', tagline: null }],
      },
      [
        booking({ id: 'e1', tickets: [line('Adult', 2, 'am'), line('Child', 1)], passes: [courtPass('p1')] }),
        // From an API too old to send the passes: the count alone.
        booking({ id: 'e2', tickets: [line('Evening', 1)], checkIn: pass(3, 1) }),
      ],
    );
    expect(out.map((c) => c.tickets)).toEqual(['Morning · Adult ×2, Child ×1', 'Evening ×1']);
    expect(out.map(ticketCount)).toEqual([1, 3]);
    expect(out.map((c) => c.bought)).toEqual([3, 1]);
    expect(out[0]).toMatchObject({ tz: 'Asia/Kolkata', passes: [{ id: 'p1' }] });
    expect(out[1]?.passes).toBeUndefined();
  });

  it('lists members by the membership, not a booking', () => {
    const member = {
      userMembershipId: 'um1',
      buyerName: 'Asha',
      buyerContact: 'asha@example.com',
      tierName: 'Gold',
    } as MembershipPurchase;
    const [c] = memberCandidates({ name: 'Club pass' }, [member]);
    expect(c).toMatchObject({
      key: 'membership:um1',
      holding: 'Club pass — Gold',
      subject: { userMembershipId: 'um1' },
    });
    expect(c?.awaitingPayment).toBeUndefined();
    // One whose checkout is still open is listed too, and marked: left out,
    // they would stay unfindable in a reused list after they had paid.
    const [paying] = memberCandidates({ name: 'Club pass' }, [{ ...member, awaitingPayment: true }]);
    expect(paying).toMatchObject({ key: 'membership:um1', awaitingPayment: true });
  });

  it('sorts hits by name and caps them', () => {
    const all = ['Chitra', 'asha', 'Bala'].map((name, i) => ({
      key: String(i),
      name,
      contacts: ['99999'],
      kind: 'event' as const,
      holding: 'Summer Cup',
      subject: { bookingId: String(i) },
    }));
    expect(searchCandidates(all, '999').hits.map((c) => c.name)).toEqual(['asha', 'Bala', 'Chitra']);
    expect(searchCandidates(all, '999', 2)).toMatchObject({ more: 1 });
    expect(searchCandidates(all, '').hits).toEqual([]);
  });

  it('counts an event as today when its window overlaps the day', () => {
    const day = { from: '2030-01-02T00:00:00.000Z', to: '2030-01-03T00:00:00.000Z' };
    const ev = (startsAt: string | null, endsAt: string | null) => ({ startsAt, endsAt });
    expect(overlapsDay(ev('2030-01-02T10:00:00Z', '2030-01-02T12:00:00Z'), day)).toBe(true);
    // Multi-day: started yesterday, still running.
    expect(overlapsDay(ev('2030-01-01T10:00:00Z', '2030-01-04T12:00:00Z'), day)).toBe(true);
    expect(overlapsDay(ev('2030-01-03T00:00:00Z', '2030-01-03T02:00:00Z'), day)).toBe(false);
    expect(overlapsDay(ev('2030-01-01T10:00:00Z', '2030-01-01T12:00:00Z'), day)).toBe(false);
    expect(overlapsDay(ev(null, null), day)).toBe(false);
  });
});

describe('finding a booking by a friend holding one of its tickets', () => {
  const ticket = (id: string, friend?: string) => ({
    id,
    label: null,
    status: 'active' as const,
    multiUse: false,
    maxScans: null,
    scanCount: 0,
    lastScannedAt: null,
    validFrom: null,
    validUntil: null,
    sharedWith: friend ? { name: friend } : null,
  });
  const c = {
    key: 'event:1',
    name: 'Asha',
    contacts: ['+91 90000 22222'],
    kind: 'event' as const,
    holding: 'Mixer',
    subject: { bookingId: '1' },
    passes: [ticket('a'), ticket('b', 'Ravi'), ticket('c', 'Meera')],
  };

  it('finds it by the friend, and says which ticket is theirs', () => {
    for (const q of ['ravi', 'RAV', 'Ravi Sample']) {
      expect(searchCandidates([c], q).hits).toEqual([c]);
      expect(foundByFriend(c, q)).toEqual(['b']);
    }
    expect(friendNames(c)).toEqual(['Ravi', 'Meera']);
  });

  it('finds it by the friend’s number, which only the server can match', () => {
    const byPhone = new Map([['1', ['c']]]);
    expect(searchCandidates([c], '98765 43210').hits).toEqual([]);
    expect(searchCandidates([c], '98765 43210', 20, byPhone).hits).toEqual([c]);
    expect(foundByFriend(c, '98765 43210', byPhone)).toEqual(['c']);
    // The booker's own number is still the whole booking.
    expect(foundByFriend(c, '90000 22222', byPhone)).toEqual([]);
  });

  it('asks the server only about what could be a whole number', () => {
    expect(wholePhoneQuery(' +91 98765 43210 ')).toBe('+91 98765 43210');
    for (const q of ['98765', 'ravi', 'asha9876543210', '']) expect(wholePhoneQuery(q)).toBeNull();
  });

  it('is the whole booking when the booker is searched for', () => {
    expect(foundByFriend(c, 'asha')).toEqual([]);
    expect(searchCandidates([c], 'ravindra').hits).toEqual([]);
    expect(searchCandidates([c], ' ').hits).toEqual([]);
  });
});
