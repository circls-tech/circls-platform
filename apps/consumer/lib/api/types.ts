// Local mirror of the consumer API response shapes (apps/api/src/routes/consumer.ts).
// Mirrors the partner portal's convention of keeping a local types file rather
// than sharing a package across apps.

/** An uploaded photo reference (public R2 URL), ordered by position (0 = cover). */
export interface ImageRef {
  url: string;
  position: number;
  /** Intrinsic pixel size; null on photos uploaded before we captured it, which
   *  is the signal to fall back to a fixed-height crop instead of an
   *  aspect-correct box. */
  width: number | null;
  height: number | null;
  /** Crop anchor in 0..1 image space, applied as CSS `object-position` so the
   *  partner chooses what survives the card crop. 0.5/0.5 = plain centre. */
  focalX: number;
  focalY: number;
}

/** Social handles/URLs an org advertises (PR #108). */
export interface OrgSocials {
  instagram?: string;
  facebook?: string;
  x?: string;
  youtube?: string;
}

/**
 * Compact owning-org summary (PR #108) attached to public venue/event/
 * membership payloads so a card can show "by {org}" without a second request.
 */
export interface Brand {
  id: string;
  slug: string;
  name: string;
  logoUrl: string | null;
}

/** Per-weekday opening hours (PR #109): keys "0"–"6" (0 = Sunday); empty/missing
 *  array = closed; times are venue-local "HH:MM". */
export type OpeningHours = Record<string, { open: string; close: string }[]>;

/** Compact row in the public organisers directory (GET /v1/consumer/orgs). */
export interface PublicOrgSummary {
  id: string;
  slug: string;
  name: string;
  description: string | null;
  logoUrl: string | null;
  city: string | null;
  country: string | null;
}

/**
 * Full public org/brand profile (PR #108), from GET /v1/consumer/orgs/:slug.
 * Never includes billing/internal fields.
 */
export interface PublicOrg {
  id: string;
  slug: string;
  name: string;
  description: string | null;
  logoUrl: string | null;
  websiteUrl: string | null;
  contactEmail: string | null;
  contactPhone: string | null;
  socials: OrgSocials | null;
  address: {
    line1: string | null;
    line2: string | null;
    city: string | null;
    state: string | null;
    postalCode: string | null;
    country: string | null;
  };
}

export interface PublicVenue {
  id: string;
  name: string;
  tags: string[];
  lat: number | null;
  lng: number | null;
  addressJson: Record<string, unknown> | null;
  /** IANA zone the venue's slots happen in (absent on a scratch preview). */
  tzName?: string;
  /** Trust metadata (PR #109). */
  description: string | null;
  amenities: string[];
  openingHours: OpeningHours | null;
  contactPhone: string | null;
  contactEmail: string | null;
  address: {
    line1: string | null;
    line2: string | null;
    city: string | null;
    state: string | null;
    postalCode: string | null;
    country: string | null;
  };
  /** City this is browsed under: its own, or the big city it is close to
   *  (Virli → Nagpur). For the location filter, never for display. Absent from
   *  an API that predates it. */
  browseCity?: string | null;
  /** Owning-org summary (PR #108). */
  brand: Brand;
  /** Uploaded venue photos, ordered by position; [] when none (card falls back). */
  images: ImageRef[];
}

export interface PublicArena {
  id: string;
  name: string;
  sport: string | null;
  capacity: number | null;
  tags: string[];
}

export interface VenueDetail {
  venue: PublicVenue;
  arenas: PublicArena[];
}

export interface PublicSlot {
  id: string;
  arenaId: string;
  /** ISO-8601 lower bound of the slot. */
  startAt: string;
  /** ISO-8601 upper bound of the slot. */
  endAt: string;
  pricePaise: number;
  status: 'open';
}

/** A ticket tier for an event. `remaining` is `capacity - sold`, or null when
 *  the tier is uncapped. */
export interface PublicTier {
  id: string;
  name: string;
  description: string | null;
  pricePaise: number;
  capacity: number | null;
  remaining: number | null;
  /** The sub-event (a `tierGroups` key) this tier is under; null/absent = none. */
  groupKey?: string | null;
  /** When this tier runs (ISO), when it has its own times; null = the whole event. */
  startsAt?: string | null;
  endsAt?: string | null;
  /** True once the tier has ended: shown, but no longer on sale. */
  ended?: boolean;
}

/**
 * An extra sold with an event's tickets or a membership's passes (shoe
 * rental, racquet hire). `tierIds` = the tiers it comes with (null = any).
 */
export interface PublicAddOn {
  id: string;
  name: string;
  description: string | null;
  pricePaise: number;
  /** Null = unlimited. */
  remaining: number | null;
  /** Most one purchase may hold; null = no cap of its own. */
  maxPerOrder: number | null;
  tierIds: string[] | null;
}

/**
 * The organiser's "what to do next" link, handed over once a booking is
 * confirmed — a registration form, a community chat invite, a waiver. Never
 * part of a public listing: it arrives with the booking, so only people who
 * actually booked receive it.
 */
export interface PostBookingRedirect {
  /** Absolute http(s) destination (the API rejects any other scheme). */
  url: string;
  /** The organiser's own copy explaining the link; null = generic wording. */
  description: string | null;
  /** true = the confirmation screen counts down and opens it in a new tab
   *  (skippable); the confirmation itself stays on screen. */
  forced: boolean;
}

/** A registration question the organiser asks at booking time. */
export interface PublicEventQuestion {
  id: string;
  label: string;
  /** 'text' = free text; 'select' = pick one of `options`; 'multiselect' = pick any. */
  type: 'text' | 'select' | 'multiselect';
  required: boolean;
  /** Choices for 'select' / 'multiselect' questions; null for free-text. */
  options: string[] | null;
}

/** The visitor's own application to attend an event. */
export interface MyEventApplication {
  id: string;
  status: 'pending' | 'approved' | 'declined';
  answers: { questionId: string; label: string; answer: string }[];
  /** ISO-8601 */
  createdAt: string;
  decidedAt: string | null;
}

export interface MyEventApplicationResult {
  /** Null when they haven't applied. */
  application: MyEventApplication | null;
  /** The event with its tickets, once approved; null until then. */
  event: PublicEventWithVenue | null;
}

export interface PublicEvent {
  id: string;
  tenantId: string;
  venueId: string;
  name: string;
  description: string | null;
  /** ISO-8601 */
  startsAt: string;
  /** ISO-8601 */
  endsAt: string;
  pricePaise: number;
  capacity: number | null;
  /** Per-customer ticket cap for the whole event (all tiers); null = no limit. */
  maxPerUser: number | null;
  status: 'published';
  /** Consumer discovery/entry mode. `unlisted` events never appear in lists. */
  visibility: 'public' | 'unlisted' | 'access_code';
  /** Into an access_code event: with the organiser's code, or by applying and
   *  being approved. Absent from an older API: by code. */
  entryMode?: 'code' | 'application';
  /** Asked when applying to attend; [] when the event takes no applications. */
  applicationQuestions?: PublicEventQuestion[];
  /** True for an access_code event until the right code is presented or the
   *  visitor's application is approved — tiers stay [] and booking is refused
   *  server-side. */
  locked: boolean;
  /** Owning-org summary (PR #108). */
  brand: Brand;
  /** Ticket tiers; [] on list/upcoming responses, populated on the detail view. */
  tiers: PublicTier[];
  /**
   * The event's sub-events, in the organiser's order, each holding at least
   * one tier. [] / absent = no sub-events: one list. Same shape as a
   * membership's tier groups.
   */
  tierGroups?: MembershipTierGroup[];
  /** Extras sold with the tickets (detail view only; absent from an older API). */
  addOns?: PublicAddOn[];
  /** Registration questions answered at booking; [] on list responses. */
  questions: PublicEventQuestion[];
  /** Recurring events: groups the series' dates; null/absent for one-offs. */
  seriesId?: string | null;
  /** Upcoming dates in the series (list rows show the next one); 1 for one-offs. */
  seriesCount?: number;
}

/** One bookable date of a recurring event, for the date picker. */
export interface PublicSeriesOccurrence {
  id: string;
  /** ISO-8601 */
  startsAt: string;
  /** ISO-8601 */
  endsAt: string;
  /** Venue name, or the org name for standalone dates. */
  locationName: string;
}

/** A single membership perk (PR #110). */
export interface MembershipBenefitItem {
  label: string;
  detail?: string;
}
/** Typed membership benefits (PR #110). */
export interface MembershipBenefits {
  items: MembershipBenefitItem[];
}

/** A plan tier on a membership. `remaining` is `capacity - sold`, or null when
 *  the tier is uncapped. */
/** A tier's access rules, as the venue set them (apps/api/src/lib/pass_rules.ts). */
export interface PassRules {
  startsOnCheckIn?: boolean;
  /** 1 = Monday … 7 = Sunday. */
  days?: number[];
  /** Venue-local "HH:MM" (24h). */
  hours?: { from: string; to: string };
  visits?: number;
  visitsPerWeek?: number;
  doorNote?: string;
}

/** Where a member's pass stands. */
export interface MyPass {
  rulesSummary: string | null;
  doorNote: string | null;
  awaitingStart: boolean;
  /** ISO-8601: when it ends, or the use-by date while it waits to start. */
  endsAt: string;
  visitsUsed: number;
  visitsTotal: number | null;
  visitsPerWeek: number | null;
}

export interface PublicMembershipTier {
  id: string;
  name: string;
  description: string | null;
  pricePaise: number;
  durationDays: number;
  /** Set for a pass sold by the hour; `durationDays` is then rounded up. */
  durationHours?: number | null;
  /** Access rules the venue checks at the door; null/absent = none. */
  passRules?: PassRules | null;
  /** The fewest that may be bought in one purchase (a group pass); null/absent = one. */
  minQuantity?: number | null;
  benefits: MembershipBenefits;
  capacity: number | null;
  remaining: number | null;
  /** Key of the `tierGroups` entry this tier is shown under; null = ungrouped.
   *  Absent from an API that predates tier groups. */
  groupKey?: string | null;
}

/** A partner-named group of a membership's tiers, shown as a tab. */
export interface MembershipTierGroup {
  /** Stable slug; `?tab=<key>` opens this group's tab. */
  key: string;
  name: string;
  /** One line on who the group is for. */
  tagline: string | null;
}

export interface PublicMembership {
  id: string;
  tenantId: string;
  venueId: string | null;
  name: string;
  description: string | null;
  /** Legacy display fields — mirror the cheapest tier. */
  pricePaise: number;
  durationDays: number;
  /** Set for a pass sold by the hour; `durationDays` is then rounded up. */
  durationHours?: number | null;
  /** Typed benefits (PR #110) — always { items: [...] }. */
  benefits: MembershipBenefits;
  /** Plan terms & conditions (PR #110). */
  terms: string | null;
  /** Public artwork URL (PR #110), or null. */
  artworkUrl: string | null;
  /** Owning-org summary (PR #108). */
  brand: Brand;
  status: 'active';
  /** Plan tiers (min 1). */
  tiers: PublicMembershipTier[];
  /** Ordered tier groups that have tiers; empty or absent = one list. */
  tierGroups?: MembershipTierGroup[];
  /** Extras sold with the passes (detail view only; absent from an older API). */
  addOns?: PublicAddOn[];
}

// ── Booking / purchase results ────────────────────────────────────────────────

export interface SlotBookingResult {
  bookingId: string;
  payment: {
    /** Which gateway to open checkout on — Stripe for US venues. */
    gateway: 'razorpay' | 'stripe' | 'cashfree';
    orderId: string;
    /** The gateway's browser-safe key (Razorpay key id / Stripe publishable
     *  key / Cashfree SDK mode). Empty string in stub mode (no live keys configured). */
    keyId: string;
    /** Stripe PaymentIntent client secret / Cashfree payment session id. */
    clientSecret?: string;
    amountPaise: number;
    currency: string;
  };
}

export interface BookingRow {
  id: string;
  status: string;
  [key: string]: unknown;
}

export interface EventBookingResult {
  booking: BookingRow;
  paymentId?: string;
  /** Present only for paid events; free events return a confirmed booking and no order. */
  providerOrderId?: string;
  /** Which gateway to open checkout on (paid only) — Stripe for US venues. */
  gateway?: 'razorpay' | 'stripe' | 'cashfree';
  /** The gateway's browser-safe key + amount for opening checkout (paid only). */
  keyId?: string;
  /** Stripe PaymentIntent client secret / Cashfree payment session id. */
  clientSecret?: string;
  amountPaise?: number;
  currency?: string;
  /** Where the organiser wants the booker to go next; null/absent = nowhere. */
  postBookingRedirect?: PostBookingRedirect | null;
}

export interface MembershipPurchaseResult {
  userMembershipId: string;
  paymentId?: string;
  /** Present only for paid memberships; free ones activate immediately. */
  orderId?: string;
  /** Which gateway to open checkout on (paid only) — Stripe for US venues. */
  gateway?: 'razorpay' | 'stripe' | 'cashfree';
  /** The gateway's browser-safe key + amount for opening checkout (paid only). */
  keyId?: string;
  /** Stripe PaymentIntent client secret / Cashfree payment session id. */
  clientSecret?: string;
  amountPaise?: number;
  currency?: string;
}

/**
 * Where a checkout's payment stands (GET /v1/consumer/payments/:orderId/status):
 * 'processing' = an attempt is still being processed (a UPI request awaiting
 * approval, say), so don't invite a second payment; 'failed' = the last
 * attempt was declined or abandoned and can be retried; 'expired' = the
 * checkout can't be paid any more.
 */
export type CheckoutPaymentStatus = 'paid' | 'processing' | 'pending' | 'failed' | 'expired';

/** "Try another way to pay" (POST /v1/consumer/payments/:orderId/switch-gateway). */
export type SwitchGatewayResult =
  | { outcome: 'paid' }
  | { outcome: 'switched'; payment: SlotBookingResult['payment'] };

// ── Booking / purchase inputs ─────────────────────────────────────────────────

export interface PurchaseMembershipInput {
  membershipId: string;
  /** The tier to buy; omit for a single-tier plan (server picks the cheapest). */
  membershipTierId?: string;
  /** Several passes in one purchase: the tiers and how many of each. Replaces membershipTierId. */
  lines?: { membershipTierId: string; quantity: number }[];
  couponCode?: string;
  /** Extras bought with the passes. */
  addOns?: { addOnId: string; quantity: number }[];
}

export interface MyBooking {
  id: string;
  venueId: string | null;
  venueName: string;
  itemType: string;
  status: string;
  totalPaise: number;
  /** ISO 4217 — totalPaise is in this currency's minor units. */
  currency: string;
  /** ISO-8601 */
  createdAt: string;
  /** A friend's booking they shared a ticket of with you: their first name
   *  (and totalPaise is 0, the price being theirs). Null for your own. */
  sharedBy: string | null;
}

/** One booked slot within a court (slot) booking. */
export interface MyBookingSlot {
  id: string;
  /** ISO-8601 */
  startAt: string;
  /** ISO-8601 */
  endAt: string;
  pricePaise: number;
  arenaName: string;
}

/** A scannable entry ticket attached to a confirmed booking. */
export interface QrTicket {
  id: string;
  /** e.g. "General · 1 of 3", an arena name, or a plan name. */
  label: string | null;
  /** String to encode in the QR image (a check-in URL). */
  qrData: string;
  /** Short opaque token — shown as fallback text when the QR can't be scanned. */
  code: string;
  /** ISO-8601; null = valid immediately. */
  validFrom: string | null;
  /** ISO-8601; null = no expiry. */
  validUntil: string | null;
  multiUse: boolean;
  maxScans: number | null;
  scanCount: number;
  status: 'active' | 'used' | 'revoked';
  /** A membership pass with access rules: where it stands. */
  pass?: MyPass | null;
  /** Where it stands with friends, on your own booking (null on a friend's view, or never shared). */
  share: TicketShare | null;
}

/** A ticket shared through "Share booking", as its booker sees it. */
export interface TicketShare {
  /** pending: a link is out and nobody has accepted it; accepted: a friend has it. */
  state: 'pending' | 'accepted';
  /** The pending link's token, to send it again; null once accepted. */
  token: string | null;
  /** The friend's first name, once accepted. */
  acceptedBy: string | null;
}

/** A share link, as the person opening it sees it (GET /v1/consumer/ticket-shares/:token). */
export interface TicketSharePreview {
  /** available: you can add it; yours: you did; own: it's your booking; taken:
   *  someone else added it; withdrawn: the link was taken back; inactive: the
   *  booking was cancelled or is over, or the ticket was used. */
  state: 'available' | 'yours' | 'own' | 'taken' | 'withdrawn' | 'inactive';
  /** Set when you can open the booking (yours / own). */
  bookingId: string | null;
  /** The booker's first name. */
  sharedBy: string | null;
  itemType: string;
  /** The event's name, or the venue's for a court booking. */
  title: string;
  /** The venue, for an event at one. */
  place: string | null;
  /** ISO-8601; the event's start or the first booked slot's. */
  startsAt: string | null;
  /** IANA zone the booking happens in. */
  timeZone: string;
  /** The ticket's label ("General · 2 of 3", a court's name). */
  ticketLabel: string | null;
  /** ISO-8601; when the ticket itself stops working, which can be before the
   *  event ends. Null = no end; absent from an older API. */
  ticketValidUntil?: string | null;
}

/**
 * The full view of a single booking (GET /v1/consumer/me/bookings/:id). Only the
 * block matching `itemType` is populated: `slots` for court bookings, `event`
 * for event bookings, `membership` for membership purchases.
 */
export interface MyBookingDetail {
  id: string;
  venueId: string | null;
  venueName: string;
  itemType: string;
  status: string;
  channel: string;
  paymentMethod: string;
  totalPaise: number;
  /** ISO 4217 — totalPaise/slot prices are in this currency's minor units. */
  currency: string;
  note: string | null;
  customerName: string | null;
  customerContact: string | null;
  /** ISO-8601 */
  createdAt: string;
  /** IANA zone the booking happens in (the venue's, or a venue-less event's). */
  timeZone: string;
  slots: MyBookingSlot[];
  /** Add-ons bought with the tickets or passes. Absent from an older API. */
  addOns?: { name: string; quantity: number; unitPricePaise: number }[];
  event: {
    id: string;
    name: string;
    /** ISO-8601 */
    startsAt: string;
    /** ISO-8601 */
    endsAt: string;
    description: string | null;
    /** Your registration-question answers, in the order asked. */
    answers: { label: string; answer: string }[];
    /**
     * What you booked: each tier with its sub-event and its own times when it
     * has them. Absent from an API that predates them; [] for a friend.
     */
    tickets?: {
      tierName: string;
      quantity: number;
      groupName: string | null;
      startsAt: string | null;
      endsAt: string | null;
    }[];
    /** The organiser's next step; null when they set none or the booking
     *  isn't confirmed yet. */
    postBookingRedirect: PostBookingRedirect | null;
  } | null;
  membership: {
    id: string;
    name: string;
    durationDays: number;
    durationHours?: number | null;
    /** How many passes this purchase bought; each has its own QR ticket. */
    passes?: number;
    description: string | null;
    /** ISO-8601; when the membership runs out. Null until it exists. */
    endsAt: string | null;
  } | null;
  /** Scannable entry tickets; [] until the booking is confirmed. On a booking
   *  a friend shared with you, only the tickets you accepted. */
  qrTickets: QrTicket[];
  /** A friend's booking they shared tickets of with you: their first name.
   *  Your view then leaves out their price, payment, contact, note and
   *  answers. Null on your own booking. */
  sharedBy: string | null;
  /** Whether you can share this booking's tickets ("Share booking"). */
  canShare: boolean;
}

/**
 * A public event with a resolved location. `venueId` is null for org-scoped
 * (venue-less) events; `locationName` is the venue name, else the place
 * name the organiser gave, else the org name.
 */
export interface PublicEventWithVenue extends Omit<PublicEvent, 'venueId'> {
  venueId: string | null;
  venueName: string | null;
  venueTags: string[];
  isStandalone: boolean;
  locationName: string;
  locLat: number | null;
  locLng: number | null;
  locTzName: string;
  locAddressJson: Record<string, unknown> | null;
  /** City this is browsed under: its own, or the big city it is close to
   *  (Virli → Nagpur). For the location filter, never for display. Absent from
   *  an API that predates it. */
  browseCity?: string | null;
  /** Uploaded event photos, ordered by position; [] when none (card falls back). */
  images: ImageRef[];
  /** Every upcoming date of a recurring event (detail view only), soonest first. */
  seriesOccurrences?: PublicSeriesOccurrence[];
}

/** A membership plus the scope it applies to (venue name, or brand name for
 *  tenant-wide) and the venue tags used to resolve its card image. */
export interface PublicMembershipWithScope extends PublicMembership {
  scopeName: string;
  venueTags: string[];
  /** Owning venue's city for venue-scoped plans; null for tenant-wide (a brand
   *  pass isn't city-bound) or when the venue has no city on file. */
  city: string | null;
  /** City this is browsed under: its own, or the big city it is close to
   *  (Virli → Nagpur). For the location filter, never for display. Absent from
   *  an API that predates it. */
  browseCity?: string | null;
  /** Owning venue's coordinates for venue-scoped plans (drives the "near you"
   *  radius); null for tenant-wide or ungeocoded venues. */
  lat: number | null;
  lng: number | null;
  /** Country the plan's prices are denominated in (owning venue's country,
   *  falling back to the tenant's) — drives the display currency. */
  country: string | null;
}

/** GET /v1/consumer/search — one term matched by name across the catalogue. */
export interface SearchResults {
  events: PublicEventWithVenue[];
  memberships: PublicMembershipWithScope[];
  venues: PublicVenue[];
}

// ── Questions threads (support Q&A on events / arenas / memberships) ──────────

export type QuestionSubjectType = 'event' | 'arena' | 'membership' | 'general';
/** Subject types with a listing page — `general` (support-only) has none. */
export type ListableQuestionSubjectType = Exclude<QuestionSubjectType, 'general'>;
export type QuestionVisibility = 'public' | 'private';
export type QuestionStatus = 'open' | 'answered' | 'closed';
export type QuestionAuthorKind = 'consumer' | 'org' | 'circls';
/** Intake channel: organic ask ('forum') vs Help-widget interview ('support'). */
export type QuestionOrigin = 'forum' | 'support';
/** Help-interview triage category; null on forum threads. */
export type QuestionCategory =
  | 'booking_issue'
  | 'refund_request'
  | 'reschedule'
  | 'venue_question'
  | 'payment'
  | 'other';

/** Subject summary. `general` threads (support questions with no listing
 *  subject) serialize as `{ type: 'general', id: null, name: 'General' }` —
 *  the one subject shape with a null id. */
export interface QuestionSubjectSummary {
  type: QuestionSubjectType;
  id: string | null;
  name: string;
}

/** A thread row in a questions list (GET /v1/consumer/questions[/mine]). */
export interface QuestionThreadListRow {
  id: string;
  subjectType: QuestionSubjectType;
  /** Null for `general` threads (no subject row). */
  subjectId: string | null;
  tenantId: string;
  visibility: QuestionVisibility;
  status: QuestionStatus;
  /** Intake channel: 'forum' (organic ask) or 'support' (Help interview). */
  origin: QuestionOrigin;
  /** Interview triage category; null on forum threads. */
  category: QuestionCategory | null;
  /** Excerpt of the root message (first 280 chars). */
  rootBody: string;
  replyCount: number;
  authorName: string;
  /** ISO-8601 — bumped on every message; lists sort by it, newest first. */
  lastMessageAt: string;
  /** ISO-8601 */
  createdAt: string;
  /** Subject summary — present on /mine rows so the list can name the subject. */
  subject?: QuestionSubjectSummary;
}

/** A cursor page of question threads. */
export interface QuestionThreadListPage {
  rows: QuestionThreadListRow[];
  nextCursor: string | null;
}

/** One message in a thread. Hidden messages are only returned to viewers
 *  allowed to see them (the message author, the org, Circls staff). */
export interface QuestionMessageRow {
  id: string;
  threadId: string;
  authorKind: QuestionAuthorKind;
  authorName: string;
  /** True when the message was posted by the signed-in viewer (false signed-out). */
  own: boolean;
  body: string;
  /** ISO-8601 when moderated away, else null. */
  hiddenAt: string | null;
  /** ISO-8601 */
  createdAt: string;
}

/** Full thread view (GET /v1/consumer/questions/:threadId). The root message
 *  is the earliest entry of `messages`. */
export interface QuestionThreadDetail {
  thread: {
    id: string;
    subjectType: QuestionSubjectType;
    /** Null for `general` threads (no subject row). */
    subjectId: string | null;
    tenantId: string;
    visibility: QuestionVisibility;
    status: QuestionStatus;
    /** Intake channel: 'forum' (organic ask) or 'support' (Help interview). */
    origin: QuestionOrigin;
    /** Interview triage category; null on forum threads. */
    category: QuestionCategory | null;
    /** DB user id of the asker — compare against MyProfile.id, not the Firebase uid.
     *  Only sent to the asker themselves; null for everyone else. */
    authorUserId: string | null;
    messageCount: number;
    /** ISO-8601 */
    lastMessageAt: string;
    /** ISO-8601 */
    createdAt: string;
    /** Subject summary (joined name) — always present on detail responses. */
    subject: QuestionSubjectSummary;
    /** Display name of the asker (root-message author). */
    authorName: string;
  };
  messages: QuestionMessageRow[];
}

/** Body of POST /v1/consumer/questions (forum ask on a listed subject). */
export interface AskQuestionInput {
  subjectType: ListableQuestionSubjectType;
  subjectId: string;
  visibility: QuestionVisibility;
  /** 1–2000 chars. */
  body: string;
}

/**
 * Body of POST /v1/consumer/questions for the Help-widget support intake.
 * No subjectType/visibility: the server derives the subject from the booking
 * (or `general` when none) and forces the thread private. Returns the same
 * QuestionThreadDetail as a forum ask. Errors: 404 `booking_not_found`,
 * 429 `question_rate_limited`, 400 `bad_request`.
 */
export interface SupportThreadInput {
  origin: 'support';
  category: QuestionCategory;
  /** 1–2000 chars — becomes the thread's root message. */
  body: string;
  /** Must be the caller's own (non-cancelled) booking. */
  bookingId?: string;
  /** Interview transcript for staff; ≤50 entries, fields 1–500 chars. */
  flowAnswers?: { question: string; answer: string }[];
}

/** Result of POST /v1/consumer/questions/:threadId/messages. */
export interface QuestionReplyResult {
  message: QuestionMessageRow;
  /** The thread status after the reply's auto-transitions applied. */
  threadStatus: QuestionStatus;
}

// ── My profile ────────────────────────────────────────────────────────────────

/** The signed-in consumer's own profile (GET/PATCH /v1/consumer/me). */
export interface MyProfile {
  id: string;
  phoneE164: string | null;
  email: string | null;
  displayName: string | null;
  interests: string[];
}

// ── Wishlist / likes ──────────────────────────────────────────────────────────

/** What the heart can save: an event, a membership plan, or a venue. */
export type WishlistItemType = 'event' | 'membership' | 'venue';

/** Just the liked ids per type (GET /v1/consumer/me/wishlist/ids). */
export interface WishlistIds {
  events: string[];
  memberships: string[];
  venues: string[];
}

/** The hydrated wishlist (GET /v1/consumer/me/wishlist): only listings the
 *  catalogue still shows, each section most-recently-liked first. */
export interface Wishlist {
  events: (PublicEventWithVenue & { likedAt: string })[];
  memberships: (PublicMembershipWithScope & { likedAt: string })[];
  venues: (PublicVenue & { likedAt: string })[];
}

// ── Feedback prompts ──────────────────────────────────────────────────────────

/** The event-type poll: "What kind of event would you like to see next?" */
export interface EventTypeQuestion {
  key: string;
  question: string;
  options: string[];
  /** The option that asks them to type what they mean (sent as `other`). */
  otherOption: string;
}

/** What a 1–10 rating is about: an event, a venue visit or a membership. */
export type RatingKind = 'event_feedback' | 'venue_feedback' | 'membership_feedback';

export interface RatingSubject {
  /** Event id, court booking id, or membership purchase id. */
  id: string;
  /** Event name, venue name, or membership plan name. */
  name: string;
  /** The venue, when it isn't already the name. */
  place: string | null;
  orgName: string;
  /** When it happened (ISO): the event start, the first slot, the membership start. */
  date: string | null;
}

/**
 * What GET /v1/consumer/feedback/prompt asks this consumer right now: a 1–10
 * rating of something they booked, the event-type poll (once per person), the
 * website survey, or null (nothing to ask). `key` is what "Not now" sends.
 */
export type FeedbackPrompt =
  | { kind: RatingKind; key: string; subject: RatingSubject }
  | { kind: 'event_type_preference'; key: 'poll'; question: EventTypeQuestion }
  | { kind: 'site_feedback'; key: 'site'; hasBooked: boolean };

/** Body of POST /v1/consumer/feedback. Errors: 404 `feedback_not_eligible`,
 *  409 `feedback_exists`, 400 `feedback_unknown_question`/`feedback_invalid_answer`/
 *  `feedback_other_required` ("Other" chosen with nothing typed).
 *  Area ratings are null for "Haven't tried yet". */
export type SubmitFeedbackInput =
  | { kind: RatingKind; id: string; rating: number; comment?: string }
  | { kind: 'event_type_preference'; questionKey: string; answer: string; other?: string }
  | {
      kind: 'site_feedback';
      overallRating: number;
      discoveryRating: number | null;
      bookingRating: number | null;
      challenges?: string;
      comments?: string;
    };

/** Result of POST /v1/consumer/feedback. */
export interface SubmittedFeedback {
  id: string;
  kind: RatingKind | 'event_type_preference' | 'site_feedback';
  createdAt: string;
}
