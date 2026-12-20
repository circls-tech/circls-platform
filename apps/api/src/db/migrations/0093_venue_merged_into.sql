-- Two venue records can turn out to be the same real place (a gym that added
-- its courts and its climbing wall separately). Merging them moves everything
-- to one and keeps the other, closed, pointing at it, so links and QR codes
-- already shared for the retired venue open the surviving one. Null for every
-- venue that hasn't been merged. Written only by services/venue_merge_service.ts.
ALTER TABLE "venues" ADD COLUMN IF NOT EXISTS "merged_into_venue_id" uuid;--> statement-breakpoint
ALTER TABLE "venues" ADD CONSTRAINT "venues_merged_into_venue_id_venues_id_fk" FOREIGN KEY ("merged_into_venue_id") REFERENCES "public"."venues"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "venues" ADD CONSTRAINT "venues_merged_into_chk" CHECK (
  "merged_into_venue_id" IS NULL
  OR ("merged_into_venue_id" <> "id" AND "status" = 'suspended')
);
