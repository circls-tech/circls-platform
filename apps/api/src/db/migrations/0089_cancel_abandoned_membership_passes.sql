-- End the passes left behind by plan checkouts that were never paid for.
--
-- A pass is created with the checkout, before any money moves. Until 0088's
-- release the abandoned-cart sweep cancelled the unpaid booking and left its
-- passes standing: still `active`, so still listed as members, still holding
-- a seat on a capped tier, and offered a refund of money that never arrived.
-- The sweep now ends them with the booking; this ends the ones from before.
--
-- Narrow on purpose. A pass is only touched when
--   * it is still active and its booking was cancelled by that sweep (the
--     sweep's own audit row says so — a booking cancelled by a refund is a
--     different thing, and a member reactivated after one stays), and
--   * nobody has touched it since it was bought: any edit, cancel or
--     reactivation by the organiser leaves an audit row on the pass, and a
--     pass they have worked on is one they are treating as a member.
--
-- Such a pass was never paid for, so it has no QR pass to revoke. Each one
-- ended is written to the audit log (no actor: this is the system).
WITH stale AS (
  SELECT um.id, m.tenant_id
    FROM "user_memberships" um
    JOIN "memberships" m ON m.id = um.membership_id
    JOIN "bookings" b ON b.id = um.booking_id
   WHERE um.status = 'active'
     AND b.item_type = 'membership'
     AND b.status = 'cancelled'
     AND EXISTS (
           SELECT 1 FROM "audit_log" a
            WHERE a.entity_type = 'booking'
              AND a.entity_id = b.id
              AND a.action = 'booking.abandoned_cart_cancelled')
     AND NOT EXISTS (
           SELECT 1 FROM "audit_log" a
            WHERE a.entity_type = 'user_membership'
              AND a.entity_id = um.id
              AND a.action <> 'membership.purchased')
), ended AS (
  UPDATE "user_memberships" um
     SET "status" = 'cancelled'
    FROM stale
   WHERE um.id = stale.id
  RETURNING um.id
)
INSERT INTO "audit_log" ("tenant_id", "action", "entity_type", "entity_id", "before", "after")
SELECT stale.tenant_id,
       'membership.unpaid_pass_cancelled',
       'user_membership',
       stale.id,
       '{"status":"active"}'::jsonb,
       '{"status":"cancelled","reason":"checkout_abandoned"}'::jsonb
  FROM stale
  JOIN ended ON ended.id = stale.id;
