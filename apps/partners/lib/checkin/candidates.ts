import type {
  BookingListItem,
  BookingPass,
  EventBooking,
  Membership,
  MembershipPurchase,
  QrScanOutcome,
  Venue,
  VenueEventSummary,
} from '@/lib/api/types';
import { plainTicket, ticketLabeler } from '@/lib/events/ticket_label';

/**
 * The desk "Find by name" lookup: everyone with something to be admitted on
 * today, built from the bookings, registrations and members the portal already
 * lists, and filtered in memory as staff type. Mirrors the Flutter partner
 * app's `checkin_candidates.dart`, so both desks find the same people.
 */

/** What a candidate holds: a court booking, an event seat, or a membership. */
export type CheckInCandidateKind = 'slot' | 'event' | 'membership';

/** What `validate` takes for a pass found by name rather than by its code. */
export type CheckInSubject = { bookingId: string } | { userMembershipId: string };

export interface CheckInCandidate {
  /** Stable React key: unique per row of the lookup. */
  key: string;
  name: string;
  /** Phone and email as recorded; free text, never normalised. */
  contacts: string[];
  kind: CheckInCandidateKind;
  /** What they hold, in words: "Indiranagar · Court 1", the event, the plan. */
  holding: string;
  subject: CheckInSubject;
  /** Event registrations: the tickets bought, "Adult ×2, Child ×1", so two
   *  bookings under one name can be told apart. */
  tickets?: string;
  /** …and how many that is, those sold without a QR pass included. */
  bought?: number;
  /** Court bookings: when it starts (ISO-8601). */
  startsAt?: string;
  /** The venue's or the event's zone. */
  tz?: string;
  /** The QR passes on the booking; [] when none was issued. Left out for
   *  memberships, and when the API is too old to say. */
  passes?: BookingPass[];
  /** Event registrations: passes scanned so far, of those issued. */
  progress?: { issued: number; admitted: number };
  /** Memberships: the checkout was still open when the list was loaded, so
   *  there was no pass yet. They stay findable, so staff can see why, and the
   *  page asks again before it checks them in. */
  awaitingPayment?: boolean;
}

/** What the desk is told about someone picked whose checkout is still open. */
export const AWAITING_PAYMENT_NOTICE =
  'has not paid yet: their checkout is still open, so there is no pass to check in. Try again once the payment has gone through.';
/** …and about one whose checkout has since been dropped. */
export const CHECKOUT_DROPPED_NOTICE =
  'did not finish paying, so that membership was never started. There is nothing to check in.';

/** What door staff should do for each outcome, colour-coded for at-a-glance calls. */
export const OUTCOME_META: Record<
  QrScanOutcome,
  { title: string; detail: string; tone: 'green' | 'amber' | 'red' }
> = {
  valid: {
    title: 'Valid — let them in',
    detail: 'The scan has been counted.',
    tone: 'green',
  },
  already_used: {
    title: 'Already used',
    detail: 'This pass was spent earlier, or a capped pass has no scans left.',
    tone: 'red',
  },
  expired: {
    title: 'Expired',
    detail: 'The pass is past its validity window.',
    tone: 'red',
  },
  not_yet_valid: {
    title: 'Not yet valid',
    detail: 'The pass has not entered its validity window yet.',
    tone: 'amber',
  },
  revoked: {
    title: 'Revoked',
    detail: 'The underlying booking was cancelled.',
    tone: 'red',
  },
  not_valid_today: {
    title: 'Not valid today',
    detail: 'This pass is only good on certain days of the week, and today is not one of them.',
    tone: 'red',
  },
  outside_hours: {
    title: 'Outside its hours',
    detail: 'This pass is only good at certain times of day, and now is not one of them.',
    tone: 'amber',
  },
  no_visits_left: {
    title: 'No visits left',
    detail: 'Every visit on this pass has been used.',
    tone: 'red',
  },
  weekly_limit_reached: {
    title: 'No visits left this week',
    detail: 'This pass has had its visits for this week. It is good again from Monday.',
    tone: 'amber',
  },
  not_found: {
    title: 'Not found',
    detail: 'This is not a pass for your organisation. Check the code and try again.',
    tone: 'red',
  },
};

/** `not_found` for a person picked by name: they exist, their pass doesn't. */
export const NO_PASS_TITLE = 'No pass to check in';
export const NO_PASS_DETAIL =
  'No QR pass was issued for this booking or membership, so there is nothing to spend. That happens when QR tickets were off at the time it was made, and for court bookings taken at the desk.';

const NON_DIGIT = /\D/g;
/** A query made of digits and phone punctuation only: "90000 22222", "+91-90000". */
const PHONE_LIKE = /^[\d\s()+.-]+$/;
/** Fewer digits than this would match nearly every number on file. */
const MIN_PHONE_DIGITS = 3;

/**
 * Case-insensitive substring match on a name or any contact. A query that
 * reads as a phone number (digits and phone punctuation, three digits or
 * more) also matches a contact's digits alone, so a number finds its owner
 * however it was spaced or prefixed when stored ("9000022222" finds
 * "+91 90000 22222"). A name or an email with a digit in it does not: "asha2"
 * must not find everyone whose number has a 2. An empty query matches nobody.
 */
export function matchesPerson(
  query: string,
  name: string | null | undefined,
  contacts: readonly (string | null | undefined)[] = [],
): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return false;
  if (name?.toLowerCase().includes(q)) return true;
  const digits = q.replace(NON_DIGIT, '');
  const qDigits = PHONE_LIKE.test(q) && digits.length >= MIN_PHONE_DIGITS ? digits : '';
  for (const contact of contacts) {
    const c = contact?.toLowerCase();
    if (!c) continue;
    if (c.includes(q)) return true;
    if (qDigits && c.replace(NON_DIGIT, '').includes(qDigits)) return true;
  }
  return false;
}

/** Trimmed, or null when there is nothing left. */
function clean(s: string | null | undefined): string | null {
  const t = s?.trim();
  return t ? t : null;
}

/** The distinct non-empty values, in order. */
function distinct(values: (string | null | undefined)[]): string[] {
  const out: string[] = [];
  for (const v of values) {
    const c = clean(v);
    if (c && !out.includes(c)) out.push(c);
  }
  return out;
}

/** One candidate per court booking that is still standing. A booking across
 *  two courts is one row ("Multiple courts") holding a pass for each. */
export function slotCandidates(
  venue: Pick<Venue, 'name' | 'tzName'>,
  rows: BookingListItem[],
): CheckInCandidate[] {
  const out: CheckInCandidate[] = [];
  for (const b of rows) {
    const name = clean(b.customerName);
    if (!name || b.status === 'cancelled') continue;
    out.push({
      key: `slot:${b.id}:${b.arenaId}`,
      name,
      contacts: distinct([b.customerContact]),
      kind: 'slot',
      holding: `${venue.name} · ${b.arenaName}`,
      subject: { bookingId: b.id },
      startsAt: b.firstStartAt,
      tz: venue.tzName,
      ...(b.passes ? { passes: b.passes } : {}),
    });
  }
  return out;
}

/** One candidate per registration, with every ticket it holds. */
export function eventCandidates(
  event: Pick<VenueEventSummary, 'name' | 'tzName' | 'tierGroups'>,
  rows: EventBooking[],
): CheckInCandidate[] {
  const label = event.tierGroups?.length ? ticketLabeler(event.tierGroups) : plainTicket;
  const out: CheckInCandidate[] = [];
  for (const r of rows) {
    const name = clean(r.customerName);
    if (!name || r.status === 'cancelled') continue;
    out.push({
      key: `event:${r.id}`,
      name,
      contacts: distinct([r.customerPhone, r.customerEmail, r.customerContact]),
      kind: 'event',
      holding: event.name,
      subject: { bookingId: r.id },
      ...(r.tickets.length > 0
        ? {
            tickets: r.tickets.map(label).join(', '),
            bought: r.tickets.reduce((sum, t) => sum + t.quantity, 0),
          }
        : {}),
      ...(event.tzName ? { tz: event.tzName } : {}),
      ...(r.passes ? { passes: r.passes } : {}),
      ...(r.checkIn && r.checkIn.issued > 0
        ? { progress: { issued: r.checkIn.issued, admitted: r.checkIn.admitted } }
        : {}),
    });
  }
  return out;
}

/** One candidate per active member of a plan, those still paying included. */
export function memberCandidates(
  plan: Pick<Membership, 'name'>,
  rows: MembershipPurchase[],
): CheckInCandidate[] {
  const out: CheckInCandidate[] = [];
  for (const m of rows) {
    const name = clean(m.buyerName);
    if (!name) continue;
    out.push({
      key: `membership:${m.userMembershipId}`,
      name,
      contacts: distinct([m.buyerContact]),
      kind: 'membership',
      holding: m.tierName ? `${plan.name} — ${m.tierName}` : plan.name,
      subject: { userMembershipId: m.userMembershipId },
      // Still at checkout: listed and marked, not left out. Someone paying at
      // the desk is searched for while they pay, and leaving them out of a
      // list that is then reused would keep them unfindable after they paid.
      ...(m.awaitingPayment ? { awaitingPayment: true } : {}),
    });
  }
  return out;
}

/**
 * An event is "today" when its window overlaps the day's bounds (ISO-8601).
 * One with no date yet cannot be.
 */
export function overlapsDay(
  event: Pick<VenueEventSummary, 'startsAt' | 'endsAt'>,
  day: { from: string; to: string },
): boolean {
  if (!event.startsAt) return false;
  const start = Date.parse(event.startsAt);
  const end = Date.parse(event.endsAt ?? event.startsAt);
  return start < Date.parse(day.to) && end >= Date.parse(day.from);
}

/** Fewer digits than any country's whole number: not worth asking the server about. */
const MIN_WHOLE_NUMBER_DIGITS = 8;

/** The query, when it could be a whole phone number to look a friend up by; else null. */
export function wholePhoneQuery(query: string): string | null {
  const q = query.trim();
  const digits = q.replace(NON_DIGIT, '').length;
  return PHONE_LIKE.test(q) && digits >= MIN_WHOLE_NUMBER_DIGITS && digits <= 17 ? q : null;
}

/** Tickets held by the friend whose phone number was typed, by booking: the
 *  server matches it, since friends' numbers are never sent here. */
export type FriendsByPhone = ReadonlyMap<string, string[]>;
const NO_FRIENDS: FriendsByPhone = new Map();

/**
 * The tickets on a booking held by a friend the query names, or whose number
 * it is. Only a friend's first name is known, so "ravi sample" finds "Ravi" too.
 */
export function friendTickets(
  c: CheckInCandidate,
  query: string,
  byPhone: FriendsByPhone = NO_FRIENDS,
): string[] {
  const held = 'bookingId' in c.subject ? byPhone.get(c.subject.bookingId) : undefined;
  if (held) return held;
  const q = query.trim().toLowerCase();
  if (!q) return [];
  return (c.passes ?? [])
    .filter((p) => {
      const friend = p.sharedWith?.name?.toLowerCase();
      return !!friend && (friend.includes(q) || q.startsWith(`${friend} `));
    })
    .map((p) => p.id);
}

/** The friend's tickets when the booking was found through them, not through its booker. */
export function foundByFriend(c: CheckInCandidate, query: string, byPhone?: FriendsByPhone): string[] {
  return matchesPerson(query, c.name, c.contacts) ? [] : friendTickets(c, query, byPhone);
}

/** The first names of the friends holding tickets on this booking, each once. */
export function friendNames(c: CheckInCandidate): string[] {
  return distinct((c.passes ?? []).map((p) => p.sharedWith?.name));
}

/** How many tickets a candidate's booking holds; 0 when it has none or that isn't known. */
export function ticketCount(c: CheckInCandidate): number {
  return c.passes?.length ?? c.progress?.issued ?? 0;
}

/** The matching candidates, by name, capped so a common name stays a short list. */
export function searchCandidates(
  all: readonly CheckInCandidate[],
  query: string,
  limit = 20,
  byPhone?: FriendsByPhone,
): { hits: CheckInCandidate[]; more: number } {
  const hits = all
    .filter((c) => matchesPerson(query, c.name, c.contacts) || friendTickets(c, query, byPhone).length > 0)
    .sort((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase()));
  return { hits: hits.slice(0, limit), more: Math.max(0, hits.length - limit) };
}
