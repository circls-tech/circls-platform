Memberships are time-bound passes your customers can buy — a monthly unlimited plan, a 10-class pack, a season pass. Each plan is made up of one or more **tiers** (e.g. *Gold*, *Silver*, *Bronze*), and each tier has its own price, duration, benefits and optional capacity — just like ticket tiers on an event. This guide covers creating a plan, editing it, activating and deactivating it, and seeing who has bought it.

Creating and editing plans, activating and deactivating them, and their artwork are for Owners and Managers. Staff run the membership desk — adding members, changing or renewing their dates, cancelling and refunding them. Read-only members can view plans and members but not change them.

## Creating a membership plan

Want a hand? **Get help from Circls** on the **New plan** page lets the Circls team set it up with you — see [Getting help from Circls](/help/team).

1. Go to **Memberships** in the sidebar and click **New plan**.
2. Fill in the plan details:
   - **Name** (required) — e.g. *Monthly Unlimited*.
   - **Description** (optional) — a short summary shown above the tiers. Web addresses in the plan description and **terms** (starting with `https://` or `www.`) become clickable links for customers on circls.app.
   - **Venue scope**:
     - **All venues (org-wide)** — the plan applies across your whole organisation.
     - A specific venue — the plan applies only there.
   - **Terms & conditions** (optional) — plan terms such as refund/validity/transferability rules.
3. Add at least one **tier** under **Plan tiers**. For each tier set:
   - **Tier name** (required) — e.g. *Gold*.
   - **Price** — enter `0` for a free tier. The field's label shows the plan's currency (₹ or $): a venue-scoped plan uses that venue's currency, an org-wide plan your organisation's — both follow the country on file. US customers pay in dollars via Stripe.
   - **Runs for** and **Unit** (required) — how long this tier lasts, in **Days** (e.g. `30`) or, for a short pass, in **Hours** (e.g. `1` for a one-hour session; up to 72). A pass sold by the hour shows as "1 hour" to customers.
   - **Access rules** (optional) — open this to say when the pass is good and how many visits it holds. circls checks them at every check-in. See **Access rules** below.
   - **Capacity** (optional) — leave blank for unlimited, or cap how many can be sold.
   - **Min. per purchase** (optional) — the fewest of this tier one customer can buy at once, e.g. `5` for a group pass priced per person. Leave blank for one. The customer's page says "Sold 5 or more at a time" and starts the quantity there. It can't be more than the tier's capacity.
   - **Description** (optional) and **Benefits** — add structured perks with **Add benefit**: each row has a **label** (e.g. *Priority booking*) and an optional **detail** line. These render as a clean list on the consumer plan page when the tier is selected.

   Use **+ Add tier** for more tiers (up to 20) and **Remove tier** to drop one. A plan needs at least one tier.

   With many tiers, sort them into **tier groups** (optional) — see [Grouping tiers](#grouping-tiers). Each tier then has a **Group** picker.
4. Optionally add **Plan artwork** — a single cover image (JPEG, PNG or WebP, up to 10 MB) picked right on the form. It uploads automatically when the plan is created. If it fails to upload, the plan is still created: the page says so and links to it, where you can add the artwork again.
5. Click **Create plan**.

Artwork can also be added or changed later while editing the plan (see below).

**Preview** (next to **Create plan**, available once the plan has a name) shows the plan's page on the customer site exactly as the form stands — name, description, scope, artwork, tiers, benefits and terms — and follows your edits as you make them; nothing is saved until you press a button below it. **Create plan** sends it to review; **Save as draft** keeps it to yourself for now — a draft needs only a name, its tiers can follow. You land on the new plan's page: a submitted plan starts in **pending review** until Circls approves it; a draft stays a **draft** until you click **Submit for review** there, which needs at least one tier and opens the customer-site preview first.

If you leave the form before pressing either button — **Back**, a link, a reload — what you typed is kept in your browser, and the form opens as you left it next time, with a note saying so. The artwork isn't kept: pick it again. **Start over** on the note clears the form, after asking. If the venue the plan was scoped to has been removed since, the plan falls back to org-wide. The copy is only on this browser and device, lasts a week from your last change, and is dropped when you create the plan, press **Cancel** or sign out.

## Access rules

A tier's description can say "Mon–Fri, 11 AM–4 PM" or "5 visits", but words alone aren't checked. **Access rules** are: set them on a tier and circls enforces them every time that pass is checked in — a scanned QR, a typed code, **Find by name**, the partner app. Each tier has its own; a tier with none is a plain membership, good any day and any time until it ends.

| Rule | What it does | Example |
| --- | --- | --- |
| **Good on these days** | The pass only checks in on the days you pick. None picked means every day. | A student pass, Mon–Fri |
| **Good from / Until** | The pass only checks in between these times, in your venue's own time. | Happy hours, 11:00 to 16:00 |
| **Visits in all** | A punch pass: it is good for this many visits, then it ends. | 5 or 10 visits in 180 days |
| **Visits a week** | It is good for this many visits each week, Monday to Sunday. | Classes, 2 a week |
| **Start the clock at the first check-in** | The pass runs from the moment the customer first walks in, not from when they bought it. | A day pass, a 1-hour pass |
| **Note for door staff** | Shown on the check-in screen every time, and to the customer before they buy. | Check student ID, ages 15–24 |

How they work:

- **A visit is counted once a day.** Someone who steps out and comes back the same day is let in again without spending another visit.
- **A punch pass ends when its last visit is used** — at the end of that day, so they can still step out and back. Until then it also ends on its normal end date, whichever comes first. The members list shows the count ("3 of 5 visits").
- **A pass that starts at the first check-in** has no start yet when it is bought; the members list shows it as **Not started** with a **use by** date 30 days after purchase. The first check-in starts it: a pass in hours runs that many hours from that moment, and a pass in days runs until closing on its last day (so a 1-day pass is good for the rest of the day it is first used, not for 24 hours). If it is never used, it ends on the use-by date.
- **Age, student status and anything else a person has to look at** can't be checked by circls. Put it in the note for door staff: it appears, highlighted, on every check-in of that pass.
- **A tier with access rules always issues a QR pass**, even when QR tickets are off for the plan — the rules can only be checked at a check-in. A tier that counts visits can be scanned any number of times; the visits, not the scans, are what run out.
- **Passes already sold keep the rules they were sold with.** Changing a tier's rules applies to new purchases only.
- **When you add a member by hand and type their dates**, the pass runs on those dates and does not wait for a check-in. Leave the dates blank to have it start at their first check-in like any other.

What the door sees when a rule turns someone away is listed under [QR tickets → Checking guests in](/help/qr-tickets).

## Grouping tiers

A plan with many tiers — day passes, punch cards, monthly memberships and classes, say — is easier to choose from in groups. Under **Tier groups** on the plan form, click **+ Add group** and give each group:

- a **Group name** (up to 40 characters) — e.g. *Punch passes*. Each group's name must be different.
- **Who it's for** (optional, up to 140 characters) — one line shown above the group's tiers, e.g. *For occasional climbers who want flexibility.*

Then pick each tier's **Group**. Drag the groups by the dotted handle, or use **↑** / **↓**, to order them, and **Remove** to delete one — its tiers stay, ungrouped. You can have up to 10 groups.

Customers see a tab for each group with tiers in it, in your order, each showing its lowest price (*from ₹2,750*). Picking a tab shows that group's line and its tiers. Tiers you left out of every group appear under a last **More options** tab. A plan with no groups shows its tiers in one list, as before. Each tab has its own link — the plan's page with `?tab=` and the group — so you can share one directly.

### Regrouping a live plan

Groups only change how tiers are laid out, so you can change them while a plan is **active** — no need to deactivate it. On the plan's page, the **Tier groups** card shows the current groups; click **Edit groups** (or **Group tiers** if it has none) to rename, add, reorder or remove groups, move a tier into another group, and change the order of the tiers by dragging or with **↑** / **↓**. **Save groups** applies it straight away. Prices, durations and capacity still need the plan deactivated, as below. Renaming a group keeps its link working.

## Add-ons

**Add-ons** are extras customers can buy with their passes: a locker, a towel, shoe rental. Add them under **Add-ons** on the plan form with **+ Add add-on**:

| Field | Required? | Notes |
| --- | --- | --- |
| **Add-on name** | Yes | What customers see, e.g. "Shoe rental". |
| **Price** | Yes | Enter `0` for a free extra. Same currency as the plan. |
| **Stock** | No | How many you have in all. Leave blank for unlimited. Once that many are sold the add-on shows **Sold out**; a cancelled or refunded booking gives its add-ons back. |
| **Max per purchase** | No | The most one booking can add, e.g. `2` pairs of shoes. Leave blank for no cap. |
| **Description** | No | A line under the name, e.g. "Sizes 6–11, collect at the desk". |
| **Offered with** | No | Shown when the plan has more than one tier. **Every tier** (the default), or **Only these tiers** with the ones it goes with ticked, e.g. racquet hire only with the Player tiers. |

Customers see the add-ons under the passes on the listing page and add them with a stepper. An add-on limited to some tiers appears once one of those tiers is picked, and leaves the order again if that tier is taken out. Add-ons are paid for in the same checkout, on the same booking, as the passes:

- their price is part of the order total, so a **coupon** discounts them too and commission applies to them like the rest of the order;
- the customer's confirmation email, their booking page and your new-booking email list them, as do your payout details;
- refunding or cancelling the booking refunds and cancels its add-ons with it. There is no refunding an add-on on its own.

A purchase of several passes buys its add-ons once, for the whole purchase: the **Members** list shows them under each pass's tier (e.g. "+ Locker ×1"), on every pass of that purchase. Members you add by hand have no add-ons.

Add-ons are edited with the tiers: while the plan is a **draft**, **pending review**, **rejected** or **inactive**. To change a live plan's add-ons, deactivate it, edit, then reactivate. Removing an add-on stops it selling; purchases that already have it keep it. Its stock can't go below what has already sold.

## The plans list

**Memberships** in the sidebar lists your plans with their scope, a one-line tier summary (*3 tiers · ₹500–₹2,000*) and status. Click a plan's name to open it: everything a plan can do — editing, artwork, activating, and its members — lives on its own page, where there is room for it.

## Membership statuses

| Status | Meaning | What you can do |
| --- | --- | --- |
| **draft** | Saved but not yet submitted — yours alone, not in the review queue. | Edit; **Submit for review** once it has a tier. |
| **pending_review** | Awaiting the circls team's approval before it can be sold. | Edit. |
| **active** | Approved and on sale. | View buyers; **Deactivate**. |
| **inactive** | Taken off sale by you. Existing members keep their access until it expires. | Edit; **Activate** to put it back on sale; view buyers. |
| **rejected** | Circls asked for changes. Not on sale. | Edit; **Submit again** to send it back for review. |

## Previewing as a customer

A plan's page has a **Preview** button beside its status. It opens the plan's page on the customer site — the real page, with the artwork, tiers, prices, benefits and terms laid out exactly as customers will see them — whatever the plan's status, so you can check a plan that is still pending review. A banner marks it as a preview; switch between **Phone** and **Desktop**, or use **Open in new tab** for a full-size look. Buying is turned off in the preview. The Circls team sees this same customer page when they review your plan.

Preview is available to every member of your organisation, including Staff and Read-only. Preview links expire after an hour — open the preview again for a fresh one.

## Editing a plan

Open a plan from the **Memberships** list — click its name — and click **Edit** there to change its name, description, venue scope, **terms**, its **tiers** (add, remove, reprice, or change duration/capacity/benefits per tier) **tier groups** and **add-ons**, and to manage its **artwork**. Editing is available while a plan is a **draft**, **pending review**, **rejected** or **inactive**. To change an **active** plan, deactivate it first, edit, then reactivate — except its tier groups, which you can change while it is live (see [Regrouping a live plan](#regrouping-a-live-plan)).

### Fixing a rejected plan

If Circls rejects a plan, its page shows **Circls asked for changes** with the reviewer's reason (when they gave one). You don't need to create the plan again: click **Edit**, change what was asked, save, then click **Submit again** beside the plan's status — the customer-site preview opens first, and you confirm from there. The plan goes back to **pending review** and into the Circls review queue, marked as a resubmission; it isn't on sale until Circls approves it. Fixing and resubmitting is for Owners and Managers. Existing members keep the tier they bought even if you later change or remove it.

### Artwork

Artwork is a single cover image shown on the consumer plan page. You can add it on the **New plan** form (it uploads when the plan is created) or later while editing the plan, where **Upload** adds it, **Replace** swaps it and **Remove** clears it. Accepted formats are **JPEG, PNG and WebP**, up to **10 MB**.

## QR membership passes

Turn on **QR tickets** on the plan form to give every buyer a scannable
membership pass, valid for their whole membership period. Membership passes are
typically **multi-use** (optionally capped at a number of scans) and are
checked at the door from the portal's **Check-in** page. Like other plan
fields, the setting is editable while the plan is pending review or inactive,
and changes only affect future purchases. See [QR tickets and door
check-in](/help/qr-tickets).

### Per-tier QR rules

Because tiers can carry different benefits (more days, more visits), each tier
has its own **QR passes for this tier** setting:

- **Plan default** — the tier follows the plan-level QR settings (this is the
  default for every tier).
- **Custom** — the tier issues passes with its own rules — for example *Gold*
  gets unlimited scans while *Bronze* is capped at 10 visits. Custom rules
  replace the plan-level settings entirely for that tier.
- **Off** — no QR passes for this tier, even when the plan enables them.

A buyer's pass always uses the rules of the tier they bought, frozen at
purchase time — later edits never change passes that are already issued.

## Activating and deactivating

- **Deactivate** an active plan to stop new purchases. Customers who already hold the membership keep it until it expires.
- **Activate** an inactive plan to put it back on sale.

## Managing a plan's members

Open a plan from the **Memberships** list to see its **Members** section. For each member you'll see their name, contact, the **tier** they hold, what they **paid** (for someone you added by hand: the amount and how they paid it, as you recorded them; *via circls* for an online purchase), status, the valid period (start → end date) and when they were added. A note you left when adding someone shows under their name — hover over it to read all of it. On a phone the table becomes one card per member.

The section opens on **Active** — the people whose membership is running right now. **Expired** and **Cancelled** are tabs beside it, each showing how many it holds, so a plan that has been selling for a year doesn't bury its current members under everyone who has ever held it. Cancelling a member moves them to the **Cancelled** tab straight away, so their row leaves the list you are looking at, and adding one takes you back to **Active**, where they land.

**Awaiting payment.** When a customer starts paying for a pass on circls, the pass appears on the **Active** tab straight away, marked **Awaiting payment** instead of **Live**, with *Checkout in progress* where the buttons would be. A note above the list says how many there are. It is holding their seat on the tier while they pay, but it is not a membership yet: it has no QR pass, it cannot be checked in (**Find by name** lists it marked **Awaiting payment**, and tells you they have not paid if you pick it), and it cannot be refunded, cancelled or re-dated until it is paid for, in the portal and the partner app alike. You don't need to do anything. As soon as the payment arrives it turns **Live**; if the customer walks away, circls cancels it by itself after about 15 minutes and the seat is free again. The list reloads itself every few seconds while a pass is awaiting payment, so you can watch it turn **Live** without refreshing the page.

A very long tab shows its most recently added members rather than all of them, and says so above the list — *Showing the 500 most recently added of 640*.

A purchased membership runs for the tier's length — in days, or in hours for a pass sold by the hour — from the purchase date, or from the first check-in when the tier starts its clock there (see **Access rules**). Once it has been over for a full day, circls marks it **expired** automatically — the day's grace means nobody is caught out on their last evening. circls checks twice a day, at 5 am and 5 pm IST, so this happens within a day and a half of the end date. Individual memberships can be **active**, **expired** or **cancelled**; a cancelled one is never changed to expired. A member whose end date has just passed stays on the **Active** tab until that check runs.

**The end itself is announced straight away.** Within a minute of a pass's end time, circls emails the member (and texts them, when SMS is switched on and we have their number) and emails your organisation — however long the pass ran, and for members you added by hand as well as those who bought through circls. Cancelling or refunding a membership sends neither. You can switch your own copy off under **Passes ending** in **Settings → Notifications**; see [Emails circls sends you](/help/emails).

An expired member keeps their seat on the tier, exactly as before — expiry does not free up capacity. They drop out of the customer's own **My memberships** list, just as a cancelled one does.

### Adding someone who joined elsewhere

Signed someone up at the desk, over the phone, or on paper? Click **Reception** beside the plan's name — or **Add member** in that list; both open the same form, and Reception is there so counter staff can reach it in one click (Owners, Managers and Staff; Read-only members don't see either button). The form asks for:

- **Name** (required) and an optional **Contact** — phone or email.
- **Tier** — which tier they are on. Each option shows its price. Leave it on **Cheapest tier** to place them on the lowest-priced one.
- **Amount paid** — filled in for you with the tier's price, in the plan's currency, so the usual sale is a click. Paid something else — a discount, a part payment, a free month? Tick **Custom amount** and type what they actually paid you; the box starts from the tier's price so a discount is an edit, not a retype. Untick it to go back to the tier's price.
- **How they paid** — **Cash**, **UPI**, **Card**, **Bank transfer**, **Cheque** or **Other**, or leave it at **Not recorded**.
- **Starts** and **Ends** — only if you want something other than the tier's normal run from today.
- **Note** (optional, up to 1,000 characters) — anything worth remembering about this member: *paid for two months up front*, *joined with a friend*.

Start typing a **name or phone number** in either field and circls offers the people your organisation has recorded before — anyone on a past court booking, event registration or membership, with their last visit beside each — so a returning customer isn't typed in again. Pick one and both fields are filled in; edit anything that has changed. It only fills the form: nothing is linked to their earlier visits, and a name nobody has used before is simply typed in as usual.

They are a real member where it counts: the seat comes out of that tier's capacity, so a tier can sell out because of them, and they appear in the list marked **added by you**, with the amount, payment method and note you recorded.

**They never reach a payout.** circls processed nothing, so the membership never appears in a payout and never attracts commission — whatever they paid, they paid you directly. The amount and payment method are your own record of that, for your books and for reconciling the till. The amounts are added up for you on the [Earnings](/help/earnings) page, under **Collected at your desk** beside your walk-in bookings — apart from the net payout, since circls has nothing to pay you for them. A member counts there from the day you added them and stays counted after their membership expires; cancelling them takes the amount out. Members added before this was recorded show **—** in the **Paid** column and count for nothing there.

### Correcting dates, and cancelling

Owners, Managers and Staff can do everything in this section; Read-only members see the members without these buttons.

**Edit dates** on any member lets you change when their membership starts and ends — for a mid-term upgrade, a goodwill extension, or simply a mistake at sign-up. The end date must fall after the start date. Changing a member's dates moves their QR pass with them, so the door always agrees with the membership. Extending an **expired** member's end date into the future renews them: they become **active** again and their pass works at the door — which is why the button reads **Renew** on the **Expired** tab. It opens the same two date boxes; the renewed member moves back to **Active**.

Two actions end a membership, and which you want depends on the money:

- **Refund** hands back what the member paid and ends the membership. If the pass was bought together with others in one payment (see **Several passes in one purchase** below), the whole payment goes back and all of them end — the button reads **Refund all 5** and asks you to confirm. It is offered only where circls actually took the money — a hand-added member paid you directly, a free plan has nothing to give back, and a pass still **Awaiting payment** has not been paid for, so none of them shows it. The refund is made in full regardless of how much of the membership has run, the same way a staff-cancelled event registration is, and it is recorded in the audit log. Read-only members don't see this button.
- **Cancel** ends the membership and frees its seat on the tier, so someone else can take it, but returns no money. Use it when the refund happened elsewhere, or when there was nothing to refund.

**After the payout, Refund is greyed out.** Once circls has sent you the money for a membership, it reads **Paid out** and you can no longer refund it yourself, even while the membership is still running. Contact circls and we'll refund the member; the refund is taken off a later payout. A payout that is still pending doesn't block refunds, and **Cancel** always works, since it returns no money.

Either way, the member's QR pass stops working straight away — the door reads it as **revoked**. Editing a cancelled member's dates does not bring it back. If you reactivate a cancelled member, their pass works again.

## Several passes in one purchase

A customer can buy more than one pass in a single checkout: several of one tier (five group passes), several tiers together (two day passes and a monthly), or both — up to 20 passes per purchase. They pay once.

- **Each pass is its own membership.** It appears as its own row in the members list under the buyer's name, has its own QR pass where the tier issues one, runs on its own tier's length and access rules, and is checked in on its own.
- **Capacity counts every pass.** A tier with 3 left can't be bought 4 at a time; the customer is told how many are left.
- **A minimum is a minimum per purchase.** A tier with **Min. per purchase** set to 5 can't be bought 4 at a time, however many the customer already holds.
- **A coupon applies to the whole purchase**, not to each pass.
- **An order that is never paid for gives its passes back.** If a customer reaches the payment step and doesn't finish, the order is cancelled a few minutes later and its passes with it, so they don't hold seats on a capped tier.
- **Refunds are for the whole purchase.** One payment covers all the passes, so **Refund** on any of them returns that payment and ends them all. **Cancel** still ends a single pass and returns nothing.
- **Your booking email names what was bought**, e.g. "3 × Day Pass, 1 × Monthly".

## Customer questions

Customers viewing a plan can ask **questions** on it — "Does the pass cover both venues?", "Can I pause it?" — either publicly (shown on the plan's consumer page) or privately. Answer them from the **Questions** inbox in the sidebar. A clear public answer often saves you the same question twice. See [Answering customer questions](/help/questions).

## Tips

- Use **benefits** rows (not just the description) to spell out exactly what the pass includes — they render as a clear list customers read before buying. Add **artwork** and **terms** to build trust.
- Pick the **venue scope** deliberately: org-wide passes work across every location, venue-specific passes don't.
- Deactivating is reversible and protects existing members; use it instead of trying to delete a plan that people already hold.
