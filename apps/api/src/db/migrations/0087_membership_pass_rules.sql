-- Pass types for membership tiers.
--
-- 1. Passes sold by the hour. A tier ran for whole days only; a tier with
--    `duration_hours` set runs that many hours instead, and its `duration_days`
--    holds the same length rounded up to whole days for anything that only
--    knows days. The plan's own column mirrors its cheapest tier, as
--    `duration_days` already does. Null (every existing row) = a plan in days.
--
-- 2. Access rules, enforced at check-in (apps/api/src/lib/pass_rules.ts): the
--    days and hours a pass is good on, how many visits it holds in all and per
--    week, whether its clock starts at the first check-in, a note for door
--    staff. A tier carries them; a purchase copies them onto the member's row,
--    which also keeps what has happened on the pass since. Null rules (every
--    existing row) = a plain membership, exactly as before.
ALTER TABLE "membership_tiers" ADD COLUMN "duration_hours" integer;--> statement-breakpoint
ALTER TABLE "memberships" ADD COLUMN "duration_hours" integer;--> statement-breakpoint
ALTER TABLE "membership_tiers" ADD COLUMN "pass_rules" jsonb;--> statement-breakpoint
ALTER TABLE "user_memberships" ADD COLUMN "pass_rules" jsonb;--> statement-breakpoint
ALTER TABLE "user_memberships" ADD COLUMN "activated_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "user_memberships" ADD COLUMN "visits_used" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "user_memberships" ADD COLUMN "last_visit_on" date;--> statement-breakpoint
ALTER TABLE "user_memberships" ADD COLUMN "week_of" date;--> statement-breakpoint
ALTER TABLE "user_memberships" ADD COLUMN "week_visits" integer DEFAULT 0 NOT NULL;
