import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useAuth } from '@/lib/firebase/auth_context';
import { apiFetch, CHECKOUT_GATEWAYS_HEADER } from './client';
import { normaliseQuery, type SearchScope } from '@/lib/search';
import { previewInit } from '@/lib/preview';
import type {
  CheckoutPaymentStatus,
  EventBookingResult,
  MembershipPurchaseResult,
  MyBooking,
  MyBookingDetail,
  MyEventApplication,
  MyEventApplicationResult,
  TicketSharePreview,
  MyProfile,
  PostBookingRedirect,
  PublicEvent,
  PublicEventWithVenue,
  PublicMembershipWithScope,
  PublicOrg,
  PublicOrgSummary,
  PublicSlot,
  PublicVenue,
  PurchaseMembershipInput,
  SearchResults,
  SlotBookingResult,
  SwitchGatewayResult,
  VenueDetail,
} from './types';

// ── Browse (public, no auth) ──────────────────────────────────────────────────

/** All active organisers, A→Z — the public directory behind the Organisations tab. */
export function usePublicOrgs() {
  return useQuery({
    queryKey: ['orgs'],
    queryFn: () => apiFetch<{ rows: PublicOrgSummary[] }>('/v1/consumer/orgs'),
    select: (data) => data.rows,
  });
}

/** A public org/brand profile by slug (PR #108). 404s for inactive/missing orgs. */
export function usePublicOrg(slug: string) {
  return useQuery({
    queryKey: ['org', slug],
    queryFn: () => apiFetch<PublicOrg>(`/v1/consumer/orgs/${slug}`),
    enabled: Boolean(slug),
  });
}

export function useVenues(search: string, limit = 50) {
  const trimmed = search.trim();
  return useQuery({
    queryKey: ['venues', trimmed, limit],
    queryFn: () => {
      const qs = new URLSearchParams();
      if (trimmed) qs.set('search', trimmed);
      qs.set('limit', String(limit));
      return apiFetch<{ rows: PublicVenue[] }>(`/v1/consumer/venues?${qs.toString()}`);
    },
    select: (data) => data.rows,
  });
}

/**
 * The single-listing reads below take an optional `preview` token
 * (lib/preview.ts): with one, the API reads the listing it names as it will
 * be once approved. The token is part of the query key so a preview never
 * serves from, or poisons, the cache of the public page.
 */
export function useVenue(venueId: string, preview: string | null = null) {
  return useQuery({
    queryKey: ['venue', venueId, preview],
    queryFn: () => apiFetch<VenueDetail>(`/v1/consumer/venues/${venueId}`, previewInit(preview)),
    enabled: Boolean(venueId),
  });
}

export function useVenueEvents(venueId: string, preview: string | null = null) {
  return useQuery({
    queryKey: ['venue-events', venueId, preview],
    queryFn: () =>
      apiFetch<{ rows: PublicEvent[] }>(
        `/v1/consumer/venues/${venueId}/events`,
        previewInit(preview),
      ),
    enabled: Boolean(venueId),
    select: (data) => data.rows,
  });
}

export function useVenueMemberships(venueId: string, preview: string | null = null) {
  return useQuery({
    queryKey: ['venue-memberships', venueId, preview],
    queryFn: () =>
      apiFetch<{ rows: PublicMembershipWithScope[] }>(
        `/v1/consumer/venues/${venueId}/memberships`, previewInit(preview),
      ),
    enabled: Boolean(venueId),
    select: (data) => data.rows,
  });
}

/**
 * All upcoming events across venues (server hides past + sorts ascending).
 * Depends on the GET /v1/consumer/events endpoint from spec §12.3 (handed off to
 * the API agent). Until that ships this query errors and callers show empty rows.
 */
/** Upcoming public events; `search` narrows by event, venue or organiser name. */
export function useUpcomingEvents(limit = 50, search = '') {
  const trimmed = search.trim();
  return useQuery({
    queryKey: ['events', limit, trimmed],
    queryFn: () => {
      const qs = new URLSearchParams({ limit: String(limit) });
      if (trimmed) qs.set('search', trimmed);
      return apiFetch<{ rows: PublicEventWithVenue[] }>(`/v1/consumer/events?${qs.toString()}`);
    },
    select: (data) => data.rows,
  });
}

/** A single public event (venue or standalone) by id. */
export function useEvent(
  eventId: string,
  preview: string | null = null,
  /** Unlocks an invite-only event; without it (or with a wrong one) the event
   *  comes back `locked: true` with no tiers. */
  accessCode?: string,
  opts: { enabled?: boolean } = {},
) {
  return useQuery({
    queryKey: ['event', eventId, preview, accessCode ?? null],
    queryFn: () => {
      const init = previewInit(preview);
      return apiFetch<PublicEventWithVenue>(`/v1/consumer/events/${eventId}`, {
        ...init,
        headers: {
          ...(init.headers as Record<string, string> | undefined),
          // A header, not a query string, so the code stays out of request
          // logs; URI-encoded because a header value must be ASCII.
          ...(accessCode ? { [ACCESS_CODE_HEADER]: encodeURIComponent(accessCode) } : {}),
        },
      });
    },
    // A code check is one deliberate try: retrying a refusal (too many wrong
    // codes) or a failure only delays telling the visitor.
    ...(accessCode ? { retry: false } : {}),
    enabled: Boolean(eventId) && (opts.enabled ?? true),
  });
}

/** The request header the API reads an invite-only event's access code from. */
export const ACCESS_CODE_HEADER = 'X-Circls-Access-Code';

/**
 * All active memberships across venues.
 * Depends on the GET /v1/consumer/memberships endpoint from spec §12.4 (handed off
 * to the API agent). Until that ships this query errors and callers show empty rows.
 */
/** Active public memberships; `search` narrows by plan, venue or organiser name. */
export function useAllMemberships(limit = 50, search = '') {
  const trimmed = search.trim();
  return useQuery({
    queryKey: ['memberships', limit, trimmed],
    queryFn: () => {
      const qs = new URLSearchParams({ limit: String(limit) });
      if (trimmed) qs.set('search', trimmed);
      return apiFetch<{ rows: PublicMembershipWithScope[] }>(`/v1/consumer/memberships?${qs.toString()}`);
    },
    select: (data) => data.rows,
  });
}

/**
 * The search bar: `q` matched by name across upcoming events, bookable venues
 * and active memberships (and the venue / organiser each belongs to). `scope`
 * narrows to one section. Idle while the term is empty; the previous result
 * stays on screen while a new term loads so the list doesn't flash.
 */
export function useSearch(q: string, scope: SearchScope = 'all', limit = 30) {
  const term = normaliseQuery(q);
  return useQuery({
    queryKey: ['search', term, scope, limit],
    queryFn: () => {
      const qs = new URLSearchParams({ q: term, limit: String(limit) });
      if (scope !== 'all') qs.set('types', scope);
      return apiFetch<SearchResults>(`/v1/consumer/search?${qs.toString()}`);
    },
    enabled: term.length > 0,
    placeholderData: (prev) => prev,
  });
}

/** A single public membership (venue-scoped or tenant-wide) by id. */
export function useMembership(membershipId: string, preview: string | null = null) {
  return useQuery({
    queryKey: ['membership', membershipId, preview],
    queryFn: () =>
      apiFetch<PublicMembershipWithScope>(
        `/v1/consumer/memberships/${membershipId}`, previewInit(preview),
      ),
    enabled: Boolean(membershipId),
  });
}

/**
 * Coarse place (city/country) for device coords — labels the navbar pin when
 * the user is outside every served city. Best-effort: null on any failure,
 * callers fall back to the country label. Plain function (not a hook) because
 * it's called imperatively from the geolocation callback.
 */
export async function reverseGeocode(
  lat: number,
  lng: number,
): Promise<{ city: string | null; country: string | null } | null> {
  try {
    const qs = new URLSearchParams({ lat: String(lat), lng: String(lng) });
    const res = await apiFetch<{ place: { city: string | null; country: string | null } | null }>(
      `/v1/consumer/geocode/reverse?${qs.toString()}`,
    );
    return res.place;
  } catch {
    return null;
  }
}

/** Open slots for an arena in the [fromISO, toISO) window. `enabled` lets the
 * caller defer the query until a date is selected. */
export function useArenaSlots(
  arenaId: string,
  fromISO: string,
  toISO: string,
  enabled = true,
  preview: string | null = null,
) {
  return useQuery({
    queryKey: ['arena-slots', arenaId, fromISO, toISO, preview],
    queryFn: () => {
      const qs = new URLSearchParams({ from: fromISO, to: toISO });
      return apiFetch<{ rows: PublicSlot[] }>(
        `/v1/consumer/arenas/${arenaId}/slots?${qs.toString()}`, previewInit(preview),
      );
    },
    enabled: Boolean(arenaId) && enabled,
    select: (data) => data.rows,
  });
}

// ── Book / purchase (authenticated) ───────────────────────────────────────────

export interface BookSlotsInput {
  slotIds: string[];
  customerName: string;
  customerContact: string;
  note?: string;
  couponCode?: string;
}

export function useBookSlots() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: BookSlotsInput) =>
      apiFetch<SlotBookingResult>('/v1/consumer/bookings', {
        method: 'POST',
        headers: CHECKOUT_GATEWAYS_HEADER,
        body: JSON.stringify(input),
      }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['arena-slots'] });
      void qc.invalidateQueries({ queryKey: ['my-bookings'] });
    },
  });
}

export interface BookEventInput {
  eventId: string;
  lines: { tierId: string; quantity: number }[];
  name?: string;
  contact?: string;
  couponCode?: string;
  /** Required for invite-only (access_code) events. */
  accessCode?: string;
  /** Answers to the event's registration questions: a string for free-text and
   *  single-choice questions, the ticked options for multi-select ones. */
  answers?: { questionId: string; answer: string | string[] }[];
  /** Extras bought with the tickets. */
  addOns?: { addOnId: string; quantity: number }[];
}

/** The visitor's application to an event and, once approved, the unlocked event. */
export function useMyEventApplication(eventId: string, opts: { enabled: boolean }) {
  const { user } = useAuth();
  return useQuery({
    queryKey: ['my-event-application', eventId, user?.uid],
    queryFn: () =>
      apiFetch<MyEventApplicationResult>(`/v1/consumer/me/events/${eventId}/application`),
    enabled: Boolean(user) && Boolean(eventId) && opts.enabled,
  });
}

export function useApplyToEvent(eventId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (answers: NonNullable<BookEventInput['answers']>) =>
      apiFetch<MyEventApplication>(`/v1/consumer/events/${eventId}/applications`, {
        method: 'POST',
        body: JSON.stringify({ answers }),
      }),
    // Also after a refusal: "already applied", or questions changed meanwhile.
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: ['my-event-application', eventId] });
      void qc.invalidateQueries({ queryKey: ['event', eventId] });
    },
  });
}

export function useBookEvent() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ eventId, ...body }: BookEventInput) =>
      apiFetch<EventBookingResult>(`/v1/consumer/events/${eventId}/book`, {
        method: 'POST',
        headers: CHECKOUT_GATEWAYS_HEADER,
        body: JSON.stringify(body),
      }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['my-bookings'] }),
  });
}

export function usePurchaseMembership() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ membershipId, membershipTierId, lines, couponCode, addOns }: PurchaseMembershipInput) =>
      apiFetch<MembershipPurchaseResult>(
        `/v1/consumer/memberships/${membershipId}/purchase`,
        {
          method: 'POST',
          headers: CHECKOUT_GATEWAYS_HEADER,
          body: JSON.stringify({
            ...(membershipTierId ? { membershipTierId } : {}),
            ...(lines && lines.length > 0 ? { lines } : {}),
            ...(couponCode ? { couponCode } : {}),
            ...(addOns && addOns.length > 0 ? { addOns } : {}),
          }),
        },
      ),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['my-bookings'] }),
  });
}

// ── My profile ────────────────────────────────────────────────────────────────

/** The signed-in user's profile row (phone, name, email). */
export function useMyProfile() {
  const { user } = useAuth();
  return useQuery({
    queryKey: ['my-profile', user?.uid],
    queryFn: () => apiFetch<{ profile: MyProfile }>('/v1/consumer/me'),
    enabled: Boolean(user),
    select: (data) => data.profile,
  });
}

/** Fields a consumer may change about themselves. Phone is identity — not editable. */
export interface UpdateMyProfileInput {
  displayName?: string;
  email?: string;
}

export function useUpdateMyProfile() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: UpdateMyProfileInput) =>
      apiFetch<{ profile: MyProfile }>('/v1/consumer/me', {
        method: 'PATCH',
        body: JSON.stringify(input),
      }),
    // Write the fresh profile straight into the cache so gates that depend on it
    // (e.g. the pre-payment contact-details step) unblock without a refetch.
    onSuccess: (data) => {
      qc.setQueriesData({ queryKey: ['my-profile'] }, data);
    },
  });
}

/**
 * Permanently delete the signed-in account (Google Play / App Store
 * requirement; the web surface is /account/delete). Returns 204 — the API
 * anonymises the account and deletes the Firebase user, so the caller must
 * sign out afterwards. Every cached query is dropped on success so no page
 * can render the deleted person's data during the redirect.
 */
export function useDeleteMyAccount() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => apiFetch<void>('/v1/consumer/me', { method: 'DELETE' }),
    onSuccess: () => {
      qc.clear();
    },
  });
}

export function useMyBookings() {
  const { user } = useAuth();
  return useQuery({
    queryKey: ['my-bookings', user?.uid],
    queryFn: () => apiFetch<{ rows: MyBooking[] }>('/v1/consumer/me/bookings'),
    enabled: Boolean(user),
    select: (data) => data.rows,
  });
}

/**
 * Poll one booking for the organiser's post-booking link.
 *
 * Paid bookings are `pending` until the gateway's webhook confirms them, and
 * the API withholds the link until then — but the browser's "payment done"
 * callback usually fires a moment BEFORE that webhook lands. So retry briefly
 * instead of concluding there's no link. Resolves null once the window closes;
 * the link is on the booking page regardless, so giving up is safe.
 */
export async function fetchPostBookingRedirect(
  bookingId: string,
  { attempts = 6, intervalMs = 1200 }: { attempts?: number; intervalMs?: number } = {},
): Promise<PostBookingRedirect | null> {
  for (let i = 0; i < attempts; i++) {
    try {
      const { booking } = await apiFetch<{ booking: MyBookingDetail }>(
        `/v1/consumer/me/bookings/${bookingId}`,
      );
      const redirect = booking.event?.postBookingRedirect ?? null;
      if (redirect) return redirect;
      // A confirmed booking with no link means the organiser set none — stop.
      if (booking.status === 'confirmed') return null;
    } catch {
      // Transient failure: keep trying for the rest of the window.
    }
    if (i < attempts - 1) await new Promise((r) => setTimeout(r, intervalMs));
  }
  return null;
}

/**
 * Whether a checkout's payment went through, by its gateway order id. For a
 * Cashfree order the API asks Cashfree itself, so this doesn't wait on
 * webhooks. Only the booking's customer gets an answer.
 */
export function fetchCheckoutPaymentStatus(orderId: string) {
  return apiFetch<{ status: CheckoutPaymentStatus }>(
    `/v1/consumer/payments/${encodeURIComponent(orderId)}/status`,
  );
}

/** "Try another way to pay": move an unpaid Cashfree checkout to Razorpay. */
export function switchCheckoutGateway(orderId: string) {
  return apiFetch<SwitchGatewayResult>(
    `/v1/consumer/payments/${encodeURIComponent(orderId)}/switch-gateway`,
    { method: 'POST' },
  );
}

export function useMyBooking(id: string) {
  const { user } = useAuth();
  return useQuery({
    queryKey: ['my-booking', user?.uid, id],
    queryFn: () =>
      apiFetch<{ booking: MyBookingDetail }>(`/v1/consumer/me/bookings/${id}`),
    enabled: Boolean(user) && Boolean(id),
    select: (data) => data.booking,
  });
}

// ── Share booking: hand tickets to friends ─────────────────────────────────

/** A link for one ticket of your booking (the same link again while nobody has accepted it). */
export function useShareTicket(bookingId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (ticketId: string) =>
      apiFetch<{ token: string }>(`/v1/consumer/me/bookings/${bookingId}/tickets/${ticketId}/share`, {
        method: 'POST',
      }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['my-booking'] }),
  });
}

/** Withdraw a ticket's link nobody has accepted yet. */
export function useWithdrawTicketShare(bookingId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (ticketId: string) =>
      apiFetch<{ withdrawn: boolean }>(`/v1/consumer/me/bookings/${bookingId}/tickets/${ticketId}/share`, {
        method: 'DELETE',
      }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['my-booking'] }),
  });
}

/** What a share link is, for the page that offers to add it. */
export function useTicketSharePreview(token: string) {
  const { user } = useAuth();
  return useQuery({
    queryKey: ['ticket-share', user?.uid, token],
    queryFn: () => apiFetch<{ share: TicketSharePreview }>(`/v1/consumer/ticket-shares/${encodeURIComponent(token)}`),
    enabled: Boolean(user) && Boolean(token),
    select: (data) => data.share,
    retry: false,
  });
}

/** Add a shared ticket to your bookings. */
export function useClaimTicketShare(token: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () =>
      apiFetch<{ bookingId: string }>(`/v1/consumer/ticket-shares/${encodeURIComponent(token)}/claim`, {
        method: 'POST',
      }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['my-bookings'] });
      void qc.invalidateQueries({ queryKey: ['ticket-share'] });
    },
  });
}
