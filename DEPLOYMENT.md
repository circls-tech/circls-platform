# Deployment & Handoff

Status as of **2026-05-24**. The walk-in reception MVP backend (Track A, phases
3–10) is built, tested (26/26 integration tests against Postgres 18), and pushed
to `main`. Coolify is installed on the VPS. What remains to go live are the
**browser-only steps** (GitHub OAuth, Firebase) — listed below.

## Current state

| Thing | Where |
|---|---|
| VPS | DigitalOcean Bangalore, Ubuntu 24.04, **Coolify 4.1.0** (hardened: ufw, fail2ban, swap) |
| Coolify dashboard | http://64.227.166.240:8000 (creds in `~/circls-secrets.md`) |
| Code | github.com/VedantS01/circls-platform (private), `main` = phases 0–10 |
| API | Fastify; builds from `apps/api/Dockerfile` (port 8080, health `/v1/health/live`) |
| DB | local dev: `docker compose up`; prod: Coolify-managed PG18 (to create) |

## Go-live runbook (browser, ~20 min)

1. **Coolify dashboard HTTPS** *(optional)* — Settings → instance FQDN `https://coolify.circls.app` (DNS already points there).
2. **Connect GitHub** — Sources → GitHub App → install on `VedantS01/circls-platform`.
3. **Create Postgres 18** — `+ New → Database → PostgreSQL 18`. Internal-only by default. Copy its internal connection URL.
4. **Create the API app** — `+ New → Application` from the repo, branch `main`:
   - Build pack **Dockerfile** · Dockerfile `apps/api/Dockerfile` · base directory **`/`** (repo root) · port **8080** · health check **`/v1/health/live`** · domain **`api.circls.app`**
   - Env: `NODE_ENV=production`, `DATABASE_URL=<from step 3>`, `LOG_LEVEL=info`, `FIREBASE_SERVICE_ACCOUNT=<from step 6>`
5. **Migrations** — set the API service's post-deploy command to **`node dist/migrate.js`** (or run once in the container terminal). Creates all tables incl. `btree_gist` + the booking exclusion constraint.
6. **Firebase** — create a project (or reuse stage); enable **Phone (OTP)** + **Email/Password**; Project Settings → Service accounts → generate a private-key JSON; put it (raw or base64) in `FIREBASE_SERVICE_ACCOUNT`. Admin endpoints need an `admin: true` custom claim on internal staff (set via the Admin SDK).
7. **Deploy + verify**:
   - `curl https://api.circls.app/v1/health` → `{"ok":true}`
   - `GET /v1/me` with a Firebase ID token → the user row.

## Local development

```bash
docker compose up -d --wait                       # Postgres 18 on :5433
export DATABASE_URL=postgres://postgres:postgres@localhost:5433/circls
pnpm --filter @circls/api db:migrate              # apply migrations
pnpm --filter @circls/api dev                     # API on :8080
RUN_INTEGRATION=1 pnpm --filter @circls/api test  # integration tests (needs the DB)
```

## Env vars

| Var | Required | Default | Notes |
|---|---|---|---|
| `DATABASE_URL` | yes | — | postgres connection string |
| `FIREBASE_SERVICE_ACCOUNT` | for auth | — | service-account JSON (raw or base64) |
| `PORT` | no | 8080 | |
| `LOG_LEVEL` | no | info | |
| `NODE_ENV` | no | development | set `production` in prod |
| `MSG91_AUTH_KEY` | for email | — | MSG91 account auth key (profile → Authkey; only the account owner can create one). With the two below it sends every **customer and partner** email. Also used for SMS, but only with `MSG91_SMS_ENABLED`. See `docs/EMAIL_SETUP.md`. |
| `MSG91_EMAIL_FROM` | for email | — | Sender on the domain verified in MSG91 → Email, e.g. `Circls <no-reply@event.circls.app>`. |
| `MSG91_EMAIL_TEMPLATE_ID` | for email | — | **Slug** (not the numeric id) of the generic MSG91 template, e.g. `circls_transactional` (subject `Circls: {{VAR1}}`, body `{{VAR2}}`), used by emails with no design of their own. Designed emails use their own templates (`pnpm --filter @circls/api email:msg91-templates`). Setting only some of key/from/template fails the boot in production. |
| `MSG91_EMAIL_DOMAIN` | no | domain of `MSG91_EMAIL_FROM` | The MSG91-registered (DKIM) domain, when it differs from the from address's. |
| `MSG91_EMAIL_DESIGNS` | no | — | Which designed customer/partner emails use their own MSG91 template: `all`, or keys as their templates are approved (`booking.confirmed,listing.approved`). Others go through the generic template as plain text. Create the templates with `pnpm --filter @circls/api email:msg91-templates create`. |
| `MSG91_EMAIL_TEMPLATES` | no | — | Only if a designed email's MSG91 template has a slug other than its default: `booking.confirmed=my-slug,listing.approved=other-slug`. |
| `MSG91_SMS_ENABLED` | no | `false` | `true` sends SMS (booking confirmations, moves, reminders) through MSG91 with `MSG91_AUTH_KEY`. Off ⇒ SMS stays in stub mode even when the key is set for email. Turn on only once the SMS flows (DLT templates) exist in MSG91. |
| `MSG91_OTP_ENABLED` | no | `false` | `true` sends consumer **login codes for Indian (+91) numbers** through MSG91 instead of Firebase phone auth (Firebase bills $0.07 per SMS to India). The API generates and checks the code and signs the customer in to their usual Firebase account; other countries stay on Firebase. Separate from `MSG91_SMS_ENABLED`. Needs `MSG91_AUTH_KEY` and `MSG91_OTP_TEMPLATE_ID` (production refuses to boot without them). Off ⇒ every number signs in through Firebase, as before. |
| `MSG91_OTP_TEMPLATE_ID` | with OTP | — | Id of the DLT-registered OTP template in MSG91 → OTP; its text holds `##OTP##` (the code is 6 digits, valid 10 minutes). |
| `LOGIN_OTP_DAILY_LIMIT` | no | 2000 | Most login codes MSG91 sends per rolling 24 hours, across all numbers. Past it, new sign-ins go through Firebase until the window clears. |
| `LOGIN_OTP_IP_HOURLY_LIMIT` | no | 200 | Most login codes MSG91 sends per hour to one IP address. A venue's Wi-Fi or a carrier's shared address is one IP, so raise it ahead of an event with more sign-ins than this in an hour; past it, that address's sign-ins go through Firebase (at Firebase's price). |
| `RESEND_API_KEY` | for admin mail | — | Resend server key (`re_…`). Sends the **admin-team** email only (review requests, new organisers, payout reminders, daily summary). Unset ⇒ that mail goes through MSG91's generic template if configured, else stub mode. |
| `RESEND_FROM` | with key | — | Verified sender, e.g. `Circls Ops <ops@circls.app>`. Required alongside the key. |
| `ADMIN_TEAM_EMAILS` | for admin mail | — | Comma-separated recipients of the admin-team email: listing-review requests, new-organiser sign-ups, the payout reminders (Tue and Wed, 9:00 IST) and the 08:00 IST daily summary. Unset ⇒ none is sent. |
| `EMAIL_REPLY_TO` | no | — | Where replies to Circls email go, e.g. a support inbox. Unset ⇒ no Reply-To, and the designs leave out their "just reply to this email" lines. |
| `R2_ACCOUNT_ID` | for media | — | Cloudflare R2 account id (hex prefix of the S3 endpoint). Unset ⇒ storage stub mode. |
| `R2_ACCESS_KEY_ID` | for media | — | R2 API token S3 access key id. |
| `R2_SECRET_ACCESS_KEY` | for media | — | R2 API token S3 secret. |
| `R2_BUCKET` | for media | — | `circls-media` (public venue-media bucket). |
| `R2_PUBLIC_BASE_URL` | for media | — | bucket public URL, e.g. `https://pub-….r2.dev`. Venue-image URLs are built from this. |
| `RAZORPAY_KEY_ID` | **prod: yes** | — | Razorpay dashboard → Settings → API Keys. Boot fails in production without all three Razorpay vars; unset in dev ⇒ payment stub mode. |
| `RAZORPAY_KEY_SECRET` | **prod: yes** | — | Shown once when the key is generated. |
| `RAZORPAY_WEBHOOK_SECRET` | **prod: yes** | — | Set when creating the webhook (Settings → Webhooks → `https://api.circls.app/webhooks/razorpay`). |
| `STRIPE_SECRET_KEY` | for US venues | — | Stripe dashboard → Developers → API keys (`sk_live_…`). The three Stripe vars are **all-or-nothing**: unless ALL are set, Stripe runs in stub mode (US-venue bookings are reserved, never charged) and a partial config logs `stripe_partially_configured_using_stub`. |
| `STRIPE_PUBLISHABLE_KEY` | for US venues | — | Same page (`pk_live_…`) — returned to the browser to open the payment form. |
| `STRIPE_WEBHOOK_SECRET` | for US venues | — | Developers → Webhooks (newer UI: Event destinations → **Add destination**, type "Webhook endpoint") → URL `https://api.circls.app/webhooks/stripe` with events `payment_intent.succeeded`, `payment_intent.payment_failed`, `refund.updated`, `refund.failed`; then reveal the destination's signing secret (`whsec_…`). |
| `INR_PAYMENT_GATEWAY` | no | Cashfree once both Cashfree keys are set, else `razorpay` | Forces the **default** gateway for new INR orders: `razorpay` or `cashfree`. Platform admins override it without a restart on the admin console's **Payments** page (stored in the `platform_settings` table, picked up within ~15 s). Switching is safe mid-flight: refunds, cancels and webhooks always use the provider stored on each charge, so keep **both** gateways configured while either still holds refundable payments. |
| `CASHFREE_CLIENT_ID` | when INR → cashfree | — | Cashfree Merchant Dashboard → Payment Gateway → Developers → API Keys (App ID). Both Cashfree keys must be set or it runs in stub mode; boot fails in production if `INR_PAYMENT_GATEWAY=cashfree` without them, and the Payments page won't switch INR to a gateway without keys. |
| `CASHFREE_CLIENT_SECRET` | when INR → cashfree | — | Same page. Also verifies webhooks — Cashfree signs them with this secret, so there's no separate webhook secret. Webhook URL (Developers → Webhooks, subscribe to payment success/failed/user-dropped + refund status): `https://api.circls.app/webhooks/cashfree`. |
| `CASHFREE_ENV` | when INR → cashfree | `sandbox` | `sandbox` or `production` — picks the API host and the browser SDK mode; must match the keys. Boot fails in production if Cashfree is configured and this isn't `production`. The local sandbox pins `sandbox`. |
| `GATEWAY_HTTP_TIMEOUT_MS` | no | `10000` | Timeout for each Razorpay, Stripe and Cashfree API call. A Cashfree order that times out is retried on Razorpay. |
| `INR_FAILOVER_THRESHOLD` | no | `3` | Automatic failover: after this many Cashfree outages (timeouts, network errors, 5xx, 429)… |
| `INR_FAILOVER_WINDOW_SEC` | no | `300` | …within this window, new INR orders skip Cashfree… |
| `INR_FAILOVER_COOLDOWN_SEC` | no | `600` | …for this long, then Cashfree is tried again. Kept in the API process's memory (a restart resets it); the admin **Payments** page shows it and can end it early. |
| `GEOCODER_PROVIDER` | no | `stub` | `stub` resolves + searches venue addresses against a built-in India/USA city gazetteer (no external calls). `photon` geocodes arbitrary addresses **and powers the address autocomplete** via OpenStreetMap Photon (free/keyless; ODbL permits storing results; built for type-ahead). `google` does both through Google Maps Platform (Places API (New) autocomplete + Place Details, Geocoding API): needs `GOOGLE_MAPS_SERVER_KEY`, and the partner portal must be built with `NEXT_PUBLIC_GOOGLE_MAPS_BROWSER_KEY` at the same time, because Google's terms forbid showing its results on the OpenStreetMap map. Google lets us keep its coordinates for 30 days only, so a daily worker job (`google-coords-refresh`) re-fetches them by place ID. The consumer apps' city lookup (`/v1/consumer/geocode/reverse`, which names the user's location pin) stays on Photon (`GEOCODER_BASE_URL`) under `google`: it is public and needs only a city name. |
| `GOOGLE_MAPS_SERVER_KEY` | with google | — | Server key for `GEOCODER_PROVIDER=google`. In Google Cloud: restrict it to the **Places API (New)** and **Geocoding API**, and to the API server's IP. Set a budget alert and per-API daily quotas: each autocomplete request, place lookup and geocode is billed past Google's free monthly allowance. Boot fails with the google provider and no key. |
| `GOOGLE_MAPS_COUNTRIES` | no | all served (`India,USA`) | Which served countries the `google` provider suggests and geocodes in, comma-separated (`India`, `IN`, `USA`…). Set `India` while every partner is in India: suggestions stay relevant, a form scoped to another country gets none (and makes no billed request), and Google's India pricing (70,000 free calls per Essentials product a month instead of 10,000) requires most usage to be located in India. Boot fails on a country Circls doesn't serve. The free providers ignore it. |
| `GEOCODER_BASE_URL` | no | `https://photon.komoot.io` | Photon endpoint. Point at a self-hosted instance if you outgrow the public one's fair-use limits. |
| `GEOCODER_USER_AGENT` | with photon | `circls-platform/1.0 (+https://circls.app)` | Identifies the app per OSM policy — app name + a contact URL. |
| `LISTING_PREVIEW_SECRET` | **prod: yes** | random per process (dev/test only) | Signs the short-lived "preview as a customer" links partners and reviewers open for unapproved listings (`/v1/tenants/…/listings/:type/:id/preview`, `/v1/admin/listings/:type/:id/preview`). Any long random string (≥ 16 chars). Boot fails in production without it: every instance must verify what any instance minted. Dev/test fall back to a per-process secret, so links there stop working on restart. |
| `API_PUBLIC_BASE_URL` | no | `https://api.circls.app` | This API's own public URL. Booking confirmation emails load the ticket's QR image from it, so it must be reachable from the internet. |
| `CONSUMER_BASE_URL` | no | `https://circls.app` | Where the consumer site lives. Preview links, question-notification emails and the Cashfree return URL are built from it. |

## Moving Indian payments to Cashfree

Razorpay stays configured as the backup. Customers pay the same fee on either
gateway. Cashfree becomes the default as soon as both of its keys are on the
API service, so finish the dashboard setup before adding them.

Only the website moves: the API gives a checkout a Cashfree order only when
the client lists Cashfree in its `X-Checkout-Gateways` header. The website does;
current app builds don't, so the app keeps paying through Razorpay. An app
build moves over by sending that header, once it supports Cashfree and its
Google Play / App Store listing is whitelisted (Cashfree whitelists apps by
store link).

1. **Cashfree Merchant Dashboard → Payment Gateway, in production mode:**
   - **Developers → Whitelisting → Add New:** `https://circls.app` (and
     `https://www.circls.app` if the site is also reached through www); the
     app's Google Play and App Store links come later, with its Cashfree
     build. Each entry is reviewed, usually within 24 hours, and live
     checkout won't open from anywhere unlisted. The review looks for Contact,
     Terms and Refund pages and INR prices on the site.
   - **Developers → Webhooks → Add Webhook Endpoint:** URL
     `https://api.circls.app/webhooks/cashfree`, webhook version **2026-01-01**
     (the latest), and the events Success Payment, Failed Payment, User Dropped
     Payment and Refund (whichever are listed). There's no separate webhook
     secret: Cashfree signs with the API key's secret, so the endpoint's
     **Test** only passes once the keys are live on the API.
   - On that endpoint, set the **retry policy** to *Fixed*: 10 retries, 30
     minutes apart. The default gives up after 3 retries (about 40 minutes).
     The API also polls Cashfree every 5 minutes (payments for 48 hours,
     refunds for 30 days), so a missed webhook still lands, just later.
   - **Developers → API Keys → Generate API Keys** (OTP; available once the
     gateway is activated) gives the **App ID** and **Secret Key**.
2. **Coolify (API service):** set `CASHFREE_CLIENT_ID` (the App ID),
   `CASHFREE_CLIENT_SECRET` (the Secret Key) and `CASHFREE_ENV=production`, keep
   all three `RAZORPAY_*` vars, and make sure `INR_PAYMENT_GATEWAY` isn't set to
   `razorpay` (unless you're holding INR there). Redeploy: new Indian payments
   now go to Cashfree.
3. **Check:** admin console → **Payments** shows Cashfree as *Live · production*
   and *Taking new payments*.
4. **Smoke test:** make a small real booking, then refund it from the partner
   portal; the refund should reach *processed*.
5. **If Cashfree misbehaves:** repeated Cashfree errors move new payments to
   Razorpay on their own (see `INR_FAILOVER_*`), and a customer whose Cashfree
   payment fails can pick *Try another way to pay*, which moves their checkout
   to Razorpay. To move everyone back by hand: Payments → *Switch to Razorpay*.
   Both steps affect only new checkouts.

## Gotchas captured this session

- **PG18 Docker image:** mount the data volume at `/var/lib/postgresql` (NOT `/var/lib/postgresql/data`) — the image refuses the old layout.
- **`btree_gist` + the bookings `EXCLUDE` constraint** are applied by migration `0003` (hand-added; drizzle-kit can't express EXCLUDE).
- **`Idempotency-Key` header is required** on `POST /v1/bookings`.
- DNS is on **GoDaddy** (not Cloudflare); `api`/`coolify` A records → the droplet IP; the apex `circls.app` (legacy Firebase app) is untouched.

## Partner Portal (apps/partners)

Next.js 15 app — reception staff sign in (phone OTP) and run the desk: tenant → venue → arena → walk-in bookings.

**Run locally (fastest way to try it):**
```bash
cp apps/partners/.env.local.example apps/partners/.env.local   # prod web config + api.circls.app
pnpm --filter @circls/partners dev                              # http://localhost:3001
```
It talks to the live `api.circls.app`. Flow: log in → dashboard → create tenant → venue → arena → take walk-in bookings.

**For phone-OTP login to work** (Firebase console, project `circls-418b6`):
- Authentication → Sign-in method: enable **Phone** + **Email/Password**.
- Authentication → Settings → **Authorized domains**: `localhost` is allowed by default; add `partners.circls.app` (and any other deploy domain) before using it there.

**Google Maps (optional):** the address forms' map is OpenStreetMap unless the portal is **built** with these. Next.js inlines `NEXT_PUBLIC_*` at build time, so on Coolify tick **Available at Buildtime** on both, and changing either needs a rebuild, not a restart. `apps/partners/Dockerfile` declares both as `ARG`s in its build stage: a new `NEXT_PUBLIC_*` variable needs the same, or the build never sees it. Switch the API to `GEOCODER_PROVIDER=google` in the same release.
- `NEXT_PUBLIC_GOOGLE_MAPS_BROWSER_KEY` — browser key restricted to the **Maps JavaScript API** and to the portal's domains (`partners.circls.app/*`, `partners-stage.circls.app/*`, `localhost:3001/*`). Each form that shows the map is one billed map load past Google's free allowance.
- `NEXT_PUBLIC_GOOGLE_MAPS_MAP_ID` — a Map ID from Google Cloud → Map Management (free; the draggable pin needs one). Unset falls back to Google's `DEMO_MAP_ID`, which is for development only.

**Deploy:** mirrors the API on Coolify (new Application from the repo). A Next.js Dockerfile for `apps/partners` (standalone output is already enabled) is a small follow-up; until then, run locally or use Coolify's Nixpacks Next.js builder.

## Still deferred

- **`@circls/api-types`** shared types package (the portal mirrors types locally for now).
- **Track B** — online payments (Razorpay), the `circls.app` consumer app, notifications, integrations.
