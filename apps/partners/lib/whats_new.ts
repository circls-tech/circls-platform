// ── What's new ────────────────────────────────────────────────────────────────
//
// What changed for partners, release by release. Shown once in a pop-up
// (components/WhatsNew.tsx) and always under Help Centre → What's new.
//
// To announce a release, add an entry at the TOP of RELEASES, in the PR that
// makes the last of its changes. Only what partners will notice: one short
// heading and a sentence or two each, in the words the portal uses.

export interface WhatsNewItem {
  title: string;
  body: string;
  /** The Help Centre article that says more (content/help/<slug>.md). */
  helpSlug: string;
}

export interface WhatsNewRelease {
  /** The day it goes live, YYYY-MM-DD. Also its id, so no two may share one. */
  date: string;
  items: WhatsNewItem[];
}

/** Newest first. */
export const RELEASES: WhatsNewRelease[] = [
  {
    date: '2027-01-01',
    items: [
      {
        title: 'Refunds after a payout now go through circls',
        body: 'Once a sale’s money has been paid out to you, you can’t refund it from the portal. Contact circls: we’ll refund the customer and take it off a later payout. Until then, refunds work as before.',
        helpSlug: 'bookings',
      },
      {
        title: 'See which tickets are good right now',
        body: 'Find by name on the Check-in page shows how many tickets each guest has, and which are ready, not open yet, expired or already in. Only the ready ones start ticked.',
        helpSlug: 'qr-tickets',
      },
      {
        title: 'Find friends who were sent a ticket',
        body: 'When a customer shares a ticket, you can find their friend by first name or full phone number once the friend has accepted it.',
        helpSlug: 'qr-tickets',
      },
      {
        title: 'Undo a mistaken check-in',
        body: 'Owners and Managers can take back a ticket’s last check-in. Checking someone in from an event’s registrations now asks you to confirm first. Membership passes can’t be undone.',
        helpSlug: 'qr-tickets',
      },
      {
        title: 'A ticket QR in the booking email',
        body: 'Customers’ confirmation emails now show the QR for one of their tickets. Their other tickets are in their booking, and each QR still lets in one person.',
        helpSlug: 'emails',
      },
      {
        title: 'Ticket prices in your activity log',
        body: 'New events and price changes now record what each ticket costs, so you can see when a price changed.',
        helpSlug: 'events',
      },
    ],
  },
];

const keyFor = (uid: string) => `circls.whatsNewSeen.${uid}`;

/** The newest release this person has closed on this device; null when none.
 *  Undefined when that can't be known, and so can't be remembered either. */
export function readSeen(uid: string): string | null | undefined {
  try {
    return localStorage.getItem(keyFor(uid));
  } catch {
    return undefined;
  }
}

export function writeSeen(uid: string, date: string): void {
  try {
    localStorage.setItem(keyFor(uid), date);
  } catch {
    // Storage unavailable: closing it still holds until the next reload.
  }
}

/**
 * The releases to show someone: those since the last one they closed, and
 * since they joined, for whom everything before is simply how it works.
 */
export function unseenReleases(
  seen: string | null | undefined,
  joinedAt: string | undefined,
  releases: WhatsNewRelease[] = RELEASES,
): WhatsNewRelease[] {
  if (seen === undefined) return [];
  const joinedMs = joinedAt ? Date.parse(joinedAt) : NaN;
  const joined = Number.isNaN(joinedMs) ? '' : new Date(joinedMs).toISOString().slice(0, 10);
  return releases.filter((r) => r.date > (seen ?? '') && r.date > joined);
}
