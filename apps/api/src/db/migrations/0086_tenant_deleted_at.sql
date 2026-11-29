-- Deleting an organisation (admin console, suspended organisations only) is a
-- tombstone, like deleting a user: the row stays so bookings, payments, payouts
-- and the audit trail keep their owner, and `deleted_at` takes it out of the
-- admin lists. Its team, invitations, API keys, webhooks and Circls support
-- access are removed in the same transaction (DELETE /v1/admin/tenants/:id).
--
-- The slug of a deleted organisation is free to use again, so uniqueness moves
-- from a table constraint to an index over the live rows only.

ALTER TABLE "tenants" ADD COLUMN "deleted_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "tenants" DROP CONSTRAINT "tenants_slug_unique";--> statement-breakpoint
CREATE UNIQUE INDEX "tenants_slug_live_unique" ON "tenants" USING btree ("slug") WHERE "deleted_at" is null;
