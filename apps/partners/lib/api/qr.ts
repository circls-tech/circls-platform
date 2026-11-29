import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useAuth } from '@/lib/firebase/auth_context';
import {
  type CheckInCandidate,
  type CheckInSubject,
  eventCandidates,
  memberCandidates,
  overlapsDay,
  slotCandidates,
} from '@/lib/checkin/candidates';
import { browserTz, dayBoundsInTz } from '@/lib/time';
import { apiFetch } from './client';
import type {
  BookingListItem,
  EventBooking,
  Membership,
  MembershipPurchase,
  QrScanResult,
  Venue,
  VenueEventSummary,
} from './types';

/**
 * The pass to validate: the opaque `code` carried by the customer's QR (or
 * typed in by staff), or — when staff found the person by name — the booking
 * or membership the pass was issued for.
 */
export type ValidateQrTicketInput = ({ code: string } | CheckInSubject) & {
  /** false = peek without spending a scan (server defaults to true). */
  consume?: boolean;
};

/**
 * Door check-in: validate (and by default consume) a QR ticket. Any member of
 * the tenant can scan; codes and ids from other tenants read as not_found.
 * The scan result itself is transient, shown once to door staff — but a spent
 * scan moves a registration's check-in count, so those lists are refreshed.
 */
export function useValidateQrTicket(tenantId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: ValidateQrTicketInput) =>
      apiFetch<QrScanResult>(`/v1/tenants/${tenantId}/qr-tickets/validate`, {
        method: 'POST',
        body: JSON.stringify(input),
      }),
    onSuccess: (res, input) => {
      if (res.outcome !== 'valid' || input.consume === false) return;
      void qc.invalidateQueries({ queryKey: ['event-bookings', tenantId] });
      void qc.invalidateQueries({ queryKey: ['check-in-candidates', tenantId] });
    },
  });
}

/** Everyone the lookup can find, and the sources it could not load. */
export interface CheckInCandidateIndex {
  all: CheckInCandidate[];
  /** In words — "venues", "some members of Gold" — so the page can say who is
   *  missing instead of quietly finding fewer people. */
  failed: string[];
}

/**
 * Builds the "Find by name" index from the three catalogues, each narrowed to
 * today:
 *
 * - active venues → their bookings whose slots fall today (in the venue's zone);
 * - live or ended events on the working shelf whose window overlaps today →
 *   their registrations;
 * - active plans → their active members.
 *
 * Each source loads independently; one failing does not take the others down.
 * People holding something without QR tickets still appear — the server
 * answers `not_found` for them, which the result card words.
 */
async function loadCheckInCandidates(tenantId: string): Promise<CheckInCandidateIndex> {
  const all: CheckInCandidate[] = [];
  const failed: string[] = [];

  async function guard(source: string, load: () => Promise<void>) {
    try {
      await load();
    } catch {
      failed.push(source);
    }
  }

  await Promise.all([
    guard('venue bookings', async () => {
      const venues = await apiFetch<Venue[]>(`/v1/tenants/${tenantId}/venues`);
      await Promise.all(
        venues
          .filter((v) => v.status === 'active')
          .map(async (venue) => {
            const day = dayBoundsInTz('today', venue.tzName);
            const qs = new URLSearchParams({ from: day.from, to: day.to });
            const rows = await apiFetch<BookingListItem[]>(
              `/v1/venues/${venue.id}/bookings?${qs.toString()}`,
            );
            all.push(...slotCandidates(venue, rows));
          }),
      );
    }),
    guard('event registrations', async () => {
      const events = await apiFetch<VenueEventSummary[]>(`/v1/tenants/${tenantId}/events`);
      // An ended event keeps its passes valid, so stragglers are still let in.
      const today = events.filter(
        (e) =>
          (e.status === 'published' || e.status === 'completed') &&
          overlapsDay(e, dayBoundsInTz('today', e.tzName ?? browserTz())),
      );
      await Promise.all(
        today.map(async (event) => {
          const { rows } = await apiFetch<{ rows: EventBooking[] }>(
            `/v1/tenants/${tenantId}/events/${event.id}/bookings`,
          );
          all.push(...eventCandidates(event, rows));
        }),
      );
    }),
    guard('members', async () => {
      const plans = await apiFetch<Membership[]>(`/v1/tenants/${tenantId}/memberships`);
      await Promise.all(
        plans
          .filter((p) => p.status === 'active')
          .map(async (plan) => {
            const page = await apiFetch<{ rows: MembershipPurchase[]; limit: number }>(
              `/v1/tenants/${tenantId}/memberships/${plan.id}/purchases?status=active`,
            );
            // One page is all the endpoint gives. A plan past the row limit has
            // members the index cannot see, which the page must say rather than
            // quietly finding nobody.
            if (page.rows.length >= page.limit) failed.push(`some members of ${plan.name}`);
            all.push(...memberCandidates(plan, page.rows));
          }),
      );
    }),
  ]);

  return { all, failed };
}

/**
 * The "Find by name" index. Loaded once the lookup is first used (`enabled`),
 * not on every scan that lands on the Check-in page, then filtered in memory
 * as staff type — no request per keystroke.
 */
export function useCheckInCandidates(tenantId: string, enabled: boolean) {
  const { user } = useAuth();
  return useQuery({
    queryKey: ['check-in-candidates', tenantId],
    queryFn: () => loadCheckInCandidates(tenantId),
    enabled: Boolean(user) && Boolean(tenantId) && enabled,
    // A desk session reuses it between guests; a booking taken a minute ago
    // still shows up without a reload.
    staleTime: 60_000,
  });
}
