import { z } from 'zod';
import { type CountryKey, normalizeCountry } from '../lib/geocoding/gazetteer.js';

const SERVED_COUNTRIES: readonly CountryKey[] = ['India', 'USA'];

export const envSchema = z
  .object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(8080),
  LOG_LEVEL: z
    .enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'])
    .default('info'),
  DATABASE_URL: z.string().min(1, 'DATABASE_URL is required (postgres connection string)'),
  // Firebase Admin service-account JSON (raw or base64). Optional in dev/test;
  // required at runtime once auth is exercised (GET /v1/me etc.).
  FIREBASE_SERVICE_ACCOUNT: z.string().optional(),
  // Local sandbox only. When FIREBASE_AUTH_EMULATOR_HOST is set, the Admin SDK
  // routes all auth to the Firebase Auth Emulator and needs no service account
  // (see lib/firebase_admin.ts). Never set in prod.
  FIREBASE_AUTH_EMULATOR_HOST: z.string().optional(),
  FIREBASE_PROJECT_ID: z.string().optional(),
  // Local sandbox only. When set, outbound email is delivered to a local SMTP
  // sink (Mailpit) instead of Resend/stub (see lib/notifications/email.ts).
  // SANDBOX_SMTP_PORT's default is inert unless SANDBOX_SMTP_HOST is set.
  SANDBOX_SMTP_HOST: z.string().optional(),
  SANDBOX_SMTP_PORT: z.coerce.number().int().min(1).max(65535).default(1025),

  // ── Track B (Phases 11–17) ─────────────────────────────────────────────────
  // All optional. When unset, the corresponding adapter runs in STUB mode:
  //   - storage   → in-memory bucket (per-process; obviously not for prod).
  //   - razorpay  → no HTTP, deterministic stub orders / refunds.
  //   - SMS/email → ledger row written, no provider call.
  // This keeps tests hermetic and lets the build go green before creds exist.

  // R2 / S3 (KYC docs, venue media). Phase 11.
  R2_ACCOUNT_ID: z.string().optional(),
  R2_ACCESS_KEY_ID: z.string().optional(),
  R2_SECRET_ACCESS_KEY: z.string().optional(),
  R2_BUCKET: z.string().optional(),
  R2_PUBLIC_BASE_URL: z.string().url().optional(),

  // Razorpay (Linked Accounts + Route + Refunds). Phases 11/12/14.
  RAZORPAY_KEY_ID: z.string().optional(),
  RAZORPAY_KEY_SECRET: z.string().optional(),
  RAZORPAY_WEBHOOK_SECRET: z.string().optional(),

  // Stripe (US venues). Optional even in production — until US launch a prod
  // deploy has no Stripe keys, and US-venue bookings fall back to stub mode
  // (reserved, not charged). Razorpay stays required in prod (India is live).
  STRIPE_SECRET_KEY: z.string().optional(),
  STRIPE_WEBHOOK_SECRET: z.string().optional(),
  STRIPE_PUBLISHABLE_KEY: z.string().optional(),

  // Cashfree (INR, alternative to Razorpay). Webhooks are signed with the
  // client secret, so there is no separate webhook secret. CASHFREE_ENV picks
  // the API host + the browser SDK mode; sandbox keys only work against the
  // sandbox host. Without both keys the adapter runs in stub mode.
  CASHFREE_CLIENT_ID: z.string().optional(),
  CASHFREE_CLIENT_SECRET: z.string().optional(),
  CASHFREE_ENV: z.enum(['sandbox', 'production']).default('sandbox'),
  // Which gateway NEW INR orders are created on, until a platform admin picks
  // one in the admin portal (that setting wins; see payment_settings_service).
  // Unset (or blank), it's Cashfree once both Cashfree keys are configured and
  // Razorpay otherwise — resolved at the end of this schema — so adding the
  // Cashfree keys is what moves INR over, and a deploy without them keeps
  // working on Razorpay. Flipping it never strands existing money: refunds,
  // cancels and webhooks follow the provider stored on each charge row, so
  // both gateways must stay configured while either holds refundable charges.
  // Razorpay stays required in prod as the backup.
  INR_PAYMENT_GATEWAY: z.preprocess(
    (v) => (v === '' ? undefined : v),
    z.enum(['razorpay', 'cashfree']).optional(),
  ),
  // Hard ceiling on every payment-gateway API call. Refunds run inside
  // row-locked transactions, so a gateway that stops answering must fail fast
  // rather than pin locks and pool connections for undici's ~5 min default.
  GATEWAY_HTTP_TIMEOUT_MS: z.coerce.number().int().min(1000).default(10_000),
  // Automatic INR failover: after this many Cashfree outages (timeouts,
  // network errors, 5xx/429) within the window, new INR orders skip Cashfree
  // and go to Razorpay for the cooldown. Any single failed Cashfree order is
  // retried on Razorpay regardless.
  INR_FAILOVER_THRESHOLD: z.coerce.number().int().min(1).default(3),
  INR_FAILOVER_WINDOW_SEC: z.coerce.number().int().min(10).default(300),
  INR_FAILOVER_COOLDOWN_SEC: z.coerce.number().int().min(10).default(600),
  // Settlement-hold buffer after a slot's/event's end (minutes). Default = 60.
  SETTLEMENT_HOLD_BUFFER_MIN: z.coerce.number().int().min(0).default(60),
  // Settlement-hold buffer after capture for bookings with no natural end
  // (memberships' synthetic bookings): the refund-without-clawback window
  // before the money becomes payable. Minutes; default = 1 day.
  SETTLEMENT_HOLD_FALLBACK_BUFFER_MIN: z.coerce.number().int().min(0).default(1440),
  // pending → cancelled grace period for unpaid carts (minutes).
  ABANDONED_CART_GRACE_MIN: z.coerce.number().int().min(1).default(15),

  // Notifications. Phase 13. SMS = MSG91, WA = AiSensy/Gupshup. Email has two
  // senders, picked per template (see lib/notifications/email.ts):
  //   - MSG91 Email → every email to a customer or partner: booking
  //     confirmations, question replies, team invitations, … Same account and
  //     MSG91_AUTH_KEY as SMS; needs MSG91_EMAIL_FROM and
  //     MSG91_EMAIL_TEMPLATE_ID as well (the key alone sends no email; SMS
  //     also needs MSG91_SMS_ENABLED).
  //   - Resend      → internal mail to the Circls admin team only (`admin.*`
  //     templates: review requests, org sign-ups, payout reminders, the
  //     daily summary). Needs BOTH
  //     RESEND_API_KEY and RESEND_FROM.
  //   Each sender falls back to the other when it alone is configured (with a
  //   boot warning); half-configuring a sender fails the boot in production.
  MSG91_AUTH_KEY: z.string().optional(),
  MSG91_SENDER_ID: z.string().optional(),
  // Real SMS through MSG91 only when 'true'. The auth key is shared with MSG91
  // Email, so it alone must not start SMS; leave this off until the SMS flows
  // (DLT templates) exist in MSG91. Off ⇒ SMS stays in stub mode.
  MSG91_SMS_ENABLED: z
    .enum(['true', 'false'])
    .default('false')
    .transform((v) => v === 'true'),
  // Consumer login codes for Indian (+91) numbers through MSG91 instead of
  // Firebase phone auth (Firebase bills $0.07 per SMS to India; MSG91 a
  // fraction of that). Off ⇒ every number signs in through Firebase, as
  // before. On ⇒ +91 numbers get their code from POST /v1/auth/phone/start,
  // texted with the MSG91 OTP template below (a DLT-registered template whose
  // text holds ##OTP##); other countries stay on Firebase. Separate from
  // MSG91_SMS_ENABLED. Without MSG91_AUTH_KEY + MSG91_OTP_TEMPLATE_ID the code
  // is only logged (stub, for the sandbox); production refuses to boot so.
  MSG91_OTP_ENABLED: z
    .enum(['true', 'false'])
    .default('false')
    .transform((v) => v === 'true'),
  MSG91_OTP_TEMPLATE_ID: z.string().optional(),
  // Spend ceiling: login codes sent through MSG91 per rolling 24 hours, across
  // all numbers. Past it, new sign-ins go through Firebase until it clears.
  LOGIN_OTP_DAILY_LIMIT: z.coerce.number().int().min(1).default(2000),
  // Login codes sent through MSG91 per hour to one IP address. One address is
  // often many people (a venue's Wi-Fi at an event, a carrier's shared
  // address), so this is generous; past it that address's sign-ins go through
  // Firebase. Raise it ahead of an event bigger than this.
  LOGIN_OTP_IP_HOURLY_LIMIT: z.coerce.number().int().min(1).default(200),
  // MSG91 Email (same account and MSG91_AUTH_KEY as SMS) sends every customer
  // and partner email once these are set; MSG91_AUTH_KEY alone sends no email.
  // Sender on a domain verified in MSG91 → Email, e.g. "Circls <no-reply@event.circls.app>".
  MSG91_EMAIL_FROM: z.string().optional(),
  // The MSG91-registered (DKIM) domain; defaults to the from address's domain.
  MSG91_EMAIL_DOMAIN: z.string().optional(),
  // SLUG (not the numeric id) of the generic template, e.g.
  // circls_transactional (subject `Circls: {{VAR1}}`, body `{{VAR2}}`), for emails
  // that have no design of their own — see docs/EMAIL_SETUP.md. Designed
  // emails use their own MSG91 template, named by its slug in
  // lib/notifications/email_designs.
  MSG91_EMAIL_TEMPLATE_ID: z.string().optional(),
  // Which designed emails MSG91 sends with their own (approved) template:
  // "all", or a comma-separated list of template keys, e.g.
  // "booking.confirmed,listing.approved". Every other designed email goes
  // through the generic template above as plain text, so nothing fails while
  // a design's template awaits MSG91's approval. Unset ⇒ none yet.
  MSG91_EMAIL_DESIGNS: z
    .string()
    .optional()
    .transform((v) =>
      (v ?? '')
        .split(',')
        .map((x) => x.trim())
        .filter((x) => x.length > 0),
    ),
  // Only if a designed email's MSG91 template was created under a different
  // slug: "booking.confirmed=my-slug,listing.approved=other-slug". A mapped
  // key counts as switched on.
  MSG91_EMAIL_TEMPLATES: z
    .string()
    .optional()
    .transform((v) => {
      const map: Record<string, string> = {};
      for (const pair of (v ?? '').split(',')) {
        const [key, id] = pair.split('=').map((x) => x.trim());
        if (key && id) map[key] = id;
      }
      return map;
    }),
  RESEND_API_KEY: z.string().optional(),
  RESEND_FROM: z.string().optional(),
  // Where replies to Circls email go (customer and partner email from MSG91,
  // admin email from Resend). Unset ⇒ no Reply-To, and the designs leave out
  // their "just reply to this email" lines.
  EMAIL_REPLY_TO: z.string().email().optional(),
  // Who receives the internal admin-team mail (review requests, sign-ups,
  // payout reminders, daily summary). Comma-separated; trimmed, empties
  // dropped. Unset ⇒ that mail is skipped entirely (no notification rows).
  ADMIN_TEAM_EMAILS: z
    .string()
    .optional()
    .transform((v) =>
      (v ?? '')
        .split(',')
        .map((x) => x.trim())
        .filter((x) => x.length > 0),
    ),
  WHATSAPP_PROVIDER: z.enum(['aisensy', 'gupshup']).optional(),
  WHATSAPP_API_KEY: z.string().optional(),

  // Geocoding + address autocomplete (venue address → lat/lng, and type-ahead
  // suggestions). Default 'stub' resolves against a built-in IN/US city
  // gazetteer (offline; used in the sandbox + tests). 'photon' resolves/searches
  // arbitrary addresses via OpenStreetMap Photon (free/keyless; ODbL permits
  // storing results). 'google' uses Google Maps Platform with
  // GOOGLE_MAPS_SERVER_KEY — paid past the free allowance, and only together
  // with the partner portal's Google map (Google results must not be drawn on
  // a non-Google map). The consumer city lookup stays on Photon under
  // 'google' (getCityLookupGeocoder). See lib/geocoding/. GEOCODER_USER_AGENT
  // identifies the app per OSM policy.
  GEOCODER_PROVIDER: z.enum(['stub', 'photon', 'google']).default('stub'),
  GEOCODER_BASE_URL: z.string().url().default('https://photon.komoot.io'),
  GEOCODER_USER_AGENT: z.string().default('circls-platform/1.0 (+https://circls.app)'),
  // Server-side Google key: Places API (New) + Geocoding API only, restricted
  // to the API server's IP. Never the browser key the partner portal ships.
  GOOGLE_MAPS_SERVER_KEY: z.string().optional(),
  // Which served countries the google provider suggests and geocodes in:
  // comma-separated, any spelling normalizeCountry knows ("India", "IN",
  // "USA"…). Unset means all of them. Narrowing it keeps suggestions to where
  // partners are, and Google's India pricing (higher free caps) needs most
  // usage to be located in India. The free providers ignore it: they only
  // ever return the served countries.
  GOOGLE_MAPS_COUNTRIES: z
    .preprocess((v) => (typeof v === 'string' && v.trim() === '' ? undefined : v), z.string().optional())
    .transform((v, ctx): CountryKey[] => {
      if (v === undefined) return [...SERVED_COUNTRIES];
      const out: CountryKey[] = [];
      for (const part of v.split(',').map((s) => s.trim()).filter(Boolean)) {
        const country = normalizeCountry(part);
        if (!country) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            message: `Unknown country "${part}" (served: ${SERVED_COUNTRIES.join(', ')})`,
          });
          return z.NEVER;
        }
        if (!out.includes(country)) out.push(country);
      }
      if (out.length === 0) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Name at least one country, or leave it unset' });
        return z.NEVER;
      }
      return out;
    }),

  // Partner portal base URL (used to build invite acceptance links).
  PARTNERS_BASE_URL: z.string().url().default('https://partners.circls.app'),

  // This API's own public URL. Emails load a ticket's QR image from it, so it
  // must be reachable from the internet.
  API_PUBLIC_BASE_URL: z.string().url().default('https://api.circls.app'),

  // Browser origins allowed to make credentialed CORS requests. Comma-separated;
  // trimmed and emptied entries dropped. Defaults to the production portals.
  CORS_ALLOWED_ORIGINS: z
    .string()
    .optional()
    .transform((v) =>
      (v ??
        'https://admin.circls.app,https://partners.circls.app,https://circls.app,https://www.circls.app')
        .split(',')
        .map((s) => s.trim())
        .filter((s) => s.length > 0),
    ),

  // Admin portal base URL (used to build Circls-internal invite links).
  ADMIN_BASE_URL: z.string().url().default('https://admin.circls.app'),

  // Consumer app base URL (used to build "view your question" email links,
  // and where Cashfree sends a customer back after a redirect checkout).
  CONSUMER_BASE_URL: z.string().url().default('https://circls.app'),

  // Signs the short-lived tokens that let a partner or a Circls reviewer open
  // an unapproved listing on the consumer site as a customer would see it
  // (see services/listing_preview_service.ts). Required in production (see
  // superRefine below): every instance must verify what any instance minted.
  // Unset in dev/test, a random per-process secret is used — tokens then stop
  // working on restart, which is fine for the sandbox.
  LISTING_PREVIEW_SECRET: z.string().min(16).optional(),

  // Outbound webhooks. Phase 17.
  WEBHOOK_DELIVERY_CONCURRENCY: z.coerce.number().int().min(1).default(4),
  WEBHOOK_DELIVERY_MAX_ATTEMPTS: z.coerce.number().int().min(1).default(8),

  // Rate limiting (M6). Global per-client per-minute ceiling, plus a stricter
  // ceiling for abuse-prone public/anonymous endpoints (hold/book/browse).
  // In-memory store → per-instance limits (fine for single-instance Coolify).
  // Disabled entirely when NODE_ENV==='test' (see server.ts allowList).
  RATE_LIMIT_MAX: z.coerce.number().int().min(1).default(300),
  RATE_LIMIT_PUBLIC_MAX: z.coerce.number().int().min(1).default(60),

  // Worker process toggle (the partner-portal API container runs both web + in-proc
  // worker; if we ever split to a second Coolify service this flips false there).
  RUN_WORKER: z
    .enum(['true', 'false'])
    .default('true')
    .transform((v) => v === 'true'),

  // Slug of the Circls platform tenant. Used alongside is_platform=true for
  // belt-and-suspenders lookup. Must match the row inserted by
  // src/scripts/bootstrap_circls_tenant.ts.
  CIRCLS_INTERNAL_TENANT_SLUG: z.string().default('circls-internal'),
  })
  .superRefine((val, ctx) => {
    // Without a key every Google call fails, and the failures are silent:
    // geocoding is best-effort, so address search would just come back empty.
    if (val.GEOCODER_PROVIDER === 'google' && !val.GOOGLE_MAPS_SERVER_KEY) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['GOOGLE_MAPS_SERVER_KEY'],
        message: 'GOOGLE_MAPS_SERVER_KEY is required when GEOCODER_PROVIDER=google',
      });
    }
    if (val.NODE_ENV === 'production') {
      for (const key of [
        'RAZORPAY_KEY_ID',
        'RAZORPAY_KEY_SECRET',
        'RAZORPAY_WEBHOOK_SECRET',
        // Listing previews must verify on every API instance, not just the
        // one that minted them — a per-process fallback would make them fail
        // at random behind a load balancer.
        'LISTING_PREVIEW_SECRET',
      ] as const) {
        if (!val[key] || val[key].length === 0) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: [key],
            message: `${key} is required in production`,
          });
        }
      }
      // Explicitly routing INR to Cashfree needs live Cashfree keys against
      // the production host — otherwise every Indian booking would silently
      // fall back to stub mode (reserved, never charged) or hit the sandbox.
      // (Left unset, INR only defaults to Cashfree when the keys are there.)
      if (val.INR_PAYMENT_GATEWAY === 'cashfree') {
        for (const key of ['CASHFREE_CLIENT_ID', 'CASHFREE_CLIENT_SECRET'] as const) {
          if (!val[key] || val[key].length === 0) {
            ctx.addIssue({
              code: z.ZodIssueCode.custom,
              path: [key],
              message: `${key} is required in production when INR_PAYMENT_GATEWAY=cashfree`,
            });
          }
        }
      }
      // Cashfree keys, when present, must talk to the production host even
      // while INR runs on Razorpay: after a switch back they still refund and
      // cancel the existing Cashfree charges.
      if (
        (val.INR_PAYMENT_GATEWAY === 'cashfree' || val.CASHFREE_CLIENT_ID) &&
        val.CASHFREE_ENV !== 'production'
      ) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['CASHFREE_ENV'],
          message: 'CASHFREE_ENV must be production when Cashfree is configured in production',
        });
      }
      // MSG91 login codes switched on without the means to send them would log
      // every Indian customer's code instead of texting it: nobody could sign in.
      if (val.MSG91_OTP_ENABLED) {
        for (const key of ['MSG91_AUTH_KEY', 'MSG91_OTP_TEMPLATE_ID'] as const) {
          if (!val[key] || val[key].length === 0) {
            ctx.addIssue({
              code: z.ZodIssueCode.custom,
              path: [key],
              message: `${key} is required in production when MSG91_OTP_ENABLED=true`,
            });
          }
        }
      }
      // Sandbox-only vars must NEVER be set in production: they silently reroute
      // auth/email to local emulators that don't exist in prod. Refuse to boot.
      for (const key of ['FIREBASE_AUTH_EMULATOR_HOST', 'SANDBOX_SMTP_HOST'] as const) {
        if (val[key]) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: [key],
            message: `${key} must not be set in production (it is a local-sandbox-only variable)`,
          });
        }
      }
    }
  })
  .transform((val) => ({
    ...val,
    // The INR default (see INR_PAYMENT_GATEWAY above).
    INR_PAYMENT_GATEWAY:
      val.INR_PAYMENT_GATEWAY ??
      (val.CASHFREE_CLIENT_ID && val.CASHFREE_CLIENT_SECRET ? ('cashfree' as const) : ('razorpay' as const)),
  }));

export type Env = z.infer<typeof envSchema>;

const parsed = envSchema.safeParse(process.env);

if (!parsed.success) {
  const formatted = parsed.error.issues
    .map((issue) => `  - ${issue.path.join('.') || '(root)'}: ${issue.message}`)
    .join('\n');
  process.stderr.write(`Invalid environment configuration:\n${formatted}\n`);
  process.exit(1);
}

export const env: Env = parsed.data;
