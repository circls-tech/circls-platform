import { sql } from 'drizzle-orm';
import { boolean, date, integer, jsonb, pgEnum, pgTable, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { createdAt, updatedAt, uuidPk } from './_columns.js';

/**
 * The venue-owning business entity. Holds subscription + commission state.
 *
 * Circls is the payment merchant: there are no per-tenant Razorpay Linked
 * Accounts or KYC. Payments land in Circls's account; venues are paid out
 * out-of-band on a weekly schedule, net of a per-tenant commission.
 */
export const subscriptionStatus = pgEnum('subscription_status', [
  'trial',
  'active',
  'suspended',
  'cancelled',
]);
export const tenantStatus = pgEnum('tenant_status', ['active', 'suspended']);

/**
 * Social handles/URLs an org can advertise. All optional; stored as a single
 * jsonb blob so adding a platform never needs a migration.
 */
export interface TenantSocials {
  instagram?: string;
  facebook?: string;
  x?: string;
  youtube?: string;
}

/**
 * Which kinds of email the org wants from circls. A missing key means "on",
 * so a new kind starts switched on for every org with no migration. See
 * services/notification_service.ts (partnerEmailKind).
 */
export interface TenantEmailPrefs {
  /** New-booking emails (partner.booking_confirmed). */
  booking?: boolean;
  /** Listing review outcomes (listing.approved / listing.rejected). */
  listing?: boolean;
  /** A member's pass has ended (partner.membership_ended). */
  membership?: boolean;
}

/** The org's email preferences with every kind filled in (missing = on). */
export function resolveEmailPrefs(p: TenantEmailPrefs | null | undefined): Required<TenantEmailPrefs> {
  return {
    booking: p?.booking !== false,
    listing: p?.listing !== false,
    membership: p?.membership !== false,
  };
}

/**
 * Which of the org's submissions skip Circls review and go live at once. Set
 * per aspect by a platform admin (PATCH /v1/admin/tenants/:id/listing-approval).
 * A missing key means "off", so a new aspect starts in review for every org
 * with no migration. See services/listing_review.ts (autoApproves).
 */
export interface TenantAutoApprove {
  /** New venues and arenas activate when submitted. */
  venues?: boolean;
  /** Complete events publish when submitted (single dates and whole series). */
  events?: boolean;
  /** Complete membership plans activate when submitted. */
  memberships?: boolean;
  /** Later changes to live listings — event change requests, live arena edits
   *  — apply immediately instead of waiting for review. */
  changes?: boolean;
}

export type AutoApproveAspect = keyof TenantAutoApprove;

export const AUTO_APPROVE_ASPECTS = ['venues', 'events', 'memberships', 'changes'] as const satisfies readonly AutoApproveAspect[];

/** The org's auto-approval settings with every aspect filled in (missing = off). */
export function resolveAutoApprove(p: TenantAutoApprove | null | undefined): Required<TenantAutoApprove> {
  return {
    venues: p?.venues === true,
    events: p?.events === true,
    memberships: p?.memberships === true,
    changes: p?.changes === true,
  };
}

export const tenants = pgTable('tenants', {
  id: uuidPk(),
  name: text('name').notNull(),
  /** Unique among live organisations (see the index below). */
  slug: text('slug').notNull(),
  /** Legacy unstructured address. Kept for back-compat; new editors write the
   *  structured `address*` columns below. */
  addressJson: jsonb('address_json'),
  // ── Org/brand profile (PR #107). All nullable; self-edited by owner/manager
  //    via PATCH /v1/tenants/:id and surfaced to consumers (PR #108).
  description: text('description'),
  contactEmail: text('contact_email'),
  contactPhone: text('contact_phone'),
  websiteUrl: text('website_url'),
  socials: jsonb('socials').$type<TenantSocials>(),
  /** Structured postal address (supersedes the unstructured address_json). */
  addressLine1: text('address_line1'),
  addressLine2: text('address_line2'),
  city: text('city'),
  state: text('state'),
  postalCode: text('postal_code'),
  country: text('country'),
  /** R2 object key of the org logo (single image). Public URL is derived at the
   *  service layer; finalized via a presign+HEAD step like venue images. */
  logoStorageKey: text('logo_storage_key'),
  /** Belt-and-suspenders next to the reserved slug. The Circls internal
   *  tenant sets this true; authz reads this, not the slug. */
  isPlatform: boolean('is_platform').notNull().default(false),
  // ── Partner Terms & Conditions acceptance ───────────────────────────────────
  // One acceptance covers the whole org. `termsRegion` records which regional
  // document ('US' | 'IN') was accepted; `termsVersion` which revision. A null
  // `termsAcceptedAt` (or a stale version) blocks creating venues/events/
  // memberships until an owner/manager re-accepts.
  termsVersion: text('terms_version'),
  termsRegion: text('terms_region').$type<'US' | 'IN'>(),
  termsAcceptedAt: timestamp('terms_accepted_at', { withTimezone: true }),
  termsAcceptedByUserId: uuid('terms_accepted_by_user_id'),
  /** Per-tenant partner-side commission Circls keeps, in basis points
   *  (100 bps = 1%). Snapshotted per charge into
   *  payments.partner_commission_paise; events may override via
   *  events.partner_commission_bps. Legacy charges (NULL snapshot) fall back
   *  to this rate at payout reconciliation. */
  commissionBps: integer('commission_bps').notNull().default(0),
  // ── Billing knobs (admin-editable; defaults preserve legacy behaviour) ─────
  /** Consumer-side commission charged ON TOP of the customer's total, in bps
   *  of the discounted base. Folded into "Other charges" at checkout; never
   *  part of the org's settle base. Events may override. */
  consumerCommissionBps: integer('consumer_commission_bps').notNull().default(0),
  /** Share of the gateway fee the customer pays via the checkout gross-up,
   *  in bps. 0 (default since migration 0064) = Circls bears it and checkout
   *  shows the fee struck through as FREE; 10000 = customer pays all (the
   *  pre-go-live behaviour, still settable per tenant from admin). */
  customerFeeShareBps: integer('customer_fee_share_bps').notNull().default(0),
  /** Share of the gateway fee the org bears, deducted from the charge's
   *  settle base. customer + org ≤ 10000; Circls absorbs the remainder. */
  orgFeeShareBps: integer('org_fee_share_bps').notNull().default(0),
  /** Share of each charge's net payout (settle base − partner commission)
   *  paid out in the weekly payout after CAPTURE instead of waiting for the
   *  settlement hold. The final tranche nets it back out. Events may override. */
  advancePayoutBps: integer('advance_payout_bps').notNull().default(0),
  // ── Commission-free period (record-only; see services/commission_waiver.ts) ─
  /** Admin-set first day of the commission-free period (YYYY-MM-DD). NULL =
   *  the org's first paid booking. */
  commissionWaiverStartsOn: date('commission_waiver_starts_on'),
  /** Admin-set day the period ends and commission starts. NULL = start + 3
   *  months. */
  commissionWaiverEndsOn: date('commission_waiver_ends_on'),
  /** The partner commission agreed for after the period, in bps — shown to the
   *  partner, never charged by itself (commissionBps is what's charged). NULL =
   *  not decided. */
  commissionAfterWaiverBps: integer('commission_after_waiver_bps'),
  subscriptionStatus: subscriptionStatus('subscription_status').notNull().default('trial'),
  status: tenantStatus('status').notNull().default('active'),
  /**
   * Kept off everything consumers see — the organisers directory, the org's
   * profile, its venues, events and memberships, questions and checkout —
   * while the org works normally for its own members. For App Review demo and
   * internal test orgs; set by a platform admin
   * (PATCH /v1/admin/tenants/:id/catalog).
   */
  hiddenFromCatalog: boolean('hidden_from_catalog').notNull().default(false),
  /**
   * Which submissions skip Circls review (admin-set; see TenantAutoApprove).
   * Replaces `auto_approve_listings`, which stays in the table, unread, until
   * a later migration drops it (see 0082_tenant_auto_approve_aspects.sql).
   */
  autoApprove: jsonb('auto_approve').$type<TenantAutoApprove>().notNull().default({}),
  /** Partner email preferences (Settings → Notifications). Owner/Manager-edited. */
  emailPrefs: jsonb('email_prefs').$type<TenantEmailPrefs>().notNull().default({}),
  /**
   * Tombstone: a platform admin or one of its own Owners deleted the
   * organisation (suspended ones only; DELETE /v1/admin/tenants/:id or
   * DELETE /v1/tenants/:id). The row stays so its bookings, payments,
   * payouts and audit trail keep their owner; `status` stays 'suspended', which
   * is what keeps it off everything consumers see. Its team, invitations, API
   * keys, webhooks and Circls support access went with the delete, so nobody
   * can open it in the partner portal.
   */
  deletedAt: timestamp('deleted_at', { withTimezone: true }),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [
  // Partial: a deleted organisation gives its slug back.
  uniqueIndex('tenants_slug_live_unique').on(t.slug).where(sql`${t.deletedAt} is null`),
]);

export type Tenant = typeof tenants.$inferSelect;
export type NewTenant = typeof tenants.$inferInsert;
