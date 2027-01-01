// ── Help Centre article manifest ───────────────────────────────────────────────
//
// Single source of truth for the Help Centre article list. Each entry's `slug`
// must have a matching markdown file at `content/help/<slug>.md`.
//
// MAINTENANCE: when product behaviour changes, update both this manifest (if the
// title/summary/category shifts) and the corresponding markdown body. See
// content/help/README.md for the article → code-area map.

export interface HelpArticleMeta {
  /** URL slug and markdown filename (content/help/<slug>.md). */
  slug: string;
  title: string;
  category: string;
  /** One-line summary shown on the list and quick-access cards. */
  summary: string;
  /** Show this article in the "Quick access" row at the top of the Help Centre. */
  quickLink?: boolean;
  /** Sort order within the full list (ascending). */
  order: number;
}

export const HELP_ARTICLES: HelpArticleMeta[] = [
  {
    slug: 'onboarding',
    title: 'Getting started: create your organisation and set up your first listing',
    category: 'Setup',
    summary:
      'A step-by-step walkthrough of the onboarding wizard — creating an organisation, then starting with an event, a membership plan or a venue (with its arenas and first slots), and getting help from Circls along the way.',
    quickLink: true,
    order: 1,
  },
  {
    slug: 'terms-and-conditions',
    title: 'Partner Terms & Conditions: what you accept and when',
    category: 'Setup',
    summary:
      'The regional (India / US) Partner Terms every organisation accepts — at onboarding for new organisations, and via the acceptance screen for existing ones before creating new venues, events or memberships.',
    order: 15,
  },
  {
    slug: 'venues',
    title: 'Managing venues and arenas',
    category: 'Venues',
    summary:
      'How to add, edit and update your venues and arenas, upload photos (choosing the cover and its listing crop), manage their listing status, fix and resubmit one Circls rejected, and what to do when two venues are one place.',
    order: 2,
  },
  {
    slug: 'schedule',
    title: 'Setting up schedules and slot pricing',
    category: 'Scheduling',
    summary:
      'Use the schedule builder to set pricing bands (including overnight and 24-hour windows), a business-day start, slot durations, and per-slot pricing on a visual grid — then switch on auto-rollover so the next 7 days are always released.',
    quickLink: true,
    order: 3,
  },
  {
    slug: 'dashboard',
    title: 'The Dashboard: what your numbers mean',
    category: 'Bookings',
    summary:
      'What each Overview tile counts — revenue is money actually taken, less refunds, dated when it moved — and why a figure can differ from the Activity feed.',
    quickLink: true,
    order: 12,
  },
  {
    slug: 'earnings',
    title: 'Earnings: what circls will pay you',
    category: 'Bookings',
    summary:
      'Net payout for any period you choose — across events, memberships and venues, and for each one individually, with how much of it has already been transferred (each transfer is also emailed to you). Every figure is what reaches you after commission, gateway charges and refunds, not what your customers were charged. Also: your commission-free first 3 months.',
    quickLink: true,
    order: 16,
  },
  {
    slug: 'activity',
    title: 'The Activity page: your organisation’s live feed',
    category: 'Bookings',
    summary:
      'See everything happening across your organisation — a feed of bookings, event registrations and membership purchases, a per-day bookings calendar, and memberships starting or ending soon.',
    quickLink: true,
    order: 13,
  },
  {
    slug: 'bookings',
    title: 'Understanding bookings and refunds',
    category: 'Bookings',
    summary:
      'How to view confirmed bookings, refund and cancel them, and manage no-shows.',
    quickLink: true,
    order: 4,
  },
  {
    slug: 'events',
    title: 'Creating and publishing events',
    category: 'Events',
    summary:
      'How to create one-off or weekly recurring events, duplicate a past one, add photos (choosing the cover and its listing crop), define ticket tiers (name, price, capacity, their own times), split an event into sub-events customers pick from as tabs, sell add-ons like shoe or racquet rental, control visibility (public, private link, or invite only with an access code or by letting people apply), get them approved for the consumer portal, and fix and resubmit one Circls rejected.',
    order: 5,
  },
  {
    slug: 'memberships',
    title: 'Setting up membership plans',
    category: 'Memberships',
    summary:
      'How to create membership plans with tiers (price, duration, benefits and capacity per tier), sort tiers into groups customers pick from as tabs (changeable while a plan is live), sell add-ons like lockers or towels, define artwork and terms, fix and resubmit a plan Circls rejected, and manage active member subscriptions.',
    order: 6,
  },
  {
    slug: 'organisation',
    title: 'Managing your organisation profile',
    category: 'Settings',
    summary:
      'Edit your organisation’s brand profile — logo, description, contact details, website, socials and address — that customers see across Circls.',
    order: 7,
  },
  {
    slug: 'team',
    title: 'Inviting and managing team members',
    category: 'Settings',
    summary:
      'How to invite colleagues to your organisation, assign roles (owner, manager, staff, read-only), edit member names, revoke access, and let Circls into your portal for a few hours when you want a hand.',
    order: 8,
  },
  {
    slug: 'api-keys',
    title: 'API keys and webhooks',
    category: 'Developer',
    summary:
      'How to generate API keys, configure outbound webhooks, and integrate circls with your own systems.',
    order: 9,
  },
  {
    slug: 'qr-tickets',
    title: 'QR tickets and door check-in',
    category: 'Bookings',
    summary:
      'Enable QR entry passes on events, arenas and membership plans — single or multi-use, with validity windows — and validate them at the door from the Check-in page.',
    order: 11,
  },
  {
    slug: 'emails',
    title: 'Emails circls sends you',
    category: 'Support',
    summary:
      'Which emails your organisation receives — new bookings, listing review outcomes, payouts sent, customer questions, invitations — where they go (contact email or owners), switching booking and review emails off in Settings → Notifications, and what your customers are sent: confirmations, cancellations (including a cancelled event) and refunds.',
    order: 17,
  },
  {
    slug: 'questions',
    title: 'Answering customer questions',
    category: 'Support',
    summary:
      'Customer questions and Help-assistant support requests on your events, arenas and membership plans arrive in one Questions inbox — answer them with the customer context panel at hand, manage thread statuses, moderate public replies, and archive abusive threads.',
    quickLink: true,
    order: 14,
  },
  {
    slug: 'feedback',
    title: 'Sharing feedback with circls',
    category: 'Support',
    summary:
      'The weekly portal survey Owners and Managers are asked until someone in your organisation answers (how easy creating events, venues and plans was, challenges, overall ease), and the 1–10 ratings your customers are asked after an event, a court booking or a membership check-in.',
    order: 18,
  },
  {
    slug: 'coupons',
    title: 'Creating and managing discount coupons',
    category: 'Discounts',
    summary:
      'Create percentage or fixed-amount discount codes, scope them to your org / a venue / a specific event, arena or membership, set validity and redemption limits, choose whether they are public or private, and see what each coupon has cost you — Circls-funded promotional codes never reduce your payout.',
    order: 10,
  },
];

export function getArticleMeta(slug: string): HelpArticleMeta | undefined {
  return HELP_ARTICLES.find((a) => a.slug === slug);
}

export const HELP_SLUGS = HELP_ARTICLES.map((a) => a.slug);
