import { describe, expect, it } from 'vitest';
import {
  formatMoney,
  formatWhen,
  noAutoLink,
  stripZeroWidth,
  sumByCurrency,
  toBullets,
  toNumber,
} from '../lib/notifications/email_format.js';
import { bookingSummary, cancelledPayload, type BookingNotifyContext } from './notification_payloads.js';

const base: BookingNotifyContext = {
  bookingId: 'b-1',
  bookingRef: 'BK-0000-0001',
  tenantId: 't-1',
  tenantName: 'Tigers Co',
  venueId: 'v-1',
  channel: 'circls',
  paymentMethod: 'razorpay_route',
  eventId: null,
  eventCapacity: null,
  ticketCount: 0,
  membershipId: null,
  charge: null,
  customerName: 'Shivam Singh',
  customerUserId: null,
  phone: null,
  email: 'shivam@example.com',
  itemType: 'slot',
  venueName: 'Tigers Arena',
  arenaName: 'Court 1',
  startAt: new Date('2026-10-04T13:30:00Z'),
  endAt: new Date('2026-10-04T14:30:00Z'),
  tz: 'Asia/Kolkata',
  currency: 'INR',
  totalPaise: 120000,
  eventName: null,
  eventCancelled: false,
  eventWhere: null,
  tickets: null,
  addOns: null,
  membershipName: null,
  membershipTier: null,
  membershipStartsAt: null,
  membershipEndsAt: null,
  whenText: 'Sun 4 Oct, 7:00–8:00 PM',
};

describe('bookingSummary', () => {
  it('a court slot: venue, arena, time and total', () => {
    const s = bookingSummary(base);
    expect(s.itemName).toBe('Tigers Arena · Court 1');
    expect(s.details).toBe('Venue: Tigers Arena\nArena: Court 1\nWhen: Sun 4 Oct, 7:00–8:00 PM\nTotal: ₹1,200');
  });

  it('a free event: its own name, place, time and tickets — no arena', () => {
    const s = bookingSummary({
      ...base,
      itemType: 'event',
      venueName: 'Tan Coffee',
      arenaName: '',
      eventName: 'Coffee Tasting',
      eventWhere: 'Tan Coffee',
      tickets: '1 × General',
      totalPaise: 0,
      startAt: new Date('2026-10-25T11:30:00Z'),
      endAt: null,
      whenText: 'Sun 25 Oct, 5:00 PM',
    });
    expect(s.itemName).toBe('Coffee Tasting');
    expect(s.details).toBe(
      'Event: Coffee Tasting\nWhere: Tan Coffee\nWhen: Sun 25 Oct, 5:00 PM\nTickets: 1 × General\nTotal: Free',
    );
    expect(s.details).not.toContain('Arena');
  });

  it('an event with no date yet says so instead of a blank', () => {
    const s = bookingSummary({ ...base, itemType: 'event', eventName: 'Pop-up', startAt: null, whenText: 'your booked time' });
    expect(s.details).toContain('When: Date to be announced');
  });

  it('a membership: plan and validity window, no venue or arena', () => {
    const s = bookingSummary({
      ...base,
      itemType: 'membership',
      membershipName: 'Run Club',
      membershipTier: 'Monthly',
      membershipStartsAt: new Date('2026-11-01T00:00:00Z'),
      membershipEndsAt: new Date('2026-11-30T00:00:00Z'),
      startAt: null,
      whenText: 'Sun 1 Nov 2026 – Mon 30 Nov 2026',
      totalPaise: 50000,
    });
    expect(s.itemName).toBe('Run Club · Monthly');
    expect(s.details).toBe('Plan: Run Club · Monthly\nValid: Sun 1 Nov 2026 – Mon 30 Nov 2026\nTotal: ₹500');
  });

  it('a slot with no arena left (slots released) drops the empty row', () => {
    expect(bookingSummary({ ...base, arenaName: '' }).details).not.toContain('Arena:');
  });
});

describe('formatWhen / formatMoney', () => {
  it('shows a same-day range in the venue’s time zone', () => {
    expect(formatWhen(new Date('2026-10-04T13:30:00Z'), new Date('2026-10-04T14:30:00Z'), 'Asia/Kolkata')).toBe(
      'Sun 4 Oct, 7:00–8:00 PM',
    );
    expect(formatWhen(new Date('2026-10-04T22:00:00Z'), null, 'America/New_York')).toBe('Sun 4 Oct, 6:00 PM');
  });

  it('groups rupees the Indian way and drops zero paise', () => {
    expect(formatMoney(18435000, 'INR')).toBe('₹1,84,350');
    expect(formatMoney(79850, 'INR')).toBe('₹798.50');
    expect(formatMoney(120000, 'USD')).toBe('$1,200');
  });
});

describe('toBullets (a reviewer’s reject reason → "What to fix")', () => {
  it('splits on semicolons, as the admin portal asks', () => {
    expect(toBullets('Cover image is under 1200px wide; Add a meeting point ;  Pick a refund policy')).toEqual([
      'Cover image is under 1200px wide',
      'Add a meeting point',
      'Pick a refund policy',
    ]);
  });

  it('splits on new lines and strips list markers', () => {
    expect(toBullets('- Photos are missing\n• Add opening hours\n2) Fix the price')).toEqual([
      'Photos are missing',
      'Add opening hours',
      'Fix the price',
    ]);
  });

  it('keeps a single sentence as one bullet and drops empties', () => {
    expect(toBullets('The address is wrong.')).toEqual(['The address is wrong.']);
    expect(toBullets(' ; ;')).toEqual([]);
    expect(toBullets(undefined)).toEqual([]);
  });
});

describe('cancelledPayload with no date', () => {
  it('says "Date TBA" in the subject instead of today’s date, and leaves "on …" out of the text', () => {
    const p = cancelledPayload(
      { ...base, itemType: 'event', eventName: 'Pop-up', startAt: null, whenText: 'your booked time' },
      { mode: 'venue' },
    );
    expect(p['shortDate']).toBe('Date TBA');
    expect(p['preheader']).toBe('Pop-up is cancelled.');
  });
});

describe('toNumber / sumByCurrency', () => {
  it('reads Postgres numeric strings and totals per currency, sorted', () => {
    expect(toNumber('2450000')).toBe(2450000);
    expect(toNumber(null)).toBe(0);
    expect(toNumber('n/a')).toBe(0);
    const rows = [
      { c: 'USD', m: 100 },
      { c: 'INR', m: 500 },
      { c: 'INR', m: 250 },
    ];
    expect(sumByCurrency(rows, (r) => r.c, (r) => r.m)).toEqual([
      { currency: 'INR', minor: 750 },
      { currency: 'USD', minor: 100 },
    ]);
  });
});

describe('noAutoLink', () => {
  it('breaks digit runs with invisible joiners so mail apps don’t link the date, and reads the same', () => {
    const v = noAutoLink('Sun 2 Nov, 6:00 AM');
    expect(v).not.toBe('Sun 2 Nov, 6:00 AM');
    expect(stripZeroWidth(v)).toBe('Sun 2 Nov, 6:00 AM');
    expect(v).toContain('2\u200C Nov');
    expect(stripZeroWidth({ rows: [{ value: v }] })).toEqual({ rows: [{ value: 'Sun 2 Nov, 6:00 AM' }] });
  });
});
