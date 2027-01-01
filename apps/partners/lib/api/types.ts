// Local mirror of the API response shapes the portal consumes. (A shared
// @circls/api-types package is a future consolidation; kept local for now.)
import type { PassRules } from '@/lib/pass_rules';

export interface User {
  id: string;
  firebaseUid: string;
  phoneE164: string | null;
  email: string | null;
  displayName: string | null;
  status: 'active' | 'suspended';
}

export interface Tenant {
  id: string;
  name: string;
  slug: string;
  isPlatform?: boolean;
  subscriptionStatus: string;
  status: string;
  /** Where the org is based (free text on the profile); picks its Terms document. */
  country?: string | null;
  /** Terms & Conditions acceptance state — null until the org accepts. */
  termsVersion?: string | null;
  termsRegion?: 'US' | 'IN' | null;
  termsAcceptedAt?: string | null;
  /** The signed-in user's own role here — only on /v1/me/tenants rows. */
  myRole?: TenantRole;
  /** On the Circls org's row: the signed-in user is a Circls super admin. */
  mySuperAdmin?: boolean;
  /**
   * An org the signed-in super admin opened without being a member (from
   * POST /v1/super-admin/tenants/:id/visit): SUPER_ADMIN_CAPS, not myRole's.
   */
  superAdminVisit?: boolean;
  /** On a super admin's visit: when the org's "Get help from Circls" access ends. */
  circlsSupportUntil?: string;
}

/**
 * GET /v1/tenants/:id/deletion-check — what the organisation has on record and
 * what customers still hold, read before an Owner deletes it.
 */
export interface TenantDeletionCheck {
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

/** A partner org that has let Circls in (GET /v1/super-admin/tenants). */
export interface SuperAdminOrgHit {
  id: string;
  name: string;
  slug: string;
  status: string;
  city: string | null;
  /** When Circls's access ends. */
  expiresAt: string;
  /** What the org asked for help with, if it said. */
  note: string | null;
}

/** Whether the org has let Circls in (GET /v1/tenants/:id/circls-support). */
export interface CirclsSupportStatus {
  active: {
    grantId: string;
    expiresAt: string;
    startedAt: string;
    note: string | null;
    requestedByName: string | null;
    /** The Circls super admins who have opened the org during this access. */
    helpers: { userId: string; name: string | null }[];
  } | null;
}

/** Social handles/URLs an org advertises (PR #107). All optional. */
export interface TenantSocials {
  instagram?: string;
  facebook?: string;
  x?: string;
  youtube?: string;
}

/**
 * The editable org/brand profile (PR #107) as returned by GET /v1/tenants/:id
 * and PATCH /v1/tenants/:id. `logoUrl` is the derived public R2 URL (null when
 * no logo is set).
 */
export interface TenantProfile {
  id: string;
  name: string;
  slug: string;
  description: string | null;
  contactEmail: string | null;
  contactPhone: string | null;
  websiteUrl: string | null;
  socials: TenantSocials | null;
  addressLine1: string | null;
  addressLine2: string | null;
  city: string | null;
  state: string | null;
  postalCode: string | null;
  country: string | null;
  logoStorageKey: string | null;
  logoUrl: string | null;
  status: string;
  termsVersion: string | null;
  termsRegion: 'US' | 'IN' | null;
  termsAcceptedAt: string | null;
  /** Which kinds of email circls sends the org (Settings → Notifications). */
  emailPrefs: TenantEmailPrefs;
}

/** One switch per kind of org email; every kind defaults to on. */
export interface TenantEmailPrefs {
  /** New-booking emails. */
  booking: boolean;
  /** Listing approved / changes needed. */
  listing: boolean;
  /** A member's pass has ended. */
  membership: boolean;
}

/**
 * Listing lifecycle status (subproject B). New venues/arenas are created as
 * `pending_review` and must be approved by Circls before they go live; admins
 * may also `reject` them. Partners only view these here.
 */
export type ListingStatus =
  | 'draft'
  | 'pending_review'
  | 'active'
  | 'rejected'
  | 'suspended'
  | 'inactive';

/** Per-weekday opening hours (PR #109): keys "0"–"6" (0 = Sunday); empty/missing
 *  array = closed that day; times are venue-local "HH:MM". */
export type OpeningHours = Record<string, { open: string; close: string }[]>;

/** Why Circls rejected a listing, from its review. Detail reads of a
 *  rejected venue / arena / event / plan carry it as `rejection`. */
export interface ListingRejection {
  /** What Circls asked to change; null when no reason was given. */
  reason: string | null;
  rejectedAt: string;
}

export interface Venue {
  id: string;
  tenantId: string;
  name: string;
  tzName: string;
  lat: number | null;
  lng: number | null;
  /** Set while lat/lng are Google's (picked from address search, pin unmoved). */
  coordsPlaceId?: string | null;
  /** When Google returned lat/lng (ISO); set with coordsPlaceId. */
  coordsFetchedAt?: string | null;
  status: ListingStatus;
  /** What the venue was before its partner closed it; reopening restores it.
   *  Null while open, and for venues closed before this was recorded. */
  statusBeforeClose?: ListingStatus | null;
  tags: string[];
  // Trust metadata (PR #109). Present on GET /v1/venues/:id; nullable.
  description?: string | null;
  amenities?: string[];
  openingHours?: OpeningHours | null;
  contactPhone?: string | null;
  contactEmail?: string | null;
  addressLine1?: string | null;
  addressLine2?: string | null;
  city?: string | null;
  state?: string | null;
  postalCode?: string | null;
  country?: string | null;
  /** GET /v1/venues/:id of a rejected venue: why. */
  rejection?: ListingRejection | null;
  /** What its address still lacks before review (or, once live, for customers). */
  missing?: ('street' | 'city')[];
}

// ── QR tickets ────────────────────────────────────────────────────────────────

/**
 * QR ticket issuance rules on an event / arena / membership. Stored as JSONB;
 * `null` on the row = QR tickets disabled. The rules are frozen onto each pass
 * at issuance — edits only affect future purchases.
 */
export interface QrTicketConfig {
  enabled: boolean;
  /** false = single-use (spent by the first successful scan). */
  multiUse: boolean;
  /** Scan cap for multi-use passes; null = unlimited. Ignored when single-use. */
  maxScans: number | null;
  /** Minutes before the item starts that the pass becomes valid; null = valid on issue. */
  validFromOffsetMin: number | null;
  /** Minutes after the item ends that the pass expires; null = expires at item end. */
  validUntilOffsetMin: number | null;
}

// ── Post-booking redirect ─────────────────────────────────────────────────────

/**
 * The link a partner sends customers to once an event booking is confirmed —
 * a registration form, a community chat invite, a waiver. Stored as JSONB;
 * `null` on the event = nothing shown after booking.
 */
export interface PostBookingRedirect {
  /** Absolute http(s) destination (the API rejects any other scheme). */
  url: string;
  /** Partner's own copy explaining the link; null = generic wording. */
  description: string | null;
  /** true = the confirmation screen counts down and opens it in a new tab
   *  (skippable); false = the customer taps through only if they want to. */
  forced: boolean;
}

export type QrScanOutcome =
  | 'valid'
  | 'not_found'
  | 'revoked'
  | 'expired'
  | 'not_yet_valid'
  | 'already_used'
  // The member's own access rules turned them away.
  | 'not_valid_today'
  | 'outside_hours'
  | 'no_visits_left'
  | 'weekly_limit_reached';

/** What door staff sees after a scan — enough to admit or turn away. */
export interface QrScanTicket {
  id: string;
  itemType: string;
  label: string | null;
  bookingId: string | null;
  customerName: string | null;
  /** ISO-8601, or null = valid from issue. */
  validFrom: string | null;
  /** ISO-8601, or null = never expires. */
  validUntil: string | null;
  multiUse: boolean;
  maxScans: number | null;
  scanCount: number;
  firstScannedAt: string | null;
  lastScannedAt: string | null;
  status: string;
  /** For a booking's pass: how many passes the booking holds, and how many
   *  of them are still to come after this scan. Null for a membership pass. */
  bookingPasses?: { total: number; waiting: number } | null;
  /** The event's or venue's zone, for a booking's pass. Absent from an older API. */
  tz?: string | null;
  /** A member's pass with access rules: where it stands as of this scan. */
  pass?: QrScanPass | null;
}

export interface QrScanPass {
  /** The tier's note for door staff. */
  doorNote: string | null;
  /** The pass has not started: its clock begins at the first check-in. */
  awaitingStart: boolean;
  /** This scan started the pass's clock. */
  startedNow: boolean;
  /** ISO-8601: when the pass ends (its use-by date while it waits to start). */
  endsAt: string;
  visitsUsed: number;
  /** A punch pass: the visits it was sold with. */
  visitsTotal: number | null;
  visitsThisWeek: number;
  visitsPerWeek: number | null;
}

/** One pass of a booking, as door staff pick from them. Never its code. */
export interface BookingPass {
  id: string;
  /** "Gold", "Bronze · 2 of 2", an arena name. */
  label: string | null;
  status: 'active' | 'used' | 'revoked';
  multiUse: boolean;
  maxScans: number | null;
  scanCount: number;
  /** ISO-8601 */
  lastScannedAt: string | null;
  validFrom: string | null;
  validUntil: string | null;
  /** The friend who accepted this ticket, by first name (null when they gave
   *  none). Null = not shared or not accepted yet; absent from an older API. */
  sharedWith?: { name: string | null } | null;
}

export interface QrScanResult {
  outcome: QrScanOutcome;
  /** null only for not_found. */
  ticket: QrScanTicket | null;
}

/** Last-used schedule-builder template, persisted per arena for prefill. */
export interface ScheduleTemplate {
  quantizationMin: number;
  defaultPriceRupees: number;
  bands: { startMin: number; endMin: number; priceRupees: number }[];
}

/**
 * The weekly plan auto-rollover releases from: the exact cells the partner
 * built (grid edits included). `cells[].startTimeMin` is minutes from the
 * business day's local midnight and may exceed 1439 (overnight); prices are
 * minor units of the venue currency.
 */
export interface RolloverPlan {
  quantizationMin: number;
  businessDayStartMin: number;
  cells: {
    dayOfWeek: number;
    startTimeMin: number;
    durationMin: number;
    price?: number | null;
    blocked?: boolean;
  }[];
  /** Team member who saved the plan. */
  savedByUserId: string;
  /** ISO-8601. */
  savedAt: string;
}

export interface Arena {
  id: string;
  venueId: string;
  name: string;
  sport: string | null;
  slotDurationMin: number;
  /** Minute-of-day the business day begins (default 180 = 3am). */
  businessDayStartMin: number;
  /** Last-used builder template, or null before the first release. */
  scheduleTemplate: ScheduleTemplate | null;
  /** Auto-rollover: while on, the next 7 business days are kept released from `rolloverPlan`. */
  autoRolloverEnabled: boolean;
  /** The saved rolling plan; kept when rollover is switched off. Null until first saved. */
  rolloverPlan: RolloverPlan | null;
  /** ISO-8601 — when the plan or the on/off flag last changed. */
  rolloverUpdatedAt: string | null;
  /** ISO-8601 — the worker's last check of this arena, or null if never. */
  rolloverLastRunAt: string | null;
  /** QR ticket rules for bookings on this arena; null = disabled. */
  qrTicketConfig: QrTicketConfig | null;
  status: ListingStatus;
  /** What the arena was before its partner closed it; reopening restores it. */
  statusBeforeClose?: ListingStatus | null;
  tags: string[];
  /** Seats per slot; null = not set. */
  capacity?: number | null;
  /** GET /v1/arenas/:id of a rejected arena: why. */
  rejection?: ListingRejection | null;
}

/** A venue photo. `url` is the public, CDN-cacheable R2 URL to render. */
export interface VenueImage {
  id: string;
  venueId: string;
  storageKey: string;
  url: string;
  mimeType: string;
  sizeBytes: number | null;
  position: number;
  /** Intrinsic pixel size. Null on photos uploaded before we captured it —
   *  those fall back to a fixed-height crop on the consumer detail page. */
  width: number | null;
  height: number | null;
  /** Crop anchor in 0..1 image space, applied as CSS `object-position` on the
   *  consumer card crop. 0.5/0.5 (the default) is a plain centre crop. */
  focalX: number;
  focalY: number;
  createdAt: string;
}

/** An event photo. `url` is the public, CDN-cacheable R2 URL to render. */
export interface EventImage {
  id: string;
  eventId: string;
  storageKey: string;
  url: string;
  mimeType: string;
  sizeBytes: number | null;
  position: number;
  /** Intrinsic pixel size. Null on photos uploaded before we captured it —
   *  those fall back to a fixed-height crop on the consumer detail page. */
  width: number | null;
  height: number | null;
  /** Crop anchor in 0..1 image space, applied as CSS `object-position` on the
   *  consumer card crop. 0.5/0.5 (the default) is a plain centre crop. */
  focalX: number;
  focalY: number;
  createdAt: string;
}

/** Response from the upload-presign endpoint — the client PUTs to `uploadUrl`. */
export interface PresignedUpload {
  uploadUrl: string;
  storageKey: string;
  headers: Record<string, string>;
  expiresIn: number;
}

export interface Slot {
  id: string;
  tenantId: string;
  arenaId: string;
  timeRange: string;
  pricePaise: number;
  status: 'open' | 'held' | 'blocked' | 'booked';
  holdExpiresAt: string | null;
  bookingId: string | null;
  releaseId: string | null;
  deletedAt: string | null;
  createdAt: string;
  updatedAt: string;
  /** ISO-8601 string: lower bound of time_range (from Postgres lower(time_range)). */
  startAt: string;
  /** ISO-8601 string: upper bound of time_range (from Postgres upper(time_range)). */
  endAt: string;
}

export interface Booking {
  id: string;
  slotArenaId: string | null;
  timeRange: string | null;
  status: string;
  channel: string;
  paymentMethod: string;
  pricePaise: number | null;
}

export type BookingStatus = 'pending' | 'confirmed' | 'cancelled' | 'completed' | 'no_show';

export interface BookingListItem {
  id: string;
  customerName: string | null;
  customerContact: string | null;
  note: string | null;
  status: BookingStatus;
  channel: string;
  totalPaise: number;
  createdAt: string;
  arenaId: string;
  arenaName: string;
  firstStartAt: string;
  lastEndAt: string;
  slotCount: number;
  /** The booking's QR passes, one per court; [] when none was issued. Absent
   *  from an older API. */
  passes?: BookingPass[];
}

export interface BookingSlot {
  id: string;
  startAt: string;
  endAt: string;
  pricePaise: number;
  status: string;
  /** Court for this slot — set so multi-court (cart) bookings stay legible. */
  arenaName: string;
}

export interface BookingDetail {
  id: string;
  /** The booking's organisation — whose roles decide what you may do with it. */
  tenantId: string;
  customerName: string | null;
  customerContact: string | null;
  note: string | null;
  status: BookingStatus;
  channel: string;
  paymentMethod: string;
  totalPaise: number;
  createdAt: string;
  venueId: string;
  arenaId: string;
  arenaName: string;
  slots: BookingSlot[];
  /** Null unless the booking has been rescheduled. */
  lastReschedule: BookingRescheduleInfo | null;
}

/** The last reschedule of a court booking (see the API's reschedule_service). */
export interface BookingRescheduleInfo {
  at: string;
  reason: string;
  /** newTotal - paid at the time: positive = to collect, negative = owed back. */
  priceDeltaPaise: number;
  /** When the difference was recorded as settled at the counter, if it has been. */
  settledAt: string | null;
}

/** POST /v1/bookings/:id/reschedule — the booking, moved to other slots. */
export interface RescheduleResult {
  bookingId: string;
  status: 'confirmed';
  arenaId: string;
  fromSlotIds: string[];
  toSlotIds: string[];
  /** ISO-8601: the new span. */
  startAt: string;
  endAt: string;
  /** What the customer paid, unchanged by the move. */
  paidPaise: number;
  /** What the new slots add up to. */
  newTotalPaise: number;
  /** newTotal - paid: positive = collect at the venue, negative = owed back. */
  priceDeltaPaise: number;
  /** When the difference was settled at the counter as part of the move. */
  settledAt: string | null;
}

/** POST /v1/bookings/:id/reschedule/settle — the difference changed hands. */
export interface SettleRescheduleResult {
  bookingId: string;
  paymentId: string;
  /** Signed: positive = collected from the customer, negative = handed back. */
  amountPaise: number;
  settledAt: string;
}

export interface AnalyticsTrendDay {
  /** 'YYYY-MM-DD' (IST) */
  date: string;
  /** Bookings made that day — courts, events and memberships. */
  bookings: number;
  /** What those bookings sold: tickets for an event, one per court booking or
   *  plan. Optional: absent from an API older than this portal (mid-deploy). */
  sales?: number;
  /** Money taken that day, less refunds made that day. Negative on a day whose
   *  refunds outweighed its sales. */
  revenuePaise: number;
}

/** A revenue bucket: amount in the currency's minor units (paise/cents).
 *  Can be negative — see AnalyticsTrendDay.revenuePaise. */
export interface MoneyByCurrency {
  currency: string;
  amountMinor: number;
}

/** A full 7-day trend for one currency (tenants usually have exactly one). */
export interface AnalyticsTrendSeries {
  currency: string;
  /** 7 entries, oldest → newest (inclusive of today) */
  days: AnalyticsTrendDay[];
}

/**
 * The dashboard's Overview. Money is what was actually taken — captured
 * payments less refunds, plus what the partner took at the desk — dated by
 * the day it moved, so these reconcile with the Activity feed. Occupancy
 * alone stays slot-based and session-dated: it measures court time, not money.
 */
export interface Analytics {
  /** Bookings made today, across courts, events and memberships. */
  bookingsToday: number;
  /** What today's bookings sold: tickets for an event, one per court booking
   *  or plan. Optional: absent from an API older than this portal (mid-deploy). */
  salesToday?: number;
  /** One entry per currency with money taken today; [] when none. */
  revenueToday: MoneyByCurrency[];
  /** One entry per currency with money taken in the window; [] when none. */
  revenue7d: MoneyByCurrency[];
  /** Share of bookable court time taken over the window. */
  occupancy7dPct: number;
  /** One series per currency with money taken in the window; [] when none. */
  trend7d: AnalyticsTrendSeries[];
}

// ── Commission-free period ────────────────────────────────────────────────────
// Mirrors apps/api/src/services/commission_waiver.ts. Every org's first
// `months` months from its first paid booking carry no Circls commission.
// Dates are YYYY-MM-DD; `endsOn` is the day commission starts.

export interface CommissionWaiver {
  status: 'not_started' | 'active' | 'ended';
  startsOn: string | null;
  endsOn: string | null;
  firstPaidOn: string | null;
  startSetByAdmin: boolean;
  endSetByAdmin: boolean;
  /** Commission agreed for after the period, in bps; null = not stated. */
  afterWaiverBps: number | null;
  /** Today in the org's zone. */
  today: string;
  /** Default length of the period, in months. */
  months: number;
}

// ── Earnings ──────────────────────────────────────────────────────────────────
// Net payable for a chosen window. Mirrors apps/api/src/services/earnings_service.ts,
// which returns net ONLY — there is deliberately no gross, commission or fee
// field to render, so the portal cannot show a partner a figure that isn't
// theirs to keep.

/** What was sold. 'venue' covers court/arena slot bookings. */
export type EarningsStream = 'event' | 'membership' | 'venue';

/** A net total in one currency. Currencies are never summed together. */
export interface EarningsTotal {
  currency: string;
  /** Net payable, in minor units. Negative when refunds outran sales. */
  netPaise: number;
  /**
   * How much has already been transferred, in minor units.
   *
   * Normally below `netPaise`, because sales count on the day the customer
   * paid while the money moves on the weekly payout cycle. It can also exceed
   * it: a refund raised after those sales were paid out lowers the period's
   * net without reclaiming what was already sent, and the difference comes off
   * a future payout.
   */
  paidPaise: number;
  bookings: number;
  /**
   * What was sold: tickets for events, one per booking otherwise. Never below
   * `bookings`. This is the count to show beside the money — an event booking
   * can hold several tickets.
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
  /** Optional: absent from an API older than this portal (mid-deploy), which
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

export interface AuditLogItem {
  id: string;
  action: string;
  entityType: string;
  entityId: string | null;
  actorUserId: string | null;
  actorName: string | null;
  /** The actor is on the Circls team, not this org's (a super admin, or an admin). */
  actorIsCircls?: boolean;
  before: unknown;
  after: unknown;
  /** ISO-8601 */
  createdAt: string;
}

export interface AuditLogPage {
  rows: AuditLogItem[];
  nextCursor: string | null;
}

// ── Notifications (Phase 13) ──────────────────────────────────────────────────

export type NotificationChannel = 'sms' | 'email' | 'whatsapp';
export type NotificationStatus = 'pending' | 'sent' | 'failed' | 'skipped';

export interface NotificationItem {
  id: string;
  channel: NotificationChannel;
  status: NotificationStatus;
  recipient: string;
  templateKey: string;
  providerMessageId: string | null;
  error: string | null;
  /** ISO-8601 — null when not scheduled (sent immediately). */
  scheduledFor: string | null;
  /** ISO-8601 — null while still pending or failed. */
  sentAt: string | null;
  /** ISO-8601 */
  createdAt: string;
}

export interface NotificationsPage {
  rows: NotificationItem[];
  nextCursor: string | null;
}

// ── Phase 14: cancellations + payments ledger ────────────────────────────────

/** How the cancellation engine decided a refund (the API's `RefundTier`):
 *  the policy tiers, plus nothing-was-captured and already-refunded-in-full. */
export type RefundTier =
  | 'full'
  | 'partial'
  | 'none'
  | 'override'
  | 'free'
  | 'external'
  | 'uncaptured'
  | 'already_refunded';

export interface CancelResult {
  bookingId: string;
  status: 'cancelled';
  refundPaise: number;
  refundId?: string;
  policy: RefundTier;
}

/** GET /v1/bookings/:id/refund-preview — what cancelling now would refund,
 *  decided by the server exactly as the cancel itself will. */
export interface RefundPreview {
  bookingId: string;
  tier: RefundTier;
  refundPaise: number;
  /** What was charged: the charge row, else the booking total. */
  amountPaise: number;
  /** Refunded against the booking before now (e.g. a goodwill refund). */
  alreadyRefundedPaise: number;
  /** Set when the money has already been paid out to the partner: the refund
   *  would be refused, and only Circls can make it. */
  paidOut?: true;
}

export type PaymentKind = 'charge' | 'refund' | 'adjustment';
export type PaymentStatus =
  | 'pending'
  | 'authorized'
  | 'captured'
  | 'failed'
  | 'refunded'
  | 'partially_refunded';

export interface Payment {
  id: string;
  bookingId: string;
  tenantId: string;
  provider: 'razorpay' | 'stub' | 'external';
  providerOrderId: string | null;
  providerPaymentId: string | null;
  /** Signed: positive for charges, negative for refunds. Paise. */
  amountPaise: number;
  currency: string;
  status: PaymentStatus;
  kind: PaymentKind;
  metadata: Record<string, unknown>;
  settlementHoldUntil: string | null;
  settlementReleasedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

// ── Events (Phase 15) ────────────────────────────────────────────────────────

export type EventStatus =
  | 'draft'
  | 'pending_review'
  | 'published'
  | 'rejected'
  | 'cancelled'
  /** Ended early by the partner: it ran, and has stopped selling. */
  | 'completed';

/**
 * Who can find/enter the event once published: `public` = normal discovery;
 * `unlisted` = hidden from consumer listings, reachable only by direct link;
 * `access_code` = listed as invite-only, entry gated per `entryMode`.
 */
export type EventVisibility = 'public' | 'unlisted' | 'access_code';

/** Into an `access_code` event: with the shared code, or by applying and being approved. */
export type EventEntryMode = 'code' | 'application';

export interface VenueEvent {
  id: string;
  tenantId: string;
  venueId: string | null;
  addressJson: Record<string, unknown> | null;
  lat: number | null;
  lng: number | null;
  /** As on Venue. */
  coordsPlaceId?: string | null;
  coordsFetchedAt?: string | null;
  tzName: string | null;
  name: string;
  description: string | null;
  /** ISO-8601; null on a draft that has no dates yet. */
  startsAt: string | null;
  /** ISO-8601; null on a draft that has no dates yet. */
  endsAt: string | null;
  pricePaise: number;
  capacity: number | null;
  /** Per-customer ticket cap for the whole event (all tiers); null = no limit. */
  maxPerUser: number | null;
  status: EventStatus;
  /** Consumer discovery/entry mode. */
  visibility: EventVisibility;
  /** Entry code for invite-only events that use one; null otherwise. */
  accessCode: string | null;
  /** How people get into an invite-only event. Optional for an older API. */
  entryMode?: EventEntryMode;
  /** Asked of people applying to attend; [] when the event takes no applications. */
  applicationQuestions?: ApplicationQuestion[];
  /** QR ticket rules for registrations; null = disabled. */
  qrTicketConfig: QrTicketConfig | null;
  /** Where confirmed bookers are sent next; null = nothing shown. */
  postBookingRedirect: PostBookingRedirect | null;
  /** Groups the dates of a recurring event; null for one-off events. */
  seriesId: string | null;
  /** Non-null = on the partner's archive shelf. Never affects consumers. */
  archivedAt: string | null;
  /** Ticket tiers for the event (min 1). Present on the detail endpoint. */
  tiers: EventTier[];
  /**
   * Ordered sub-events; a tier joins one through `groupKey`. Same shape as a
   * membership's tier groups. [] = no sub-events. Optional only so a portal
   * deployed ahead of its API still renders.
   */
  tierGroups?: MembershipTierGroup[];
  /** Detail read only: extras sold with the tickets. Optional for an older API. */
  addOns?: AddOn[];
  /** Detail read only: what a draft or rejected event still lacks before review ('dates' | 'location' | 'tiers'); [] otherwise. */
  missing?: ('dates' | 'location' | 'tiers')[];
  /** Detail read of a rejected event: why Circls rejected it. */
  rejection?: ListingRejection | null;
  /** Registration questions consumers answer at booking. Present on the detail endpoint. */
  questions: EventQuestion[];
}

/**
 * Event as returned by the LIST endpoints (venue/tenant). Same shape as
 * {@link VenueEvent} but without the per-event `tiers`/`questions` arrays,
 * which only the detail endpoint hydrates. `pricePaise` is kept in sync as the
 * min tier price.
 */
export type VenueEventSummary = Omit<VenueEvent, 'tiers' | 'questions'>;

/**
 * An extra sold with an event's tickets or a membership's passes (shoe
 * rental, racquet hire), with what has sold and what is left.
 */
export interface AddOn {
  id: string;
  name: string;
  description: string | null;
  pricePaise: number;
  /** Null = unlimited. */
  stock: number | null;
  /** Most one purchase may hold; null = no cap. */
  maxPerOrder: number | null;
  /** The tiers it is offered with; null = every tier. */
  tierIds: string[] | null;
  sold: number;
  remaining: number | null;
}

/** A ticket tier on an event, with live sold/remaining counts. */
export interface EventTier {
  id: string;
  name: string;
  description: string | null;
  pricePaise: number;
  capacity: number | null;
  /** Per-tier QR override; null = inherit the event's `qrTicketConfig`. */
  qrTicketConfig: QrTicketConfig | null;
  /** The sub-event (event `tierGroups` key) this tier is under; null = none. */
  groupKey?: string | null;
  /** When this tier runs (ISO), inside the event; null = the whole event. */
  startsAt?: string | null;
  endsAt?: string | null;
  sold: number;
  remaining: number | null;
}

/** A custom registration question on an event (draft-editable, like tiers). */
export interface EventQuestion {
  id: string;
  label: string;
  /** 'text' = free text; 'select' = one of `options`; 'multiselect' = any of them. */
  type: 'text' | 'select' | 'multiselect';
  required: boolean;
  /** Choices for 'select' / 'multiselect' questions; null for free-text. */
  options: string[] | null;
  sortOrder: number;
}

/** A question someone answers when applying to attend; in the order asked. */
export type ApplicationQuestion = Omit<EventQuestion, 'sortOrder'>;

export type EventApplicationStatus = 'pending' | 'approved' | 'declined';

/** Someone's application to attend an invite-only event. */
export interface EventApplication {
  id: string;
  status: EventApplicationStatus;
  name: string | null;
  email: string | null;
  phone: string | null;
  /** As answered, with each question's wording at the time. */
  answers: { questionId: string; label: string; answer: string }[];
  /** They hold a confirmed booking for the event. */
  booked: boolean;
  /** ISO-8601 */
  createdAt: string;
  /** ISO-8601; null while waiting. */
  decidedAt: string | null;
}

export interface EventApplicationList {
  /** Waiting ones first, then newest first. */
  rows: EventApplication[];
  counts: Record<EventApplicationStatus, number>;
}

/** A consumer registration for an event (partner-facing). */
export interface EventBookingTicketLine {
  tierName: string;
  quantity: number;
  /** Absent from an API that predates sub-events and tier times. */
  tierId?: string;
  /** The tier's sub-event key (name in the event's `tierGroups`); null = none. */
  groupKey?: string | null;
  /** The tier's own times (ISO); null = the whole event. */
  startsAt?: string | null;
  endsAt?: string | null;
}

/** One registration-question answer on a booking (label snapshotted at booking). */
export interface EventBookingAnswerLine {
  questionId: string;
  label: string;
  answer: string;
}

export interface EventBooking {
  id: string;
  customerName: string | null;
  customerContact: string | null;
  /** From the linked user account, falling back to `customerContact` when it looks like an email. */
  customerEmail: string | null;
  /** From the linked user account, falling back to `customerContact` when it looks like a phone. */
  customerPhone: string | null;
  status: string;
  totalPaise: number;
  /** ISO-8601 */
  createdAt: string;
  /** 'external' marks a registration taken off-platform: circls processed no
   *  money, so a zero total means "not our money", not "free ticket". */
  paymentMethod: string;
  /** Ticket lines (tier name + quantity), in tier sort order. */
  tickets: EventBookingTicketLine[];
  /** Registration-question answers, in question sort order. */
  answers: EventBookingAnswerLine[];
  /** Add-ons bought with the tickets (what to hand over). Absent from an older API. */
  addOns?: { name: string; quantity: number }[];
  /** Door check-in progress across the booking's QR passes. Optional only so
   *  a portal deployed ahead of its API still renders the list. */
  checkIn?: EventBookingCheckIn;
  /** Those passes, with when each is valid. Absent from an older API. */
  passes?: BookingPass[];
  /** Circls has already sent this registration's money to the partner, so
   *  only Circls can refund it. Absent from an older API. */
  paidOut?: boolean;
}

/** How far a registration is through the door (revoked passes not counted). */
export interface EventBookingCheckIn {
  /** Passes issued: one per seat. 0 = the tier sells without QR passes. */
  issued: number;
  /** Passes scanned at least once. */
  admitted: number;
  /** ISO-8601 of the latest scan, or null when none was scanned. */
  lastScannedAt: string | null;
}

// ── Memberships (Phase 15) ───────────────────────────────────────────────────

/** A single membership perk (PR #110). */
export interface MembershipBenefitItem {
  label: string;
  detail?: string;
}
/** Typed membership benefits (PR #110). */
export interface MembershipBenefits {
  items: MembershipBenefitItem[];
}

/** A plan tier on a membership, with live sold/remaining counts. */
/** A partner-named group of a membership's tiers, shown to customers as a tab. */
export interface MembershipTierGroup {
  /** Stable lowercase slug; tiers reference it and customer links use it (?tab=). */
  key: string;
  name: string;
  tagline: string | null;
}

export interface MembershipTier {
  id: string;
  name: string;
  description: string | null;
  pricePaise: number;
  durationDays: number;
  /** Set for a pass sold by the hour; `durationDays` is then rounded up. */
  durationHours: number | null;
  /** Access rules checked at check-in (lib/pass_rules.ts); null = none. */
  passRules?: PassRules | null;
  /** The fewest a customer can buy in one purchase (a group pass); null = one. */
  minQuantity?: number | null;
  benefits: MembershipBenefits;
  capacity: number | null;
  /** Per-tier QR override: null = inherit the plan config; enabled:false = off
   *  for this tier; enabled:true = custom rules. */
  qrTicketConfig: QrTicketConfig | null;
  /** Key of the plan group this tier shows under (`Membership.tierGroups`); null = none. */
  groupKey: string | null;
  sold: number;
  remaining: number | null;
}

export interface Membership {
  id: string;
  tenantId: string;
  venueId: string | null;
  name: string;
  description: string | null;
  /** Legacy display fields — mirror the cheapest tier. */
  pricePaise: number;
  durationDays: number;
  durationHours?: number | null;
  benefits: MembershipBenefits;
  /** Plan terms & conditions (PR #110). */
  terms?: string | null;
  /** R2 object key of the cover artwork (PR #110); use derived URLs via the API. */
  coverStorageKey?: string | null;
  /** Derived public artwork URL on partner list/cover responses (PR #110). */
  coverUrl?: string | null;
  status: 'draft' | 'pending_review' | 'active' | 'rejected' | 'inactive' | 'suspended';
  /** Detail read only: what a draft or rejected plan still lacks before review (['tiers'] or []). */
  missing?: ('tiers')[];
  /** Detail read of a rejected plan: why Circls rejected it. */
  rejection?: ListingRejection | null;
  /** QR ticket rules for purchases of this plan; null = disabled. */
  qrTicketConfig: QrTicketConfig | null;
  /** Plan tiers (min 1). Present on list + detail endpoints. */
  tiers: MembershipTier[];
  /** Ordered tier groups; empty = the tiers show as one list. */
  tierGroups: MembershipTierGroup[];
  /** Detail read: extras sold with the passes. Optional for an older API. */
  addOns?: AddOn[];
}

export interface UserMembership {
  id: string;
  userId: string;
  membershipId: string;
  paymentId: string | null;
  startsAt: string;
  endsAt: string;
  status: 'active' | 'expired' | 'cancelled';
  membership: {
    id: string;
    tenantId: string;
    venueId: string | null;
    name: string;
    description: string | null;
    pricePaise: number;
    durationDays: number;
  };
}

/** The three states one member's pass can be in. */
export type MemberStatus = 'active' | 'expired' | 'cancelled';

/** How many members the plan holds in each state, whatever the list shows. */
export type MemberStatusCounts = Record<MemberStatus, number>;

/** How a hand-added member paid the partner directly. Mirrors the API's
 *  `desk_payment_method` enum. */
export type DeskPaymentMethod = 'cash' | 'upi' | 'card' | 'bank_transfer' | 'cheque' | 'other';

/** A consumer purchase of a membership plan (partner-facing). */
export interface MembershipPurchase {
  userMembershipId: string;
  /** Add-ons bought in the same purchase (shared by its passes). Absent from an older API. */
  addOns?: { name: string; quantity: number }[];
  buyerName: string;
  buyerContact: string;
  /** The tier the buyer purchased, or null for legacy purchases. */
  tierName: string | null;
  /** What a hand-added member paid the partner, in minor units of the plan's
   *  currency; null for consumer purchases and members added before the desk
   *  kept this. Never part of a payout. */
  paidPaise: number | null;
  /** How a hand-added member paid, when the desk recorded it. */
  paymentMethod: DeskPaymentMethod | null;
  /** The partner's note on the member, if any. */
  note: string | null;
  status: string;
  /** ISO-8601 */
  startsAt: string;
  /** ISO-8601 */
  endsAt: string;
  /** The pass has not started: its clock begins at the first check-in, and
   *  `endsAt` is only the date it must be used by. */
  awaitingCheckIn?: boolean;
  /** Visits counted on the pass so far. */
  visitsUsed?: number;
  /** A punch pass: the visits it was sold with (null = no total). */
  visitsTotal?: number | null;
  /** The visits it allows in a week (null = no weekly limit). */
  visitsPerWeek?: number | null;
  /** Passes still standing that were bought in the same purchase as this
   *  one, itself included. A refund returns the whole payment and ends them all. */
  purchasePasses?: number;
  /** Bought on circls and not paid for yet: the checkout is still open. Holds
   *  its seat but has no QR; becomes a member when the payment lands, or is
   *  cancelled by itself when the checkout is abandoned. */
  awaitingPayment?: boolean;
  /** ISO-8601 */
  createdAt: string;
  /** True when the partner added this member by hand: no circls account
   *  behind them, and no money passed through circls. */
  external: boolean;
  /** circls took money for this membership, so it can be refunded. False for
   *  hand-added and free memberships, which have nothing to give back. */
  refundable: boolean;
  /** Circls has already sent this membership's money to the partner, so only
   *  Circls can refund it. Absent from an older API. */
  paidOut?: boolean;
}

// ── Phase 17: API keys + outbound webhooks ────────────────────────────────────

export interface ApiKey {
  id: string;
  tenantId: string | null;
  name: string;
  keyPrefix: string;
  role: 'read' | 'write' | 'admin';
  scopes: string[];
  status: 'active' | 'revoked';
  lastUsedAt: string | null;
  createdAt: string;
}

export interface ApiKeyCreateResult {
  id: string;
  /** Shown ONCE — partner must copy it now. */
  plaintext: string;
  prefix: string;
}

export interface WebhookSubscription {
  id: string;
  tenantId: string;
  url: string;
  events: string[];
  status: 'active' | 'disabled';
  createdAt: string;
}

export interface WebhookSubscriptionCreateResult {
  id: string;
  /** Shown ONCE — partner must copy it now. */
  secret: string;
}

export type WebhookDeliveryStatus = 'pending' | 'delivered' | 'failed' | 'expired';

export interface WebhookDeliveryItem {
  id: string;
  eventType: string;
  status: WebhookDeliveryStatus;
  attempts: number;
  lastError: string | null;
  nextAttemptAt: string | null;
  deliveredAt: string | null;
  createdAt: string;
}

export interface WebhookDeliveryPage {
  rows: WebhookDeliveryItem[];
  nextCursor: string | null;
}

// Team management (subproject D).
export type TenantRole = 'owner' | 'manager' | 'staff' | 'readonly';

export interface TeamMember {
  userId: string;
  email: string | null;
  displayName: string | null;
  phoneE164: string | null;
  role: TenantRole;
  /** A Circls super admin (only ever true on the Circls team). */
  superAdmin?: boolean;
  createdAt: string;
}

export interface TenantInvitation {
  id: string;
  tenantId: string;
  email: string;
  role: TenantRole;
  invitedByUserId: string;
  expiresAt: string;
  acceptedAt: string | null;
  acceptedUserId: string | null;
  revokedAt: string | null;
  createdAt: string;
}

export interface CreateInvitationResponse {
  invitation: TenantInvitation;
  token: string; // shown once for copy-link
}

// ── Support issues ────────────────────────────────────────────────────────────

export type SupportIssueStatus = 'unresolved' | 'in_progress' | 'backlog' | 'resolved';
export type SupportIssuePriority = 'low' | 'medium' | 'high';

export interface SupportIssue {
  id: string;
  userId: string;
  message: string;
  status: SupportIssueStatus;
  priority: SupportIssuePriority;
  createdAt: string;
  updatedAt: string;
}

// ── Activity (partner Activity page) ─────────────────────────────────────────

export type ActivityItemType = 'slot' | 'event' | 'membership';

export interface ActivityItem {
  id: string;
  itemType: ActivityItemType;
  status: string;
  channel: string;
  customerName: string | null;
  customerContact: string | null;
  totalPaise: number | null;
  /** ISO-8601 — when the booking/purchase was made. */
  createdAt: string;
  venueId: string | null;
  venueName: string | null;
  /** Arena label (slot), event name, or membership plan name. */
  itemName: string | null;
  tierName: string | null;
  /** Session start/end (slot/event) or membership validity window. */
  startAt: string | null;
  endAt: string | null;
}

export interface ActivityPage {
  rows: ActivityItem[];
  nextCursor: string | null;
}

export interface ActivityDailyCount {
  /** 'YYYY-MM-DD' in the requested timezone. */
  date: string;
  bookings: number;
}

export interface MembershipWindowItem {
  userMembershipId: string;
  buyerName: string | null;
  buyerContact: string | null;
  membershipName: string;
  tierName: string | null;
  status: string;
  startsAt: string;
  endsAt: string;
}

export interface MembershipWindows {
  starting: MembershipWindowItem[];
  ending: MembershipWindowItem[];
}

// ── Questions (customer support threads) ──────────────────────────────────────

/** `general` = support threads with no listing subject (Help-assistant intake). */
export type QuestionSubjectType = 'event' | 'arena' | 'membership' | 'general';
export type QuestionVisibility = 'public' | 'private';
export type QuestionStatus = 'open' | 'answered' | 'closed';
export type QuestionAuthorKind = 'consumer' | 'org' | 'circls';
/** Intake channel: 'forum' (organic ask on a listing) or 'support' (Help interview). */
export type QuestionOrigin = 'forum' | 'support';
/** Triage category picked by the Help interview; null on forum threads. */
export type QuestionCategory =
  | 'booking_issue'
  | 'refund_request'
  | 'reschedule'
  | 'venue_question'
  | 'payment'
  | 'other';

/** One step of the Help-interview transcript. */
export interface QuestionFlowAnswer {
  question: string;
  answer: string;
}

/**
 * Subject summary. `general` threads (support requests with no listing
 * subject) serialize as `{ type: 'general', id: null, name: 'General' }` —
 * the one subject shape with a null id.
 */
export interface QuestionSubjectSummary {
  type: QuestionSubjectType;
  id: string | null;
  name: string;
}

export interface QuestionThreadRow {
  id: string;
  subjectType: QuestionSubjectType;
  /** Null for `general` threads (no subject row). */
  subjectId: string | null;
  tenantId: string;
  visibility: QuestionVisibility;
  status: QuestionStatus;
  /** Intake channel: organic ask vs Help-interview support request. */
  origin: QuestionOrigin;
  /** Interview triage category; null on forum threads. */
  category: QuestionCategory | null;
  /** First 280 chars of the root (question) message. */
  rootBody: string;
  replyCount: number;
  authorName: string;
  /** ISO-8601 — bumped on every message; the list sort key. */
  lastMessageAt: string;
  /** ISO-8601 */
  createdAt: string;
  /** Subject summary — present on partner list/detail responses. */
  subject?: QuestionSubjectSummary;
  /** ISO-8601 — set when the thread is archived (hidden from the customer). */
  archivedAt: string | null;
  /** Who archived: 'org' (your team) or 'circls'; org unarchive only for 'org'. */
  archivedByKind: 'org' | 'circls' | null;
  /** Booking pinned as context by the support intake; null when none. */
  contextBookingId: string | null;
}

export interface QuestionMessage {
  id: string;
  threadId: string;
  authorKind: QuestionAuthorKind;
  authorName: string;
  /** True when the message was posted by the calling portal user. */
  own: boolean;
  body: string;
  /** ISO-8601 — set when the message is hidden by moderation, else null. */
  hiddenAt: string | null;
  /** Who hid the message: 'org' (your team) or 'circls' (admin); null when
   *  visible. Org unhide is only allowed for 'org' hides. */
  hiddenByKind: 'org' | 'circls' | null;
  /** ISO-8601 */
  createdAt: string;
}

/**
 * Thread object on DETAIL (and status-PATCH) responses. Unlike list rows it
 * carries no `rootBody`/`replyCount` — the transcript is in `messages` — and
 * `subject`/`authorName` are always present.
 */
export interface QuestionThreadDetailThread {
  id: string;
  subjectType: QuestionSubjectType;
  /** Null for `general` threads (no subject row). */
  subjectId: string | null;
  tenantId: string;
  visibility: QuestionVisibility;
  status: QuestionStatus;
  /** Intake channel: organic ask vs Help-interview support request. */
  origin: QuestionOrigin;
  /** Interview triage category; null on forum threads. */
  category: QuestionCategory | null;
  /** DB user id of the asker. */
  authorUserId: string;
  messageCount: number;
  /** ISO-8601 — bumped on every message. */
  lastMessageAt: string;
  /** ISO-8601 */
  createdAt: string;
  /** Subject summary (joined name). */
  subject: QuestionSubjectSummary;
  /** Display name of the asker (root-message author). */
  authorName: string;
  /** ISO-8601 — set when the thread is archived (hidden from the customer). */
  archivedAt: string | null;
  /** Who archived: 'org' (your team) or 'circls'. You can only unarchive
   *  threads your own team archived. */
  archivedByKind: 'org' | 'circls' | null;
  /** Booking pinned as context by the support intake; null when none. */
  contextBookingId: string | null;
  /** Help-interview transcript; null on forum threads. */
  flowAnswers: QuestionFlowAnswer[] | null;
}

export interface QuestionThreadDetail {
  thread: QuestionThreadDetailThread;
  /** Chronological (asc). Hidden messages included, marked via `hiddenAt`. */
  messages: QuestionMessage[];
}

export interface QuestionThreadsPage {
  rows: QuestionThreadRow[];
  nextCursor: string | null;
}

export interface QuestionsSummary {
  openCount: number;
}

export interface QuestionReplyResult {
  message: QuestionMessage;
  /** Thread status after the reply (org replies auto-mark `answered`). */
  threadStatus: QuestionStatus;
}

// ── Question thread resolver context (customer-context panel) ─────────────────

export interface QuestionContextMember {
  id: string;
  displayName: string;
  /** ISO-8601 — when this person joined Circls. */
  memberSince: string;
  /** Present only when the thread is PRIVATE — public askers haven't opted
   *  into sharing contact details. Absent (not null) on public threads. */
  email?: string | null;
  phone?: string | null;
}

/** One booking row — the pinned context booking and the recent-bookings list. */
export interface QuestionContextBooking {
  id: string;
  itemType: 'slot' | 'event' | 'membership';
  /** Human label: arena / event / membership name (venue name as fallback). */
  label: string;
  status: string;
  totalPaise: number | null;
  currency: string;
  paymentMethod: string;
  timeRange: { start: string; end: string } | null;
  /** ISO-8601 */
  createdAt: string;
}

export interface QuestionContextMembership {
  id: string;
  membershipId: string;
  name: string;
  status: string;
  /** ISO-8601 */
  startsAt: string;
  /** ISO-8601 */
  endsAt: string;
}

export interface QuestionContextPriorThread {
  id: string;
  status: QuestionStatus;
  visibility: QuestionVisibility;
  origin: QuestionOrigin;
  category: QuestionCategory | null;
  subject: QuestionSubjectSummary;
  /** ISO-8601 */
  lastMessageAt: string;
}

/**
 * GET /v1/tenants/:tenantId/questions/:threadId/context — everything is
 * tenant-scoped (this asker's relationship with YOUR organisation only);
 * lists are capped at 10 rows, `priorThreads` excludes the current thread.
 */
export interface QuestionThreadContext {
  member: QuestionContextMember;
  /** The booking pinned by the support intake; null when none. */
  contextBooking: QuestionContextBooking | null;
  recentBookings: QuestionContextBooking[];
  memberships: QuestionContextMembership[];
  priorThreads: QuestionContextPriorThread[];
}
