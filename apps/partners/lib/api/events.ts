import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useAuth } from '@/lib/firebase/auth_context';
import { apiFetch } from './client';
import type { AddOnInput } from '@/lib/add_ons';
import type {
  EventBooking,
  EventQuestion,
  MembershipTierGroup,
  EventVisibility,
  PostBookingRedirect,
  QrTicketConfig,
  VenueEvent,
  VenueEventSummary,
  EventApplicationList,
  EventEntryMode,
} from './types';

export function useVenueEvents(venueId: string) {
  return useQuery({
    queryKey: ['venue-events', venueId],
    queryFn: () => apiFetch<VenueEventSummary[]>(`/v1/venues/${venueId}/events`),
    enabled: Boolean(venueId),
  });
}

/** Which shelf of a tenant's events to list. */
export type EventShelf = 'active' | 'archived' | 'all';

const SHELF_QUERY: Record<EventShelf, string> = {
  active: '',
  archived: '?archived=true',
  all: '?archived=all',
};

/** All events for a tenant (venue-scoped + org-scoped). */
export function useTenantEvents(tenantId: string, shelf: EventShelf = 'active') {
  return useQuery({
    queryKey: ['tenant-events', tenantId, shelf],
    queryFn: () =>
      apiFetch<VenueEventSummary[]>(`/v1/tenants/${tenantId}/events${SHELF_QUERY[shelf]}`),
    enabled: Boolean(tenantId),
  });
}

/** A ticket-tier payload for event create/update. `capacity: null` = unlimited. */
export interface TierInput {
  name: string;
  description?: string;
  pricePaise: number;
  capacity: number | null;
  /** Per-tier QR override: null = inherit the event's config;
   *  `enabled: false` = off for this tier; enabled = custom rules. */
  qrTicketConfig?: QrTicketConfig | null;
  /** The sub-event (a `tierGroups` key) the tier sits under; null = none. */
  groupKey?: string | null;
  /** When the tier runs (ISO, with tz), inside the event; null = the whole event. */
  startsAt?: string | null;
  endsAt?: string | null;
}

/** A registration-question payload for event create/update. */
export interface EventQuestionInput {
  label: string;
  type: EventQuestion['type'];
  required: boolean;
  /** Choices for 'select' / 'multiselect' questions (min 2); omit for free-text. */
  options?: string[];
}

/**
 * One date of a recurring event. Omitted fields inherit the base payload;
 * `venueId` moves that date to another venue.
 */
export interface OccurrenceInput {
  /** ISO-8601, with tz. */
  startsAt: string;
  endsAt: string;
  venueId?: string;
  tiers?: TierInput[];
  /** The event's add-ons, pointed at this date's own `tiers`; sent with them. */
  addOns?: AddOnInput[];
}

/** Create response for a recurring event: one draft per date, one series. */
export interface EventSeriesResult {
  seriesId: string;
  count: number;
  events: VenueEventSummary[];
}

export type CreateEventResult = VenueEventSummary | EventSeriesResult;

export function isSeriesResult(r: CreateEventResult): r is EventSeriesResult {
  return 'events' in r;
}

export interface CreateTenantEventInput {
  /** Provide exactly one scope: a venueId OR a standalone address. */
  venueId?: string;
  addressJson?: Record<string, unknown>;
  lat?: number;
  lng?: number;
  /** The Google place lat/lng were picked from (see lib/map_view PinCoords). */
  coordsPlaceId?: string;
  /** When Google returned lat/lng (ISO), so a later save keeps its 30 days. */
  coordsFetchedAt?: string;
  tzName?: string;
  name: string;
  description?: string;
  /** ISO-8601, with tz. Required unless `occurrences` is set. */
  startsAt?: string;
  endsAt?: string;
  /** Ticket tiers (min 1). */
  tiers: TierInput[];
  /** Ordered sub-events the tiers' `groupKey`s point at; omit for none. */
  tierGroups?: MembershipTierGroup[];
  /** Extras sold with the tickets; `tierIndexes` point into `tiers`. */
  addOns?: AddOnInput[];
  /** Registration questions consumers answer at booking; omit for none. */
  questions?: EventQuestionInput[];
  /** Per-customer ticket cap for the whole event (all tiers); null/omitted = no limit. */
  maxPerUser?: number | null;
  /** QR ticket rules; null/omitted = disabled. */
  qrTicketConfig?: QrTicketConfig | null;
  /** Where confirmed bookers are sent next; null/omitted = nothing shown. */
  postBookingRedirect?: PostBookingRedirect | null;
  /** Consumer discovery: public (default) / unlisted / access_code. */
  visibility?: EventVisibility;
  /** Required when visibility is 'access_code' and entry is by code. */
  accessCode?: string | null;
  /** Into an invite-only event: 'code' (default) or 'application'. */
  entryMode?: EventEntryMode;
  /** Asked when applying; only for `entryMode` 'application'. */
  applicationQuestions?: EventQuestionInput[];
  /** 2+ dates makes this a recurring series (one draft event per date). */
  occurrences?: OccurrenceInput[];
}

export function useCreateTenantEvent(tenantId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: CreateTenantEventInput) =>
      apiFetch<CreateEventResult>(`/v1/tenants/${tenantId}/events`, {
        method: 'POST',
        body: JSON.stringify(input),
      }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['tenant-events', tenantId] }),
  });
}

/** All occurrences of a recurring event owned by the tenant, soonest first. */
export function useEventSeries(tenantId: string, seriesId: string | null) {
  return useQuery({
    queryKey: ['event-series', tenantId, seriesId],
    queryFn: () =>
      apiFetch<{ seriesId: string; events: VenueEventSummary[] }>(
        `/v1/tenants/${tenantId}/event-series/${seriesId}`,
      ),
    enabled: Boolean(tenantId && seriesId),
  });
}

/** Submit every draft date of a series for review at once. */
export function usePublishEventSeries(tenantId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (seriesId: string) =>
      apiFetch<EventSeriesResult>(`/v1/tenants/${tenantId}/event-series/${seriesId}/publish`, {
        method: 'POST',
      }),
    onSuccess: (r) => {
      void qc.invalidateQueries({ queryKey: ['tenant-events', tenantId] });
      void qc.invalidateQueries({ queryKey: ['event-series', tenantId, r.seriesId] });
      for (const ev of r.events) {
        void qc.invalidateQueries({ queryKey: ['event', tenantId, ev.id] });
        if (ev.venueId) void qc.invalidateQueries({ queryKey: ['venue-events', ev.venueId] });
      }
    },
  });
}

/** Cancel every remaining (non-terminal) date of a series at once. */
export function useCancelEventSeries(tenantId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (seriesId: string) =>
      apiFetch<EventSeriesResult>(`/v1/tenants/${tenantId}/event-series/${seriesId}/cancel`, {
        method: 'POST',
      }),
    onSuccess: (r) => {
      void qc.invalidateQueries({ queryKey: ['tenant-events', tenantId] });
      void qc.invalidateQueries({ queryKey: ['event-series', tenantId, r.seriesId] });
      for (const ev of r.events) {
        void qc.invalidateQueries({ queryKey: ['event', tenantId, ev.id] });
        if (ev.venueId) void qc.invalidateQueries({ queryKey: ['venue-events', ev.venueId] });
      }
    },
  });
}

export function useEvent(tenantId: string, eventId: string | null) {
  return useQuery({
    queryKey: ['event', tenantId, eventId],
    queryFn: () => apiFetch<VenueEvent>(`/v1/tenants/${tenantId}/events/${eventId}`),
    enabled: Boolean(tenantId && eventId),
  });
}

/** Consumer registrations for an event (partner-facing). */
export function useEventBookings(tenantId: string, eventId: string) {
  const { user } = useAuth();
  return useQuery({
    queryKey: ['event-bookings', tenantId, eventId],
    queryFn: () =>
      apiFetch<{ rows: EventBooking[] }>(`/v1/tenants/${tenantId}/events/${eventId}/bookings`),
    enabled: Boolean(user) && Boolean(tenantId) && Boolean(eventId),
  });
}

/** Everyone who applied to attend the event (partner-facing). */
export function useEventApplications(tenantId: string, eventId: string) {
  const { user } = useAuth();
  return useQuery({
    queryKey: ['event-applications', tenantId, eventId],
    queryFn: () =>
      apiFetch<EventApplicationList>(`/v1/tenants/${tenantId}/events/${eventId}/applications`),
    enabled: Boolean(user) && Boolean(tenantId) && Boolean(eventId),
  });
}

/** Approve or decline applications; each person whose status changes is emailed. */
export function useDecideApplications(tenantId: string, eventId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: { ids: string[]; decision: 'approved' | 'declined' }) =>
      apiFetch<{ changed: number }>(
        `/v1/tenants/${tenantId}/events/${eventId}/applications/decide`,
        { method: 'POST', body: JSON.stringify(input) },
      ),
    onSuccess: () =>
      void qc.invalidateQueries({ queryKey: ['event-applications', tenantId, eventId] }),
  });
}

export interface CreateEventInput {
  name: string;
  description?: string;
  /** ISO-8601, with tz. Required unless `occurrences` is set. */
  startsAt?: string;
  endsAt?: string;
  /** Ticket tiers (min 1). */
  tiers: TierInput[];
  /** Registration questions consumers answer at booking; omit for none. */
  questions?: EventQuestionInput[];
  /** Per-customer ticket cap for the whole event (all tiers); null/omitted = no limit. */
  maxPerUser?: number | null;
  /** QR ticket rules; null/omitted = disabled. */
  qrTicketConfig?: QrTicketConfig | null;
  /** Where confirmed bookers are sent next; null/omitted = nothing shown. */
  postBookingRedirect?: PostBookingRedirect | null;
  /** Consumer discovery: public (default) / unlisted / access_code. */
  visibility?: EventVisibility;
  /** Required when visibility is 'access_code' and entry is by code. */
  accessCode?: string | null;
  /** Into an invite-only event: 'code' (default) or 'application'. */
  entryMode?: EventEntryMode;
  /** Asked when applying; only for `entryMode` 'application'. */
  applicationQuestions?: EventQuestionInput[];
  /** 2+ dates makes this a recurring series (one draft event per date). */
  occurrences?: OccurrenceInput[];
}

export function useCreateEvent(venueId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: CreateEventInput) =>
      apiFetch<CreateEventResult>(`/v1/venues/${venueId}/events`, {
        method: 'POST',
        body: JSON.stringify(input),
      }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['venue-events', venueId] }),
  });
}

export interface UpdateEventInput {
  name?: string;
  description?: string;
  /** ISO-8601, with tz. */
  startsAt?: string;
  endsAt?: string;
  /** Replace-all ticket tiers (draft only). */
  tiers?: TierInput[];
  /** Replace the sub-events (draft only; a live event uses `useRegroupEvent`). */
  tierGroups?: MembershipTierGroup[];
  /** Set the add-ons (draft only; a live event uses a change request). */
  addOns?: AddOnInput[];
  /** Replace-all registration questions (draft only; [] clears). */
  questions?: EventQuestionInput[];
  /** Re-scope the event: a venue id → venue-scoped; null → standalone. */
  venueId?: string | null;
  /** Standalone address — applied when the event is (or becomes) standalone.
   * Omit lat/lng to have the API derive them from the address (its geocoder). */
  addressJson?: Record<string, unknown>;
  tzName?: string;
  lat?: number | null;
  lng?: number | null;
  coordsPlaceId?: string | null;
  /** Per-customer ticket cap; null clears, omit to leave unchanged. */
  maxPerUser?: number | null;
  /** QR ticket rules; null = disable. Omit to leave unchanged. */
  qrTicketConfig?: QrTicketConfig | null;
  /** Post-booking link; null = remove it. Omit to leave unchanged. */
  postBookingRedirect?: PostBookingRedirect | null;
  /** Consumer discovery — editable on drafts AND published events. */
  visibility?: EventVisibility;
  /** Access code for invite-only events; null clears, omit to leave unchanged. */
  accessCode?: string | null;
  /** Into an invite-only event: 'code' (default) or 'application'. */
  entryMode?: EventEntryMode;
  /** Asked when applying; only for `entryMode` 'application'. */
  applicationQuestions?: EventQuestionInput[];
  /** Published-only: raise tiers' capacity by id (null = unlimited). The API
   *  rejects decreases (`event_capacity_decrease`). */
  tierCapacities?: { tierId: string; capacity: number | null }[];
}

/** PATCH an event. Drafts: any field. Published: only the free live settings —
 *  `maxPerUser`, `tierCapacities`, `description`, `qrTicketConfig`,
 *  `postBookingRedirect`, `questions`.
 *  Anything else is 409 event_not_draft; name/window/location/tiers go through
 *  a change request (see `useCreateEventChangeRequest`). */
export function useUpdateEvent(tenantId: string, venueId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ eventId, input }: { eventId: string; input: UpdateEventInput }) =>
      apiFetch<VenueEventSummary>(`/v1/tenants/${tenantId}/events/${eventId}`, {
        method: 'PATCH',
        body: JSON.stringify(input),
      }),
    onSuccess: (ev) => {
      void qc.invalidateQueries({ queryKey: ['venue-events', venueId] });
      void qc.invalidateQueries({ queryKey: ['event', tenantId, ev.id] });
    },
  });
}

export function usePublishEvent(tenantId: string, venueId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (eventId: string) =>
      apiFetch<VenueEventSummary>(`/v1/tenants/${tenantId}/events/${eventId}/publish`, {
        method: 'POST',
      }),
    onSuccess: (ev) => {
      void qc.invalidateQueries({ queryKey: ['venue-events', venueId] });
      void qc.invalidateQueries({ queryKey: ['tenant-events', tenantId] });
      void qc.invalidateQueries({ queryKey: ['event', tenantId, ev.id] });
    },
  });
}

/**
 * Submit an event for review from the org-scoped Events tab (works for both
 * venue-scoped and standalone events — same backend endpoint as the venue
 * path). Invalidates the tenant-events list the tab renders from.
 */
export function usePublishTenantEvent(tenantId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (eventId: string) =>
      apiFetch<VenueEventSummary>(`/v1/tenants/${tenantId}/events/${eventId}/publish`, {
        method: 'POST',
      }),
    onSuccess: (ev) => {
      void qc.invalidateQueries({ queryKey: ['tenant-events', tenantId] });
      if (ev.venueId) void qc.invalidateQueries({ queryKey: ['venue-events', ev.venueId] });
      void qc.invalidateQueries({ queryKey: ['event', tenantId, ev.id] });
    },
  });
}

/** Cancel an event (API returns 409 event_not_cancellable if already cancelled/rejected). */
export function useCancelEvent(tenantId: string, venueId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (eventId: string) =>
      apiFetch<VenueEventSummary>(`/v1/tenants/${tenantId}/events/${eventId}/cancel`, {
        method: 'POST',
      }),
    onSuccess: (ev) => {
      void qc.invalidateQueries({ queryKey: ['venue-events', venueId] });
      void qc.invalidateQueries({ queryKey: ['tenant-events', tenantId] });
      void qc.invalidateQueries({ queryKey: ['event', tenantId, ev.id] });
    },
  });
}

/**
 * Tenant-scoped variants for the org-scoped Events tab / detail page. The event
 * may be venue-scoped or standalone, so these invalidate the tenant-events list
 * (and the venue list when the event has a venue). The update hook supports
 * re-scoping via `input.venueId` (a venue id, or null for standalone).
 */
export function useUpdateTenantEvent(tenantId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ eventId, input }: { eventId: string; input: UpdateEventInput }) =>
      apiFetch<VenueEventSummary>(`/v1/tenants/${tenantId}/events/${eventId}`, {
        method: 'PATCH',
        body: JSON.stringify(input),
      }),
    onSuccess: (ev) => {
      void qc.invalidateQueries({ queryKey: ['tenant-events', tenantId] });
      if (ev.venueId) void qc.invalidateQueries({ queryKey: ['venue-events', ev.venueId] });
      void qc.invalidateQueries({ queryKey: ['event', tenantId, ev.id] });
    },
  });
}

export function useCancelTenantEvent(tenantId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (eventId: string) =>
      apiFetch<VenueEventSummary>(`/v1/tenants/${tenantId}/events/${eventId}/cancel`, {
        method: 'POST',
      }),
    onSuccess: (ev) => {
      void qc.invalidateQueries({ queryKey: ['tenant-events', tenantId] });
      if (ev.venueId) void qc.invalidateQueries({ queryKey: ['venue-events', ev.venueId] });
      void qc.invalidateQueries({ queryKey: ['event', tenantId, ev.id] });
    },
  });
}

/** End a live event early: it stops selling and leaves consumer listings. */
export function useCompleteTenantEvent(tenantId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (eventId: string) =>
      apiFetch<VenueEventSummary>(`/v1/tenants/${tenantId}/events/${eventId}/complete`, {
        method: 'POST',
      }),
    onSuccess: (ev) => {
      void qc.invalidateQueries({ queryKey: ['tenant-events', tenantId] });
      if (ev.venueId) void qc.invalidateQueries({ queryKey: ['venue-events', ev.venueId] });
      void qc.invalidateQueries({ queryKey: ['event', tenantId, ev.id] });
    },
  });
}

/** A registration the partner took off-platform. */
export interface ExternalRegistrationInput {
  name: string;
  contact?: string;
  note?: string;
  lines: { tierId: string; quantity: number }[];
  /** Text / single-choice answers as strings; multi-select answers as the ticked options. */
  answers?: { questionId: string; answer: string | string[] }[];
}

/**
 * Record an attendee who registered away from circls. Claims seats and enforces
 * required questions exactly like a consumer booking, but writes no payment, so
 * it never reaches a payout.
 */
export function useAddExternalRegistration(tenantId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ eventId, input }: { eventId: string; input: ExternalRegistrationInput }) =>
      apiFetch<{ bookingId: string }>(
        `/v1/tenants/${tenantId}/events/${eventId}/registrations`,
        { method: 'POST', body: JSON.stringify(input) },
      ),
    onSuccess: (_res, { eventId }) => {
      void qc.invalidateQueries({ queryKey: ['event-bookings', tenantId, eventId] });
      void qc.invalidateQueries({ queryKey: ['event', tenantId, eventId] });
    },
  });
}

/** Undo an end: puts a completed event back on sale. Only valid while its end
 *  time is still in the future. */
export function useReopenTenantEvent(tenantId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (eventId: string) =>
      apiFetch<VenueEventSummary>(`/v1/tenants/${tenantId}/events/${eventId}/reopen`, {
        method: 'POST',
      }),
    onSuccess: (ev) => {
      void qc.invalidateQueries({ queryKey: ['tenant-events', tenantId] });
      if (ev.venueId) void qc.invalidateQueries({ queryKey: ['venue-events', ev.venueId] });
      void qc.invalidateQueries({ queryKey: ['event', tenantId, ev.id] });
    },
  });
}

/** Move an event on or off the archive shelf. Partner-side only — consumers
 *  never see the difference. */
export function useArchiveTenantEvent(tenantId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ eventId, archived }: { eventId: string; archived: boolean }) =>
      apiFetch<VenueEventSummary>(
        `/v1/tenants/${tenantId}/events/${eventId}/${archived ? 'archive' : 'unarchive'}`,
        { method: 'POST' },
      ),
    onSuccess: (ev) => {
      void qc.invalidateQueries({ queryKey: ['tenant-events', tenantId] });
      if (ev.venueId) void qc.invalidateQueries({ queryKey: ['venue-events', ev.venueId] });
      void qc.invalidateQueries({ queryKey: ['event', tenantId, ev.id] });
    },
  });
}

/**
 * Set an event's sub-events, and each tier's sub-event and order. Works on a
 * live event too: it changes no price, time, capacity or tier id. `tiers`
 * lists every live tier once, in display order.
 */
export function useRegroupEvent(tenantId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({
      id,
      tierGroups,
      tiers,
    }: {
      id: string;
      tierGroups: MembershipTierGroup[];
      tiers: { id: string; groupKey: string | null }[];
    }) =>
      apiFetch<VenueEvent>(`/v1/tenants/${tenantId}/events/${id}/tier-groups`, {
        method: 'PUT',
        body: JSON.stringify({ tierGroups, tiers }),
      }),
    onSuccess: (_e, { id }) => {
      void qc.invalidateQueries({ queryKey: ['event', tenantId, id] });
      void qc.invalidateQueries({ queryKey: ['tenant-events', tenantId] });
    },
  });
}

// ── Change requests: approval-gated edits to a PUBLISHED event ───────────────
// Name, date/time, location, and ticket tiers change only after circls review;
// the proposal is stored as a change request (one pending per event).

/** A tier row in a change request: `id` = update that live tier in place,
 *  absent = add a new tier; live tiers missing from the set are removals. */
export interface ChangeRequestTierInput extends TierInput {
  id?: string;
}

/** The approval-gated fields. Dates are ISO-8601 with tz. */
export interface EventChangeRequestInput {
  name?: string;
  startsAt?: string;
  endsAt?: string;
  venueId?: string | null;
  addressJson?: Record<string, unknown>;
  lat?: number | null;
  lng?: number | null;
  coordsPlaceId?: string | null;
  tzName?: string;
  tiers?: ChangeRequestTierInput[];
  /** The add-ons as proposed: `id` = update in place, none = add, left out = remove. */
  addOns?: AddOnInput[];
}

export interface EventChangeRequest {
  id: string;
  eventId: string;
  status: 'pending' | 'approved' | 'rejected' | 'withdrawn';
  patch: EventChangeRequestInput;
  /** Reviewer's reject reason (rejected requests only). */
  reason: string | null;
  createdAt: string;
  reviewedAt: string | null;
}

export function useEventChangeRequests(tenantId: string, eventId: string | null) {
  return useQuery({
    queryKey: ['event-change-requests', tenantId, eventId],
    queryFn: () =>
      apiFetch<{ rows: EventChangeRequest[] }>(
        `/v1/tenants/${tenantId}/events/${eventId}/change-requests`,
      ),
    enabled: Boolean(tenantId && eventId),
  });
}

/** Submit a change request. 409 change_request_pending when one is already open. */
export function useCreateEventChangeRequest(tenantId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ eventId, input }: { eventId: string; input: EventChangeRequestInput }) =>
      apiFetch<EventChangeRequest>(`/v1/tenants/${tenantId}/events/${eventId}/change-requests`, {
        method: 'POST',
        body: JSON.stringify(input),
      }),
    onSuccess: (row) => {
      void qc.invalidateQueries({ queryKey: ['event-change-requests', tenantId, row.eventId] });
      if (row.status === 'approved') {
        void qc.invalidateQueries({ queryKey: ['event', tenantId, row.eventId] });
        void qc.invalidateQueries({ queryKey: ['tenant-events', tenantId] });
        void qc.invalidateQueries({ queryKey: ['venue-events'] });
      }
    },
  });
}

/** Withdraw a pending request, freeing the one-pending-per-event slot. */
export function useWithdrawEventChangeRequest(tenantId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ eventId, requestId }: { eventId: string; requestId: string }) =>
      apiFetch<EventChangeRequest>(
        `/v1/tenants/${tenantId}/events/${eventId}/change-requests/${requestId}/withdraw`,
        { method: 'POST' },
      ),
    onSuccess: (row) => {
      void qc.invalidateQueries({ queryKey: ['event-change-requests', tenantId, row.eventId] });
    },
  });
}
