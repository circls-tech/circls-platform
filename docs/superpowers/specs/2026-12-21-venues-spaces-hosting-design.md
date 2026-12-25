# Venues, Spaces and hosting: design

**Date:** 2026-12-21
**Status:** Proposed. The name and full rename (D1, D2) are agreed; the other §2 decisions need sign-off before building.
**Repos:** `circls-platform` (API, portal, admin, website) and `circls-flutter` (consumer and partner apps)
**Follow-up spec:** Tournaments. §7 covers only what this work must leave ready for it.

## 1. Summary

Today a venue does two jobs: it is a *place*, and it is the *container* courts live in. This splits them.

- A **venue** is a place an organisation runs: address, photos, hours, amenities.
- What an organisation **sells** stands on its own: **spaces** (today's arenas), events, memberships and, next, tournaments. Each one says *where* it happens.
- *Where* is one of: a venue you run, **a venue another organisation agreed to host you at** (new), or a plain address.

```
Organisation
├── runs    Venues ──────────────── place, photos, hours, hosting settings
└── sells   Spaces        (by the slot)  → always at one of your venues
            Events        (tickets)      ┐
            Tournaments   (entries)      ┴→ your venue, a host's venue, or an address
            Memberships   (passes)       → one of your venues, or the whole organisation
```

### What is already true

Organisers are closer to not needing a venue than it looks:

| Area | Today |
|---|---|
| Events and memberships without a venue | Supported in the database, API, portal and apps |
| Portal signup | Offers "An event", "A membership" or "A venue" first |
| **Partner app signup** | **Still the old Organisation → Venue → Arena → Schedule wizard** (`onboarding_screen.dart`) |
| Using another organisation's venue | Impossible: every route checks that the venue is yours |

### The Crib is three venue records

From the public API on 2026-12-21, all meant to be the same building:

| Record | Organisation | Has | Problem |
|---|---|---|---|
| The Crib Pickleball `019ea2d9…` | The Crib | 1 court, 1 photo, address | Named after one product |
| The Crib Bouldering `019f4782…` | The Crib | Bouldering membership, Climb Fest event | No court, so it never appears when browsing venues |
| The Crib `01a1ee84…` | **Get in Line - Line Dancing** | Their event | **No address or map pin**, so their customers aren't told where to go |

The third row is the hosting case already happening. An organiser wanted to run an event at The Crib, and the only way was to create their own copy of it.

Three product gaps cause this, and all three are fixed here:

1. Nothing suggests adding to a venue you already have, or says the place is already on Circls.
2. A venue is only listed if it has a live court (`consumer_service.ts:199`).
3. A venue needs only a name to pass review (`submitVenueForReview`).

## 2. Decisions

| # | Question | Decision (proposed unless marked agreed) |
|---|---|---|
| D1 | What replaces "arena"? | **Space**, with **Spaces** in the menu. *Agreed 2026-12-21.* It fits a court, turf, table, studio or hall; "court" doesn't. Customers keep seeing "Courts & turfs" |
| D2 | Rename it in the code too? | **Yes, everywhere**: code, API and database, as its own step before hosting. *Agreed 2026-12-21.* Only a few people have the apps, so old versions aren't supported; they update instead (§3.5) |
| D3 | Can a space exist without a venue? | **No, but you never have to make the venue first.** "Add a space" asks where it is, and creates the venue in the same form |
| D4 | Who gets the ticket money for a hosted event? | **The organiser, as now.** Any hire fee is settled directly between the two. Circls records the agreed terms but doesn't split payments |
| D5 | In what order do approvals happen? | **Host first, then Circls review.** Circls never reviews an event whose place isn't agreed |
| D6 | Can a host change their mind? | **Until the event is published.** After that only Circls support can undo it, because customers may hold tickets |
| D7 | What does the host see about attendees? | **Totals only.** Never names, contacts or answers |
| D8 | What happens to The Crib's records? | **One venue called "The Crib"**, holding the court, the membership and the events (§6) |

## 3. Venues and spaces

### 3.1 Partner portal and partner app

- **Navigation:** Spaces · Events · Memberships · Venues (Tournaments joins later).
- **Spaces and Venues are hidden** for an organisation that has neither. "Do you run a place?" in Settings → Organisation and on the Dashboard brings them in.
- **Spaces** gets its own list, "Add a space" form and detail page, with schedule and pricing. `/arenas/:id` and its schedule page redirect there.
- **The venue page** becomes about the place: details, photos, hours and hosting, plus a read-only list of everything happening there.
- **Partner app signup** gets the portal's three choices.
- **"Save as one of your org's venues"** comes off the event form. A café an organiser used once isn't a venue they run. The address field offers their recent addresses instead.

### 3.2 Preventing duplicates

When a new venue is within 150 m of an existing one, or has a similar name in the same city, the form asks before saving:

- **Your own venue:** "You already have The Crib here. Add a space, event or membership to it instead?"
- **Another organisation's venue that accepts hosting:** "The Crib is on Circls. Ask to host there?"

Both can be dismissed. A venue that doesn't accept hosting is never revealed this way.

### 3.3 What customers see

- A venue is listed if it has **any** live offering: space, membership (its own or one for the whole organisation), or public upcoming event. Without a space it also needs a street address, so a newly listed venue always has directions.
- The venue page shows Courts & turfs, Memberships and Events, and leaves out empty sections. Hosted events say "by Get in Line".
- Outside the rename (§3.5), the API only adds fields, so installed apps keep working.

### 3.4 Review

Submitting a venue now requires a street address and a city. A map pin doesn't count instead, because a city typed alone also gets one, at the city centre. A venue added without them is saved as a draft rather than refused, so the partner app's name-only form keeps working. Live venues without one stay live, and their owners see a prompt to add it.

### 3.5 Renaming arena to space

About 2,350 mentions in 193 platform files and 197 Dart files, most of it mechanical. The apps are live to only a few people, so there is **no support for old names**: everything switches in one release, and app users update.

- **Platform, one PR:** identifiers, files, routes (including `/api/v1`), permissions (`spaces.read`, `spaces.write`), error codes, portal URLs, and the database's tables, columns, constraints, indexes and `arena` enum values. Old portal links redirect.
- **Apps, one PR:** the new API names, submitted to the stores as soon as the platform is live.

**Releasing it:**

1. Back up the database. Rehearse the migration and its undo script on a copy of production, with the new app builds running against it.
2. In a short maintenance window: stop the API, migrate, then start the new API, portal, admin and website together.
3. Submit the app builds straight after. They can't go first, because store reviewers test against the live API.
4. Tell the current users to update once the builds are out. Until then, court browsing and booking fail in the old app, as does reception in the partner app. The website and portal work throughout.

| Risk | Handling |
|---|---|
| Migrations normally run **after** the new API is live (`DEPLOYMENT.md`), so bookings would fail in between | The maintenance window runs them first |
| The release tool never reverses a migration | A rename loses no data, so an undo script ships with it |
| The aggregator API (`/api/v1`) is renamed too | Nobody outside Circls uses it (confirmed 2026-12-21). Check for active API keys once more just before release |
| Server-published app layouts may read `hasArenas` | Republish them in the same release |
| Past audit entries say `arena.closed` and similar | They stay as written. The audit log shows and filters old and new as one |
| Open branches will conflict | Merge them first, and start from a quiet `main` |

Old migration files are never edited. Overlap protection on slots and bookings must be shown to still work afterwards.

## 4. Hosting

### 4.1 Flow

1. **The host opts in.** On their venue: *Accept event requests*, with house rules, capacity and a fee note. The venue must be live and have an address.
2. **The organiser picks the place.** The event form's location field has three choices: **My venue**, **Another venue on Circls**, **An address**. The second searches venues that accept hosting.
3. **The organiser sends a request:** the dates, expected headcount, spaces wanted and a message. A weekly run club sends **one request for the whole series**.
4. **The host approves or declines,** with an optional reply. Both sides are emailed.
5. **On approval** the event takes the host's venue as its location and can be submitted to Circls.

Until then the event stays a draft with its location missing, which already blocks submission.

### 4.2 Data

On `venues`: `hosting_enabled` (default false), `hosting_rules`, `hosting_capacity`, `hosting_fee_note`, and `merged_into_venue_id` (§6).

**`hosting_requests`**

| Column | Notes |
|---|---|
| `venue_id`, `host_tenant_id`, `organiser_tenant_id` | Who is asking whom |
| `status` | `pending`, `approved`, `declined`, `withdrawn` (organiser), `revoked` (host) |
| `expected_people`, `space_ids`, `message`, `reply` | |
| `requested_by_user_id`, `decided_by_user_id`, `decided_at` | |

**`hosting_request_dates`**: `request_id`, `event_id`, `starts_at`, `ends_at`. One row per date. The window can be wider than the event, to allow for set-up. Tournaments add a nullable `tournament_id` with an exactly-one check, as `add_ons` does for events and memberships.

### 4.3 The one rule

> A listing may use a venue if its organisation owns it, **or** an approved request covers that listing, that venue and those dates.

This lives in one function, `assertVenueUsable`, in a new `listing_location.ts`. It replaces the ownership checks in `routes/events.ts` (create, edit, series dates, change requests) and is checked again when a change request is applied.

- Moving an event outside its approved window needs a new request.
- A live event can move to a host's venue: the approval unlocks the venue, then the usual change request goes to Circls.
- Host and organiser must be in the same country, because the venue's country sets the currency and payment gateway.

### 4.4 API

| Route | Who |
|---|---|
| `GET /v1/host-venues?q=&city=` | Any partner. Public details and hosting terms only |
| `POST`, `GET /v1/tenants/:tenantId/hosting-requests` | Organiser sends; both sides list (`side=incoming` or `outgoing`) |
| `POST /v1/tenants/:tenantId/hosting-requests/:id/{approve,decline,revoke}` | Host, `venues.write` |
| `POST /v1/tenants/:tenantId/hosting-requests/:id/withdraw` | Organiser, `events.write` |

No new permissions: Owners and Managers already hold both. Requests per organiser are rate-limited.

### 4.5 What must change before venues can cross organisations

The code assumes an event and its venue share an owner. These places break, some silently:

| Where | Problem | Fix |
|---|---|---|
| `listEventsForVenue` (`events_service.ts:212`) | Returns every event at the venue in full, **including another organisation's access codes** | Full rows for your own events; name, organiser, dates and totals for hosted ones |
| `assertEventBookable` (`consumer_service.ts:1485`) | For a venue event, checks only the **venue's** organisation, so a suspended organiser could keep selling | Always check the organiser too |
| `listPublicEvents` (`consumer_service.ts:389`) | Same gap on the venue page | Same fix |
| Public event queries and Questions (`venues.status = 'active'`) | A host closing their venue would hide an event that has sold tickets | For hosted events, a closed venue drops the venue link, not the event |
| `getCloseImpact` (`venue_service.ts`) | Counts only your own events, so a host isn't warned | Count hosted events and notify their organisers |
| Suspending or deleting an organisation | Doesn't consider events it hosts | Show them in the confirmation and notify their organisers |

Already safe, because they filter by the seller: the bookings list, activity, earnings, payouts, coupons and check-in.

## 5. Holding spaces

Events don't reserve courts today: during Climb Fest, the pickleball court can still be booked. Hosting makes that worse, and tournaments can't work without a fix.

**`space_holds`**: `space_id`, `time_range`, what it's for (`event_id`, `hosting_request_id`, later `tournament_id`), `label`, `released_at`. The database refuses two live holds that overlap on one space, the same way it protects slots.

- **Placing a hold** blocks the open slots it covers. If any is booked or mid-checkout, it fails and names the clash.
- **Releasing a hold** reopens only the slots that hold blocked.
- **The schedule builder and hourly auto-rollover must respect holds.** Both currently reset a slot to whatever the weekly plan says, which would quietly reopen a held court.
- **Spaces not sold by the slot:** a new `sells_slots` flag (default true) lets a hall or climbing area be held or hosted in without showing customers an empty booking grid.

Until this ships, hosts block slots by hand in the schedule builder.

## 6. Merging The Crib

A Circls-run script (`merge_venues`), not a migration, so it runs only once The Crib agrees. It is a dry run unless given `--apply`, and is audited as `venue.merged`.

1. **Keep `019ea2d9…` and rename it "The Crib".** It has the court, and slot payouts are filed by venue id. Retiring it would make paid bookings look unpaid.
2. **Move everything from `019f4782…`:** spaces, events, memberships, bookings, photos, ratings, venue-scoped coupons, pending change requests and wishlist likes.
3. **Retire `019f4782…`** with `merged_into_venue_id` set. The API returns the surviving venue for the old id, so old links and wishlists still work.
4. **Refuse if the retired venue has any slot booking or payout line,** or if the two differ in organisation, timezone or country. None is expected, as it has no public court, and the dry run confirms it on production.
5. **Refuse if the retired venue is closed but still has live listings,** which would go back on sale. Venue-wide coupons on either side are listed, and need `--widen-coupons` to go ahead, because they will cover the combined venue.

Moving the membership this way avoids taking it off sale, which an edit in the portal would require.

**Before running it:** check with The Crib that the name, tags and hours suit the whole place.

**Get in Line's copy** isn't merged, because it belongs to another organisation. Once hosting ships, The Crib turns it on, Get in Line sends a request, and their copy is closed. They make a good pilot pair.

## 7. What tournaments need from this

Tournaments should be **their own type, not a kind of event**. An event sells a number of tickets and is then finished. A tournament sells an *entry* with a named player or team, then keeps going: draw, fixtures, scores, standings.

Likely shape, to be settled in its own spec:

| Table | Holds |
|---|---|
| `tournaments` | Organisation, location, sport, dates, entry deadline, rules, status |
| `tournament_divisions` | "Men's Doubles", "Under 15": entry type (single, pair, team), price, limit, **format** and its settings |
| `tournament_entries`, `tournament_entry_players` | Who is in, seed, and the booking that paid |
| `tournament_stages`, `tournament_matches` | Group stage then knockout; each match has two sides, a space, a time and a score |

- **Formats** (knockout, double elimination, round robin, groups then knockout, Swiss) differ only in how matches are generated. They share the same matches table and scoring screens.
- **Standings are calculated from results**, never stored, so a corrected score can't leave them wrong.

**Ready after this work:** the shared location code and field, hosting requests, space holds for fixtures, and a venue page that takes another section.

**Left for the tournament spec:** about 20 places list `slot`, `event` and `membership` by name. Most fail visibly when a type is missing. These don't, so they come first:

| Where | What a tournament booking would do |
|---|---|
| `item_key.ts:30` | File its money under the **venue's court takings** |
| `settlement_hold_service.ts:45` | Use the short fallback hold, **releasing money before the tournament ends** |
| `qr_ticket_service.ts:185` | Issue **no entry pass**, without an error |
| `payout_service.ts:943` | Appear as "other" on the payout |

## 8. Build order

| PR | Contents | Depends on |
|---|---|---|
| 1. Venue as a place | Listing rule, address needed for review, duplicate prompts, merge script and redirect, shared location code | — |
| 2. Rename (platform) | Code, API, portal URLs and database (§3.5) | 1, open branches merged |
| 3. Rename (apps) | Consumer and partner apps, submitted as soon as 2 is live | 2 |
| 4. Spaces (portal) | Navigation, Spaces pages, recent addresses, `GET /v1/tenants/:tenantId/spaces` | 2 |
| 5. Spaces (partner app) | Same, plus the new signup | 3, 4 |
| 6. Hosting (API, portal, website, admin) | §4, starting with the §4.5 fixes | 2 |
| 7. Hosting (apps) | Request and approve in the partner app; "by" line in the consumer app | 3, 6 |
| 8. Space holds | §5 | 2; hosting uses it once both ship |
| 9. Tournaments | Own spec | 6, 8 |

PR 1 fixes The Crib and is useful alone. After the rename, PRs 4, 6 and 8 can run side by side.

**Help Centre, in the same PRs:** `venues.md`, `schedule.md`, `events.md`, `onboarding.md`, `qr-tickets.md`, `coupons.md`, `bookings.md`, `emails.md`, `api-keys.md` (the new API names), and a new `hosting.md`.

**Overlap:** [Organiser Circls](../../../../circls-flutter/docs/superpowers/specs/2026-12-16-organiser-circls-design.md) also edits the event form and venue page. Neither blocks the other, but don't build PR 6 alongside its portal PR. Its rule of delaying messages until a venue is live shouldn't apply to hosted events.

## 9. Testing

- An organiser can't use another organisation's venue without an approval, through create, edit, series dates, change request or direct API call.
- An approval doesn't cover a different event, venue or date.
- A host never receives an organiser's access code, attendee names or contacts from any endpoint.
- Suspending the organiser stops sales at a host's venue. Suspending the host doesn't.
- A hold can't cover a booked slot, two holds can't overlap, and rollover doesn't reopen a held slot.
- After the merge, The Crib's earnings and payout totals match the figures from before it, and the old venue link opens the new page.
- After the rename, the new app builds browse, book, reschedule and open reception against a migrated copy of production.
- The undo script returns that copy to its starting schema.
- After the rename, a search for `arena` finds only old migrations, past audit entries, the rename migration and its undo, and the portal redirects.
- Two overlapping bookings on one space are still refused after the database rename.

## 10. Not included

Split payments or hire fees through Circls, hosted memberships (a coach selling passes at someone else's gym), spaces run inside another organisation's venue, public reviews of hosts, and approving only some dates of a series.
