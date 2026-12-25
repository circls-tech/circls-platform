import { sql } from 'drizzle-orm';
import {
  type AnyPgColumn,
  doublePrecision,
  jsonb,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uuid,
} from 'drizzle-orm/pg-core';
import { createdAt, updatedAt, uuidPk } from './_columns.js';
import { tenants } from './tenants.js';

/**
 * Per-weekday opening hours (PR #109). Keys are weekday indices "0"–"6" with
 * 0 = Sunday. Each day holds zero or more open/close ranges ("HH:MM", venue-
 * local); an empty array (or a missing key) means the venue is closed that day.
 */
export type VenueOpeningHours = Record<string, { open: string; close: string }[]>;

/**
 * Physical location belonging to a Tenant. Geopoint as lat/lng (no PostGIS).
 *
 * Listing-approval lifecycle: created `pending_review` → admin `active`
 * (approved + live) ⇄ `suspended` (operational); or `rejected`. Consumers
 * only see `active` venues whose tenant is not suspended.
 */
export const venueStatus = pgEnum('venue_status', [
  'draft',
  'pending_review',
  'active',
  'suspended',
  'rejected',
]);

export const venues = pgTable('venues', {
  id: uuidPk(),
  tenantId: uuid('tenant_id')
    .notNull()
    .references(() => tenants.id),
  name: text('name').notNull(),
  addressJson: jsonb('address_json').$type<Record<string, unknown>>(),
  lat: doublePrecision('lat'),
  lng: doublePrecision('lng'),
  // Set only while lat/lng came from Google, which lets us keep them for 30
  // days: the place they came from, and when. See coords_refresh_service.ts.
  coordsPlaceId: text('coords_place_id'),
  coordsFetchedAt: timestamp('coords_fetched_at', { withTimezone: true }),
  // IANA tz for rendering slots in venue-local time on the frontend.
  tzName: text('tz_name').notNull().default('Asia/Kolkata'),
  // ── Trust metadata (PR #109). All nullable; editable by owner/manager via
  //    PATCH /v1/venues/:id and surfaced in the consumer venue payload.
  description: text('description'),
  /** Canonical facility tags (see VENUE_AMENITIES). */
  amenities: text('amenities').array().notNull().default(sql`'{}'::text[]`),
  /** Per-weekday open/close ranges; see VenueOpeningHours. */
  openingHours: jsonb('opening_hours').$type<VenueOpeningHours>(),
  contactPhone: text('contact_phone'),
  contactEmail: text('contact_email'),
  /** Structured postal address (supersedes the unstructured address_json). */
  addressLine1: text('address_line1'),
  addressLine2: text('address_line2'),
  city: text('city'),
  state: text('state'),
  postalCode: text('postal_code'),
  country: text('country'),
  // DB default stays the legacy 'active' (matches grandfathered rows); the
  // create service sets 'pending_review' explicitly for new listings (B).
  status: venueStatus('status').notNull().default('active'),
  /**
   * What the venue was before its partner closed it (closed = `suspended`).
   * Reopening restores this, so a venue closed while pending review or after
   * a rejection can't come back live. Null while open, and for venues closed
   * before this was recorded — those reopen into review.
   */
  statusBeforeClose: venueStatus('status_before_close'),
  /**
   * Set when this record turned out to be the same place as another and was
   * merged into it (services/venue_merge_service.ts). It stays closed for good,
   * and public links to it open the venue named here. Null otherwise.
   */
  mergedIntoVenueId: uuid('merged_into_venue_id').references((): AnyPgColumn => venues.id),
  tags: text('tags').array().notNull().default(sql`'{}'::text[]`),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

export type Venue = typeof venues.$inferSelect;
export type NewVenue = typeof venues.$inferInsert;
