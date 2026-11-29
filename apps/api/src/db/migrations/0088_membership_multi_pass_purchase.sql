-- Buying several passes of a plan in one checkout.
--
-- 1. `membership_tiers.min_quantity`: the fewest of a tier that may be bought
--    in one purchase (a group pass sold five or more at a time). Null = one.
--
-- 2. `user_memberships.booking_id`: the purchase a pass came from. One
--    purchase is one booking and one payment, and can now hold several
--    passes, so the link moves from the booking's `item_data.userMembershipId`
--    (which can only name one) onto each pass. Null for a pass with no
--    booking behind it: a plain free sign-up, or a member added by hand.
--
-- Existing passes are pointed at their booking: first through the id the
-- booking carries, then, for older paid ones, through the payment.
ALTER TABLE "membership_tiers" ADD COLUMN "min_quantity" integer;--> statement-breakpoint
ALTER TABLE "user_memberships" ADD COLUMN "booking_id" uuid;--> statement-breakpoint
UPDATE "user_memberships" um
   SET "booking_id" = b.id
  FROM "bookings" b
 WHERE b.item_type = 'membership'
   AND b.item_data->>'userMembershipId' = um.id::text;--> statement-breakpoint
UPDATE "user_memberships" um
   SET "booking_id" = p.booking_id
  FROM "payments" p
 WHERE um.booking_id IS NULL
   AND um.payment_id = p.id;--> statement-breakpoint
CREATE INDEX "user_memberships_booking_id_idx" ON "user_memberships" USING btree ("booking_id") WHERE "booking_id" is not null;
