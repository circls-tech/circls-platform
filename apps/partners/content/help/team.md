You can invite colleagues to your organisation, give them a role that controls what they can do, and remove them when needed. Manage everything from **Settings → Team**.

## Roles

Every member has one of four roles:

| Role | What they can do |
| --- | --- |
| **Owner** | Full control — manage the team and roles, manage all venues, arenas, schedules, pricing, bookings, events, memberships and discounts, answer and manage [customer questions](/help/questions), view financial reports, issue refunds, manage [API keys](/help/api-keys), and update the organisation, or [delete it](#deleting-a-suspended-organisation) once Circls has suspended it. |
| **Manager** | Everything an Owner can do — team and roles, venues, schedules, pricing, bookings, events, financial reports, refunds and API keys. The exceptions: a Manager cannot delete the organisation, and cannot make anyone an Owner or change or remove an Owner. |
| **Staff** | Day-to-day operations — create and cancel bookings (cancelling one paid online refunds the customer in full), run the event door and membership desks (add registrations and members; renew, cancel or refund members), check customers in, view analytics, and reply to and manage customer questions. Can view venues, arenas, schedules, pricing, events and membership plans, but cannot change them — including slot prices and blocking slots on the reception grid. No team management, no API keys or webhooks, and no access to financial reports. |
| **Read-only** | View-only access to everything except API keys and webhooks (venues, bookings, events, memberships, analytics, financial reports, customer questions). Cannot create, change or delete anything — including replying to questions, or taking, cancelling and refunding bookings. The one exception: they can check customers in at the door, so a door volunteer only needs this role. |

"Financial reports" above means the [Earnings](/help/earnings) page, which shows what circls will pay you. Owners, Managers and Read-only members see it in the sidebar; Staff do not.

Choose the least-privileged role that lets someone do their job — you can always upgrade them later. These descriptions are also shown on the **Settings → Team** page itself, and next to the role picker when you send an invite.

## Inviting a colleague

1. Go to **Settings → Team**.
2. In **Invite a teammate**, enter the colleague's **email** and pick a **role**. You can offer any role up to your own, so only an Owner can invite another Owner.
3. Click **Send invitation**.

An invite link is generated (and emailed to them). It's shown to you in a highlighted box so you can copy and share it directly if you prefer. **Invitations expire after 7 days.**

### Accepting an invite

The invited person opens the invite link, which shows the organisation name and the role they've been offered. What happens next depends on whether they already use circls:

- **New to circls** — they set a password to create their account, click **Accept invitation**, and are added to your organisation with the assigned role. Because the invite link was sent to their email, accepting it confirms their address automatically — there's no separate "verify your email" step.
- **Already have a circls account** — the link asks them to **log in** instead of signing up (so they don't hit an "email already exists" error). After logging in they're added to your organisation. If they're already signed in as that email, it's a single click.
- **Already a member of this organisation** — the link tells them they're already a member and there's nothing to accept. If the invite was for a **higher** role than they currently hold, accepting upgrades them to that role; an invite for the same or a lower role leaves their role unchanged.

After accepting, the portal opens in your organisation — also for someone who already belongs to others. They can move between their organisations from the organisation menu in the top bar.

## Managing pending invitations

Pending invites appear under **Pending invitations**. Owners and managers can:

- **Resend** — re-issues the email and extends the expiry (the old link is replaced). Managers can't resend an invitation to become an Owner.
- **Revoke** — invalidates the invite link so it can no longer be used.

## Changing a role

Owners and managers can change roles: in the **Members** list, use the **role** dropdown next to a person and pick a new role. The change applies immediately. Nobody can give a role above their own, or change the role of someone above them — so only an Owner can make someone an Owner or change an Owner's role, and a Manager sees an Owner's role without a dropdown.

## Editing a member's name

Invitations only carry an email address, so a teammate who accepted an invite may show up without a name. Owners and managers can fill this in for them:

1. In the **Members** list, click **Edit** next to the person.
2. Set their **name** and click **Save**. Leaving it blank clears it.

As with roles, nobody can edit someone above them — a Manager can't rename an Owner (a name shows everywhere that person appears on circls, not just in your organisation). Any member can edit their own entry, whatever their role.

A member's **phone number** can't be typed in here — phone numbers on circls always come from the person themselves verifying the number with an OTP (for example when they sign in to the circls consumer app). When a member has a verified number it appears alongside their name automatically.

## Removing a member

Owners and managers can remove members: in the **Members** list, click **Remove** next to the person and confirm. Their access is revoked immediately — there's no grace period — so double-check before removing an owner or manager. Only an Owner can remove another Owner, and the last Owner can't be removed. Any member can remove themselves to leave the organisation.

## If your organisation is suspended

Circls can suspend an organisation — for example over an unpaid bill or a policy issue. While it is suspended, a banner says so at the top of every page, and every member, whatever their role, can still **view** what their role lets them see: bookings, customers, events, memberships, reports, and (for Owners and Managers) API keys and webhooks. Nothing about the organisation can be **changed**: no new bookings or registrations, cancellations or refunds, edits, replies to customer questions, invitations (pending ones can't be accepted either), role changes, API keys or webhooks, and passes can be looked up at the door but not admitted. If the organisation still owes an acceptance of the Partner Terms, that waits until it's reinstated too. Customers can still cancel their own bookings, members can still edit their own name or leave, an Owner can delete the organisation (see below), and you can still raise a support issue with Circls from the Help page.

### Deleting a suspended organisation

A suspended organisation that is being closed for good can be **deleted**, either by Circls or by one of its **Owners**. It has to be suspended first: an organisation that is still active can't be deleted, so contact Circls if you want to close yours.

As an Owner, open **Settings** while the organisation is suspended and you'll find **Delete organisation** at the bottom of the page. It shows what the organisation has on record (venues, events, membership plans and bookings) and warns you if customers still hold upcoming bookings or running memberships, then asks you to type the organisation's name to confirm. Managers, Staff and Read-only members don't see it. It is the one change a suspended organisation's Owner can still make.

Deleting removes the organisation from the partner portal: every member loses access at once, pending invitations, API keys and webhooks stop working, and it no longer appears in anyone's list of organisations. If it was your only organisation, the portal takes you to the set-up screen for a new one. Circls keeps the organisation's bookings, payments and payout records, customers keep the history of what they booked along with any bookings or memberships they still hold, and the organisation's short name (its slug) becomes free for a new organisation to use. A deleted organisation can't be reopened from the portal, so if yours is suspended and you want to keep it, contact Circls instead.

## Getting help from Circls

If you'd like a hand — say you run the organisation on your own and want Circls to set up an event you've planned together — click **Get help from Circls**. You'll find it in the onboarding wizard once your organisation is created, on the **New event** and **New plan** pages, on **Venues**, and here on the **Team** page. Add a note about what you need if you like; it goes to the Circls team along with your request.

This lets Circls's team into your partner portal for **3 hours**. Whoever from Circls helps you opens your organisation with their own login — no invitation needed — and gets none of your organisation's emails. While Circls has access:

- **Circls support** appears at the top of your **Members** list, with the names of the people from Circls who have opened your portal and the time their access ends.
- To end it sooner, click **Remove** next to Circls support. Their access ends at once.
- Need longer? **3 more hours** restarts the clock from now.
- After 3 hours it ends by itself — there's nothing to undo.

Only Owners and Managers can let Circls in, extend it, or remove them. Without this, Circls can't open your portal.

While they're in, Circls can do what a **Manager** can — venues, arenas, schedules, pricing, events, memberships, bookings (including cancelling and refunding them), coupons and customer questions — with these exceptions:

- they can't invite anyone, or change, rename or remove members;
- they can't create or revoke API keys or webhooks;
- they can't see your **Earnings** page (what circls will pay you);
- they can't change your organisation's settings: its profile (logo, description, contact details, address) and which emails circls sends you — they can only view them;
- they can't accept the Partner Terms for you — only your own Owner or Manager can;
- they can't delete the organisation.

Everything they do goes through the same rules as your own team: a new event or venue still goes to review before customers see it, and a suspended organisation stays view-only for them too.

You can always see what Circls did: **Settings → Activity Log** records letting Circls in, extending and removing them (`tenant.circls_support_granted`, `…_extended`, `…_ended`), each person's first visit (`tenant.super_admin_visited`) and every change they make, with a **Circls** label next to their name. Most changes show under their usual name (`event.created`, say); the ones your log doesn't otherwise record — adding or editing a venue, photos, schedules or prices — show as `tenant.super_admin_change`, with what was changed underneath. The same **Circls** label marks other actions the Circls team takes on your organisation, such as reviewing a listing.

## Tips

- Keep at least one **owner** on the organisation at all times.
- Give aggregator integrations an [API key](/help/api-keys) rather than a user account — keys have their own scoped roles and can be revoked independently.
