// Response shapes consumed by the Admin Console. Keep aligned with
// apps/api/src/routes/admin_*.ts.

import type { TenantRole } from '@/lib/roles';

/** Shape returned by GET /v1/me/tenants — used to gate the platform check. */
export interface MeTenant {
  id: string;
  name: string;
  slug: string;
  isPlatform: boolean;
  /** The signed-in user's own role in this organisation. */
  myRole?: TenantRole;
}

export interface AdminStats {
  tenantsTotal: number;
  tenantsActive: number;
  tenantsSuspended: number;
  /** What was sold (tickets for an event, one per court booking or plan,
   *  free plan sign-ups included), by when it was sold. Optional: absent from an API older than this portal (mid-deploy). */
  sales24h?: number;
  sales7d?: number;
  // Users / accounts.
  usersTotal: number;
  usersNew24h: number;
  usersNew7d: number;
  // Distinct users with logged consumer activity in the window.
  activeUsers24h: number;
  activeUsers30d: number;
  // Fresh sign-ins recorded via POST /v1/me/login.
  logins24h: number;
  logins7d: number;
}

/**
 * The org's commission-free period (apps/api/src/services/commission_waiver.ts).
 * Record-only: commission is still whatever `commissionBps` says. Dates are
 * YYYY-MM-DD; `endsOn` is the day commission starts.
 */
export interface CommissionWaiver {
  status: 'not_started' | 'active' | 'ended';
  startsOn: string | null;
  endsOn: string | null;
  /** Day of the org's first paid booking — the default start. */
  firstPaidOn: string | null;
  startSetByAdmin: boolean;
  endSetByAdmin: boolean;
  /** Commission agreed for after the period, in bps; null = not decided. */
  afterWaiverBps: number | null;
  /** Today in the org's zone — the day `status` was judged on. */
  today: string;
  /** Default length of the period, in months. */
  months: number;
}

export interface AdminTenantListItem {
  id: string;
  name: string;
  slug: string;
  status: 'active' | 'suspended';
  subscriptionStatus: string;
  createdAt: string;
  /** When a platform admin deleted it; a deleted org keeps status 'suspended'.
   *  Optional: absent from an API older than this console (mid-deploy). */
  deletedAt?: string | null;
  /** What the org sold in the last 30 days: tickets for an event, one per
   *  court booking or plan, free plan sign-ups included. Optional: absent from an API older than this portal (mid-deploy). */
  sales30d?: number;
  /** Optional: absent from an API older than this portal (mid-deploy). */
  commissionWaiver?: CommissionWaiver;
}

export interface AdminTenantListPage {
  rows: AdminTenantListItem[];
  nextCursor: string | null;
}

export interface AdminTenantMember {
  userId: string;
  role: 'owner' | 'manager' | 'staff' | 'readonly';
  email: string | null;
  phoneE164: string | null;
  displayName: string | null;
  createdAt: string | null;
}

/**
 * Which of a tenant's submissions skip admin review and go live at once; one
 * flag per aspect, every one filled in by the API (default off).
 */
export interface AdminTenantAutoApprove {
  /** New venues and arenas. */
  venues: boolean;
  /** Complete events, single dates and whole series. */
  events: boolean;
  /** Complete membership plans. */
  memberships: boolean;
  /** Later changes to live listings: event change requests, live arena edits. */
  changes: boolean;
}

/** Which tenants the list shows. Deleted ones are only under 'deleted'. */
export type AdminTenantStatusFilter = 'active' | 'suspended' | 'all' | 'deleted';

/** GET /v1/admin/tenants/:id/deletion-check — what a delete would leave behind. */
export interface AdminTenantDeletionCheck {
  members: number;
  venues: number;
  events: number;
  memberships: number;
  /** Bookings that stand (confirmed, completed, no-show), ever. */
  bookings: number;
  /** Confirmed court bookings and event tickets that have not happened yet. */
  upcomingBookings: number;
  /** Customers holding a membership that is still running. */
  activeMembers: number;
}

export interface AdminTenantDetail {
  tenant: {
    id: string;
    name: string;
    slug: string;
    legalEntityName: string | null;
    gstin: string | null;
    panNumber: string | null;
    bankAccountNumber: string | null;
    bankIfsc: string | null;
    bankAccountHolderName: string | null;
    addressJson: Record<string, unknown> | null;
    country: string | null;
    subscriptionStatus: string;
    status: AdminTenantListItem['status'];
    /** When a platform admin deleted it (DELETE /v1/admin/tenants/:id). The
     *  row stays for its records; the team and every way in are gone. */
    deletedAt?: string | null;
    /** Off everything consumers see (demo / test orgs). */
    hiddenFromCatalog: boolean;
    /** What goes live without review; PATCH /v1/admin/tenants/:id/listing-approval.
     *  Optional: absent from an API older than this console (mid-deploy). */
    autoApprove?: AdminTenantAutoApprove;
    // Billing knobs (basis points, 100 bps = 1%).
    commissionBps: number;
    consumerCommissionBps: number;
    customerFeeShareBps: number;
    orgFeeShareBps: number;
    advancePayoutBps: number;
    // Commission-free period overrides (null = default); see commissionWaiver.
    commissionWaiverStartsOn: string | null;
    commissionWaiverEndsOn: string | null;
    commissionAfterWaiverBps: number | null;
    createdAt: string;
    updatedAt: string | null;
  };
  /** The resolved period, defaults filled in. Optional: absent from an API
   *  older than this portal (mid-deploy). */
  commissionWaiver?: CommissionWaiver;
  /** In-flight events overriding partner commission above 0%. */
  eventsChargingCommission?: number;
  members: AdminTenantMember[];
}

/** Patch body for PATCH /v1/admin/tenants/:id/billing — all fields optional. */
export interface AdminTenantBillingPatch {
  commissionBps?: number;
  consumerCommissionBps?: number;
  customerFeeShareBps?: number;
  orgFeeShareBps?: number;
  advancePayoutBps?: number;
  /** YYYY-MM-DD; null = back to the default (first paid booking). */
  commissionWaiverStartsOn?: string | null;
  /** YYYY-MM-DD; null = back to the default (start + 3 months). */
  commissionWaiverEndsOn?: string | null;
  commissionAfterWaiverBps?: number | null;
}

/**
 * Which of a tenant's events to list. 'active' is the Billing tab's view
 * (draft, awaiting review or live, not archived). The other three mirror the
 * partner portal's shelves: 'unarchived' is their working list whatever the
 * status, 'archived' their archive shelf, 'all' both.
 */
export type AdminTenantEventScope = 'active' | 'unarchived' | 'archived' | 'all';

/** Row of GET /v1/admin/tenants/:id/events — the listing plus its billing overrides. */
export interface AdminTenantEventBillingItem {
  id: string;
  name: string;
  /** Its page on the consumer site, while customers can open it; null
   *  otherwise. Optional: absent from an API older than this portal. */
  url?: string | null;
  startsAt: string | null;
  /** ISO-8601 — the event's end, so a row reads on its own. */
  endsAt: string | null;
  status: string;
  /** On the partner's archive shelf. Never true under scope=active or
   *  scope=unarchived, which deliberately exclude archived events. */
  archived: boolean;
  /** Venue the event belongs to; null for org-scoped (standalone) events. */
  venueId: string | null;
  venueName: string | null;
  /** Set on every date of a recurring series; null for one-offs. */
  seriesId: string | null;
  /** The event's own zone, falling back to its venue's. */
  tzName: string | null;
  partnerCommissionBps: number | null;
  consumerCommissionBps: number | null;
  advancePayoutBps: number | null;
}

export interface AdminTenantEventBillingPage {
  rows: AdminTenantEventBillingItem[];
  nextCursor: string | null;
}

/** Venue shelves as the partner portal splits them: closed = suspended + rejected. */
export type AdminTenantVenueShelf = 'active' | 'closed' | 'all';

/** Row of GET /v1/admin/tenants/:id/venues. */
export interface AdminTenantVenueItem {
  id: string;
  name: string;
  /** Its page on the consumer site, while customers can open it; null
   *  otherwise. Optional: absent from an API older than this portal. */
  url?: string | null;
  status: 'pending_review' | 'active' | 'suspended' | 'rejected';
  tzName: string;
  city: string | null;
  state: string | null;
  country: string | null;
  lat: number | null;
  lng: number | null;
  tags: string[];
  createdAt: string;
}

/** Membership shelves: inactive = switched off by the partner + rejected. */
export type AdminTenantMembershipShelf = 'active' | 'inactive' | 'all';

/** Row of GET /v1/admin/tenants/:id/memberships. */
export interface AdminTenantMembershipItem {
  id: string;
  name: string;
  /** Its page on the consumer site, while customers can open it; null
   *  otherwise. Optional: absent from an API older than this portal. */
  url?: string | null;
  description: string | null;
  status: 'pending_review' | 'active' | 'inactive' | 'rejected';
  /** Null = org-wide plan. */
  venueId: string | null;
  venueName: string | null;
  currency: 'INR' | 'USD';
  /** Live tiers on the plan; 0 for a legacy plan priced on the plan itself. */
  tierCount: number;
  minPricePaise: number;
  maxPricePaise: number;
  createdAt: string;
}

/** Patch body for PATCH /v1/admin/events/:id/billing — null clears an override. */
export interface AdminEventBillingPatch {
  partnerCommissionBps?: number | null;
  consumerCommissionBps?: number | null;
  advancePayoutBps?: number | null;
}

export interface AdminAuditLogItem {
  id: string;
  tenantId: string | null;
  action: string;
  entityType: string;
  entityId: string | null;
  actorUserId: string | null;
  /** Name of the event / venue / membership acted on; null for anything with
   *  no name of its own, such as a booking or a payment. */
  entityName: string | null;
  actorName: string | null;
  /**
   * Phone or email of whoever acted — identifies a row without any id. Only
   * platform Owners and Managers (admin.users.read) get it; null otherwise.
   */
  actorContact: string | null;
  /** Owning organisation's name; null for platform-level entries. */
  tenantName: string | null;
  before: unknown;
  after: unknown;
  createdAt: string;
}

export interface AdminAuditLogPage {
  rows: AdminAuditLogItem[];
  nextCursor: string | null;
}

/** One line of a payout breakdown: what a slice of the money was for. */
export interface AdminPayoutBreakdownLine {
  /** 'event' | 'membership' | 'venue' for items; 'consumer' for people. */
  kind: string;
  id: string | null;
  label: string;
  /** The venue an event belongs to; null otherwise. */
  venueName: string | null;
  /** Phone or email, on consumer lines only. */
  contact: string | null;
  grossPaise: number;
  refundsPaise: number;
  commissionPaise: number;
  advancesPaise: number;
  advanceRecoupedPaise: number;
  netPaise: number;
  bookings: number;
  /** Tickets for event bookings, one per booking otherwise. Never below `bookings`. */
  units: number;
}

export interface AdminPayoutBreakdown {
  payoutId: string;
  currency: string;
  /** What was actually paid, from the payout row. */
  amountPaise: number;
  /** What the lines add up to. */
  attributedPaise: number;
  /** amountPaise − attributedPaise; normally 0. Shown, never hidden. */
  unattributedPaise: number;
  /** Refunds not deducted because their charge never reached the partner. */
  uncreditedRefundsPaise: number;
  /** What the payout row recorded as refunds. */
  storedRefundsPaise: number;
  /** What the breakdown deducts as refunds now; a shortfall of exactly
   *  uncreditedRefundsPaise means the payout predates that rule. */
  attributedRefundsPaise: number;
  byItem: AdminPayoutBreakdownLine[];
  byConsumer: AdminPayoutBreakdownLine[];
  /** Who paid, one line per booking. */
  byBooking: AdminPayoutBookingLine[];
}

/** How a line's refunds relate to its charge being paid out. */
export type AdminRefundTiming =
  | 'none'
  | 'same_payout'
  | 'earlier_payout'
  | 'not_yet_paid'
  | 'never_credited';

export interface AdminPayoutBookingLine {
  bookingId: string | null;
  consumerId: string | null;
  customerName: string;
  contact: string | null;
  itemType: string | null;
  itemName: string | null;
  venueName: string | null;
  /** Tier(s) for an event or membership; court(s) for a venue booking. */
  detail: string | null;
  grossPaise: number;
  refundsPaise: number;
  commissionPaise: number;
  advancesPaise: number;
  advanceRecoupedPaise: number;
  netPaise: number;
  /** The partner's share of the gateway fee, borne on this refund. */
  refundFeePaise: number;
  refundTiming: AdminRefundTiming;
  paidInPayout: { id: string; periodStart: string; periodEnd: string } | null;
  /** A refund in the window that is not deducted: its charge never reached
   *  the partner. In no total. */
  uncreditedRefundPaise: number;
}

export interface AdminPayoutRow {
  id: string;
  tenantId: string;
  tenantName: string;
  periodStart: string;
  periodEnd: string;
  grossPaise: number;
  refundsPaise: number;
  commissionPaise: number;
  advancesPaise: number;
  advanceRecoupedPaise: number;
  amountPaise: number;
  currency: string;
  /**
   * 'partially_paid' appears once some of a payout's item lines are settled
   * and others are not — see payout_items.
   */
  status: 'pending' | 'partially_paid' | 'paid';
  paidAt: string | null;
  paidReference: string | null;
  createdAt: string;
}

export interface AdminPayoutListPage {
  rows: AdminPayoutRow[];
  nextCursor: string | null;
}

/** A gateway that can take Indian (INR) payments. */
export type InrGateway = 'razorpay' | 'cashfree';

/** GET /v1/admin/payment-settings — the Payments page. */
export interface AdminPaymentSettings {
  /** Where new INR checkouts go. */
  inrGateway: InrGateway;
  /**
   * The chosen gateway when it can't take payments (Cashfree chosen, but no
   * keys on this server) and INR has fallen back to Razorpay; else null.
   */
  unusableChoice: InrGateway | null;
  /** 'admin' = chosen on the Payments page; 'env' = the deployment default. */
  source: 'admin' | 'env';
  envDefault: InrGateway;
  updatedAt: string | null;
  updatedByUserId: string | null;
  /** 'stub' = no keys on this server: checkouts can't take money through it. */
  gateways: {
    razorpay: { mode: 'live' | 'stub' };
    cashfree: { mode: 'live' | 'stub'; environment: 'sandbox' | 'production' };
  };
  /** Automatic failover from Cashfree to Razorpay after repeated Cashfree errors. */
  failover: {
    active: boolean;
    until: string | null;
    recentOutages: number;
    threshold: number;
    windowSec: number;
    cooldownSec: number;
  };
}

export type AdminListingType = 'venue' | 'arena' | 'event' | 'membership';

export interface AdminListingRow {
  type: AdminListingType;
  id: string;
  tenantId: string;
  tenantName: string;
  name: string;
  status: string;
  createdAt: string;
  /** Recurring events queue as one row; this is the series' date count. */
  seriesCount?: number;
  /** Circls rejected it before; the partner fixed it and sent it again. */
  resubmitted?: true;
}

export interface AdminListingListResponse {
  rows: AdminListingRow[];
}

/** `POST /v1/admin/listings/:type/:id/preview` — a short-lived link to the
 *  listing on the consumer site, readable there whatever its status. An arena
 *  previews through its venue's page, so `type`/`id` may differ from the ask. */
export interface AdminListingPreview {
  url: string;
  type: 'venue' | 'event' | 'membership';
  id: string;
  expiresAt: string;
}

export interface AdminListingTier {
  id: string;
  name: string;
  description?: string | null;
  pricePaise: number;
  /** Null means uncapped, not zero. */
  capacity: number | null;
  durationDays?: number | null;
  /** Set for a pass sold by the hour. */
  durationHours?: number | null;
  /** The tier's access rules in a line, e.g. "Mon–Fri · 11:00–16:00". */
  rulesSummary?: string | null;
  /** The note door staff are shown at check-in. */
  doorNote?: string | null;
  /** Events: the sub-event the tier sits under, by key and name (null = none). */
  groupKey?: string | null;
  groupName?: string | null;
  /** Events: the tier's own times (null = the whole event). */
  startsAt?: string | null;
  endsAt?: string | null;
}

/** An extra sold with an event or membership (shoe rental…). */
export interface AdminListingAddOn {
  id: string;
  name: string;
  description: string | null;
  pricePaise: number;
  stock: number | null;
  maxPerOrder: number | null;
  /** Names of the tiers it comes with; null = every tier. */
  tierNames: string[] | null;
}

/** An add-on in a change request (`id` = update, none = add). */
export interface AdminChangeRequestAddOn {
  id?: string;
  name: string;
  description?: string | null;
  pricePaise: number;
  stock?: number | null;
  maxPerOrder?: number | null;
  tierIndexes?: number[] | null;
}

export interface AdminListingDetail {
  type: AdminListingType;
  id: string;
  tenantId: string;
  tenantName: string;
  name: string;
  status: string;
  createdAt: string;
  // Venue / standalone-event location
  addressJson?: Record<string, unknown> | null;
  lat?: number | null;
  lng?: number | null;
  tzName?: string | null;
  tags?: string[];
  // Arena
  sport?: string | null;
  /** Arena: the column. Event/membership: derived from tiers. Null = uncapped. */
  capacity?: number | null;
  slotDurationMin?: number | null;
  // Venue profile, all editable in the partner portal.
  venueDescription?: string | null;
  amenities?: string[];
  openingHours?: Record<string, unknown> | null;
  contactPhone?: string | null;
  contactEmail?: string | null;
  city?: string | null;
  state?: string | null;
  postalCode?: string | null;
  country?: string | null;
  // Event
  description?: string | null;
  startsAt?: string | null;
  endsAt?: string | null;
  /** The cheapest tier, mirroring the parent column. Prefer the range below. */
  pricePaise?: number | null;
  priceMinPaise?: number | null;
  priceMaxPaise?: number | null;
  /** What the listing actually sells — empty for venues and arenas. */
  tiers?: AdminListingTier[];
  images?: { id: string; url: string }[];
  /** Recurring events: series grouping + total dates in the series. */
  seriesId?: string | null;
  seriesCount?: number;
  /** Circls' most recent rejection — on a resubmission, what was asked for. */
  lastRejection?: { reason: string | null; rejectedAt: string };
  // Membership
  durationDays?: number | null;
  durationHours?: number | null;
  benefits?: Record<string, unknown>;
  // Venue link (arena / membership / venue-scoped event)
  venueId?: string | null;
  venueName?: string | null;
  /** Events and memberships: extras sold with them. Absent from an older API. */
  addOns?: AdminListingAddOn[];
  /** Events: sub-events in the partner's order (tagline shown to customers). */
  tierGroups?: { key: string; name: string; tagline: string | null }[];
}

// ── Event change requests (GET /v1/admin/change-requests) ───────────────────

export interface AdminChangeRequestRow {
  id: string;
  eventId: string;
  tenantId: string;
  tenantName: string;
  eventName: string;
  eventStartsAt: string;
  /** Patch keys the partner wants to change (name, startsAt, tiers, …). */
  fields: string[];
  createdAt: string;
}

export interface AdminChangeRequestListResponse {
  rows: AdminChangeRequestRow[];
}

/** A proposed tier: `id` = update that live tier in place, absent = add. */
export interface AdminChangeRequestTier {
  id?: string;
  name: string;
  description?: string | null;
  pricePaise: number;
  capacity?: number | null;
  /** The sub-event key; absent = unchanged (null = none). */
  groupKey?: string | null;
  /** The tier's own times; absent = unchanged, null = the whole event. */
  startsAt?: string | null;
  endsAt?: string | null;
}

export interface AdminChangeRequestPatch {
  name?: string;
  startsAt?: string;
  endsAt?: string;
  venueId?: string | null;
  addressJson?: Record<string, unknown>;
  lat?: number | null;
  lng?: number | null;
  /** A Google pin, kept as its place: approval fetches its coordinates. */
  coordsPlaceId?: string | null;
  tzName?: string;
  tiers?: AdminChangeRequestTier[];
  addOns?: AdminChangeRequestAddOn[];
}

export interface AdminChangeRequestDetail {
  id: string;
  status: string;
  patch: AdminChangeRequestPatch;
  /** The event's values when the request was made (staleness reference). */
  snapshot: AdminChangeRequestPatch & { tiers?: (AdminChangeRequestTier & { id: string })[] };
  reason: string | null;
  createdAt: string;
  reviewedAt: string | null;
  tenantId: string;
  tenantName: string;
  /** Name of the proposed venue when the patch re-scopes to one. */
  proposedVenueName: string | null;
  /** The event's CURRENT values (re-read at fetch time). */
  event: {
    id: string;
    name: string;
    status: string;
    startsAt: string;
    endsAt: string;
    venueId: string | null;
    venueName: string | null;
    addressJson: Record<string, unknown> | null;
    lat: number | null;
    lng: number | null;
    tzName: string | null;
    tiers: {
      id: string;
      name: string;
      pricePaise: number;
      capacity: number | null;
      sold: number;
      remaining: number | null;
      groupKey?: string | null;
      startsAt?: string | null;
      endsAt?: string | null;
    }[];
    /** Current add-ons with sold counts. Absent from an older API. */
    addOns?: { id: string; name: string; pricePaise: number; stock: number | null; maxPerOrder: number | null; sold: number }[];
  };
}

// ── User reports (GET /v1/admin/users/*) ─────────────────────────────────────

export interface AdminConsumerUserRow {
  id: string;
  displayName: string | null;
  email: string | null;
  phoneE164: string | null;
  interests: string[];
  status: 'active' | 'suspended';
  createdAt: string;
  eventsBooked: number;
  totalBookings: number;
  /** Distinct events viewed, from consumer_activity telemetry. */
  eventsOpened: number;
  /** Events, venues and plans on their wishlist now. */
  likes: number;
  /** Shares that reached someone (sent through the share sheet or link copied). */
  shares: number;
  sessionCount: number;
  /** Sum of per-session activity spans, in whole minutes. */
  minutesInApp: number;
  lastActiveAt: string | null;
  /** Consumer-app logins only (login_events.source = 'consumer'). */
  loginCount: number;
  lastLoginAt: string | null;
}

export interface AdminConsumerUsersPage {
  rows: AdminConsumerUserRow[];
  nextCursor: string | null;
}

export type AdminEngagementType = 'event' | 'venue' | 'membership';

/**
 * Where a listing sits on the Engagement report. 'active' is live or awaiting
 * review. Events end ('completed') or are called off ('cancelled'); venues are
 * closed by the partner; plans are switched off ('inactive'). Any type can be
 * 'rejected' by Circls.
 */
export type AdminEngagementShelf = 'active' | 'completed' | 'cancelled' | 'closed' | 'inactive' | 'rejected';

/** One listing on the Engagement report (GET /v1/admin/engagement). */
export interface AdminEngagementRow {
  itemType: AdminEngagementType;
  /** The listing, or for a recurring event the date that stands for it. */
  itemId: string;
  /** Recurring events only: all their dates are counted in this one row. */
  seriesId: string | null;
  /** How many dates a recurring event has; 1 otherwise. */
  dates: number;
  name: string;
  status: string;
  /** Which shelf it is on (see AdminEngagementShelf). */
  shelf: AdminEngagementShelf;
  /** Its page on the consumer site, when customers can open it now; null
   *  otherwise (awaiting review, ended, closed, rejected, organiser hidden). */
  url: string | null;
  /** Events only. */
  startsAt: string | null;
  /** IANA zone the event's date reads in. Events only. */
  timeZone: string | null;
  tenantId: string;
  tenantName: string;
  /** Listing views from the web and mobile apps. */
  views: number;
  /** Distinct signed-in people behind those views. */
  viewers: number;
  /** People with it on their wishlist now. */
  likes: number;
  /** Share taps that sent or copied the link. */
  shares: number;
  /** What customers bought in the consumer app: tickets for an event, one
   *  per court booking or plan, free plan sign-ups included. Optional: absent from an API older than this portal (mid-deploy). */
  sales?: number;
}

export interface AdminEngagementTotals {
  listings: number;
  views: number;
  likes: number;
  shares: number;
  /** Optional: absent from an API older than this portal (mid-deploy). */
  sales?: number;
}

export interface AdminEngagementPage {
  rows: AdminEngagementRow[];
  /** Across every matching listing, not just this page. */
  totals: AdminEngagementTotals;
  nextCursor: string | null;
}

export interface AdminPartnerUserRow {
  userId: string;
  displayName: string | null;
  email: string | null;
  phoneE164: string | null;
  role: 'owner' | 'manager' | 'staff' | 'readonly';
  memberSince: string;
  userCreatedAt: string;
  tenantId: string;
  tenantName: string;
  tenantSlug: string;
  tenantStatus: 'active' | 'suspended';
  subscriptionStatus: string;
  teamSize: number;
  venueCount: number;
  /** What the org sold in the last 30 days. Optional: absent from an API older than this portal (mid-deploy). */
  tenantSales30d?: number;
  /** Partner-portal logins only (login_events.source = 'partners'). */
  loginCount: number;
  lastLoginAt: string | null;
}

export interface AdminPartnerUsersPage {
  rows: AdminPartnerUserRow[];
  nextCursor: string | null;
}

// ── Coupons ───────────────────────────────────────────────────────────────────

export interface Coupon {
  id: string;
  ownerType: 'platform' | 'tenant';
  tenantId: string | null;
  code: string;
  description: string | null;
  scopeType: 'org' | 'venue' | 'event' | 'arena' | 'membership';
  scopeId: string | null;
  discountType: 'percent' | 'fixed';
  discountValue: number;
  maxDiscountPaise: number | null;
  minOrderPaise: number | null;
  visibility: 'public' | 'private';
  validFrom: string | null;
  validUntil: string | null;
  maxRedemptions: number | null;
  perUserLimit: number | null;
  redeemedCount: number;
  status: 'active' | 'paused' | 'expired';
  createdAt: string;
  updatedAt: string;
}

export interface CouponFunderTotals {
  redemptions: number;
  discountPaise: number;
  basePaise: number;
}

export interface CouponStatRow {
  couponId: string;
  code: string;
  redemptions: number;
  discountPaise: number;
  basePaise: number;
}

export interface AdminCouponStats {
  /** Circls-funded discount spend across all tenants. */
  platformFunded: CouponFunderTotals;
  /** Partner-funded discounts across all tenants. */
  orgFunded: CouponFunderTotals;
  /** Per-coupon breakdown of platform (Circls-funded) coupons. */
  byCoupon: CouponStatRow[];
  /** Circls-funded spend per IST month ('YYYY-MM'), oldest→newest. */
  monthly: { month: string; redemptions: number; discountPaise: number }[];
}

// ── Support issues ────────────────────────────────────────────────────────────

export type SupportIssueStatus = 'unresolved' | 'in_progress' | 'backlog' | 'resolved';
export type SupportIssuePriority = 'low' | 'medium' | 'high';
export type SupportIssueSource = 'partner_help' | 'consumer_chatbot';
export type SupportIssueCategory =
  | 'booking_issue'
  | 'refund_request'
  | 'reschedule'
  | 'venue_question'
  | 'payment'
  | 'other';

/** One step of the consumer's MCQ flow (question shown → answer chosen). */
export interface SupportFlowAnswer {
  question: string;
  answer: string;
}

/** Resolved context for the booking a consumer concern is linked to. */
export interface SupportIssueBooking {
  id: string;
  venueName: string | null;
  status: string;
  itemType: string;
}

export interface AdminSupportIssue {
  id: string;
  userId: string;
  message: string;
  status: SupportIssueStatus;
  priority: SupportIssuePriority;
  /** Channel the issue arrived on: partner Help Centre vs consumer Help chatbot. */
  source: SupportIssueSource;
  /** Triage category — only consumer-chatbot concerns carry one. */
  category: SupportIssueCategory | null;
  bookingId: string | null;
  /** The MCQ transcript for a consumer concern; null for partner issues. */
  flowAnswers: SupportFlowAnswer[] | null;
  /** Resolved booking context (null when no booking is linked). */
  booking: SupportIssueBooking | null;
  createdAt: string;
  updatedAt: string;
}

/** Optional filters for the admin support-issues list (#114/#116). */
export interface AdminSupportIssueFilters {
  source?: SupportIssueSource;
  category?: SupportIssueCategory;
  status?: SupportIssueStatus;
}

// ── Questions (consumer support threads) ──────────────────────────────────────
// Keep aligned with apps/api/src/services/questions_service.ts.

/** `general` = support-intake threads with no listing subject (platform tenant). */
export type QuestionSubjectType = 'event' | 'arena' | 'membership' | 'general';
export type QuestionVisibility = 'public' | 'private';
export type QuestionStatus = 'open' | 'answered' | 'closed';
export type QuestionAuthorKind = 'consumer' | 'org' | 'circls';
/** Intake channel: 'forum' (organic ask) or 'support' (Help interview). */
export type QuestionOrigin = 'forum' | 'support';
/** Interview triage category — same six values as support-issue categories. */
export type QuestionCategory = SupportIssueCategory;

/**
 * Subject summary. `general` threads serialize as
 * `{ type: 'general', id: null, name: 'General' }` — the one shape with a null id.
 */
export interface QuestionSubjectSummary {
  type: QuestionSubjectType;
  id: string | null;
  name: string;
}

export interface AdminQuestionThreadRow {
  id: string;
  subjectType: QuestionSubjectType;
  /** Null for `general` threads (no subject row). */
  subjectId: string | null;
  tenantId: string;
  visibility: QuestionVisibility;
  status: QuestionStatus;
  origin: QuestionOrigin;
  /** Null on forum threads. */
  category: QuestionCategory | null;
  /** Booking pinned as context by the support intake; null otherwise. */
  contextBookingId?: string | null;
  /** Excerpt (first 280 chars) of the root message. */
  rootBody: string;
  replyCount: number;
  authorName: string;
  lastMessageAt: string;
  createdAt: string;
  subject?: QuestionSubjectSummary;
  /** ISO timestamp when the thread is archived (hidden from consumers). */
  archivedAt: string | null;
  /** Who archived: 'org' (partner) or 'circls' (admin); null when active. */
  archivedByKind: 'org' | 'circls' | null;
}

export interface AdminQuestionThreadListPage {
  rows: AdminQuestionThreadRow[];
  nextCursor: string | null;
}

export interface QuestionMessageRow {
  id: string;
  threadId: string;
  authorKind: QuestionAuthorKind;
  authorName: string;
  /** True when the message was posted by the calling admin user. */
  own: boolean;
  body: string;
  /** ISO timestamp when hidden by moderation; null when visible. */
  hiddenAt: string | null;
  /** Who hid the message: 'org' (partner) or 'circls' (admin); null when visible. */
  hiddenByKind: 'org' | 'circls' | null;
  createdAt: string;
}

export interface AdminQuestionThreadDetail {
  thread: {
    id: string;
    subjectType: QuestionSubjectType;
    /** Null for `general` threads (no subject row). */
    subjectId: string | null;
    tenantId: string;
    visibility: QuestionVisibility;
    status: QuestionStatus;
    origin: QuestionOrigin;
    /** Null on forum threads. */
    category: QuestionCategory | null;
    /** Booking pinned as context by the support intake; null otherwise. */
    contextBookingId?: string | null;
    /** The support-interview transcript; null on forum threads. */
    flowAnswers?: SupportFlowAnswer[] | null;
    authorUserId: string;
    messageCount: number;
    lastMessageAt: string;
    createdAt: string;
    /** Subject summary (joined name) — always present on detail responses. */
    subject: QuestionSubjectSummary;
    /** Display name of the asker (root-message author). */
    authorName: string;
    /** ISO timestamp when the thread is archived (hidden from consumers). */
    archivedAt: string | null;
    /** Who archived: 'org' (partner) or 'circls' (admin); null when active. */
    archivedByKind: 'org' | 'circls' | null;
  };
  messages: QuestionMessageRow[];
}

/** POST …/messages response: the new message + the (possibly updated) status. */
export interface AdminQuestionReplyResult {
  message: QuestionMessageRow;
  threadStatus: QuestionStatus;
}

/** Optional filters for the admin questions list. */
export interface AdminQuestionFilters {
  status?: QuestionStatus;
  visibility?: QuestionVisibility;
  subjectType?: QuestionSubjectType;
  origin?: QuestionOrigin;
  tenantId?: string;
  /** True selects the archived view; default (false) lists active threads. */
  archived?: boolean;
}

// ── Question thread resolver context ──────────────────────────────────────────
// GET /v1/admin/questions/:threadId/context — keep aligned with
// apps/api/src/services/questions_context_service.ts (admin surface).

export interface QuestionContextMember {
  id: string;
  displayName: string;
  /** When this person joined Circls. */
  memberSince: string;
  /** Always present on the admin surface (null when the user has none). */
  email: string | null;
  phone: string | null;
}

/** One booking row — the pinned booking and the recent list share this shape. */
export interface QuestionContextBooking {
  id: string;
  itemType: string;
  /** Human label: arena / event / membership name (venue name as fallback). */
  label: string;
  status: string;
  totalPaise: number | null;
  currency: string;
  paymentMethod: string;
  timeRange: { start: string; end: string } | null;
  createdAt: string;
}

export interface QuestionContextMembership {
  id: string;
  membershipId: string;
  name: string;
  status: string;
  startsAt: string;
  endsAt: string;
}

export interface QuestionContextPriorThread {
  id: string;
  status: QuestionStatus;
  visibility: QuestionVisibility;
  origin: QuestionOrigin;
  category: QuestionCategory | null;
  subject: QuestionSubjectSummary;
  lastMessageAt: string;
}

export interface QuestionContextActivityRow {
  id: string;
  eventType: string;
  itemType: string | null;
  itemId: string | null;
  props: Record<string, unknown> | null;
  createdAt: string;
}

export interface QuestionContextSupportIssue {
  id: string;
  source: string;
  category: string | null;
  status: string;
  /** First 280 chars of the free-text message. */
  messageExcerpt: string;
  createdAt: string;
}

export interface AdminQuestionThreadContext {
  member: QuestionContextMember;
  /** The booking pinned by the support intake; null when none. */
  contextBooking: QuestionContextBooking | null;
  /** Cross-tenant, latest 10. */
  recentBookings: QuestionContextBooking[];
  memberships: QuestionContextMembership[];
  /** Cross-tenant, latest 10, excludes the current thread. */
  priorThreads: QuestionContextPriorThread[];
  /** Latest 20 consumer-activity rows. */
  recentActivity: QuestionContextActivityRow[];
  /** Historical support_issues by the same user, latest 10. */
  supportIssues: QuestionContextSupportIssue[];
}

// ── Revenue ────────────────────────────────────────────────────────────

/**
 * A slice of sales in one currency. `gross` is what customers paid less
 * refunds; `net` is what the partner is owed once commission comes out — the
 * money that later shows up in a payout. Slices are never summed across
 * currencies.
 */
export interface RevenueSlice {
  /** 'slot' | 'event' | 'membership'. */
  itemType: string;
  currency: string;
  grossPaise: number;
  netPaise: number;
  commissionPaise: number;
  refundsPaise: number;
  bookings: number;
  /**
   * What those bookings sold: tickets for events, one per booking otherwise.
   * Never below `bookings`. The "sales" figure to show beside the money.
   */
  units: number;
}

export interface PlatformRevenue {
  /** ISO-8601; the window these slices cover. */
  from: string;
  to: string;
  slices: RevenueSlice[];
}

/** One registration of an event (GET /v1/admin/events/:id/bookings). */
export interface AdminEventBooking {
  id: string;
  customerName: string | null;
  customerEmail: string | null;
  customerPhone: string | null;
  status: string;
  totalPaise: number;
  currency: 'INR' | 'USD';
  createdAt: string;
  /** 'external' = paid to the partner directly; circls holds no money for it. */
  paymentMethod: string;
  tickets: { tierId: string; tierName: string; quantity: number }[];
  /** Its money has been sent to the partner, who can no longer refund it. */
  paidOut: boolean;
}

/** One court booking (GET /v1/admin/venues/:id/bookings). */
export interface AdminVenueBooking {
  id: string;
  customerName: string | null;
  customerContact: string | null;
  status: string;
  paymentMethod: string;
  totalPaise: number;
  currency: 'INR' | 'USD';
  arenaName: string;
  firstStartAt: string;
  /** Its money has been sent to the partner, who can no longer refund it. */
  paidOut: boolean;
}

/** One member of a plan (GET /v1/admin/memberships/:id/members). */
export interface AdminMember {
  userMembershipId: string;
  /** The booking a refund is made against; null when nothing was paid. */
  bookingId: string | null;
  buyerName: string | null;
  buyerContact: string | null;
  tierName: string | null;
  /** Added by the partner by hand: circls took no money for it. */
  external: boolean;
  refundable: boolean;
  /** Its money has been sent to the partner, who can no longer refund it. */
  paidOut: boolean;
  status: string;
  endsAt: string;
  createdAt: string;
  awaitingPayment: boolean;
  /** Passes still standing besides this one that were bought in the same
   *  payment: a refund ends them too. */
  otherPasses: number;
}

/** What refunding a customer now would return. */
export interface AdminRefundPreview {
  bookingId: string;
  tier: string;
  refundPaise: number;
  amountPaise: number;
  alreadyRefundedPaise: number;
  paidOut?: true;
}

export interface AdminRefundResult {
  bookingId: string;
  status: 'cancelled';
  refundPaise: number;
  refundId?: string;
  /** 'failed' = the gateway refused it: cancelled, but no money went back. */
  refundStatus?: 'pending' | 'processed' | 'failed';
}

/** A slice belonging to one event, plan or venue. */
export interface ItemRevenue extends RevenueSlice {
  itemId: string;
}

export type RevenueGrouping = 'event' | 'membership' | 'venue';

export interface TenantItemRevenue {
  from: string;
  to: string;
  groupBy: RevenueGrouping;
  items: ItemRevenue[];
  /**
   * Money of this kind carrying no id to attribute it to. It counts towards
   * the dashboard's cards, so it is reported rather than dropped — otherwise a
   * tab and a card disagree with nothing on screen explaining the gap.
   */
  unattributed: RevenueSlice[];
}

// ── Tenant earnings (admin view of the partner's own Earnings page) ───────────
// Mirrors apps/partners/lib/api/types.ts. The admin console reads the SAME
// endpoint shape from the same service, so an admin and a partner looking at
// one week see one set of numbers.

/** What was sold. 'venue' covers court/arena slot bookings. */
export type EarningsStream = 'event' | 'membership' | 'venue';

/** A net total in one currency. Currencies are never summed together. */
export interface EarningsTotal {
  currency: string;
  /** Net payable to the partner, in minor units. Negative if refunds won. */
  netPaise: number;
  /** The slice of `netPaise` already transferred on a completed payout. */
  paidPaise: number;
  bookings: number;
  /**
   * What was sold: tickets for events, one per booking otherwise. Never below
   * `bookings`. The count to show beside the money.
   */
  units: number;
}

export interface EarningsStreamTotal extends EarningsTotal {
  stream: EarningsStream;
}

/** Net for one individual event, membership plan, or venue. */
export interface EarningsItem extends EarningsStreamTotal {
  /** Null when the booking carried nothing to attribute the money to. */
  id: string | null;
  name: string | null;
  venueName: string | null;
}

/**
 * Cash taken at the partner's own desk, in one currency: walk-in bookings
 * marked paid to them, and what the members they added by hand paid. Never
 * part of a Circls payout. `amountMinor` is both parts together.
 */
export interface DeskTakings {
  currency: string;
  /** Everything taken at the desk, in minor units. */
  amountMinor: number;
  /** Walk-in bookings marked paid at the desk, and what they came to. */
  bookings: number;
  /** Optional: absent from an API older than this console (mid-deploy), which
   *  reported bookings only — `amountMinor` is then the bookings figure. */
  bookingsMinor?: number;
  /** Members added by hand with an amount recorded, and what they paid.
   *  Optional for the same reason. */
  members?: number;
  membersMinor?: number;
}

export interface TenantEarnings {
  from: string;
  to: string;
  total: EarningsTotal[];
  byStream: EarningsStreamTotal[];
  items: EarningsItem[];
  /** Not included in any total above. */
  desk: DeskTakings[];
}

/** One line of a payout: what it paid for, and whether that line is settled. */
export interface TenantPayoutItem {
  id: string;
  payoutId: string;
  periodStart: string | null;
  periodEnd: string | null;
  /** 'slot' | 'event' | 'membership' | 'advance' | 'unattributed'. */
  itemType: string;
  itemId: string | null;
  currency: string;
  amountPaise: number;
  status: 'pending' | 'paid';
  paidAt: string | null;
  paidReference: string | null;
}

// ── Feedback report (GET /v1/admin/feedback) ─────────────────────────────────

export type AdminFeedbackView = 'ratings' | 'consumer' | 'partner' | 'poll';
export type AdminRatingKind = 'event_feedback' | 'venue_feedback' | 'membership_feedback';

/** Who answered, with the phone/email snapshotted when they did. */
export interface AdminFeedbackPerson {
  userId: string;
  name: string | null;
  phone: string | null;
  email: string | null;
}

export interface AdminRatingRow {
  id: string;
  kind: AdminRatingKind;
  /** 1–10. */
  rating: number;
  comment: string | null;
  source: string;
  createdAt: string;
  person: AdminFeedbackPerson;
  tenant: { id: string; name: string } | null;
  /** Event name, venue name, or membership plan name; its venue; when it was. */
  subject: { name: string | null; place: string | null; date: string | null };
}

/** A website survey answer. Area ratings are null for "Haven't tried yet". */
export interface AdminSiteFeedbackRow {
  id: string;
  overallRating: number;
  discoveryRating: number | null;
  bookingRating: number | null;
  eventCreationRating: number | null;
  venueCreationRating: number | null;
  membershipCreationRating: number | null;
  challenges: string | null;
  comments: string | null;
  source: string;
  createdAt: string;
  person: AdminFeedbackPerson;
  /** Partner answers: the org answered for. */
  tenant: { id: string; name: string } | null;
}

export interface AdminPollRow {
  id: string;
  question: string;
  answer: string;
  /** What they typed when they chose "Other". */
  other: string | null;
  source: string;
  createdAt: string;
  person: AdminFeedbackPerson;
}

interface FeedbackAverage {
  count: number;
  /** One decimal; null when nobody answered. */
  average: number | null;
}

export type AdminFeedbackPage =
  | {
      view: 'ratings';
      rows: AdminRatingRow[];
      nextCursor: string | null;
      /** First page only; null on "Load more" pages. */
      summary: (FeedbackAverage & { events: FeedbackAverage; venues: FeedbackAverage; memberships: FeedbackAverage }) | null;
    }
  | {
      view: 'consumer' | 'partner';
      rows: AdminSiteFeedbackRow[];
      nextCursor: string | null;
      summary: {
        count: number;
        overall: number | null;
        discovery: number | null;
        booking: number | null;
        eventCreation: number | null;
        venueCreation: number | null;
        membershipCreation: number | null;
      } | null;
    }
  | {
      view: 'poll';
      rows: AdminPollRow[];
      nextCursor: string | null;
      summary: { count: number; answers: { answer: string; count: number }[] } | null;
    };

// ── Server-driven UI (admin → Screens) ──────────────────────────────────────

export type SduiApp = 'consumer' | 'partners';
export type SduiPlatform = 'ios' | 'android';
/** Lowest app build per platform ('ios' | 'android' | '*') that may render a layout. */
export type SduiMinBuild = Partial<Record<SduiPlatform | '*', number>>;

export interface AdminScreenSummary {
  app: SduiApp;
  key: string;
  publishedVersion: number | null;
  draftVersion: number | null;
  updatedAt: string;
}

export interface AdminScreenHead {
  id: string;
  app: SduiApp;
  key: string;
  version: number;
  status: 'draft' | 'published' | 'archived';
  schemaVersion: number;
  minBuild: SduiMinBuild;
  note: string | null;
  createdByUserId: string | null;
  createdAt: string;
  publishedAt: string | null;
}

export interface AdminScreenRow extends AdminScreenHead {
  body: Record<string, unknown>;
}

export interface AdminScreenDetail {
  published: AdminScreenRow | null;
  draft: AdminScreenRow | null;
  history: AdminScreenHead[];
}

export type SduiFlags = Record<string, boolean>;

export interface SduiUpdateNotice {
  minSupportedBuild: SduiMinBuild;
  message: { title: string; body: string; url: string };
}
