import type { AddOnInput } from '@/lib/add_ons';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useAuth } from '@/lib/firebase/auth_context';
import { apiFetch } from './client';
import type { PassRules } from '@/lib/pass_rules';
import { VENUE_IMAGE_MAX_BYTES, VENUE_IMAGE_TYPES } from './queries';
import type {
  DeskPaymentMethod,
  Membership,
  MembershipBenefits,
  MembershipPurchase,
  MembershipTierGroup,
  MemberStatus,
  MemberStatusCounts,
  PresignedUpload,
  QrTicketConfig,
  UserMembership,
} from './types';

export function useMemberships(tenantId: string) {
  return useQuery({
    queryKey: ['memberships', tenantId],
    queryFn: () => apiFetch<Membership[]>(`/v1/tenants/${tenantId}/memberships`),
    enabled: Boolean(tenantId),
  });
}

/**
 * One plan's detail read — what the list leaves out: what a draft or rejected
 * plan still lacks before review (`missing`) and why Circls rejected it
 * (`rejection`). Pass `enabled` false to skip it for plans that have neither.
 */
export function useMembership(tenantId: string, membershipId: string, enabled = true) {
  return useQuery({
    queryKey: ['membership', membershipId],
    queryFn: () => apiFetch<Membership>(`/v1/tenants/${tenantId}/memberships/${membershipId}`),
    enabled: Boolean(tenantId && membershipId) && enabled,
  });
}

/** A member the partner adds by hand (partner-facing). */
export interface AddMemberInput {
  name: string;
  contact?: string;
  membershipTierId?: string;
  startsAt?: string;
  endsAt?: string;
  /** What they paid, in minor units of the plan's currency. Omit for the
   *  tier's price. */
  paidPaise?: number;
  paymentMethod?: DeskPaymentMethod;
  note?: string;
}

/** Record a member who joined off-platform. Counts towards tier capacity; no
 *  payment is written, so it never reaches a payout — what they paid at the
 *  desk is kept on the member for the partner's records only. */
export function useAddMember(tenantId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ membershipId, input }: { membershipId: string; input: AddMemberInput }) =>
      apiFetch<{ userMembershipId: string }>(
        `/v1/tenants/${tenantId}/memberships/${membershipId}/members`,
        { method: 'POST', body: JSON.stringify(input) },
      ),
    onSuccess: (_r, { membershipId }) => {
      void qc.invalidateQueries({ queryKey: ['membership-purchases', tenantId, membershipId] });
      void qc.invalidateQueries({ queryKey: ['memberships', tenantId] });
    },
  });
}

export interface UpdateMemberInput {
  startsAt?: string;
  endsAt?: string;
  status?: 'active' | 'cancelled';
}

/**
 * Refund a member's purchase and end their membership. Separate from cancel,
 * which frees the seat without moving money.
 */
export function useRefundMember(tenantId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({
      userMembershipId,
      membershipId,
      reason,
    }: {
      userMembershipId: string;
      membershipId: string;
      reason: string;
    }) =>
      apiFetch<{ refundPaise: number; refundId?: string }>(
        `/v1/tenants/${tenantId}/memberships/${membershipId}/members/${userMembershipId}/refund`,
        { method: 'POST', body: JSON.stringify({ reason }) },
      ),
    onSuccess: (_r, { membershipId }) => {
      void qc.invalidateQueries({ queryKey: ['membership-purchases', tenantId, membershipId] });
    },
  });
}

/** Correct a member's validity window, or cancel their membership. */
export function useUpdateMember(tenantId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({
      userMembershipId,
      membershipId,
      input,
    }: {
      userMembershipId: string;
      membershipId: string;
      input: UpdateMemberInput;
    }) =>
      apiFetch<{ ok: boolean }>(
        `/v1/tenants/${tenantId}/memberships/${membershipId}/members/${userMembershipId}`,
        { method: 'PATCH', body: JSON.stringify(input) },
      ),
    onSuccess: (_r, { membershipId }) => {
      void qc.invalidateQueries({ queryKey: ['membership-purchases', tenantId, membershipId] });
    },
  });
}

/** How often the members list is reloaded while a checkout on it is open. */
const AWAITING_PAYMENT_POLL_MS = 10_000;

/**
 * Members of a plan, in one state. The counts cover all three states whichever
 * one is being listed, so the tabs can show their sizes without fetching them.
 *
 * The status is the last part of the key, so the mutations above — which
 * invalidate the key without it — still refresh every tab.
 */
export function useMembershipPurchases(
  tenantId: string,
  membershipId: string,
  status: MemberStatus,
) {
  const { user } = useAuth();
  return useQuery({
    queryKey: ['membership-purchases', tenantId, membershipId, status],
    queryFn: () =>
      apiFetch<{ rows: MembershipPurchase[]; counts: MemberStatusCounts; limit: number }>(
        `/v1/tenants/${tenantId}/memberships/${membershipId}/purchases?status=${status}`,
      ),
    enabled: Boolean(user) && Boolean(tenantId) && Boolean(membershipId),
    // Switching tabs keeps the previous tab's rows on screen until the new
    // ones arrive, so the panel doesn't collapse to a spinner and back.
    placeholderData: (prev) => prev,
    // A pass still at checkout settles without the partner doing anything —
    // paid, or dropped — so while one is listed, keep asking. Otherwise the
    // row would say "Awaiting payment" until the page was reloaded.
    refetchInterval: (query) =>
      query.state.data?.rows.some((r) => r.awaitingPayment) ? AWAITING_PAYMENT_POLL_MS : false,
  });
}

/** A plan-tier payload for membership create/update. `capacity: null` = unlimited. */
export interface MembershipTierInput {
  name: string;
  description?: string;
  pricePaise: number;
  /** Whole days — or leave it out and send `durationHours` for an hourly pass. */
  durationDays?: number;
  /** null says outright that the tier runs in days (an hourly tier being changed back). */
  durationHours?: number | null;
  /** Access rules checked at check-in; null = none. */
  passRules?: PassRules | null;
  /** The fewest a customer can buy in one purchase; null = one. */
  minQuantity?: number | null;
  benefits?: MembershipBenefits;
  capacity: number | null;
  /** Per-tier QR override: null = inherit the plan-level config;
   *  `{ enabled: false }` = QR passes off for this tier; enabled = custom rules. */
  qrTicketConfig?: QrTicketConfig | null;
  /** Key of the plan group (in `tierGroups`) this tier shows under; null = none. */
  groupKey?: string | null;
}

export interface CreateMembershipInput {
  /** Save as a draft instead of sending it to review; tiers may wait. */
  draft?: boolean;
  venueId?: string;
  name: string;
  description?: string;
  terms?: string | null;
  /** Plan tiers (min 1, unless saving a draft). */
  tiers: MembershipTierInput[];
  /** Ordered tier groups the tiers' `groupKey`s refer to. */
  tierGroups?: MembershipTierGroup[];
  /** Extras sold with the passes; editable with the tiers. */
  addOns?: AddOnInput[];
  /** QR ticket rules; null/omitted = disabled. */
  qrTicketConfig?: QrTicketConfig | null;
}

/** A draft plan, or a rejected one the partner has fixed, goes to Circls
 *  review (→ pending_review); needs a tier. */
export function useSubmitMembership(tenantId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (membershipId: string) =>
      apiFetch<Membership>(`/v1/tenants/${tenantId}/memberships/${membershipId}/submit`, {
        method: 'POST',
        body: JSON.stringify({}),
      }),
    onSuccess: (_m, membershipId) => {
      void qc.invalidateQueries({ queryKey: ['memberships', tenantId] });
      void qc.invalidateQueries({ queryKey: ['membership', membershipId] });
    },
  });
}

export function useCreateMembership(tenantId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: CreateMembershipInput) =>
      apiFetch<Membership>(`/v1/tenants/${tenantId}/memberships`, {
        method: 'POST',
        body: JSON.stringify(input),
      }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['memberships', tenantId] }),
  });
}

export interface UpdateMembershipInput {
  /** Nullable: pass null to make the plan org-wide. */
  venueId?: string | null;
  name?: string;
  description?: string;
  terms?: string | null;
  /** Replace-all plan tiers (editable states only). */
  tiers?: MembershipTierInput[];
  /** Replace the tier groups; tiers in a removed group become ungrouped. */
  tierGroups?: MembershipTierGroup[];
  /** Extras sold with the passes; editable with the tiers. */
  addOns?: AddOnInput[];
  /** QR ticket rules; null = disable. Omit to leave unchanged. */
  qrTicketConfig?: QrTicketConfig | null;
}

/**
 * PATCH a membership. Editable only while no buyer can see it (draft,
 * pending_review, rejected or inactive) — the API returns 409
 * membership_not_editable otherwise.
 */
export function useUpdateMembership(tenantId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, input }: { id: string; input: UpdateMembershipInput }) =>
      apiFetch<Membership>(`/v1/tenants/${tenantId}/memberships/${id}`, {
        method: 'PATCH',
        body: JSON.stringify(input),
      }),
    onSuccess: (_m, { id }) => {
      void qc.invalidateQueries({ queryKey: ['memberships', tenantId] });
      void qc.invalidateQueries({ queryKey: ['membership', id] });
    },
  });
}

/**
 * Set a membership's tier groups, and each tier's group and order. Works on a
 * live plan too: it changes no price, duration or tier id. `tiers` lists every
 * live tier once, in display order.
 */
export function useRegroupMembership(tenantId: string) {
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
      apiFetch<Membership>(`/v1/tenants/${tenantId}/memberships/${id}/tier-groups`, {
        method: 'PUT',
        body: JSON.stringify({ tierGroups, tiers }),
      }),
    onSuccess: (_m, { id }) => {
      void qc.invalidateQueries({ queryKey: ['memberships', tenantId] });
      void qc.invalidateQueries({ queryKey: ['membership', id] });
    },
  });
}

/** Activate a membership (inactive → active). */
export function useActivateMembership(tenantId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) =>
      apiFetch<Membership>(`/v1/tenants/${tenantId}/memberships/${id}/activate`, {
        method: 'POST',
      }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['memberships', tenantId] }),
  });
}

/** Deactivate a membership (active → inactive). */
export function useDeactivateMembership(tenantId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) =>
      apiFetch<Membership>(`/v1/tenants/${tenantId}/memberships/${id}/deactivate`, {
        method: 'POST',
      }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['memberships', tenantId] }),
  });
}

export function useMyMemberships() {
  return useQuery({
    queryKey: ['my-memberships'],
    queryFn: () => apiFetch<UserMembership[]>('/v1/users/me/memberships'),
  });
}

// ── Artwork (PR #110): single cover image, presign → PUT → finalize. ───────────

export function useUploadMembershipCover(tenantId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ membershipId, file }: { membershipId: string; file: File }): Promise<Membership> => {
      if (!VENUE_IMAGE_TYPES.includes(file.type)) throw new Error('Use a JPEG, PNG, or WebP image.');
      if (file.size > VENUE_IMAGE_MAX_BYTES) throw new Error('Image is too large (max 10 MB).');
      const presign = await apiFetch<PresignedUpload>(
        `/v1/tenants/${tenantId}/memberships/${membershipId}/cover/upload-presign`,
        { method: 'POST', body: JSON.stringify({ contentType: file.type }) },
      );
      const put = await fetch(presign.uploadUrl, { method: 'PUT', headers: presign.headers, body: file });
      if (!put.ok) throw new Error(`Upload to storage failed (${put.status}).`);
      return apiFetch<Membership>(`/v1/tenants/${tenantId}/memberships/${membershipId}/cover`, {
        method: 'POST',
        body: JSON.stringify({ storageKey: presign.storageKey }),
      });
    },
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['memberships', tenantId] }),
  });
}

export function useRemoveMembershipCover(tenantId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (membershipId: string) =>
      apiFetch<Membership>(`/v1/tenants/${tenantId}/memberships/${membershipId}/cover`, {
        method: 'DELETE',
      }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['memberships', tenantId] }),
  });
}
