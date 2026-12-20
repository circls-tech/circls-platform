import {
  doublePrecision,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uuid,
} from 'drizzle-orm/pg-core';
import { bigintPaise, createdAt, updatedAt, uuidPk } from './_columns.js';
import type { PostBookingRedirect } from './post_booking_redirect.js';
import type { QrTicketConfig } from './qr_ticket_config.js';
import type { TierGroup } from './memberships.js';
import { tenants } from './tenants.js';
import { venues } from './venues.js';

/**
 * Venue-level Events (Phase 15, venue-scoped per subproject C). An Event is an
 * offering at a venue during a single window — NOT bound to specific arenas (the
 * `event_arenas` join was dropped in C). Bookings of `item_type='event'`
 * reference it via item_data; capacity is a seat count enforced at booking time.
 */
// Listing-approval lifecycle: `draft` → (partner submits) `pending_review` →
// (admin) `published` (approved + live) / `rejected`; `cancelled` is terminal.
//
// `completed` is the partner ending a live event early — it ran (or is over)
// and should stop selling before its scheduled `ends_at`. Also terminal, and
// deliberately distinct from `cancelled`, which implies the event did not
// happen. Neither refunds anything on its own.
export const eventStatus = pgEnum('event_status', [
  'draft',
  'pending_review',
  'published',
  'cancelled',
  'rejected',
  'completed',
]);

// Who can find/enter the event once published: `public` = normal discovery;
// `unlisted` = hidden from all consumer listings, reachable only by direct
// link; `access_code` = listed (badged "invite only") but tiers/booking stay
// locked until the consumer presents the event's access code or, when the
// event's `entryMode` is 'application', has an approved application.
export const eventVisibility = pgEnum('event_visibility', [
  'public',
  'unlisted',
  'access_code',
]);

/** How people get into an `access_code` event: a shared code, or applying. */
export const EVENT_ENTRY_MODES = ['code', 'application'] as const;
export type EventEntryMode = (typeof EVENT_ENTRY_MODES)[number];

/** A question someone answers when applying to attend (see `entryMode`). */
export interface EventApplicationQuestion {
  id: string;
  label: string;
  type: 'text' | 'select' | 'multiselect';
  required: boolean;
  /** Choices for 'select' / 'multiselect'; null for free text. */
  options: string[] | null;
}

export const events = pgTable('events', {
  id: uuidPk(),
  tenantId: uuid('tenant_id')
    .notNull()
    .references(() => tenants.id),
  /** Null = org-scoped (venue-less). Mirrors memberships' nullable venue_id. */
  venueId: uuid('venue_id').references(() => venues.id),
  // Standalone-event location (set only when venueId is null; venue events read
  // their location from the venue). DB CHECK `events_scope_chk` enforces this.
  addressJson: jsonb('address_json').$type<Record<string, unknown>>(),
  lat: doublePrecision('lat'),
  lng: doublePrecision('lng'),
  // As on venues: set only while lat/lng came from Google (30-day limit).
  coordsPlaceId: text('coords_place_id'),
  coordsFetchedAt: timestamp('coords_fetched_at', { withTimezone: true }),
  tzName: text('tz_name'),
  name: text('name').notNull(),
  description: text('description'),
  /** Null on a draft that has no dates yet; submission for review requires both. */
  startsAt: timestamp('starts_at', { withTimezone: true }),
  endsAt: timestamp('ends_at', { withTimezone: true }),
  pricePaise: bigintPaise('price_paise').notNull().default(0),
  capacity: integer('capacity'),
  /** Per-customer ticket cap for the whole event (summed across all tiers and
   *  all the user's non-cancelled bookings); null = no limit. */
  maxPerUser: integer('max_per_user'),
  /** QR entry-ticket rules for this event (null = QR tickets disabled). */
  qrTicketConfig: jsonb('qr_ticket_config').$type<QrTicketConfig>(),
  /**
   * Where to send the customer once their booking is confirmed — a partner's
   * registration form, community chat, or waiver (null = nothing to show).
   * Never part of the public event payload: it's delivered with the booking,
   * so an unbooked visitor can't lift a private group invite off the listing.
   */
  postBookingRedirect: jsonb('post_booking_redirect').$type<PostBookingRedirect>(),
  /**
   * Groups the occurrences of a recurring event ("every Thu & Fri until …").
   * Each occurrence is a full row (own window/scope/tiers/bookings/status);
   * series_id only ties them together. Null = one-off event.
   */
  seriesId: uuid('series_id'),
  /**
   * Ordered sub-events ([{key, name, tagline}]); a tier joins one through
   * `event_ticket_tiers.group_key`. Same shape and rules as a membership's
   * plan groups (lib/membership_tier_groups.ts). Presentation only, so it can
   * change while the event is live. Empty = the tiers show as one list.
   */
  tierGroups: jsonb('tier_groups').$type<TierGroup[]>().notNull().default([]),
  // ── Per-event billing overrides (admin-only). NULL = inherit the tenant's
  // rate; 0 = explicitly disabled for this event. See tenants billing knobs.
  partnerCommissionBps: integer('partner_commission_bps'),
  consumerCommissionBps: integer('consumer_commission_bps'),
  advancePayoutBps: integer('advance_payout_bps'),
  visibility: eventVisibility('visibility').notNull().default('public'),
  /** Entry code for `visibility='access_code'` events (compared trimmed,
   *  case-insensitively). Partner-visible; NEVER included in consumer payloads.
   *  DB CHECK `events_access_code_chk` requires it for access_code events
   *  that use a code. */
  accessCode: text('access_code'),
  /** Only meaningful for `visibility='access_code'`; 'code' otherwise. */
  entryMode: text('entry_mode').$type<EventEntryMode>().notNull().default('code'),
  /** Asked when applying; [] unless `entryMode` is 'application'. Public. */
  applicationQuestions: jsonb('application_questions')
    .$type<EventApplicationQuestion[]>()
    .notNull()
    .default([]),
  status: eventStatus('status').notNull().default('draft'),
  /**
   * Partner-side shelving: non-null hides the event from their default list.
   * Orthogonal to `status` on purpose — a cancelled, rejected, completed or
   * abandoned draft event can all be archived without losing why it ended that
   * way. Never consulted by a consumer query.
   */
  archivedAt: timestamp('archived_at', { withTimezone: true }),
  /**
   * Set when the lifecycle sweep archived this event rather than a partner.
   * The sweep only acts on rows where this is null, so it shelves an event at
   * most once and a partner who restores one is not overruled next hour.
   */
  autoArchivedAt: timestamp('auto_archived_at', { withTimezone: true }),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

export type Event = typeof events.$inferSelect;
export type NewEvent = typeof events.$inferInsert;
export type EventVisibility = (typeof eventVisibility.enumValues)[number];
