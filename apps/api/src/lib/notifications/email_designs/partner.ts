/**
 * Partner (organisation) emails: new booking, listing approved, listing needs
 * changes, payout sent, a member's pass ended. Sent by MSG91 from its stored
 * copy of each template, to the org's contact email (else its owners).
 */
import { noAutoLink } from '../email_format.js';
import { passEndedCase, passEndedRows } from './consumer.js';
import {
  bulletList,
  cardHero,
  cardProgress,
  cardRankedList,
  cardRow,
  cardRows,
  cardSubhead,
  cardTotal,
  emailDocument,
  inlineLink,
  noteBox,
  strong,
} from './layout.js';
import type { EmailDesign } from './types.js';

const PARTNER_FOOTER_REASON = (why: string) =>
  `You&rsquo;re getting this because ${why}. <a href="{{partnersUrl}}/settings/organization" style="color:#4a4654;text-decoration:underline">Email settings</a>`;
const PARTNER_FOOTER_LINKS = [
  { href: '{{partnersUrl}}/help', label: 'Partner help' },
  { href: '{{partnersUrl}}', label: 'Dashboard' },
];

// ── New booking ──────────────────────────────────────────────────────────────
// Variables: customerFirst, customerShort, listingName, heroLabel, heroValue,
// rows[], capacity? {filled,total,pct}, earnings?, ctaUrl, ctaLabel,
// preheader.

export const partnerBookingConfirmed: EmailDesign = {
  key: 'partner.booking_confirmed',
  name: 'Circls · Partner: new booking',
  msg91Slug: 'circls_partner_new_booking',
  subject: 'New booking: {{listingName}} — {{customerShort}}',
  html: emailDocument({
    preheader: '{{preheader}}',
    pill: { tone: 'green', text: 'New registration' },
    headline: '{{customerFirst}} just booked in.',
    intro: `A new booking came through for ${strong('{{listingName}}')}.`,
    card:
      cardHero('{{heroLabel}}', '{{heroValue}}') +
      cardRows() +
      `{{#if capacity}}${cardProgress('capacity')}{{/if}}` +
      `{{#if earnings}}${cardTotal('Your earnings', '{{earnings}}')}{{/if}}`,
    cta: { href: '{{ctaUrl}}', label: '{{ctaLabel}}', color: 'coral' },
    footnote: '{{#if earnings}}Earnings settle in the next payout cycle, after platform fees.{{/if}}',
    signoff: 'go fill those spots',
    footerReason: PARTNER_FOOTER_REASON('you list on Circls'),
    footerLinks: PARTNER_FOOTER_LINKS,
  }),
  text:
    'Hello,\n\n' +
    '{{customerShort}} just booked {{listingName}}.\n\n' +
    '{{heroLabel}}: {{heroValue}}\n' +
    '{{#each rows}}{{label}}: {{value}}\n{{/each}}' +
    '{{#if capacity}}Spots filled: {{capacity.filled}} of {{capacity.total}}\n{{/if}}' +
    '{{#if earnings}}Your earnings: {{earnings}} (settles in the next payout cycle, after platform fees)\n{{/if}}\n' +
    '{{ctaLabel}}: {{ctaUrl}}\n\n— Circls\n',
  sample: {
    preheader: '2 tickets · ₹798 · 18 of 40 spots filled',
    customerFirst: 'Rohan',
    customerShort: 'Rohan M.',
    listingName: 'Sunday 10K Social',
    heroLabel: 'When',
    heroValue: noAutoLink('Sun 12 Oct, 6:00 AM'),
    rows: [
      { label: 'Booked by', value: 'Rohan Mehta' },
      { label: 'Listing', value: 'Sunday 10K Social' },
      { label: 'Quantity', value: '2 × General' },
      { label: 'Booking ref', value: 'BK-3HN7-2RT8', mono: true },
      { label: 'Amount paid', value: '₹798' },
    ],
    capacity: { filled: 18, total: 40, pct: 45 },
    earnings: '₹718',
    ctaUrl: 'https://partners.circls.app/events/0193a2b4-0000-7000-8000-000000055120',
    ctaLabel: 'View registrations',
  },
};

// ── Listing approved ─────────────────────────────────────────────────────────
// Variables: greetingName, listingType, listingName, subjectName, rows[],
// reviewerNote?, liveUrl, preheader.

export const listingApproved: EmailDesign = {
  key: 'listing.approved',
  name: 'Circls · Partner: listing approved',
  msg91Slug: 'circls_partner_listing_approved',
  subject: 'Approved: {{subjectName}} is live',
  html: emailDocument({
    preheader: '{{preheader}}',
    pill: { tone: 'green', text: 'Approved' },
    headline: 'You&rsquo;re live.',
    intro: `Good news, {{greetingName}} &mdash; your {{listingType}} ${strong('{{listingName}}')} passed review and is now visible on Circls.`,
    card: cardHero('Listing', '{{listingName}}') + cardRows(),
    boxes: `{{#if reviewerNote}}${noteBox('lilac', 'Note from the reviewer', '{{reviewerNote}}')}{{/if}}`,
    cta: { href: '{{liveUrl}}', label: 'See your live listing', color: 'coral' },
    footnote: 'Share it around &mdash; the first few bookings help it climb in search.',
    signoff: 'now go fill it up',
    footerReason: PARTNER_FOOTER_REASON('you submitted a listing on Circls'),
    footerLinks: PARTNER_FOOTER_LINKS,
  }),
  text:
    'Good news, {{greetingName}} — your {{listingType}} "{{listingName}}" passed review and is now visible on Circls.\n\n' +
    '{{#each rows}}{{label}}: {{value}}\n{{/each}}\n' +
    '{{#if reviewerNote}}Note from the reviewer: {{reviewerNote}}\n\n{{/if}}' +
    'See your live listing: {{liveUrl}}\n\n— Circls\n',
  sample: {
    preheader: 'Your arena passed review and is now bookable.',
    greetingName: 'Kabir',
    listingType: 'arena',
    listingName: 'Turf 2 · 5-a-side',
    subjectName: 'Bandra Sports Club — Turf 2 · 5-a-side',
    rows: [
      { label: 'Type', value: 'Arena' },
      { label: 'Organizer', value: 'Bandra Sports Club' },
      { label: 'Submitted', value: 'Mon 29 Sep' },
      { label: 'Approved', value: 'Tue 30 Sep' },
      { label: 'Listing ID', value: 'AR-2093-1A7C', mono: true },
    ],
    liveUrl: 'https://circls.app/venues/0193a2b4-0000-7000-8000-000000020931',
  },
};

// ── Listing needs changes (rejected) ─────────────────────────────────────────
// A rejected listing can't be edited back into review, so the next step is to
// list it again with the fixes: events have Duplicate, other types are added
// afresh. Variables: greetingName, listingType, listingName, subjectName,
// rows[], fixes[] (may be empty), ctaUrl, ctaLabel, nextStep, preheader.

export const listingRejected: EmailDesign = {
  key: 'listing.rejected',
  name: 'Circls · Partner: changes needed',
  msg91Slug: 'circls_partner_changes_needed',
  subject: 'Changes needed: {{subjectName}}',
  html: emailDocument({
    preheader: '{{preheader}}',
    pill: { tone: 'orange', text: 'Changes needed' },
    headline: 'Almost there.',
    intro: `Hi {{greetingName}} &mdash; we couldn&rsquo;t approve your {{listingType}} ${strong('{{listingName}}')} just yet. A few quick fixes and it&rsquo;s good to go.`,
    card: cardHero('Listing', '{{listingName}}') + cardRows(),
    boxes: noteBox(
      'orange',
      'What to fix',
      `{{#if fixes}}${bulletList('fixes')}\n<div style="padding-top:10px;color:#4a4654">Everything else looks great!</div>` +
        `{{else}}The reviewer didn&rsquo;t add details. Check the listing against the guidelines in Partner help, or ask us what to change.{{/if}}`,
    ),
    cta: { href: '{{ctaUrl}}', label: '{{ctaLabel}}', color: 'coral' },
    footnote: '{{nextStep}}{{#if canReply}} Questions? Just reply to this email.{{/if}}',
    signoff: 'you&rsquo;re nearly live',
    footerReason: PARTNER_FOOTER_REASON('you submitted a listing on Circls'),
    footerLinks: PARTNER_FOOTER_LINKS,
  }),
  text:
    'Hi {{greetingName}},\n\n' +
    'We couldn’t approve your {{listingType}} "{{listingName}}" just yet.\n\n' +
    '{{#each rows}}{{label}}: {{value}}\n{{/each}}\n' +
    'What to fix:\n{{#if fixes}}{{#each fixes}}- {{this}}\n{{/each}}{{else}}The reviewer didn’t add details. Check the listing guidelines in Partner help.\n{{/if}}\n' +
    '{{nextStep}}\n\n{{ctaLabel}}: {{ctaUrl}}\n\n— Circls\n',
  sample: {
    preheader: '3 quick fixes and your event can go live.',
    greetingName: 'Priya',
    listingType: 'event',
    listingName: 'Sunday 10K Social',
    subjectName: 'Sunday 10K Social',
    rows: [
      { label: 'Type', value: 'Event' },
      { label: 'Organizer', value: 'Sunrise Run Club' },
      { label: 'Submitted', value: 'Mon 29 Sep' },
      { label: 'Reviewed', value: 'Tue 30 Sep' },
      { label: 'Listing ID', value: 'EV-5512-0B3D', mono: true },
    ],
    fixes: [
      'Cover image is under 1200px wide — upload a sharper one.',
      'Add a meeting point so attendees know where to show up.',
      'Refund policy is missing — pick one in Ticketing settings.',
    ],
    ctaUrl: 'https://partners.circls.app/events/0193a2b4-0000-7000-8000-000000055120',
    ctaLabel: 'Edit & resubmit',
    nextStep: 'Make the fixes on the listing and press Submit again — it’s usually reviewed within 24 hours.',
    canReply: true,
  },
};

// ── Payout sent ──────────────────────────────────────────────────────────────
// One email per transfer: paying a whole payout sends one, and so does each
// line an admin pays on its own. Variables: greetingName, amountText,
// periodLabel (empty for an old payout with no week), rows[], lines[]
// {name, sub, amount} (empty for an old payout with no lines), remainingText
// (what of the payout is still to be sent; empty once it is all paid),
// preheader.

export const partnerPayoutSent: EmailDesign = {
  key: 'partner.payout_sent',
  name: 'Circls · Partner: payout sent',
  msg91Slug: 'circls_partner_payout_sent',
  msg91ListedOnly: true,
  subject: 'Payout sent: {{amountText}}{{#if periodLabel}} for {{periodLabel}}{{/if}}',
  html: emailDocument({
    preheader: '{{preheader}}',
    pill: { tone: 'green', text: 'Payout sent' },
    headline: 'Money&rsquo;s on its way.',
    intro: `Hi {{greetingName}} &mdash; we&rsquo;ve sent ${strong('{{amountText}}')} to your account{{#if periodLabel}} for your sales of {{periodLabel}}{{/if}}.`,
    card:
      cardHero('Amount sent', '{{amountText}}') +
      cardRows() +
      `{{#if lines}}${cardSubhead('What it covers')}\n${cardRankedList('lines')}{{/if}}`,
    boxes: `{{#if remainingText}}${noteBox(
      'lilac',
      'The rest is on its way',
      'The other {{remainingText}} of this payout is sent separately. Your Earnings page shows what has reached you so far.',
    )}{{/if}}`,
    cta: { href: '{{partnersUrl}}/earnings', label: 'See your earnings', color: 'coral' },
    footnote:
      'Bank transfers can take a working day or two to show up. If it hasn&rsquo;t arrived by then, ' +
      '{{#if canReply}}reply to this email with the reference above.{{else}}report it from Partner help with the reference above.{{/if}}',
    signoff: 'here&rsquo;s to the next one',
    footerReason: PARTNER_FOOTER_REASON('Circls pays out your sales'),
    footerLinks: PARTNER_FOOTER_LINKS,
  }),
  text:
    'Hi {{greetingName}},\n\n' +
    'We’ve sent {{amountText}} to your account{{#if periodLabel}} for your sales of {{periodLabel}}{{/if}}.\n\n' +
    '{{#each rows}}{{label}}: {{value}}\n{{/each}}' +
    '{{#if lines}}\nWhat it covers:\n{{#each lines}}- {{name}} ({{sub}}): {{amount}}\n{{/each}}{{/if}}' +
    '{{#if remainingText}}\nThe other {{remainingText}} of this payout is sent separately.\n{{/if}}\n' +
    'Bank transfers can take a working day or two to show up. If it hasn’t arrived by then, contact us with the reference above.\n\n' +
    'See your earnings: {{partnersUrl}}/earnings\n\n— Circls\n',
  sample: {
    preheader: '₹21,060 is on its way to your account · ref UTR451200987731',
    greetingName: 'Kabir',
    amountText: '₹21,060',
    periodLabel: '6 Oct – 12 Oct',
    rows: [
      { label: 'Week', value: noAutoLink('6 Oct – 12 Oct') },
      { label: 'Reference', value: 'UTR451200987731', mono: true },
    ],
    lines: [
      { name: 'Bandra Sports Club', sub: 'Venue bookings', amount: '₹12,480' },
      { name: 'Sunday 10K Social', sub: 'Event', amount: '₹6,980' },
      { name: 'Monthly Turf Pass', sub: 'Membership plan', amount: '₹1,600' },
    ],
    remainingText: '',
  },
};

// ── Pass ended (the organiser's copy) ────────────────────────────────────────
// Sent with the customer's `membership.ended`, from the same variables (see
// ./consumer.ts), plus greetingName and portalUrl (the plan's members in the
// partner portal). Settings → Notifications → Passes ending switches it off.

export const partnerMembershipEnded: EmailDesign = {
  key: 'partner.membership_ended',
  name: 'Circls · Partner: pass ended',
  msg91Slug: 'circls_partner_pass_ended',
  msg91ListedOnly: true,
  subject: 'Pass ended: {{customerName}} · {{planName}}',
  html: emailDocument({
    preheader: '{{customerName}} &middot; {{planName}} &middot; {{endLabel}} {{endedAt}}',
    pill: { tone: 'lilac', text: 'Pass ended' },
    headline: passEndedCase('A pass is all used up.', 'A pass ran out unused.', 'A member&rsquo;s pass has ended.'),
    intro:
      'Hi {{greetingName}} &mdash; ' +
      passEndedCase(
        `${strong('{{customerName}}')} has used all {{visitsText}} on their pass, so it has ended.`,
        `${strong('{{customerName}}')}&rsquo;s pass ran out before it was used.`,
        `${strong('{{customerName}}')}&rsquo;s pass has ended.`,
      ),
    card: cardHero('Member', '{{customerName}}') + cardRow('Pass', '{{planName}}') + passEndedRows,
    cta: { href: '{{portalUrl}}', label: 'See this plan&rsquo;s members', color: 'coral' },
    footnote: `You can switch these emails off in ${inlineLink('{{partnersUrl}}/settings/notifications', 'Settings &rarr; Notifications')}.`,
    signoff: 'time to win them back',
    footerReason: PARTNER_FOOTER_REASON('a member&rsquo;s pass ended on one of your plans'),
    footerLinks: PARTNER_FOOTER_LINKS,
  }),
  text:
    'Hi {{greetingName}},\n\n' +
    '{{partnerLine}}\n\n' +
    'Plan: {{planName}}\n' +
    '{{visitsLine}}' +
    '{{startLabel}}: {{startedAt}}\n' +
    '{{endLabel}}: {{endedAt}}\n\n' +
    'See this plan’s members:\n{{portalUrl}}\n\n' +
    'You can switch these emails off in Settings → Notifications.\n— Circls\n',
  sample: {
    usedUp: true,
    unused: false,
    greetingName: 'Kabir',
    customerName: 'Ananya Rao',
    tenantName: 'Bandra Sports Club',
    planName: 'Day Passes · 5-visit pass',
    partnerLine: 'Ananya Rao has used all 5 visits on their pass, so it has ended.',
    visitsText: '5 visits',
    visitsUsedText: '5 of 5',
    visitsLine: 'Visits used: 5 of 5\n',
    startLabel: 'Started',
    startedAt: noAutoLink('Mon 6 Oct, 5:30 PM'),
    endLabel: 'Ended',
    endedAt: noAutoLink('Sun 2 Nov, 11:59 PM'),
    portalUrl: 'https://partners.circls.app/memberships/0193a2b4-0000-7000-8000-000000071440',
  },
};
