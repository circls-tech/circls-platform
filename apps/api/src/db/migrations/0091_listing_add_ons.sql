-- Add-ons: extras sold alongside an event's tickets or a membership's passes
-- (shoe rental, racquet hire, a towel). One checkout buys tickets or passes
-- and any add-ons together, on one booking and one payment.
--
-- `add_ons` belongs to exactly one event or one membership. `tier_ids`
-- limits an add-on to some of the listing's tiers (null = offered with every
-- tier). `stock` caps how many can be sold in all (null = unlimited) and
-- `max_per_order` how many one purchase may hold (null = no cap). Removed
-- add-ons are soft-deleted so past purchases keep naming them.
--
-- `booking_add_ons` is what a booking bought: one row per add-on with its
-- quantity and the unit price paid. It is the sole source of sold counts
-- (over bookings that are not cancelled), as `event_booking_tickets` is for
-- tickets.
CREATE TABLE IF NOT EXISTS "add_ons" (
  "id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
  "tenant_id" uuid NOT NULL REFERENCES "tenants"("id"),
  "event_id" uuid REFERENCES "events"("id") ON DELETE CASCADE,
  "membership_id" uuid REFERENCES "memberships"("id") ON DELETE CASCADE,
  "name" text NOT NULL,
  "description" text,
  "price_paise" bigint DEFAULT 0 NOT NULL,
  "stock" integer,
  "max_per_order" integer,
  "tier_ids" uuid[],
  "sort_order" integer DEFAULT 0 NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  "deleted_at" timestamp with time zone,
  CONSTRAINT "add_ons_owner_chk" CHECK (("event_id" IS NULL) <> ("membership_id" IS NULL)),
  CONSTRAINT "add_ons_price_chk" CHECK ("price_paise" >= 0),
  CONSTRAINT "add_ons_stock_chk" CHECK ("stock" IS NULL OR "stock" >= 0),
  CONSTRAINT "add_ons_max_chk" CHECK ("max_per_order" IS NULL OR "max_per_order" >= 1)
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "add_ons_event_idx" ON "add_ons" USING btree ("event_id") WHERE "event_id" is not null;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "add_ons_membership_idx" ON "add_ons" USING btree ("membership_id") WHERE "membership_id" is not null;--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "booking_add_ons" (
  "id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
  "booking_id" uuid NOT NULL REFERENCES "bookings"("id") ON DELETE CASCADE,
  "add_on_id" uuid NOT NULL REFERENCES "add_ons"("id"),
  "quantity" integer NOT NULL,
  "unit_price_paise" bigint NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "booking_add_ons_qty_chk" CHECK ("quantity" >= 1)
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "booking_add_ons_booking_idx" ON "booking_add_ons" USING btree ("booking_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "booking_add_ons_add_on_idx" ON "booking_add_ons" USING btree ("add_on_id");
