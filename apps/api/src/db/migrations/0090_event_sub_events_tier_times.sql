-- Sub-events and per-tier times on events.
--
-- 1. Sub-event groups. One event can hold several sub-events ("A", "B", "C"),
--    each with its own tiers and prices, exactly like a membership's plan
--    groups (0081). `events.tier_groups` holds the ordered groups as jsonb
--    ([{key, name, tagline}]); `event_ticket_tiers.group_key` points a tier
--    at one by key. Groups are presentation only, so they can change while
--    the event is live. Existing rows get no groups: every tier keeps
--    showing in one list.
--
-- 2. Tier times. A tier may run at its own time inside the event's window
--    (sub-event A at 9am, B at 2pm). Both null (every existing row) = the
--    tier runs for the whole event. A timed tier stops selling once it ends,
--    and its QR passes, reminders and cancellation window follow its times.
--
-- 3. `qr_tickets.event_tier_id`: the tier an event pass was issued for, so an
--    approved change to the event's or a tier's times moves the passes'
--    validity with it. Null for passes issued before this, and for every
--    non-event pass.
ALTER TABLE "events" ADD COLUMN IF NOT EXISTS "tier_groups" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "event_ticket_tiers" ADD COLUMN IF NOT EXISTS "group_key" text;--> statement-breakpoint
ALTER TABLE "event_ticket_tiers" ADD COLUMN IF NOT EXISTS "starts_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "event_ticket_tiers" ADD COLUMN IF NOT EXISTS "ends_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "event_ticket_tiers" ADD CONSTRAINT "event_ticket_tiers_window_chk"
  CHECK (("starts_at" IS NULL AND "ends_at" IS NULL) OR ("starts_at" IS NOT NULL AND "ends_at" IS NOT NULL AND "starts_at" < "ends_at"));--> statement-breakpoint
ALTER TABLE "qr_tickets" ADD COLUMN IF NOT EXISTS "event_tier_id" uuid;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "qr_tickets_event_tier_id_idx" ON "qr_tickets" USING btree ("event_tier_id") WHERE "event_tier_id" is not null;
