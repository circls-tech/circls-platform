import { date, integer, jsonb, pgEnum, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { bigintPaise, createdAt, updatedAt, uuidPk } from './_columns.js';
import { payments } from './payments.js';
import type { QrTicketConfig } from './qr_ticket_config.js';
import { tenants } from './tenants.js';
import { users } from './users.js';
import { venues } from './venues.js';
import type { MemberPassRules } from '../../lib/pass_rules.js';

/**
 * Memberships (Phase 15). A Tenant publishes Memberships scoped to the tenant
 * or a specific venue. Users buy them and gain time-bound benefits (e.g. priority
 * booking, free slots/month). Free memberships skip KYC; paid ones require it.
 */
// Listing-approval lifecycle: `pending_review` → `active` ⇄ `inactive`; or `rejected`.
export const membershipStatus = pgEnum('membership_status', [
  'draft',
  'pending_review',
  'active',
  'inactive',
  'rejected',
]);

/**
 * Typed membership benefits (PR #110). Replaces the opaque jsonb blob with an
 * ordered list of labelled perks; `detail` is an optional secondary line. The
 * `MembershipBenefits` wrapper keeps the column extensible (e.g. future
 * grouping) without another migration.
 */
export interface MembershipBenefitItem {
  label: string;
  detail?: string;
}
export interface MembershipBenefits {
  items: MembershipBenefitItem[];
}

/**
 * A partner-named group of a membership's plans (e.g. "Day Passes", "Punch
 * Passes"), shown to customers as a tab with its plans. Ordered as stored; a
 * plan joins one through `membership_tiers.group_key`. Presentation only, so
 * it can change while the membership is live.
 */
export interface TierGroup {
  /** Stable within the membership; plans reference it, links use it (?tab=). */
  key: string;
  name: string;
  /** One line on who the group is for. */
  tagline: string | null;
}
/** A membership's plan group; events use the same shape for sub-events. */
export type MembershipTierGroup = TierGroup;

export const memberships = pgTable('memberships', {
  id: uuidPk(),
  tenantId: uuid('tenant_id')
    .notNull()
    .references(() => tenants.id),
  /** Null = tenant-wide. */
  venueId: uuid('venue_id').references(() => venues.id),
  name: text('name').notNull(),
  description: text('description'),
  pricePaise: bigintPaise('price_paise').notNull().default(0),
  durationDays: integer('duration_days').notNull(),
  /** Mirrors the cheapest tier's `durationHours` (null = a plan in days). */
  durationHours: integer('duration_hours'),
  /** Typed list of perks ({ items: [...] }); see MembershipBenefits + the
   *  coercion helper in lib/membership_benefits.ts. */
  benefits: jsonb('benefits').$type<MembershipBenefits>().notNull().default({ items: [] }),
  /** Optional plan terms & conditions (free text). */
  terms: text('terms'),
  /** R2 object key of the single cover/artwork image; public URL derived at the
   *  service layer (finalized via presign+HEAD like venue images). */
  coverStorageKey: text('cover_storage_key'),
  /** QR entry-ticket rules for purchases of this plan (null = disabled). */
  qrTicketConfig: jsonb('qr_ticket_config').$type<QrTicketConfig>(),
  /** Ordered plan groups; empty = the plans show as one list. */
  tierGroups: jsonb('tier_groups').$type<MembershipTierGroup[]>().notNull().default([]),
  // DB default stays 'active'; create service sets 'pending_review' (B).
  status: membershipStatus('status').notNull().default('active'),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

export type Membership = typeof memberships.$inferSelect;
export type NewMembership = typeof memberships.$inferInsert;

export const userMembershipStatus = pgEnum('user_membership_status', [
  'active',
  'expired',
  'cancelled',
]);

/**
 * How a hand-added member paid the partner directly. The desk's record only:
 * none of this money passed through circls, so it never reaches a payout.
 */
export const deskPaymentMethod = pgEnum('desk_payment_method', [
  'cash',
  'upi',
  'card',
  'bank_transfer',
  'cheque',
  'other',
]);
export const DESK_PAYMENT_METHODS = deskPaymentMethod.enumValues;
export type DeskPaymentMethod = (typeof DESK_PAYMENT_METHODS)[number];

export const userMemberships = pgTable('user_memberships', {
  id: uuidPk(),
  /**
   * Null for a member the partner added by hand, who has no circls account —
   * their identity lives in externalName/externalContact instead. A DB CHECK
   * (`user_memberships_member_identity_chk`) requires one or the other, so a
   * row can never be anonymous. Mirrors bookings' customerUserId.
   */
  userId: uuid('user_id').references(() => users.id),
  membershipId: uuid('membership_id')
    .notNull()
    .references(() => memberships.id),
  /**
   * The tier the buyer purchased (null for legacy purchases predating tiers).
   * Drives per-tier sold/capacity counts. Not an FK so a soft-deleted tier can
   * still be referenced historically.
   */
  membershipTierId: uuid('membership_tier_id'),
  paymentId: uuid('payment_id').references(() => payments.id),
  /**
   * The purchase this pass came from: one booking (and one payment) can hold
   * several passes — a quantity of one tier, or several tiers. Null for a
   * pass with no booking behind it: a plain free sign-up, or a member added
   * by hand. Not an FK so this file needn't import bookings.
   */
  bookingId: uuid('booking_id'),
  startsAt: timestamp('starts_at', { withTimezone: true }).notNull(),
  endsAt: timestamp('ends_at', { withTimezone: true }).notNull(),
  status: userMembershipStatus('status').notNull().default('active'),
  /**
   * The tier's access rules as they stood when this pass was sold, with the
   * length it was sold for (lib/pass_rules.ts). Null = a plain membership.
   * The columns below are what has happened on the pass since.
   */
  passRules: jsonb('pass_rules').$type<MemberPassRules>(),
  /**
   * When the first check-in started the clock of a pass that starts at
   * check-in. While it is null on such a pass, `endsAt` is only the date the
   * pass must be used by.
   */
  activatedAt: timestamp('activated_at', { withTimezone: true }),
  /** Visits counted on the pass so far (one a day at most). */
  visitsUsed: integer('visits_used').notNull().default(0),
  /** Venue-local date of the last visit counted. */
  lastVisitOn: date('last_visit_on'),
  /** Monday of the week `weekVisits` counts. */
  weekOf: date('week_of'),
  weekVisits: integer('week_visits').notNull().default(0),
  /** Set only when userId is null: who the partner recorded. */
  externalName: text('external_name'),
  /** Phone or email for an externally-added member, when one was captured. */
  externalContact: text('external_contact'),
  /**
   * What a hand-added member paid the partner directly, in minor units of the
   * plan's currency. Defaults to the tier's price when they were added; a custom
   * amount overrides it. Null for consumer purchases (their money is on
   * `payments`) and for members recorded before this existed. The desk's record
   * only — payouts never read it.
   */
  deskPaidPaise: bigintPaise('desk_paid_paise'),
  /** How a hand-added member paid — cash, UPI, card… — when the desk said. */
  deskPaymentMethod: deskPaymentMethod('desk_payment_method'),
  /** Free text the partner left when recording the member. */
  note: text('note'),
  /** The partner who recorded this member; null for consumer purchases. */
  createdByUserId: uuid('created_by_user_id').references(() => users.id),
  createdAt: createdAt(),
});

export type UserMembership = typeof userMemberships.$inferSelect;
export type NewUserMembership = typeof userMemberships.$inferInsert;
