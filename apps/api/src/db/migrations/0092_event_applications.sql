-- Apply to attend: a second way into an invite-only (access_code) event.
--
-- `events.entry_mode` says how people get into an access_code event:
-- 'code' (the organiser shares a code; every existing row) or 'application'
-- (people apply, and the organiser approves who may book). Visibility itself
-- stays `access_code` for both, so the event stays locked for any client that
-- doesn't know about applications. `application_questions` holds the ordered
-- questions an applicant answers ([{id, label, type, required, options}]).
--
-- `event_applications` holds one application per person per event (each date
-- of a recurring event is its own event). Answers are a snapshot with their
-- labels, so editing a question later leaves earlier answers readable.
-- Approval books nothing and holds no spot: it lets that person book.
ALTER TABLE "events" ADD COLUMN IF NOT EXISTS "entry_mode" text DEFAULT 'code' NOT NULL;--> statement-breakpoint
ALTER TABLE "events" ADD COLUMN IF NOT EXISTS "application_questions" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "events" ADD CONSTRAINT "events_entry_mode_chk" CHECK ("entry_mode" IN ('code', 'application'));--> statement-breakpoint
ALTER TABLE "events" DROP CONSTRAINT IF EXISTS "events_access_code_chk";--> statement-breakpoint
ALTER TABLE "events" ADD CONSTRAINT "events_access_code_chk" CHECK (
  "visibility" <> 'access_code'
  OR "entry_mode" = 'application'
  OR ("access_code" IS NOT NULL AND btrim("access_code") <> '')
);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "event_applications" (
  "id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
  "event_id" uuid NOT NULL REFERENCES "events"("id") ON DELETE CASCADE,
  "tenant_id" uuid NOT NULL REFERENCES "tenants"("id"),
  "user_id" uuid NOT NULL REFERENCES "users"("id"),
  "status" text DEFAULT 'pending' NOT NULL,
  "answers" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "decided_at" timestamp with time zone,
  "decided_by_user_id" uuid REFERENCES "users"("id"),
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "event_applications_status_chk" CHECK ("status" IN ('pending', 'approved', 'declined'))
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "event_applications_event_user_uq" ON "event_applications" USING btree ("event_id", "user_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "event_applications_user_idx" ON "event_applications" USING btree ("user_id");
