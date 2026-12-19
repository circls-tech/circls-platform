import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useAuth } from '@/lib/firebase/auth_context';
import { type PortalCapability, isSuspended, tenantCan } from '@/lib/roles';
import {
  clearSuperAdminVisit,
  withSuperAdminVisit,
  writeSuperAdminVisit,
} from '@/lib/super_admin_visit';
import { apiFetch } from './client';
import type {
  Analytics,
  ApiKey,
  ApiKeyCreateResult,
  Arena,
  AuditLogPage,
  Booking,
  BookingDetail,
  BookingListItem,
  CancelResult,
  CreateInvitationResponse,
  EventImage,
  NotificationsPage,
  Payment,
  PresignedUpload,
  QrTicketConfig,
  RefundPreview,
  ScheduleTemplate,
  Slot,
  CirclsSupportStatus,
  SuperAdminOrgHit,
  SupportIssue,
  TeamMember,
  Tenant,
  TenantEarnings,
  CommissionWaiver,
  TenantInvitation,
  TenantEmailPrefs,
  TenantProfile,
  TenantRole,
  TenantSocials,
  User,
  Venue,
  VenueImage,
  WebhookDeliveryPage,
  WebhookSubscription,
  WebhookSubscriptionCreateResult,
  RescheduleResult,
  SettleRescheduleResult,
  TenantDeletionCheck,
} from './types';

export function useMe() {
  const { user } = useAuth();
  return useQuery({
    queryKey: ['me', user?.uid],
    enabled: Boolean(user),
    queryFn: () => apiFetch<User>('/v1/me'),
  });
}

/**
 * The signed-in user's organisations — and, for a Circls super admin, the
 * partner org they have open (marked `superAdminVisit`), so the switcher,
 * the gates and every page treat it like one of theirs.
 */
export function useMyTenants() {
  const qc = useQueryClient();
  const { user } = useAuth();
  const uid = user?.uid;
  return useQuery({
    queryKey: ['tenants', uid],
    enabled: Boolean(user),
    queryFn: async () =>
      withSuperAdminVisit(
        await apiFetch<Tenant[]>('/v1/me/tenants'),
        uid,
        qc.getQueryData<Tenant[]>(['tenants', uid]),
      ),
    // While a super admin has an org open, check every minute that the org
    // still lets Circls in: it drops out once removed or run out.
    refetchInterval: (query) => (query.state.data?.some((t) => t.superAdminVisit) ? 60_000 : false),
  });
}

/** The orgs that have let Circls in right now, optionally filtered by name or slug. */
export function useSuperAdminOrgSearch(q: string, enabled: boolean) {
  return useQuery({
    queryKey: ['super-admin-orgs', q],
    enabled,
    queryFn: () =>
      apiFetch<SuperAdminOrgHit[]>(`/v1/super-admin/tenants${q ? `?q=${encodeURIComponent(q)}` : ''}`),
    staleTime: 30_000,
  });
}

/**
 * Open a partner org as a super admin (it joins the org list; the caller then
 * makes it the active org), or leave the one that's open.
 */
export function useSuperAdminVisit() {
  const qc = useQueryClient();
  const { user } = useAuth();
  const uid = user?.uid;
  const open = useMutation({
    mutationFn: (tenantId: string) =>
      apiFetch<Tenant>(`/v1/super-admin/tenants/${tenantId}/visit`, { method: 'POST' }),
    onSuccess: (row) => {
      if (!uid) return;
      writeSuperAdminVisit(uid, row.id);
      qc.setQueryData<Tenant[]>(['tenants', uid], (old = []) => [
        ...old.filter((t) => !t.superAdminVisit),
        row,
      ]);
    },
  });
  function leave() {
    if (!uid) return;
    clearSuperAdminVisit(uid);
    qc.setQueryData<Tenant[]>(['tenants', uid], (old) => old?.filter((t) => !t.superAdminVisit));
  }
  return { open, leave };
}

export function useCreateTenant() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: {
      name: string;
      slug: string;
      country: string;
      acceptTerms: true;
      /** The Terms revision this client showed (its bundled text). */
      documentVersion: string;
    }) =>
      apiFetch<Tenant>('/v1/tenants', { method: 'POST', body: JSON.stringify(input) }),
    // Awaited: onboarding makes the new org the active one straight after, and
    // an org list without it would switch them back to their first.
    onSuccess: () => qc.invalidateQueries({ queryKey: ['tenants'] }),
  });
}

/**
 * Accept the current Partner Terms & Conditions for an existing org
 * (owner/manager only). `version` pins the revision the user was shown.
 */
export function useAcceptTerms(tenantId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: { version: string; documentVersion: string; country?: string }) =>
      apiFetch<TenantProfile>(`/v1/tenants/${tenantId}/terms/accept`, {
        method: 'POST',
        body: JSON.stringify(input),
      }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['tenants'] });
      void qc.invalidateQueries({ queryKey: ['tenant-profile', tenantId] });
    },
  });
}

// ── Org/brand profile (PR #107) ───────────────────────────────────────────────

export interface UpdateTenantProfileInput {
  name?: string;
  description?: string | null;
  contactEmail?: string | null;
  contactPhone?: string | null;
  websiteUrl?: string | null;
  socials?: TenantSocials | null;
  addressLine1?: string | null;
  addressLine2?: string | null;
  city?: string | null;
  state?: string | null;
  postalCode?: string | null;
  country?: string | null;
  /** Only the kinds given change. */
  emailPrefs?: Partial<TenantEmailPrefs>;
}

export function useTenantProfile(tenantId: string) {
  return useQuery({
    queryKey: ['tenant-profile', tenantId],
    queryFn: () => apiFetch<TenantProfile>(`/v1/tenants/${tenantId}`),
    enabled: Boolean(tenantId),
  });
}

export function useUpdateTenantProfile(tenantId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: UpdateTenantProfileInput) =>
      apiFetch<TenantProfile>(`/v1/tenants/${tenantId}`, {
        method: 'PATCH',
        body: JSON.stringify(input),
      }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['tenant-profile', tenantId] });
      void qc.invalidateQueries({ queryKey: ['tenants'] });
    },
  });
}

/** Three-step logo upload mirroring useUploadVenueImage, against the tenant. */
export function useUploadTenantLogo(tenantId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (file: File): Promise<TenantProfile> => {
      if (!VENUE_IMAGE_TYPES.includes(file.type)) throw new Error('Use a JPEG, PNG, or WebP image.');
      if (file.size > VENUE_IMAGE_MAX_BYTES) throw new Error('Image is too large (max 10 MB).');
      const presign = await apiFetch<PresignedUpload>(`/v1/tenants/${tenantId}/logo/upload-presign`, {
        method: 'POST',
        body: JSON.stringify({ contentType: file.type }),
      });
      const put = await fetch(presign.uploadUrl, { method: 'PUT', headers: presign.headers, body: file });
      if (!put.ok) throw new Error(`Upload to storage failed (${put.status}).`);
      return apiFetch<TenantProfile>(`/v1/tenants/${tenantId}/logo`, {
        method: 'POST',
        body: JSON.stringify({ storageKey: presign.storageKey }),
      });
    },
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['tenant-profile', tenantId] }),
  });
}

export function useRemoveTenantLogo(tenantId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => apiFetch<TenantProfile>(`/v1/tenants/${tenantId}/logo`, { method: 'DELETE' }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['tenant-profile', tenantId] }),
  });
}

export function useVenues(tenantId: string) {
  return useQuery({
    queryKey: ['venues', tenantId],
    queryFn: () => apiFetch<Venue[]>(`/v1/tenants/${tenantId}/venues`),
    enabled: Boolean(tenantId),
  });
}

// ── Single venue + trust metadata editing (PR #109) ───────────────────────────

export function useVenue(venueId: string) {
  return useQuery({
    queryKey: ['venue', venueId],
    queryFn: () => apiFetch<Venue>(`/v1/venues/${venueId}`),
    enabled: Boolean(venueId),
  });
}

export interface UpdateVenueInput {
  name?: string;
  tzName?: string;
  lat?: number | null;
  lng?: number | null;
  /** The Google place lat/lng were picked from (see lib/map_view PinCoords). */
  coordsPlaceId?: string | null;
  tags?: string[];
  description?: string | null;
  amenities?: string[];
  openingHours?: Venue['openingHours'];
  contactPhone?: string | null;
  contactEmail?: string | null;
  addressLine1?: string | null;
  addressLine2?: string | null;
  city?: string | null;
  state?: string | null;
  postalCode?: string | null;
  country?: string | null;
}

/**
 * Close a venue (take it off the consumer portal) or reopen it. Reopening
 * restores whatever it was before closing, which may be review rather than
 * live — read the returned venue's status rather than assuming.
 */
export function useSetVenueOpen(venueId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (action: 'close' | 'reopen') =>
      apiFetch<Venue>(`/v1/venues/${venueId}/${action}`, { method: 'POST' }),
    onSuccess: (v) => {
      void qc.invalidateQueries({ queryKey: ['venue', venueId] });
      if (v?.tenantId) void qc.invalidateQueries({ queryKey: ['venues', v.tenantId] });
    },
  });
}

/** Close or reopen one arena; the rest of its venue is unaffected. */
export function useSetArenaOpen(arenaId: string, venueId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (action: 'close' | 'reopen') =>
      apiFetch<Arena>(`/v1/arenas/${arenaId}/${action}`, { method: 'POST' }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['arena', arenaId] });
      void qc.invalidateQueries({ queryKey: ['arenas', venueId] });
    },
  });
}

export interface CloseImpact {
  upcomingSlotBookings: number;
  upcomingEvents: number;
  upcomingEventRegistrations: number;
}

/**
 * What closing a venue (or, with `arenaId`, one arena) would affect. Only
 * fetched while `enabled` — the confirmation dialog is open.
 */
export function useCloseImpact(venueId: string, arenaId: string | undefined, enabled: boolean) {
  return useQuery({
    queryKey: ['close-impact', venueId, arenaId ?? null],
    queryFn: () =>
      apiFetch<CloseImpact>(
        `/v1/venues/${venueId}/close-impact${arenaId ? `?arenaId=${arenaId}` : ''}`,
      ),
    enabled: enabled && Boolean(venueId),
    // Always re-check when the dialog opens; the answer is time-sensitive.
    staleTime: 0,
  });
}

export function useUpdateVenue(venueId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: UpdateVenueInput) =>
      apiFetch<Venue>(`/v1/venues/${venueId}`, { method: 'PATCH', body: JSON.stringify(input) }),
    onSuccess: (v) => {
      void qc.invalidateQueries({ queryKey: ['venue', venueId] });
      if (v?.tenantId) void qc.invalidateQueries({ queryKey: ['venues', v.tenantId] });
    },
  });
}

/** A draft venue goes to Circls review (draft → pending_review). */
export function useSubmitVenue(tenantId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (venueId: string) =>
      apiFetch<Venue>(`/v1/venues/${venueId}/submit`, { method: 'POST', body: JSON.stringify({}) }),
    onSuccess: (_v, venueId) => {
      void qc.invalidateQueries({ queryKey: ['venues', tenantId] });
      void qc.invalidateQueries({ queryKey: ['venue', venueId] });
    },
  });
}

export function useCreateVenue(tenantId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: {
      name: string;
      tzName?: string;
      tags?: string[];
      draft?: boolean;
      addressLine1?: string;
      addressLine2?: string;
      city?: string;
      state?: string;
      postalCode?: string;
      country?: string;
      lat?: number;
      lng?: number;
      coordsPlaceId?: string;
    }) =>
      apiFetch<Venue>(`/v1/tenants/${tenantId}/venues`, {
        method: 'POST',
        body: JSON.stringify(input),
      }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['venues', tenantId] }),
  });
}

// ── Venue images (R2) ─────────────────────────────────────────────────────────

/** Allowed image types + per-file size cap — mirror the API's server-side rules. */
export const VENUE_IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp'];
export const VENUE_IMAGE_MAX_BYTES = 10 * 1024 * 1024; // 10 MiB

/** Crop anchor sent to the image PATCH endpoints. */
export interface FocalPoint {
  focalX: number;
  focalY: number;
}

/**
 * Read a picked file's intrinsic pixel size so finalize can store it. R2's HEAD
 * (which is where the API gets the real size and mime) cannot report pixel
 * dimensions, so this is the only place they're available. Purely cosmetic —
 * the API range-checks them and the upload still succeeds if we return null,
 * the photo just falls back to a fixed-height crop on the consumer detail page.
 */
export async function readImageDimensions(
  file: File,
): Promise<{ width: number; height: number } | null> {
  try {
    const bitmap = await createImageBitmap(file);
    const { width, height } = bitmap;
    bitmap.close();
    return width > 0 && height > 0 ? { width, height } : null;
  } catch {
    return null;
  }
}

export function useVenueImages(venueId: string) {
  return useQuery({
    queryKey: ['venue-images', venueId],
    queryFn: () => apiFetch<VenueImage[]>(`/v1/venues/${venueId}/images`),
    enabled: Boolean(venueId),
  });
}

/**
 * Three-step upload: (1) ask the API for a presigned PUT, (2) PUT the file
 * straight to R2 (raw fetch — NOT apiFetch, so no auth header and the exact
 * presigned Content-Type), (3) finalize so the API records the row.
 */
export function useUploadVenueImage(venueId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (file: File): Promise<VenueImage> => {
      if (!VENUE_IMAGE_TYPES.includes(file.type)) {
        throw new Error('Use a JPEG, PNG, or WebP image.');
      }
      if (file.size > VENUE_IMAGE_MAX_BYTES) {
        throw new Error('Image is too large (max 10 MB).');
      }
      const presign = await apiFetch<PresignedUpload>(
        `/v1/venues/${venueId}/images/upload-presign`,
        { method: 'POST', body: JSON.stringify({ contentType: file.type }) },
      );
      const put = await fetch(presign.uploadUrl, {
        method: 'PUT',
        headers: presign.headers,
        body: file,
      });
      if (!put.ok) throw new Error(`Upload to storage failed (${put.status}).`);
      const dims = await readImageDimensions(file);
      return apiFetch<VenueImage>(`/v1/venues/${venueId}/images`, {
        method: 'POST',
        body: JSON.stringify({ storageKey: presign.storageKey, ...dims }),
      });
    },
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['venue-images', venueId] }),
  });
}

export function useDeleteVenueImage(venueId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (imageId: string) =>
      apiFetch<{ ok: true }>(`/v1/venues/${venueId}/images/${imageId}`, { method: 'DELETE' }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['venue-images', venueId] }),
  });
}

/**
 * Rewrite the gallery order. The API wants the FULL ordered id list (it rejects
 * anything that isn't a permutation of the venue's images), which also makes
 * "set as cover" just this call with one id moved to the front.
 */
export function useReorderVenueImages(venueId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (imageIds: string[]) =>
      apiFetch<VenueImage[]>(`/v1/venues/${venueId}/images/order`, {
        method: 'PUT',
        body: JSON.stringify({ imageIds }),
      }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['venue-images', venueId] }),
  });
}

export function useSetVenueImageFocal(venueId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ imageId, focal }: { imageId: string; focal: FocalPoint }) =>
      apiFetch<VenueImage>(`/v1/venues/${venueId}/images/${imageId}`, {
        method: 'PATCH',
        body: JSON.stringify(focal),
      }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['venue-images', venueId] }),
  });
}

// ── Event images (R2) ─────────────────────────────────────────────────────────
// Same flow/limits as venue images, against /v1/events/:id/images.

export function useEventImages(eventId: string) {
  return useQuery({
    queryKey: ['event-images', eventId],
    queryFn: () => apiFetch<EventImage[]>(`/v1/events/${eventId}/images`),
    enabled: Boolean(eventId),
  });
}

/**
 * Imperative event-image upload (same presign → PUT → finalize flow as the
 * hook). Exists standalone so the create pages can upload photos picked before
 * the event existed, right after creation returns its id.
 */
export async function uploadEventImageFile(eventId: string, file: File): Promise<EventImage> {
  if (!VENUE_IMAGE_TYPES.includes(file.type)) {
    throw new Error('Use a JPEG, PNG, or WebP image.');
  }
  if (file.size > VENUE_IMAGE_MAX_BYTES) {
    throw new Error('Image is too large (max 10 MB).');
  }
  const presign = await apiFetch<PresignedUpload>(
    `/v1/events/${eventId}/images/upload-presign`,
    { method: 'POST', body: JSON.stringify({ contentType: file.type }) },
  );
  const put = await fetch(presign.uploadUrl, {
    method: 'PUT',
    headers: presign.headers,
    body: file,
  });
  if (!put.ok) throw new Error(`Upload to storage failed (${put.status}).`);
  const dims = await readImageDimensions(file);
  return apiFetch<EventImage>(`/v1/events/${eventId}/images`, {
    method: 'POST',
    body: JSON.stringify({ storageKey: presign.storageKey, ...dims }),
  });
}

export function useUploadEventImage(eventId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (file: File) => uploadEventImageFile(eventId, file),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['event-images', eventId] }),
  });
}

export function useDeleteEventImage(eventId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (imageId: string) =>
      apiFetch<{ ok: true }>(`/v1/events/${eventId}/images/${imageId}`, { method: 'DELETE' }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['event-images', eventId] }),
  });
}

/** See useReorderVenueImages — same full-list contract, against the event. */
export function useReorderEventImages(eventId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (imageIds: string[]) =>
      apiFetch<EventImage[]>(`/v1/events/${eventId}/images/order`, {
        method: 'PUT',
        body: JSON.stringify({ imageIds }),
      }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['event-images', eventId] }),
  });
}

export function useSetEventImageFocal(eventId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ imageId, focal }: { imageId: string; focal: FocalPoint }) =>
      apiFetch<EventImage>(`/v1/events/${eventId}/images/${imageId}`, {
        method: 'PATCH',
        body: JSON.stringify(focal),
      }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['event-images', eventId] }),
  });
}

export function useArenas(venueId: string) {
  return useQuery({
    queryKey: ['arenas', venueId],
    queryFn: () => apiFetch<Arena[]>(`/v1/venues/${venueId}/arenas`),
    enabled: Boolean(venueId),
  });
}

export function useArena(arenaId: string | null) {
  return useQuery({
    queryKey: ['arena', arenaId],
    queryFn: () => apiFetch<Arena>('/v1/arenas/' + arenaId!),
    enabled: Boolean(arenaId),
  });
}

export function useCreateArena(venueId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: {
      name: string;
      sport?: string;
      slotDurationMin?: number;
      tags?: string[];
      qrTicketConfig?: QrTicketConfig | null;
    }) =>
      apiFetch<Arena>(`/v1/venues/${venueId}/arenas`, {
        method: 'POST',
        body: JSON.stringify(input),
      }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['arenas', venueId] }),
  });
}

/** PATCH just the arena's QR ticket rules (null = disable). */
export function useUpdateArenaQrConfig(arenaId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (qrTicketConfig: QrTicketConfig | null) =>
      apiFetch<Arena>(`/v1/arenas/${arenaId}`, {
        method: 'PATCH',
        body: JSON.stringify({ qrTicketConfig }),
      }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['arena', arenaId] }),
  });
}

export interface ArenaDetailsInput {
  name?: string;
  sport?: string | null;
  capacity?: number | null;
  slotDurationMin?: number;
  tags?: string[];
}

/**
 * PATCH what Circls reviews about an arena (name, sport, capacity, slot
 * length, tags). Open only while the arena is rejected — the API answers 409
 * `arena_not_editable` otherwise.
 */
export function useUpdateArenaDetails(arenaId: string, venueId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: ArenaDetailsInput) =>
      apiFetch<Arena>(`/v1/arenas/${arenaId}`, {
        method: 'PATCH',
        body: JSON.stringify(input),
      }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['arena', arenaId] });
      void qc.invalidateQueries({ queryKey: ['arenas', venueId] });
    },
  });
}

/** Send a rejected arena back to Circls review (rejected → pending_review). */
export function useSubmitArena(arenaId: string, venueId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () =>
      apiFetch<Arena>(`/v1/arenas/${arenaId}/submit`, { method: 'POST', body: JSON.stringify({}) }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['arena', arenaId] });
      void qc.invalidateQueries({ queryKey: ['arenas', venueId] });
    },
  });
}

export function useArenaSlots(
  arenaId: string,
  fromISO: string,
  toISO: string,
  opts?: { enabled?: boolean },
) {
  return useQuery({
    queryKey: ['slots', arenaId, fromISO, toISO],
    queryFn: () =>
      apiFetch<Slot[]>(
        `/v1/arenas/${arenaId}/slots?from=${encodeURIComponent(fromISO)}&to=${encodeURIComponent(toISO)}`,
      ),
    enabled: opts?.enabled ?? true,
  });
}

// ── Schedule-builder hooks ────────────────────────────────────────────────────

export interface ReleaseCell {
  dayOfWeek: number;      // 0 (Sun) – 6 (Sat)
  startTimeMin: number;   // minutes from midnight in venue tz
  durationMin: number;
  price?: number | null;  // paise
  blocked?: boolean;
}

export interface ReleaseInput {
  startDate: string;        // 'YYYY-MM-DD'
  endDate: string;          // 'YYYY-MM-DD'
  quantizationMin: number;
  cells: ReleaseCell[];
  /** Business-day boundary (min-of-day) to persist on the arena. */
  businessDayStartMin?: number;
  /** Last-used builder template to persist on the arena for prefill. */
  template?: ScheduleTemplate;
  /**
   * true = also save this plan as the arena's rolling weekly plan and switch
   * auto-rollover on; false = switch it off; omitted = leave as is.
   */
  autoRollover?: boolean;
}

/** One from→to price-change group in a release summary. */
export interface ReleasePriceChange {
  fromPaise: number;
  toPaise: number;
  count: number;
}

/**
 * What a release actually did. Releases reconcile the plan against the
 * existing schedule: booked/held slots are never touched, matching non-booked
 * slots are repriced / (un)blocked, non-booked slots that no longer fit the
 * plan are removed, and the rest are created.
 */
export interface ReleaseResult {
  created: number;
  repriced: number;
  blocked: number;
  unblocked: number;
  removed: number;
  unchanged: number;
  keptBooked: number;
  skippedConflict: number;
  priceChanges: ReleasePriceChange[];
}

export function useReleaseSlots(arenaId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: ReleaseInput) =>
      apiFetch<ReleaseResult>(`/v1/arenas/${arenaId}/slots/release`, {
        method: 'POST',
        headers: { 'Idempotency-Key': crypto.randomUUID() },
        body: JSON.stringify(input),
      }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['slots', arenaId] });
      // Release persists the template + day-start on the arena — refresh it so
      // the builder prefills the latest on the next visit.
      void qc.invalidateQueries({ queryKey: ['arena', arenaId] });
    },
  });
}

export interface SetRolloverInput {
  enabled: boolean;
  /** Required the first time rollover is switched on; replaces the saved plan otherwise. */
  plan?: {
    quantizationMin: number;
    businessDayStartMin: number;
    cells: ReleaseCell[];
  };
}

/**
 * Switch an arena's auto-rollover on/off, or replace its rolling plan without
 * releasing anything now. Releasing with `autoRollover: true` does both at once.
 */
export function useSetArenaRollover(arenaId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: SetRolloverInput) =>
      apiFetch<Arena>(`/v1/arenas/${arenaId}/rollover`, {
        method: 'PUT',
        body: JSON.stringify(input),
      }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['arena', arenaId] }),
  });
}

export interface BulkSlotPatch {
  slotIds: string[];
  price?: number;
  blocked?: boolean;
}

export function useBulkSlots() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: BulkSlotPatch) =>
      apiFetch<Slot[]>('/v1/slots/bulk', {
        method: 'PATCH',
        body: JSON.stringify(input),
      }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['slots'] }),
  });
}

// ── Reception hooks ───────────────────────────────────────────────────────────

export interface BookingCustomer {
  name: string;
  contact: string;
  note?: string;
}

export interface BookSlotsInput {
  slotIds: string[];
  customer: BookingCustomer;
}

export function useBookSlots(arenaId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: BookSlotsInput) =>
      apiFetch<Booking>('/v1/bookings', {
        method: 'POST',
        headers: { 'Idempotency-Key': crypto.randomUUID() },
        body: JSON.stringify(input),
      }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['slots', arenaId] }),
  });
}

export function useCancelBookingById(arenaId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (bookingId: string) =>
      apiFetch<Booking>(`/v1/bookings/${bookingId}/cancel`, {
        method: 'POST',
        body: JSON.stringify({}),
      }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['slots', arenaId] }),
  });
}

export interface CancelBookingInput {
  bookingId: string;
  reason: string;
}

/**
 * Phase 14 cancellation flow. POSTs a reason and returns the refund decision
 * from the cancellation engine.
 */
export function useCancelBookingWithReason() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ bookingId, reason }: CancelBookingInput) =>
      apiFetch<CancelResult>(`/v1/bookings/${bookingId}/cancel`, {
        method: 'POST',
        body: JSON.stringify({ reason }),
      }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['slots'] });
      void qc.invalidateQueries({ queryKey: ['venue-bookings'] });
      void qc.invalidateQueries({ queryKey: ['booking-detail'] });
      void qc.invalidateQueries({ queryKey: ['booking-payments'] });
      void qc.invalidateQueries({ queryKey: ['event-bookings'] });
      void qc.invalidateQueries({ queryKey: ['event'] });
    },
  });
}

/**
 * What cancelling a booking now would refund, decided by the server with the
 * cancel's own rules and inputs. It depends on the viewer (the booking's own
 * customer gets the timing tiers, staff a full refund), so the viewer is part
 * of the key, and it's never served from cache: each look is a fresh read.
 */
export interface RescheduleBookingInput {
  bookingId: string;
  slotIds: string[];
  reason: string;
  /** The price difference was settled at the counter as part of the move. */
  settleNow?: boolean;
}

/** Move a confirmed court booking to other slots at its venue (see the API's
 *  reschedule_service). Refreshes the booking, the venue's lists and the
 *  grids on both courts. */
export function useRescheduleBooking() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ bookingId, slotIds, reason, settleNow }: RescheduleBookingInput) =>
      apiFetch<RescheduleResult>(`/v1/bookings/${bookingId}/reschedule`, {
        method: 'POST',
        body: JSON.stringify({ slotIds, reason, ...(settleNow ? { settleNow } : {}) }),
      }),
    onSuccess: (_r, { bookingId }) => {
      void qc.invalidateQueries({ queryKey: ['booking-detail', bookingId] });
      void qc.invalidateQueries({ queryKey: ['venue-bookings'] });
      void qc.invalidateQueries({ queryKey: ['slots'] });
    },
  });
}

/** Record that the last reschedule's price difference changed hands at the
 *  counter: an adjustment row in the booking's ledger. */
export function useSettleRescheduleDifference() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (bookingId: string) =>
      apiFetch<SettleRescheduleResult>(`/v1/bookings/${bookingId}/reschedule/settle`, {
        method: 'POST',
        body: JSON.stringify({}),
      }),
    onSuccess: (_r, bookingId) => {
      void qc.invalidateQueries({ queryKey: ['booking-detail', bookingId] });
      void qc.invalidateQueries({ queryKey: ['booking-payments', bookingId] });
    },
  });
}

export function useRefundPreview(bookingId: string | null, enabled = true) {
  const { user } = useAuth();
  return useQuery({
    queryKey: ['refund-preview', bookingId, user?.uid],
    queryFn: () => apiFetch<RefundPreview>(`/v1/bookings/${bookingId}/refund-preview`),
    enabled: enabled && Boolean(bookingId && user),
    staleTime: 0,
    gcTime: 0,
  });
}

/**
 * Payment ledger rows for a booking — charges, refunds, and adjustments.
 */
export function useBookingPayments(bookingId: string | null) {
  return useQuery({
    queryKey: ['booking-payments', bookingId],
    queryFn: () => apiFetch<Payment[]>(`/v1/bookings/${bookingId}/payments`),
    enabled: Boolean(bookingId),
  });
}

export function useHoldSlots(arenaId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (slotIds: string[]) =>
      apiFetch<{ held: number }>('/v1/slots/hold', {
        method: 'POST',
        body: JSON.stringify({ slotIds }),
      }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['slots', arenaId] }),
  });
}

export function useReleaseHoldSlots(arenaId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (slotIds: string[]) =>
      apiFetch<{ released: number }>('/v1/slots/release-hold', {
        method: 'POST',
        body: JSON.stringify({ slotIds }),
      }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['slots', arenaId] }),
  });
}

// ── Bookings hooks ────────────────────────────────────────────────────────────

export interface VenueBookingsParams {
  from: string;
  to: string;
  arenaId?: string;
  status?: string;
  q?: string;
}

export function useVenueBookings(venueId: string, params: VenueBookingsParams) {
  const qs = new URLSearchParams();
  qs.set('from', params.from);
  qs.set('to', params.to);
  if (params.arenaId) qs.set('arenaId', params.arenaId);
  if (params.status) qs.set('status', params.status);
  if (params.q) qs.set('q', params.q);
  return useQuery({
    queryKey: ['venue-bookings', venueId, params.from, params.to, params.arenaId, params.status, params.q],
    queryFn: () => apiFetch<BookingListItem[]>(`/v1/venues/${venueId}/bookings?${qs.toString()}`),
    enabled: Boolean(venueId),
  });
}

export function useBookingDetail(bookingId: string | null) {
  return useQuery({
    queryKey: ['booking-detail', bookingId],
    queryFn: () => apiFetch<BookingDetail>(`/v1/bookings/${bookingId}`),
    enabled: Boolean(bookingId),
  });
}

// ── Analytics hooks ───────────────────────────────────────────────────────────

export function useAnalytics(tenantId: string) {
  return useQuery({
    queryKey: ['analytics', tenantId],
    queryFn: () => apiFetch<Analytics>(`/v1/tenants/${tenantId}/analytics`),
    enabled: Boolean(tenantId),
  });
}

// ── Earnings hooks ────────────────────────────────────────────────────────────

/**
 * Net payable for [from, to). `enabled` lets the page hold the request back
 * until it knows the organisation and that the member may see financials —
 * a Staff member would only get a 403.
 */
export function useEarnings(
  tenantId: string | null,
  range: { from: string; to: string } | null,
  enabled = true,
) {
  return useQuery({
    queryKey: ['earnings', tenantId, range?.from, range?.to],
    queryFn: () =>
      apiFetch<TenantEarnings>(
        `/v1/tenants/${tenantId}/earnings?from=${encodeURIComponent(range!.from)}&to=${encodeURIComponent(range!.to)}`,
      ),
    // `range` is null while the period is incomplete — a cleared date field —
    // so the query is disabled and queryFn never runs.
    enabled: Boolean(tenantId) && range !== null && enabled,
  });
}

/** The org's commission-free period. Same gate as earnings (financials.read). */
export function useCommissionWaiver(tenantId: string | null, enabled = true) {
  return useQuery({
    queryKey: ['commission-waiver', tenantId],
    queryFn: () => apiFetch<CommissionWaiver>(`/v1/tenants/${tenantId}/commission-waiver`),
    enabled: Boolean(tenantId) && enabled,
  });
}

// ── Audit log hooks ───────────────────────────────────────────────────────────

export interface AuditLogParams {
  action?: string;
  entityType?: string;
  from?: string;
  to?: string;
}

export function useAuditLog(tenantId: string, params: AuditLogParams = {}) {
  return useInfiniteQuery({
    queryKey: ['audit-log', tenantId, params.action, params.entityType, params.from, params.to],
    enabled: Boolean(tenantId),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last: AuditLogPage) => last.nextCursor ?? undefined,
    queryFn: ({ pageParam }) => {
      const qs = new URLSearchParams();
      if (params.action)     qs.set('action',     params.action);
      if (params.entityType) qs.set('entityType', params.entityType);
      if (params.from)       qs.set('from',       params.from);
      if (params.to)         qs.set('to',         params.to);
      if (pageParam)         qs.set('cursor',     pageParam);
      const query = qs.toString();
      return apiFetch<AuditLogPage>(
        `/v1/tenants/${tenantId}/audit-log${query ? `?${query}` : ''}`,
      );
    },
  });
}

// ── Notifications (Phase 13) ──────────────────────────────────────────────────

export interface NotificationsParams {
  channel?: 'sms' | 'email' | 'whatsapp';
  status?: 'pending' | 'sent' | 'failed' | 'skipped';
}

export function useNotifications(tenantId: string, params: NotificationsParams = {}) {
  return useInfiniteQuery({
    queryKey: ['notifications', tenantId, params.channel, params.status],
    enabled: Boolean(tenantId),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last: NotificationsPage) => last.nextCursor ?? undefined,
    queryFn: ({ pageParam }) => {
      const qs = new URLSearchParams();
      if (params.channel) qs.set('channel', params.channel);
      if (params.status)  qs.set('status',  params.status);
      if (pageParam)      qs.set('cursor',  pageParam);
      const query = qs.toString();
      return apiFetch<NotificationsPage>(
        `/v1/tenants/${tenantId}/notifications${query ? `?${query}` : ''}`,
      );
    },
  });
}

// ── Phase 17: API keys ────────────────────────────────────────────────────────

export function useApiKeys(tenantId: string) {
  return useQuery({
    queryKey: ['api-keys', tenantId],
    queryFn: () => apiFetch<ApiKey[]>(`/v1/tenants/${tenantId}/api-keys`),
    enabled: Boolean(tenantId),
  });
}

export function useCreateApiKey(tenantId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: { name: string; role: 'read' | 'write' | 'admin'; scopes?: string[] }) =>
      apiFetch<ApiKeyCreateResult>(`/v1/tenants/${tenantId}/api-keys`, {
        method: 'POST',
        body: JSON.stringify(input),
      }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['api-keys', tenantId] }),
  });
}

export function useRevokeApiKey(tenantId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) =>
      apiFetch<void>(`/v1/tenants/${tenantId}/api-keys/${id}`, { method: 'DELETE' }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['api-keys', tenantId] }),
  });
}

// ── Phase 17: Webhook subscriptions ──────────────────────────────────────────

export function useWebhookSubscriptions(tenantId: string) {
  return useQuery({
    queryKey: ['webhook-subscriptions', tenantId],
    queryFn: () =>
      apiFetch<WebhookSubscription[]>(`/v1/tenants/${tenantId}/webhook-subscriptions`),
    enabled: Boolean(tenantId),
  });
}

export function useCreateWebhookSubscription(tenantId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: { url: string; events: string[] }) =>
      apiFetch<WebhookSubscriptionCreateResult>(
        `/v1/tenants/${tenantId}/webhook-subscriptions`,
        { method: 'POST', body: JSON.stringify(input) },
      ),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['webhook-subscriptions', tenantId] }),
  });
}

export function useDeleteWebhookSubscription(tenantId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) =>
      apiFetch<void>(`/v1/tenants/${tenantId}/webhook-subscriptions/${id}`, {
        method: 'DELETE',
      }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['webhook-subscriptions', tenantId] }),
  });
}

export function useWebhookDeliveries(tenantId: string, subId: string) {
  return useInfiniteQuery({
    queryKey: ['webhook-deliveries', tenantId, subId],
    enabled: Boolean(tenantId && subId),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last: WebhookDeliveryPage) => last.nextCursor ?? undefined,
    queryFn: ({ pageParam }) => {
      const qs = new URLSearchParams();
      if (pageParam) qs.set('cursor', pageParam);
      const query = qs.toString();
      return apiFetch<WebhookDeliveryPage>(
        `/v1/tenants/${tenantId}/webhook-subscriptions/${subId}/deliveries${query ? `?${query}` : ''}`,
      );
    },
  });
}

// ── Team management (subproject D) ───────────────────────────────────────────

export function useTeamMembers(tenantId: string) {
  return useQuery({
    queryKey: ['team-members', tenantId],
    queryFn: () => apiFetch<TeamMember[]>(`/v1/tenants/${tenantId}/members`),
    enabled: Boolean(tenantId),
  });
}

/**
 * The signed-in user's role in `tenantId`, from their organisation list (the
 * one query the whole portal already shares). `role` is null until the list
 * is in, or when they aren't a member; `isLoading` tells the two apart.
 *
 * `can(cap)` is what to gate a control on: the role's grant (the platform one
 * for the Circls organisation), of which a suspended organisation keeps only
 * reading — it can then be viewed, not changed.
 */
export function useMyRole(tenantId: string | null | undefined): {
  role: TenantRole | null;
  isLoading: boolean;
  suspended: boolean;
  can: (cap: PortalCapability) => boolean;
} {
  const tenants = useMyTenants();
  const tenant = tenantId ? tenants.data?.find((t) => t.id === tenantId) : undefined;
  return {
    role: tenant?.myRole ?? null,
    // isPending rather than isLoading: a query still waiting for its user is
    // disabled, not fetching, but it has no answer yet either. Nor is there
    // one before the page knows which organisation it's for.
    isLoading: !tenantId || tenants.isPending,
    suspended: isSuspended(tenant),
    can: (cap) => tenantCan(tenant, cap),
  };
}

/** What deleting the organisation would leave behind; read when an Owner opens the panel. */
export function useTenantDeletionCheck(tenantId: string, enabled: boolean) {
  return useQuery({
    queryKey: ['tenant-deletion-check', tenantId],
    enabled: Boolean(tenantId) && enabled,
    // Counted fresh each time the panel opens: bookings move.
    staleTime: 0,
    queryFn: () => apiFetch<TenantDeletionCheck>(`/v1/tenants/${tenantId}/deletion-check`),
  });
}

/**
 * DELETE /v1/tenants/:id — an Owner deletes the organisation while Circls has
 * it suspended. It leaves everyone's organisation list, so the portal moves
 * to another one (or to onboarding) once the list is refetched.
 */
export function useDeleteOrganisation(tenantId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () =>
      apiFetch<{ id: string; deletedAt: string }>(`/v1/tenants/${tenantId}`, { method: 'DELETE' }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['tenants'] }),
  });
}

/**
 * Your own role or membership changed: the organisation list carries both,
 * and every control's gate reads it.
 */
function refreshMembership(
  qc: ReturnType<typeof useQueryClient>,
  tenantId: string,
  userId: string,
  me: User | undefined,
) {
  void qc.invalidateQueries({ queryKey: ['team-members', tenantId] });
  if (userId === me?.id) void qc.invalidateQueries({ queryKey: ['tenants'] });
}

export function useUpdateMemberRole(tenantId: string) {
  const qc = useQueryClient();
  const { data: me } = useMe();
  return useMutation({
    mutationFn: ({ userId, role }: { userId: string; role: TenantRole }) =>
      apiFetch<TeamMember>(`/v1/tenants/${tenantId}/members/${userId}`, {
        method: 'PATCH',
        body: JSON.stringify({ role }),
      }),
    onSuccess: (_row, { userId }) => refreshMembership(qc, tenantId, userId, me),
  });
}

/** Whether the org has let Circls in ("Get help from Circls"), until when, and who came. */
export function useCirclsSupport(tenantId: string | null | undefined, enabled = true) {
  return useQuery({
    queryKey: ['circls-support', tenantId],
    enabled: Boolean(tenantId) && enabled,
    queryFn: () => apiFetch<CirclsSupportStatus>(`/v1/tenants/${tenantId}/circls-support`),
    // The time left counts down: refresh now and then so "ends at" stays true.
    refetchInterval: 60_000,
  });
}

/** Let Circls in for 3 hours (or restart the clock), with an optional note. */
export function useGrantCirclsSupport(tenantId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (note: string | null) =>
      apiFetch<CirclsSupportStatus>(`/v1/tenants/${tenantId}/circls-support`, {
        method: 'POST',
        body: JSON.stringify({ note }),
      }),
    onSuccess: (status) => qc.setQueryData(['circls-support', tenantId], status),
  });
}

/** Remove Circls now (the Team page's Remove). */
export function useEndCirclsSupport(tenantId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => apiFetch<void>(`/v1/tenants/${tenantId}/circls-support`, { method: 'DELETE' }),
    onSuccess: () => qc.setQueryData<CirclsSupportStatus>(['circls-support', tenantId], { active: null }),
  });
}

/** Circls team only: a platform Owner turns someone's super-admin switch on or off. */
export function useSetMemberSuperAdmin(tenantId: string) {
  const qc = useQueryClient();
  const { data: me } = useMe();
  return useMutation({
    mutationFn: ({ userId, superAdmin }: { userId: string; superAdmin: boolean }) =>
      apiFetch<TeamMember>(`/v1/tenants/${tenantId}/members/${userId}/super-admin`, {
        method: 'PATCH',
        body: JSON.stringify({ superAdmin }),
      }),
    onSuccess: (_row, { userId }) => refreshMembership(qc, tenantId, userId, me),
  });
}

export function useUpdateMemberProfile(tenantId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ userId, displayName }: { userId: string; displayName: string | null }) =>
      apiFetch<TeamMember>(`/v1/tenants/${tenantId}/members/${userId}/profile`, {
        method: 'PATCH',
        body: JSON.stringify({ displayName }),
      }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['team-members', tenantId] }),
  });
}

export function useRemoveMember(tenantId: string) {
  const qc = useQueryClient();
  const { data: me } = useMe();
  return useMutation({
    mutationFn: (userId: string) =>
      apiFetch<void>(`/v1/tenants/${tenantId}/members/${userId}`, { method: 'DELETE' }),
    // Leaving drops the organisation from your list, which moves you to
    // another one (or to onboarding) rather than leaving you on a dead page.
    onSuccess: (_void, userId) => refreshMembership(qc, tenantId, userId, me),
  });
}

export function useTeamInvitations(
  tenantId: string,
  status?: 'pending' | 'accepted' | 'expired' | 'revoked',
) {
  return useQuery({
    queryKey: ['team-invitations', tenantId, status],
    queryFn: () => {
      const qs = status ? `?status=${status}` : '';
      return apiFetch<TenantInvitation[]>(`/v1/tenants/${tenantId}/invitations${qs}`);
    },
    enabled: Boolean(tenantId),
  });
}

export function useCreateInvitation(tenantId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: { email: string; role: TenantRole }) =>
      apiFetch<CreateInvitationResponse>(`/v1/tenants/${tenantId}/invitations`, {
        method: 'POST',
        body: JSON.stringify(input),
      }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['team-invitations', tenantId] }),
  });
}

export function useResendInvitation(tenantId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (invitationId: string) =>
      apiFetch<CreateInvitationResponse>(
        `/v1/tenants/${tenantId}/invitations/${invitationId}/resend`,
        { method: 'POST' },
      ),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['team-invitations', tenantId] }),
  });
}

export function useRevokeInvitation(tenantId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (invitationId: string) =>
      apiFetch<void>(`/v1/tenants/${tenantId}/invitations/${invitationId}`, { method: 'DELETE' }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['team-invitations', tenantId] }),
  });
}

// ── Support issues ────────────────────────────────────────────────────────────

export function useSubmitSupportIssue() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (message: string) =>
      apiFetch<SupportIssue>('/v1/support/issues', {
        method: 'POST',
        body: JSON.stringify({ message }),
      }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['support-issues'] }),
  });
}
