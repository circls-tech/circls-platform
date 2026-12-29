import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useAuth } from '@/lib/firebase/auth_context';
import type { TenantRole } from '@/lib/roles';
import { apiFetch } from './client';
import type {
  MeTenant,
  AdminAuditLogPage,
  AdminChangeRequestDetail,
  AdminChangeRequestListResponse,
  AdminConsumerUsersPage,
  AdminCouponStats,
  AdminEngagementPage,
  AdminEngagementShelf,
  AdminEngagementType,
  AdminFeedbackPage,
  AdminFeedbackView,
  AdminRatingKind,
  AdminListingDetail,
  AdminListingListResponse,
  AdminListingPreview,
  AdminListingType,
  AdminPartnerUsersPage,
  AdminPayoutListPage,
  AdminPaymentSettings,
  InrGateway,
  AdminQuestionFilters,
  AdminQuestionReplyResult,
  AdminQuestionThreadContext,
  AdminQuestionThreadDetail,
  AdminQuestionThreadListPage,
  AdminStats,
  PlatformRevenue,
  RevenueGrouping,
  TenantEarnings,
  TenantPayoutItem,
  TenantItemRevenue,
  AdminSupportIssue,
  AdminSupportIssueFilters,
  AdminEventBillingPatch,
  AdminEventBooking,
  AdminMember,
  AdminVenueBooking,
  AdminRefundPreview,
  AdminRefundResult,
  AdminTenantBillingPatch,
  AdminTenantAutoApprove,
  AdminTenantDeletionCheck,
  AdminTenantDetail,
  AdminTenantEventBillingPage,
  AdminTenantEventScope,
  AdminTenantListPage,
  AdminTenantStatusFilter,
  AdminTenantMembershipItem,
  AdminTenantMembershipShelf,
  AdminTenantVenueItem,
  AdminTenantVenueShelf,
  Coupon,
  QuestionMessageRow,
  QuestionStatus,
  SupportIssueStatus,
  SupportIssuePriority,
  AdminPayoutBreakdown,
  AdminScreenDetail,
  AdminScreenRow,
  AdminScreenSummary,
  SduiApp,
  SduiFlags,
  SduiMinBuild,
  SduiUpdateNotice,
} from './types';

function qs(params: Record<string, string | number | undefined>): string {
  const entries = Object.entries(params).filter(([, v]) => v !== undefined && v !== '');
  if (entries.length === 0) return '';
  const sp = new URLSearchParams();
  for (const [k, v] of entries) sp.set(k, String(v));
  return `?${sp.toString()}`;
}

/**
 * The signed-in member's role on the Circls platform organisation — which
 * admin actions to offer (the API enforces them either way). Null until known.
 */
export function usePlatformRole(): TenantRole | null {
  const { user } = useAuth();
  const { data } = useQuery({
    queryKey: ['me', 'tenants', user?.uid],
    enabled: Boolean(user),
    queryFn: () => apiFetch<MeTenant[]>('/v1/me/tenants'),
  });
  return data?.find((t) => t.isPlatform)?.myRole ?? null;
}

export function useAdminStats() {
  const { user } = useAuth();
  return useQuery({
    queryKey: ['admin', 'stats'],
    enabled: Boolean(user),
    queryFn: () => apiFetch<AdminStats>('/v1/admin/stats'),
  });
}

/**
 * Platform sales in a window. Omitting `from` reaches back to the beginning,
 * which is what the Lifetime preset sends.
 */
export function useAdminRevenue(from: string | null, to: string | null) {
  const { user } = useAuth();
  const qs = new URLSearchParams();
  if (from) qs.set('from', from);
  if (to) qs.set('to', to);
  const suffix = qs.toString() ? `?${qs.toString()}` : '';
  return useQuery({
    queryKey: ['admin', 'revenue', from, to],
    enabled: Boolean(user),
    queryFn: () => apiFetch<PlatformRevenue>(`/v1/admin/revenue${suffix}`),
  });
}

/** One org's sales, grouped by the event, plan or venue that took them. */
export function useAdminTenantRevenue(tenantId: string | null, groupBy: RevenueGrouping) {
  const { user } = useAuth();
  return useQuery({
    queryKey: ['admin', 'tenant', tenantId, 'revenue', groupBy],
    enabled: Boolean(user && tenantId),
    queryFn: () =>
      apiFetch<TenantItemRevenue>(`/v1/admin/tenants/${tenantId}/revenue?groupBy=${groupBy}`),
  });
}

/**
 * One organisation's earnings for a window — the admin-side read of the
 * partner's own Earnings page, from the same service.
 *
 * `enabled` is caller-controlled so the tab only fetches once its period
 * resolves to real bounds; an incomplete custom range must not fire a request.
 */
export function useAdminTenantEarnings(
  tenantId: string | null,
  bounds: { from: string; to: string } | null,
  enabled: boolean,
) {
  const { user } = useAuth();
  return useQuery({
    queryKey: ['admin', 'tenant', tenantId, 'earnings', bounds?.from, bounds?.to],
    enabled: Boolean(user && tenantId && bounds) && enabled,
    queryFn: () =>
      apiFetch<TenantEarnings>(
        `/v1/admin/tenants/${tenantId}/earnings` +
          `?from=${encodeURIComponent(bounds!.from)}&to=${encodeURIComponent(bounds!.to)}`,
      ),
  });
}

export interface AdminTenantFilters {
  /** Name or slug search. */
  q?: string;
  /** Omitted means the API's default, which is active only. */
  status?: AdminTenantStatusFilter;
  minSales30d?: number;
  sort?: 'created_desc' | 'created_asc';
}

export function useAdminTenants(filters: AdminTenantFilters = {}) {
  const { user } = useAuth();
  return useInfiniteQuery({
    queryKey: ['admin', 'tenants', filters],
    enabled: Boolean(user),
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) =>
      apiFetch<AdminTenantListPage>(
        `/v1/admin/tenants${qs({ limit: 50, cursor: pageParam, ...filters })}`,
      ),
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  });
}

export function useAdminTenantDetail(id: string | null) {
  const { user } = useAuth();
  return useQuery({
    queryKey: ['admin', 'tenant', id],
    enabled: Boolean(user && id),
    queryFn: () => apiFetch<AdminTenantDetail>(`/v1/admin/tenants/${id!}`),
  });
}

export function useSuspendTenant() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) =>
      apiFetch<unknown>(`/v1/admin/tenants/${id}/suspend`, { method: 'POST' }),
    onSuccess: (_data, id) => {
      void qc.invalidateQueries({ queryKey: ['admin', 'tenants'] });
      void qc.invalidateQueries({ queryKey: ['admin', 'tenant', id] });
      void qc.invalidateQueries({ queryKey: ['admin', 'stats'] });
    },
  });
}

/** What deleting the org would leave behind; read when the Delete panel opens. */
export function useTenantDeletionCheck(id: string, enabled: boolean) {
  const { user } = useAuth();
  return useQuery({
    queryKey: ['admin', 'tenant', id, 'deletion-check'],
    enabled: Boolean(user && id) && enabled,
    // Counted fresh each time the panel opens: bookings move.
    staleTime: 0,
    queryFn: () => apiFetch<AdminTenantDeletionCheck>(`/v1/admin/tenants/${id}/deletion-check`),
  });
}

/** DELETE /v1/admin/tenants/:id — delete a suspended org (a tombstone; records stay). */
export function useDeleteTenant() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => apiFetch<unknown>(`/v1/admin/tenants/${id}`, { method: 'DELETE' }),
    onSuccess: (_data, id) => {
      void qc.invalidateQueries({ queryKey: ['admin', 'tenants'] });
      void qc.invalidateQueries({ queryKey: ['admin', 'tenant', id] });
      void qc.invalidateQueries({ queryKey: ['admin', 'stats'] });
    },
  });
}

/** PATCH /v1/admin/tenants/:id/catalog — hide an org from consumers (demo / test orgs). */
export function useSetTenantCatalogHidden() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, hidden }: { id: string; hidden: boolean }) =>
      apiFetch<unknown>(`/v1/admin/tenants/${id}/catalog`, {
        method: 'PATCH',
        body: JSON.stringify({ hiddenFromCatalog: hidden }),
      }),
    onSuccess: (_data, { id }) => {
      void qc.invalidateQueries({ queryKey: ['admin', 'tenants'] });
      void qc.invalidateQueries({ queryKey: ['admin', 'tenant', id] });
    },
  });
}

/** Ticks or unticks the named aspects; the ones left out keep their value. */
export function useSetTenantListingApproval() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, patch }: { id: string; patch: Partial<AdminTenantAutoApprove> }) =>
      apiFetch<{ autoApprove: AdminTenantAutoApprove }>(`/v1/admin/tenants/${id}/listing-approval`, {
        method: 'PATCH',
        body: JSON.stringify(patch),
      }),
    onSuccess: (_data, { id }) => {
      void qc.invalidateQueries({ queryKey: ['admin', 'tenant', id] });
    },
  });
}

export function useReactivateTenant() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) =>
      apiFetch<unknown>(`/v1/admin/tenants/${id}/reactivate`, { method: 'POST' }),
    onSuccess: (_data, id) => {
      void qc.invalidateQueries({ queryKey: ['admin', 'tenants'] });
      void qc.invalidateQueries({ queryKey: ['admin', 'tenant', id] });
      void qc.invalidateQueries({ queryKey: ['admin', 'stats'] });
    },
  });
}

// ── Tenant billing knobs ──────────────────────────────────────────────────────

export function useUpdateTenantBilling() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (args: { id: string; patch: AdminTenantBillingPatch }) =>
      apiFetch<unknown>(`/v1/admin/tenants/${args.id}/billing`, {
        method: 'PATCH',
        body: JSON.stringify(args.patch),
      }),
    onSuccess: (_data, args) => {
      void qc.invalidateQueries({ queryKey: ['admin', 'tenant', args.id] });
      // The list shows the commission-free period.
      void qc.invalidateQueries({ queryKey: ['admin', 'tenants'] });
    },
  });
}

export function useAdminTenantEvents(
  tenantId: string | null,
  scope: AdminTenantEventScope = 'active',
) {
  const { user } = useAuth();
  return useInfiniteQuery({
    queryKey: ['admin', 'tenant', tenantId, 'events', scope],
    enabled: Boolean(user && tenantId),
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) =>
      apiFetch<AdminTenantEventBillingPage>(
        `/v1/admin/tenants/${tenantId!}/events${qs({ limit: 50, cursor: pageParam, scope })}`,
      ),
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  });
}

/** `?q=` for a list narrowed to one customer; nothing for an empty search. */
function searchQuery(q: string): string {
  return q.trim() ? `?${new URLSearchParams({ q: q.trim() }).toString()}` : '';
}

/** An event's registrations (those matching `q`), with whether each one has
 *  been paid out. */
export function useAdminEventBookings(eventId: string, q: string) {
  const { user } = useAuth();
  return useQuery({
    queryKey: ['admin', 'event-bookings', eventId, q.trim()],
    enabled: Boolean(user && eventId),
    queryFn: () =>
      apiFetch<{ rows: AdminEventBooking[] }>(
        `/v1/admin/events/${eventId}/bookings${searchQuery(q)}`,
      ),
  });
}

/** A venue's court bookings in a window of instants; null while none is chosen. */
export function useAdminVenueBookings(
  venueId: string,
  window: { from: string; to: string } | null,
) {
  const { user } = useAuth();
  return useQuery({
    queryKey: ['admin', 'venue-bookings', venueId, window?.from, window?.to],
    enabled: Boolean(user && venueId && window),
    queryFn: () =>
      apiFetch<{ rows: AdminVenueBooking[] }>(
        `/v1/admin/venues/${venueId}/bookings?${new URLSearchParams(window ?? {}).toString()}`,
      ),
  });
}

/** A plan's members (those matching `q`), with whether each one's payment has
 *  been paid out. */
export function useAdminMembershipMembers(membershipId: string, q: string) {
  const { user } = useAuth();
  return useQuery({
    queryKey: ['admin', 'membership-members', membershipId, q.trim()],
    enabled: Boolean(user && membershipId),
    queryFn: () =>
      apiFetch<{ rows: AdminMember[] }>(
        `/v1/admin/memberships/${membershipId}/members${searchQuery(q)}`,
      ),
  });
}

/** What refunding a customer would return right now; never cached. */
export function useAdminRefundPreview(bookingId: string) {
  const { user } = useAuth();
  return useQuery({
    queryKey: ['admin', 'refund-preview', bookingId],
    enabled: Boolean(user && bookingId),
    staleTime: 0,
    gcTime: 0,
    queryFn: () => apiFetch<AdminRefundPreview>(`/v1/admin/bookings/${bookingId}/refund-preview`),
  });
}

/** Cancel and refund a customer in full, paid out to the partner or not. */
export function useAdminRefundBooking() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (args: { bookingId: string; reason: string }) =>
      apiFetch<AdminRefundResult>(`/v1/admin/bookings/${args.bookingId}/refund`, {
        method: 'POST',
        body: JSON.stringify({ reason: args.reason }),
      }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['admin', 'event-bookings'] });
      void qc.invalidateQueries({ queryKey: ['admin', 'venue-bookings'] });
      void qc.invalidateQueries({ queryKey: ['admin', 'membership-members'] });
      // Sales, earnings and payout breakdowns all net the refund.
      void qc.invalidateQueries({ queryKey: ['admin', 'tenant'] });
      void qc.invalidateQueries({ queryKey: ['admin', 'payouts'] });
    },
  });
}

export function useAdminTenantVenues(
  tenantId: string | null,
  shelf: AdminTenantVenueShelf = 'active',
) {
  const { user } = useAuth();
  return useQuery({
    queryKey: ['admin', 'tenant', tenantId, 'venues', shelf],
    enabled: Boolean(user && tenantId),
    queryFn: () =>
      apiFetch<AdminTenantVenueItem[]>(`/v1/admin/tenants/${tenantId!}/venues${qs({ shelf })}`),
  });
}

export function useAdminTenantMemberships(
  tenantId: string | null,
  shelf: AdminTenantMembershipShelf = 'active',
) {
  const { user } = useAuth();
  return useQuery({
    queryKey: ['admin', 'tenant', tenantId, 'memberships', shelf],
    enabled: Boolean(user && tenantId),
    queryFn: () =>
      apiFetch<AdminTenantMembershipItem[]>(
        `/v1/admin/tenants/${tenantId!}/memberships${qs({ shelf })}`,
      ),
  });
}

export function useUpdateEventBilling() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (args: { eventId: string; tenantId: string; patch: AdminEventBillingPatch }) =>
      apiFetch<unknown>(`/v1/admin/events/${args.eventId}/billing`, {
        method: 'PATCH',
        body: JSON.stringify(args.patch),
      }),
    onSuccess: (_data, args) => {
      void qc.invalidateQueries({ queryKey: ['admin', 'tenant', args.tenantId, 'events'] });
      // The detail counts events charging commission, for the waiver warning.
      void qc.invalidateQueries({ queryKey: ['admin', 'tenant', args.tenantId], exact: true });
    },
  });
}

// ── User reports ──────────────────────────────────────────────────────────────

export interface AdminUserReportFilters {
  q?: string;
  /** ISO instant; only rows created at/after it ("new since…"). */
  since?: string;
}

export function useAdminConsumerUsers(filters: AdminUserReportFilters) {
  const { user } = useAuth();
  return useInfiniteQuery({
    queryKey: ['admin', 'users', 'consumers', filters],
    enabled: Boolean(user),
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) =>
      apiFetch<AdminConsumerUsersPage>(
        `/v1/admin/users/consumers${qs({ limit: 50, cursor: pageParam, ...filters })}`,
      ),
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  });
}

export function useAdminPartnerUsers(filters: AdminUserReportFilters) {
  const { user } = useAuth();
  return useInfiniteQuery({
    queryKey: ['admin', 'users', 'partners', filters],
    enabled: Boolean(user),
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) =>
      apiFetch<AdminPartnerUsersPage>(
        `/v1/admin/users/partners${qs({ limit: 50, cursor: pageParam, ...filters })}`,
      ),
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  });
}

export interface AdminEngagementFilters {
  type: AdminEngagementType;
  /** Listing or organiser name. */
  q?: string;
  /** ISO instant; count only activity at/after it. */
  since?: string;
  /** Omitted means the API's default, which is active only. */
  shelf?: AdminEngagementShelf | 'all';
}

export function useAdminEngagement(filters: AdminEngagementFilters) {
  const { user } = useAuth();
  return useInfiniteQuery({
    queryKey: ['admin', 'engagement', filters],
    enabled: Boolean(user),
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) =>
      apiFetch<AdminEngagementPage>(`/v1/admin/engagement${qs({ limit: 50, cursor: pageParam, ...filters })}`),
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  });
}

export interface AdminFeedbackFilters {
  view: AdminFeedbackView;
  /** Ratings only: one kind, or all three when omitted. */
  kind?: AdminRatingKind;
}

/** The Feedback report: ratings, the website surveys and the event-type poll. */
export function useAdminFeedback(filters: AdminFeedbackFilters) {
  const { user } = useAuth();
  return useInfiniteQuery({
    queryKey: ['admin', 'feedback', filters],
    enabled: Boolean(user),
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) =>
      apiFetch<AdminFeedbackPage>(`/v1/admin/feedback${qs({ limit: 50, cursor: pageParam, ...filters })}`),
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  });
}

export interface AdminAuditLogFilters {
  /** Free text: organisation name/slug, person name/email/phone, or
   *  event/venue/membership name. */
  q?: string;
  tenantId?: string;
  actorUserId?: string;
  entityType?: string;
  entityId?: string;
  action?: string;
  since?: string;
  until?: string;
}

/** Also serves tenant views with a fixed tenantId. Admins use this route
 *  because the partner audit endpoint requires membership of that tenant. */
export function useAdminAuditLog(filters: AdminAuditLogFilters) {
  const { user } = useAuth();
  return useInfiniteQuery({
    queryKey: ['admin', 'audit-log', filters],
    enabled: Boolean(user),
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) =>
      apiFetch<AdminAuditLogPage>(
        `/v1/admin/audit-log${qs({ limit: 50, cursor: pageParam, ...filters })}`,
      ),
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  });
}

/** What a payout was for: split by item and by customer. */
export function useAdminPayoutBreakdown(payoutId: string | null) {
  const { user } = useAuth();
  return useQuery({
    queryKey: ['admin', 'payout-breakdown', payoutId],
    enabled: Boolean(user && payoutId),
    queryFn: () => apiFetch<AdminPayoutBreakdown>(`/v1/admin/payouts/${payoutId!}/breakdown`),
  });
}

export function useAdminPayouts(status?: 'pending' | 'paid') {
  const { user } = useAuth();
  return useInfiniteQuery({
    queryKey: ['admin', 'payouts', status ?? ''],
    enabled: Boolean(user),
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) =>
      apiFetch<AdminPayoutListPage>(
        `/v1/admin/payouts${qs({ limit: 50, cursor: pageParam, status })}`,
      ),
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  });
}

/** One organisation's payout lines — what each payout paid for, per item. */
export function useAdminTenantPayoutItems(tenantId: string | null, status?: 'pending' | 'paid') {
  const { user } = useAuth();
  return useQuery({
    queryKey: ['admin', 'payouts', 'items', tenantId, status ?? ''],
    enabled: Boolean(user && tenantId),
    queryFn: () =>
      apiFetch<{ rows: TenantPayoutItem[] }>(
        `/v1/admin/tenants/${tenantId}/payout-items${qs({ status })}`,
      ),
  });
}

/** Settle ONE payout line, leaving the rest of its week outstanding. */
export function useExecutePayoutItem() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (args: { id: string; reference: string; note?: string }) =>
      apiFetch<unknown>(`/v1/admin/payout-items/${args.id}/execute`, {
        method: 'POST',
        body: JSON.stringify({ reference: args.reference, note: args.note }),
      }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['admin', 'payouts'] });
      // The Paid out column is derived from paid lines, so it has to refetch.
      void qc.invalidateQueries({ queryKey: ['admin', 'tenant'] });
    },
  });
}

export function useExecutePayout() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (args: { id: string; reference: string; note?: string }) =>
      apiFetch<unknown>(`/v1/admin/payouts/${args.id}/execute`, {
        method: 'POST',
        body: JSON.stringify({ reference: args.reference, note: args.note }),
      }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['admin', 'payouts'] });
      // Paying a payout moves the Earnings tab's "Paid out" column, which is
      // derived from the paid payouts — refetch it or the tab keeps showing
      // the figure from before the transfer.
      void qc.invalidateQueries({ queryKey: ['admin', 'tenant'] });
    },
  });
}

/** Where new INR checkouts go, and the automatic failover's state. */
export function useAdminPaymentSettings() {
  const { user } = useAuth();
  return useQuery({
    queryKey: ['admin', 'payment-settings'],
    enabled: Boolean(user),
    queryFn: () => apiFetch<AdminPaymentSettings>('/v1/admin/payment-settings'),
    // The failover can trip at any moment: keep the page current.
    refetchInterval: 30_000,
  });
}

/** Send new INR checkouts to Razorpay or Cashfree. */
export function useSetInrGateway() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (inrGateway: InrGateway) =>
      apiFetch<AdminPaymentSettings>('/v1/admin/payment-settings', {
        method: 'PUT',
        body: JSON.stringify({ inrGateway }),
      }),
    onSuccess: (settings) => qc.setQueryData(['admin', 'payment-settings'], settings),
  });
}

/** End an automatic failover early: the next INR checkout tries Cashfree again. */
export function useClearInrFailover() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () =>
      apiFetch<AdminPaymentSettings>('/v1/admin/payment-settings/failover/clear', {
        method: 'POST',
      }),
    onSuccess: (settings) => qc.setQueryData(['admin', 'payment-settings'], settings),
  });
}

/** Run weekly payout reconciliation on demand (idempotent server-side). */
export function useReconcilePayouts() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () =>
      apiFetch<{ inserted: number }>('/v1/admin/payouts/reconcile', { method: 'POST' }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['admin', 'payouts'] });
    },
  });
}

/**
 * Listing review queue (subproject B). `type` is required by the backend;
 * `status` defaults to pending_review server-side. No cursor pagination —
 * the endpoint returns up to 200 rows, so a plain useQuery is enough.
 */
export function useAdminListings(type: AdminListingType | null, status?: string) {
  const { user } = useAuth();
  return useQuery({
    queryKey: ['admin', 'listings', type, status ?? ''],
    enabled: Boolean(user && type),
    queryFn: () =>
      apiFetch<AdminListingListResponse>(`/v1/admin/listings${qs({ type: type!, status })}`),
  });
}

export function useAdminListingDetail(type: AdminListingType | null, id: string | null) {
  const { user } = useAuth();
  return useQuery({
    queryKey: ['admin', 'listing-detail', type, id],
    enabled: Boolean(user && type && id),
    queryFn: () => apiFetch<AdminListingDetail>(`/v1/admin/listings/${type!}/${id!}`),
  });
}

export function useApproveListing() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (args: { type: AdminListingType; id: string }) =>
      apiFetch<{ id: string; status: string }>(
        `/v1/admin/listings/${args.type}/${args.id}/approve`,
        { method: 'POST' },
      ),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['admin', 'listings'] });
    },
  });
}

/**
 * A "see it as a customer" link for a listing in the queue: the consumer
 * site's own page for it, readable there before approval. Minted fresh each
 * time a preview opens — the link expires on its own.
 */
export function useCreateListingPreview() {
  return useMutation({
    mutationFn: (args: { type: AdminListingType; id: string }) =>
      apiFetch<AdminListingPreview>(`/v1/admin/listings/${args.type}/${args.id}/preview`, {
        method: 'POST',
      }),
  });
}

export function useRejectListing() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (args: { type: AdminListingType; id: string; reason?: string }) =>
      apiFetch<{ id: string; status: string }>(
        `/v1/admin/listings/${args.type}/${args.id}/reject`,
        { method: 'POST', body: JSON.stringify({ reason: args.reason }) },
      ),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['admin', 'listings'] });
    },
  });
}

/**
 * Event change requests — a partner's proposed edits to a published event's
 * protected fields, reviewed by the same team as listings.
 */
export function useAdminChangeRequests() {
  const { user } = useAuth();
  return useQuery({
    queryKey: ['admin', 'change-requests'],
    enabled: Boolean(user),
    queryFn: () => apiFetch<AdminChangeRequestListResponse>('/v1/admin/change-requests'),
  });
}

export function useAdminChangeRequestDetail(id: string | null) {
  const { user } = useAuth();
  return useQuery({
    queryKey: ['admin', 'change-request', id],
    enabled: Boolean(user && id),
    queryFn: () => apiFetch<AdminChangeRequestDetail>(`/v1/admin/change-requests/${id!}`),
  });
}

export function useApproveChangeRequest() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (args: { id: string }) =>
      apiFetch<{ id: string; status: string }>(`/v1/admin/change-requests/${args.id}/approve`, {
        method: 'POST',
      }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['admin', 'change-requests'] });
    },
  });
}

export function useRejectChangeRequest() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (args: { id: string; reason?: string }) =>
      apiFetch<{ id: string; status: string }>(`/v1/admin/change-requests/${args.id}/reject`, {
        method: 'POST',
        body: JSON.stringify({ reason: args.reason }),
      }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['admin', 'change-requests'] });
    },
  });
}

// ── Support issues ────────────────────────────────────────────────────────────

export function useAdminSupportIssues(filters: AdminSupportIssueFilters = {}) {
  const { user } = useAuth();
  return useQuery({
    queryKey: ['admin', 'support-issues', filters.source ?? '', filters.category ?? '', filters.status ?? ''],
    enabled: Boolean(user),
    queryFn: () =>
      apiFetch<AdminSupportIssue[]>(
        `/v1/admin/support-issues${qs({
          source: filters.source,
          category: filters.category,
          status: filters.status,
        })}`,
      ),
  });
}

export function useUpdateSupportIssue() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, status, priority }: { id: string; status?: SupportIssueStatus; priority?: SupportIssuePriority }) =>
      apiFetch<AdminSupportIssue>(`/v1/admin/support-issues/${id}`, {
        method: 'PATCH',
        body: JSON.stringify({ status, priority }),
      }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['admin', 'support-issues'] }),
  });
}

// ── Questions (consumer support threads) ──────────────────────────────────────

export function useAdminQuestions(filters: AdminQuestionFilters = {}) {
  const { user } = useAuth();
  const { archived, ...rest } = filters;
  return useInfiniteQuery({
    queryKey: ['admin', 'questions', filters],
    enabled: Boolean(user),
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) =>
      apiFetch<AdminQuestionThreadListPage>(
        `/v1/admin/questions${qs({
          limit: 50,
          cursor: pageParam,
          ...rest,
          // Server default is the active view; only the archived view is opt-in.
          ...(archived ? { archived: 'true' } : {}),
        })}`,
      ),
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  });
}

export function useAdminQuestionThread(threadId: string | null) {
  const { user } = useAuth();
  return useQuery({
    queryKey: ['admin', 'question', threadId],
    enabled: Boolean(user && threadId),
    queryFn: () => apiFetch<AdminQuestionThreadDetail>(`/v1/admin/questions/${threadId!}`),
  });
}

/**
 * Resolver context for a thread: who the asker is (contact details included),
 * the pinned booking, cross-tenant bookings/memberships/prior threads, recent
 * consumer activity and historical support issues.
 */
export function useAdminQuestionContext(threadId: string | null) {
  const { user } = useAuth();
  return useQuery({
    queryKey: ['admin', 'question-context', threadId],
    enabled: Boolean(user && threadId),
    queryFn: () =>
      apiFetch<AdminQuestionThreadContext>(`/v1/admin/questions/${threadId!}/context`),
  });
}

export function useAdminReplyToQuestion() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (args: { threadId: string; body: string }) =>
      apiFetch<AdminQuestionReplyResult>(`/v1/admin/questions/${args.threadId}/messages`, {
        method: 'POST',
        body: JSON.stringify({ body: args.body }),
      }),
    onSuccess: (_data, args) => {
      void qc.invalidateQueries({ queryKey: ['admin', 'question', args.threadId] });
      void qc.invalidateQueries({ queryKey: ['admin', 'questions'] });
    },
  });
}

export function useUpdateAdminQuestion() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (args: { threadId: string; status: QuestionStatus }) =>
      apiFetch<AdminQuestionThreadDetail['thread']>(`/v1/admin/questions/${args.threadId}`, {
        method: 'PATCH',
        body: JSON.stringify({ status: args.status }),
      }),
    onSuccess: (_data, args) => {
      void qc.invalidateQueries({ queryKey: ['admin', 'question', args.threadId] });
      void qc.invalidateQueries({ queryKey: ['admin', 'questions'] });
    },
  });
}

/**
 * Archive or unarchive a whole thread. Archived threads vanish from every
 * consumer surface (the asker included); staff keep access. Circls can always
 * unarchive — including org archives.
 */
export function useArchiveAdminQuestion() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (args: { threadId: string; action: 'archive' | 'unarchive' }) =>
      apiFetch<AdminQuestionThreadDetail['thread']>(
        `/v1/admin/questions/${args.threadId}/${args.action}`,
        { method: 'POST' },
      ),
    onSuccess: (_data, args) => {
      void qc.invalidateQueries({ queryKey: ['admin', 'question', args.threadId] });
      void qc.invalidateQueries({ queryKey: ['admin', 'questions'] });
    },
  });
}

export function useHideQuestionMessage() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (args: { threadId: string; messageId: string }) =>
      apiFetch<QuestionMessageRow>(
        `/v1/admin/questions/${args.threadId}/messages/${args.messageId}/hide`,
        { method: 'POST' },
      ),
    onSuccess: (_data, args) => {
      void qc.invalidateQueries({ queryKey: ['admin', 'question', args.threadId] });
      void qc.invalidateQueries({ queryKey: ['admin', 'questions'] });
    },
  });
}

export function useUnhideQuestionMessage() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (args: { threadId: string; messageId: string }) =>
      apiFetch<QuestionMessageRow>(
        `/v1/admin/questions/${args.threadId}/messages/${args.messageId}/unhide`,
        { method: 'POST' },
      ),
    onSuccess: (_data, args) => {
      void qc.invalidateQueries({ queryKey: ['admin', 'question', args.threadId] });
      void qc.invalidateQueries({ queryKey: ['admin', 'questions'] });
    },
  });
}

// ── Coupons ───────────────────────────────────────────────────────────────────

export function useAdminCoupons() {
  const { user } = useAuth();
  return useQuery({
    queryKey: ['admin', 'coupons'],
    enabled: Boolean(user),
    queryFn: () => apiFetch<Coupon[]>('/v1/admin/coupons'),
  });
}

export function useAdminCouponStats() {
  const { user } = useAuth();
  return useQuery({
    queryKey: ['admin', 'coupon-stats'],
    enabled: Boolean(user),
    queryFn: () => apiFetch<AdminCouponStats>('/v1/admin/coupons/stats'),
  });
}

export interface AdminCreateCouponBody {
  code: string;
  description?: string;
  scopeType: 'org' | 'venue' | 'event' | 'arena' | 'membership';
  scopeId?: string;
  discountType: 'percent' | 'fixed';
  discountValue: number;
  maxDiscountPaise?: number;
  minOrderPaise?: number;
  visibility?: 'public' | 'private';
  validFrom?: string;
  validUntil?: string;
  maxRedemptions?: number;
  perUserLimit?: number;
}

export function useCreateAdminCoupon() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: AdminCreateCouponBody) =>
      apiFetch<Coupon>('/v1/admin/coupons', { method: 'POST', body: JSON.stringify(body) }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['admin', 'coupons'] }),
  });
}

/** Mirrors the API's PATCH body — everything editable after creation. */
export interface AdminUpdateCouponPatch {
  description?: string | null;
  minOrderPaise?: number | null;
  maxDiscountPaise?: number | null;
  visibility?: 'public' | 'private';
  validFrom?: string | null;
  validUntil?: string | null;
  maxRedemptions?: number | null;
  perUserLimit?: number | null;
  status?: 'active' | 'paused' | 'expired';
}

export function useUpdateAdminCoupon() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (args: { id: string; patch: AdminUpdateCouponPatch }) =>
      apiFetch<Coupon>(`/v1/admin/coupons/${args.id}`, { method: 'PATCH', body: JSON.stringify(args.patch) }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['admin', 'coupons'] }),
  });
}

export function useDeleteAdminCoupon() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => apiFetch<void>(`/v1/admin/coupons/${id}`, { method: 'DELETE' }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['admin', 'coupons'] }),
  });
}

// ── Server-driven UI (admin → Screens) ──────────────────────────────────────

export function useAdminScreens(app: SduiApp) {
  const { user } = useAuth();
  return useQuery({
    queryKey: ['admin', 'screens', app],
    enabled: Boolean(user),
    queryFn: () => apiFetch<{ screens: AdminScreenSummary[] }>(`/v1/admin/screens${qs({ app })}`),
  });
}

export function useAdminScreenDetail(app: SduiApp, key: string | null) {
  const { user } = useAuth();
  return useQuery({
    queryKey: ['admin', 'screens', app, key],
    enabled: Boolean(user) && Boolean(key),
    queryFn: () => apiFetch<AdminScreenDetail>(`/v1/admin/screens/${app}/${key}`),
    // A new screen has no rows yet: the editor starts from a blank draft.
    retry: false,
  });
}

export function useAdminScreenVersion(app: SduiApp, key: string, version: number | null) {
  const { user } = useAuth();
  return useQuery({
    queryKey: ['admin', 'screens', app, key, 'version', version],
    enabled: Boolean(user) && version !== null,
    queryFn: () => apiFetch<AdminScreenRow>(`/v1/admin/screens/${app}/${key}/versions/${version}`),
  });
}

function useScreenMutation<TArgs, TResult>(
  app: SduiApp,
  key: string,
  run: (args: TArgs) => Promise<TResult>,
) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: run,
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['admin', 'screens', app, key] });
      void qc.invalidateQueries({ queryKey: ['admin', 'screens', app] });
    },
  });
}

export function useSaveScreenDraft(app: SduiApp, key: string) {
  return useScreenMutation(app, key, (args: { body: unknown; minBuild?: SduiMinBuild; note?: string }) =>
    apiFetch<AdminScreenRow>(`/v1/admin/screens/${app}/${key}/draft`, {
      method: 'PUT',
      body: JSON.stringify(args),
    }),
  );
}

export function usePublishScreen(app: SduiApp, key: string) {
  return useScreenMutation(app, key, () =>
    apiFetch<AdminScreenRow>(`/v1/admin/screens/${app}/${key}/publish`, { method: 'POST' }),
  );
}

export function useRollbackScreen(app: SduiApp, key: string) {
  return useScreenMutation(app, key, (version: number) =>
    apiFetch<AdminScreenRow>(`/v1/admin/screens/${app}/${key}/rollback`, {
      method: 'POST',
      body: JSON.stringify({ version }),
    }),
  );
}

export function useDeleteScreenDraft(app: SduiApp, key: string) {
  return useScreenMutation(app, key, () =>
    apiFetch<void>(`/v1/admin/screens/${app}/${key}/draft`, { method: 'DELETE' }),
  );
}

export function useSduiFlags(app: SduiApp) {
  const { user } = useAuth();
  return useQuery({
    queryKey: ['admin', 'sdui-flags', app],
    enabled: Boolean(user),
    queryFn: () => apiFetch<{ app: SduiApp; flags: SduiFlags }>(`/v1/admin/screens/${app}/flags`),
  });
}

/** Replace the whole flag map for an app. */
export function useSetSduiFlags(app: SduiApp) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (flags: SduiFlags) =>
      apiFetch<{ app: SduiApp; flags: SduiFlags }>(`/v1/admin/screens/${app}/flags`, {
        method: 'PUT',
        body: JSON.stringify({ flags }),
      }),
    onSuccess: (res) => qc.setQueryData(['admin', 'sdui-flags', app], res),
  });
}

export function useSduiUpdateNotice(app: SduiApp) {
  const { user } = useAuth();
  return useQuery({
    queryKey: ['admin', 'sdui-update', app],
    enabled: Boolean(user),
    queryFn: () => apiFetch<{ app: SduiApp; update: SduiUpdateNotice | null }>(`/v1/admin/screens/${app}/update`),
  });
}

/** Set, or with null clear, the app's update notice. */
export function useSetSduiUpdateNotice(app: SduiApp) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (update: SduiUpdateNotice | null) =>
      apiFetch<{ app: SduiApp; update: SduiUpdateNotice | null }>(`/v1/admin/screens/${app}/update`, {
        method: 'PUT',
        body: JSON.stringify({ update }),
      }),
    onSuccess: (res) => qc.setQueryData(['admin', 'sdui-update', app], res),
  });
}
