import { integer, jsonb, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { bigintPaise, createdAt, updatedAt, uuidPk } from './_columns.js';
import { memberships, type MembershipBenefits } from './memberships.js';
import type { QrTicketConfig } from './qr_ticket_config.js';
import type { PassRules } from '../../lib/pass_rules.js';
import { tenants } from './tenants.js';

/**
 * A purchasable plan tier within a Membership (e.g. Gold / Silver / Bronze).
 * Mirrors event ticket tiers: each tier carries its own price, duration, perks
 * (`benefits`, the same typed shape as a membership) and optional capacity
 * (null = unlimited). Per-tier sold counts are derived from
 * `user_memberships.membership_tier_id`, not stored here. Tiers are editable only
 * while the parent membership is editable (pending_review / inactive) via
 * replace-all, and are soft-deleted (deletedAt) when removed so existing buyers
 * keep referencing the tier they purchased.
 */
export const membershipTiers = pgTable('membership_tiers', {
  id: uuidPk(),
  membershipId: uuid('membership_id')
    .notNull()
    .references(() => memberships.id, { onDelete: 'cascade' }),
  tenantId: uuid('tenant_id')
    .notNull()
    .references(() => tenants.id),
  name: text('name').notNull(),
  description: text('description'),
  pricePaise: bigintPaise('price_paise').notNull().default(0),
  durationDays: integer('duration_days').notNull(),
  /**
   * Set for a pass sold by the hour (lib/plan_length.ts): it runs this many
   * hours from purchase. `durationDays` then holds the same length rounded up
   * to whole days, for anything that only knows days. Null = a plan in days.
   */
  durationHours: integer('duration_hours'),
  /**
   * Access rules enforced at check-in (lib/pass_rules.ts): the days and hours
   * the pass is good on, how many visits it holds, whether its clock starts at
   * the first check-in, a note for door staff. Null = none: a plain membership.
   */
  passRules: jsonb('pass_rules').$type<PassRules>(),
  /**
   * The fewest of this tier that may be bought in one purchase: a group
   * pass sold five or more at a time. Null = one (lib/membership_purchase.ts).
   */
  minQuantity: integer('min_quantity'),
  /** Typed perks for this tier; same shape as memberships.benefits. */
  benefits: jsonb('benefits').$type<MembershipBenefits>().notNull().default({ items: [] }),
  /** null = unlimited capacity for this tier. */
  capacity: integer('capacity'),
  /** Per-tier QR entry-ticket override. null = inherit the membership's
   *  config; `{ enabled: false }` = QR off for this tier even when the plan
   *  enables it; an enabled config replaces the plan's rules wholesale. */
  qrTicketConfig: jsonb('qr_ticket_config').$type<QrTicketConfig>(),
  /** Key of the membership's `tierGroups` entry this plan is shown under;
   *  null = ungrouped. Not an FK: groups live in the membership's jsonb. */
  groupKey: text('group_key'),
  sortOrder: integer('sort_order').notNull().default(0),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
  deletedAt: timestamp('deleted_at', { withTimezone: true }),
});

export type MembershipTier = typeof membershipTiers.$inferSelect;
export type NewMembershipTier = typeof membershipTiers.$inferInsert;
