# QR tickets and door check-in

QR tickets let you verify entry at the door. When enabled on an event, an arena
or a membership plan, every finalised purchase automatically issues scannable QR
passes to the buyer, and your staff validate them on the **Check-in** page —
each scan is checked live against the booking, so a ticket can't be reused,
forwarded or used outside its window.

## Enabling QR tickets

You'll find an **Enable QR tickets** section on:

- the **event** create/edit form (draft events only, like other event fields) —
  one QR is issued per seat, so a booking for 3 tickets gets 3 individual passes,
  each labelled with its tier (e.g. "VIP · 2 of 3", or "Doubles · Adult · 2 of 3"
  when the tier sits under a sub-event) and valid for the tier's own times when
  it has them. The event-level setting is
  the default for all ticket tiers; each tier can override it with its own rules
  (e.g. a multi-use pass for a multi-day VIP tier) or turn passes off entirely —
  see [Events → Per-tier QR rules](/help/events);
- the **arena** create form, and later under the arena's reception page — one QR
  is issued per booking on that arena, valid across the booked slots;
- the **membership plan** form (editable while the plan is in review or
  inactive) — each buyer gets one membership pass valid for their whole
  membership period. The plan-level setting is the default for all tiers;
  each tier can override it with its own rules (e.g. a different scan cap)
  or turn passes off entirely — see [Memberships →
  Per-tier QR rules](/help/memberships).

For each of these you choose the rules:

| Setting | Meaning |
| --- | --- |
| **Single-use / Multi-use** | Single-use passes are spent by their first successful scan (right for event entry). Multi-use passes can be scanned repeatedly (right for memberships and multi-visit access). |
| **Max scans** | Optional cap for multi-use passes. Leave blank for unlimited. |
| **Valid from** | Minutes before the item's start time at which the pass starts working. Leave blank to make it valid immediately after purchase. |
| **Valid until** | Minutes after the item's end time at which the pass expires. Leave blank to expire exactly at the end. |

The rules are frozen onto each pass when it is issued — editing the
configuration later only affects future purchases, never tickets that customers
already hold.

Passes are issued when the purchase is finalised: immediately for free
purchases, and on payment confirmation for paid ones. If a booking is
cancelled, its passes are revoked automatically.

## Checking guests in

Any member of your organisation can check guests in — Read-only members included, so a door volunteer only needs that role. While Circls has your organisation [suspended](/help/team), passes can still be looked up with **Peek**, but nobody can be checked in; the Check-in page says so.

Open **Check-in** in the portal navigation. There are three ways to validate:

1. **Scan with any camera** — the customer's QR encodes a check-in link, so
   scanning it with a phone camera opens the Check-in page with the code
   pre-filled (you must be signed in to the portal).
2. **Type the code** — every pass shows a short code under the QR; enter it
   manually if scanning isn't possible.
3. **Find by name** — when the customer has no QR to show at all, type part of
   their name, phone number or email in the **Find by name** card. It searches
   today's court bookings, the registrations of events running today, and your
   active members, and lists each match with what they hold. Click **Check in**
   beside the right person (or **Peek** to look without spending a scan) — you
   never need their code. The same lookup is in the partner app.

A few things to know about **Find by name**:

- Each booking has its own line, saying what was bought and **how its tickets
  stand right now**: "3 tickets · 1 can be checked in now · 1 opens 6:00 pm ·
  1 already in". Someone who booked twice is listed twice, once for each
  booking.
- A booking with **several tickets** shows **Check in…** instead: it opens the
  tickets, each marked **Ready**, **Opens** (with the time), **Expired** or
  **In**. The ready ones are ticked: check them all in at once ("Check in all
  3"), or untick whoever is not here yet. **Peek** opens the same list, and
  nothing is spent until you check someone in. A booking with one ticket is
  checked in with one click.
- **A friend with a shared ticket** can be found by their own first name or
  their **whole phone number**, once they have accepted the ticket. You get the booking of whoever bought it, with
  only the friend's ticket ticked, and each shared ticket says **Shared with**
  and their name. Before they accept, search for the person who booked. Part of
  a friend's number finds nobody, their number is never shown to you, and they
  can't be found by email. The website asks friends for their name when
  they accept; one without a name shows as **Shared with a friend**: use their
  number.
- A **multi-use** ticket that is in but has scans left reads **can re-enter**.
  It is never ticked for you: tick it to let that guest back in.
- Tickets from a tier sold with QR passes turned off are counted too, as
  "2 **without a QR pass**". There is nothing to check in for those.
- When a ticket opens comes from its **Valid from** setting. Left blank, a
  ticket is good from the moment it is bought, so an evening ticket reads
  **Ready** in the morning too.
- Only **today** is searched for bookings and events — a pass for another day
  wouldn't be valid anyway. Members are found whenever their membership is
  active.
- Someone whose booking has **no QR pass** still appears, and checking them in
  answers **No pass to check in** — there is nothing to spend. That is the case
  when QR tickets were off for that arena, tier or plan at the time they
  booked, and for **court bookings you take at the desk**, which never issue a
  pass.
- A membership the customer is **still paying for** is listed too, marked
  **Awaiting payment**. Pick it and the page checks again whether the payment
  has arrived: if it has, they are checked in as usual; if not, it tells you
  they have not paid yet, and nothing is spent. This is what you see when
  someone buys a pass on their phone at your desk — search for them again once
  they have paid. See [Memberships → Managing a plan's
  members](/help/memberships).
- If part of the list couldn't be loaded, or a plan has more members than the
  lookup can hold, the card says who is missing rather than quietly finding
  nobody.

For an event, you can also check guests in from its **Registered** table, and
filter that table by who has and hasn't arrived — see [Events → Who has checked
in](/help/events).

The result screen tells your staff exactly what to do:

- **Valid** — let them in. The scan is counted; a single-use pass becomes
  *used* from now on.
- **Already used** — the pass was spent earlier (the first scan time is shown),
  or a capped multi-use pass has no scans left.
- **Not yet valid / Expired** — outside the validity window you configured.
- **Revoked** — the underlying booking was cancelled.
- **Not valid today** — a membership pass that is only good on certain days of
  the week, scanned on another day.
- **Outside its hours** — a membership pass that is only good at certain times
  of day, scanned outside them.
- **No visits left** — every visit on a punch pass has been used.
- **No visits left this week** — a pass with a weekly limit has had its visits
  for this week; it is good again from Monday.
- **Not found** — not a pass for your organisation.
- **No pass to check in** — only after a **Find by name** pick: no QR pass was
  issued for that booking or membership.

Those last four come from a membership tier's **access rules** — see
[Memberships → Access rules](/help/memberships). For such a pass the result also
shows where it stands ("3 of 5 visits", "1 of 2 this week"), whether this
check-in **started** a pass whose time runs from the first check-in, and — in a
highlighted box — the tier's **note for door staff**, such as an ID to look at.
A refused check-in spends nothing, and a visit is counted once a day: a second
scan the same day lets them back in without using another.

After scanning one ticket of a booking that has others still to come, **Others
on this booking** opens them, so a party arriving together needs only one of
them scanned. Once you have checked in some of a booking's tickets, the rest
are left unticked: checking in someone else takes a deliberate tick.

Use **Peek** to look a pass up *without* spending a scan — handy for support
questions ("how many scans do I have left?") or checking a pass before doors
open.

## Undoing a check-in

If someone was checked in by mistake, an **Owner** or **Manager** can take it
back:

- **Straight away** — click **Undo check-in** on the result, or **Undo** in the
  message above an event's **Registered** table.
- **Later, for an event** — in the **Registered** table, click **Undo…** beside
  the person (or **Check in…** when only part of the booking is in), then
  **Undo** on the right ticket.
- **When the real guest turns up** — scan their pass or find them by name. The
  result says **Already used**, with **Undo check-in** below it. This works for
  court bookings too. Undo it, then check them in as usual. If you found a
  booking with several tickets by name, **Check in…** opens them, with **Undo**
  beside each one that is in, so you can pick the right one.

Undoing takes back the ticket's **last** check-in. A single-use ticket works
again, a multi-use one gets that scan back, and the person counts as not
checked in. If the event or court booking was moved in the
meantime, the ticket follows the new time. The booking and its payment don't
change, and the customer isn't told. If the ticket has been scanned again since, or someone else already undid
it, nothing changes and you're asked to refresh.

You can't undo the check-in of a **membership** pass, or of a booking or event
that has been cancelled.

Every consumed scan is recorded in your organisation's audit log with the staff
member who scanned it, and so is every undo.

## Where customers see their passes

Buyers find their QR passes on the booking's detail page in the Circls consumer
app (and on their membership card for membership passes) as soon as the
purchase is confirmed, together with the validity window and remaining scans.

The booking confirmation email shows **one** ticket's QR too. When the booking
has several tickets, the email says so and points to the booking for the rest. A
guest your team registered has no booking page, so they are told to give their
name at the venue instead.
One QR always checks in one ticket: to let the rest of a group in, open
**Others on this booking** after scanning it.
