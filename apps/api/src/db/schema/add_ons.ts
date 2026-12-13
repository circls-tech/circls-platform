import { integer, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { bigintPaise, createdAt, updatedAt, uuidPk } from './_columns.js';
import { bookings } from './bookings.js';
import { events } from './events.js';
import { memberships } from './memberships.js';
import { tenants } from './tenants.js';

/**
 * An extra sold alongside an event's tickets or a membership's passes — shoe
 * rental, racquet hire, a towel (services/add_ons_service.ts). Belongs to
 * exactly one event or one membership (DB CHECK `add_ons_owner_chk`).
 *
 * Edited like the listing's tiers: replace-all while the listing is
 * editable, and on a live event through an approved change request. Removed
 * add-ons are soft-deleted (deletedAt) so past purchases keep naming them.
 */
export const addOns = pgTable('add_ons', {
  id: uuidPk(),
  tenantId: uuid('tenant_id')
    .notNull()
    .references(() => tenants.id),
  eventId: uuid('event_id').references(() => events.id, { onDelete: 'cascade' }),
  membershipId: uuid('membership_id').references(() => memberships.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  description: text('description'),
  pricePaise: bigintPaise('price_paise').notNull().default(0),
  /** How many can be sold in all; null = unlimited. */
  stock: integer('stock'),
  /** How many one purchase may hold; null = no cap beyond the purchase's own. */
  maxPerOrder: integer('max_per_order'),
  /** The listing's tiers this add-on is offered with; null = every tier. */
  tierIds: uuid('tier_ids').array(),
  sortOrder: integer('sort_order').notNull().default(0),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
  deletedAt: timestamp('deleted_at', { withTimezone: true }),
});

export type AddOn = typeof addOns.$inferSelect;
export type NewAddOn = typeof addOns.$inferInsert;

/**
 * What a booking bought of each add-on, with the unit price paid. The sole
 * source of add-on sold counts: SUM(quantity) over bookings not cancelled.
 */
export const bookingAddOns = pgTable('booking_add_ons', {
  id: uuidPk(),
  bookingId: uuid('booking_id')
    .notNull()
    .references(() => bookings.id, { onDelete: 'cascade' }),
  addOnId: uuid('add_on_id')
    .notNull()
    .references(() => addOns.id),
  quantity: integer('quantity').notNull(),
  /** Price per unit at purchase time (the add-on's price may change later). */
  unitPricePaise: bigintPaise('unit_price_paise').notNull(),
  createdAt: createdAt(),
});

export type BookingAddOn = typeof bookingAddOns.$inferSelect;
