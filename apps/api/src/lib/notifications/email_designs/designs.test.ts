import { afterEach, describe, expect, it, vi } from 'vitest';
import { EMAIL_DESIGNS, getEmailDesign, renderDesign, renderEmail } from './index.js';
import { LOGO_URL } from './layout.js';

const shared = {
  consumerUrl: 'https://circls.app',
  partnersUrl: 'https://partners.circls.app',
  adminUrl: 'https://admin.circls.app',
  canReply: true,
};

describe('every design renders cleanly with its sample', () => {
  for (const design of EMAIL_DESIGNS) {
    it(`${design.key}`, () => {
      const out = renderDesign(design, { ...shared, ...design.sample });
      expect(out.subject.length).toBeGreaterThan(0);
      expect(out.subject).not.toMatch(/\{\{|\}\}/);
      expect(out.html.startsWith('<!doctype html>')).toBe(true);
      expect(out.html).not.toMatch(/\{\{|\}\}/);
      expect(out.html).toContain(LOGO_URL);
      expect(out.text).not.toMatch(/\{\{|\}\}/);
      // No URL left half-built by a missing base.
      expect(out.html).not.toMatch(/href="\/|href=""/);
    });
  }
});

describe('design content', () => {
  it('booking confirmation: details, total and link', () => {
    const d = getEmailDesign('booking.confirmed')!;
    const out = renderDesign(d, { ...shared, ...d.sample });
    expect(out.subject).toBe('You’re booked in — Bandra Sports Club, Sat 4 Oct');
    expect(out.html).toContain('Turf 2 · 5-a-side');
    expect(out.html).toContain('BK-8F2K-9QD4');
    expect(out.html).toContain('₹1,200');
    expect(out.text).toContain('Arena: Turf 2 · 5-a-side');
    expect(out.html).toContain('src="https://api.circls.app/v1/ticket-qr/sample-ticket-code.png"');
    expect(out.text).toContain('Entry code: sample-ticket-code');

    // A booking with no QR pass reads as it always did.
    const none = renderDesign(d, { ...shared, ...d.sample, ticketQr: undefined });
    expect(none.html).not.toContain('ticket-qr');
    expect(none.text).toContain('Total paid: ₹1,200\n\nView or manage your booking');
  });

  it('cancellation: three wordings, and the refund boxes', () => {
    const d = getEmailDesign('booking.cancelled')!;
    const base = { ...shared, ...d.sample, eventCancelled: false, organizerRefundPending: false };
    const byOrganizer = renderDesign(d, { ...shared, ...d.sample });
    expect(byOrganizer.html).toContain('This one&rsquo;s been called off.');
    expect(byOrganizer.html).toContain('About your refund');
    expect(byOrganizer.html).toContain('Refunds for a cancelled event are issued by');

    const byCustomer = renderDesign(d, { ...base, byCustomer: true, refundText: '₹798' });
    expect(byCustomer.html).toContain('as you asked');
    expect(byCustomer.html).toContain('Your refund is on its way');
    expect(byCustomer.html).toContain('Refund due');

    const byVenue = renderDesign(d, { ...base, refundText: '₹500', refundAtVenue: true });
    expect(byVenue.html).toContain('has cancelled your booking at');
    expect(byVenue.html).toContain('returned to you at the venue');
    expect(byVenue.html).not.toContain('About your refund');
  });

  it('listing needs changes: bullets, or a fallback when no reason was given', () => {
    const d = getEmailDesign('listing.rejected')!;
    const withFixes = renderDesign(d, { ...shared, ...d.sample });
    expect(withFixes.html).toContain('Add a meeting point');
    expect(withFixes.html).toContain('Questions? Just reply to this email.');
    const noFixes = renderDesign(d, { ...shared, ...d.sample, fixes: [], canReply: false });
    expect(noFixes.html).toContain('The reviewer didn&rsquo;t add details.');
    expect(noFixes.html).not.toContain('reply to this email');
  });

  it('payout sent: amount, reference and lines, and a note while more is to come', () => {
    const d = getEmailDesign('partner.payout_sent')!;
    const whole = renderDesign(d, { ...shared, ...d.sample });
    expect(whole.subject).toBe('Payout sent: ₹21,060 for 6 Oct – 12 Oct');
    expect(whole.html).toContain('UTR451200987731');
    expect(whole.html).toContain('Monthly Turf Pass');
    expect(whole.html).toContain('href="https://partners.circls.app/earnings"');
    expect(whole.html).toContain('reply to this email');
    expect(whole.html).not.toContain('The rest is on its way');
    expect(whole.text).toContain('- Sunday 10K Social (Event): ₹6,980');

    const part = renderDesign(d, { ...shared, ...d.sample, remainingText: '₹4,200', canReply: false });
    expect(part.html).toContain('The rest is on its way');
    expect(part.html).toContain('The other ₹4,200 of this payout');
    expect(part.html).toContain('report it from Partner help');
    expect(part.text).toContain('The other ₹4,200 of this payout is sent separately');

    // An old payout with no week or lines still reads cleanly.
    const bare = renderDesign(d, { ...shared, ...d.sample, periodLabel: '', lines: [] });
    expect(bare.subject).toBe('Payout sent: ₹21,060');
    expect(bare.html).not.toContain('What it covers');
    expect(bare.text).not.toContain('What it covers');
  });

  it('pass ended: three wordings for the member and the organiser, and the visits row', () => {
    const member = getEmailDesign('membership.ended')!;
    const partner = getEmailDesign('partner.membership_ended')!;

    const usedUp = renderDesign(member, { ...shared, ...member.sample });
    expect(usedUp.subject).toBe('Your pass has ended: Day Passes · 5-visit pass');
    expect(usedUp.html).toContain('That&rsquo;s all your visits.');
    expect(usedUp.html).toContain('you&rsquo;ve used all 5 visits on your pass with');
    expect(usedUp.html).toContain('Visits used');
    expect(usedUp.html).toContain('5 of 5');
    expect(usedUp.html).toContain('href="https://circls.app/memberships/0193a2b4-0000-7000-8000-000000071440"');
    // The plain-text alternative is what goes out until the design is switched on.
    expect(usedUp.text).toContain('Plan: Day Passes · 5-visit pass\nVisits used: 5 of 5\nStarted: Mon 6 Oct, 5:30 PM\nEnded: Sun 2 Nov, 11:59 PM\n');
    expect(usedUp.text).not.toContain('‌');

    // A plain pass whose time ran out: no visits row, the default wording.
    const plain = { usedUp: false, visitsText: '', visitsUsedText: '', visitsLine: '' };
    const ended = renderDesign(member, { ...shared, ...member.sample, ...plain });
    expect(ended.html).toContain('Your pass has ended.');
    expect(ended.html).not.toContain('Visits used');
    expect(ended.text).toContain('Plan: Day Passes · 5-visit pass\nStarted:');

    const unused = renderDesign(member, {
      ...shared,
      ...member.sample,
      ...plain,
      unused: true,
      startLabel: 'Bought',
      endLabel: 'Use by',
    });
    expect(unused.html).toContain('Your pass ran out.');
    expect(unused.html).toContain('ran out before it was used.');
    expect(unused.html).toContain('>Use by<');

    const toOrg = renderDesign(partner, { ...shared, ...partner.sample });
    expect(toOrg.subject).toBe('Pass ended: Ananya Rao · Day Passes · 5-visit pass');
    expect(toOrg.html).toContain('A pass is all used up.');
    expect(toOrg.html).toContain('has used all 5 visits on their pass');
    expect(toOrg.html).toContain('href="https://partners.circls.app/settings/notifications"');
    expect(toOrg.text).toContain('Hi Kabir,\n\nAnanya Rao has used all 5 visits on their pass, so it has ended.');
    const orgEnded = renderDesign(partner, { ...shared, ...partner.sample, ...plain });
    expect(orgEnded.html).toContain('A member&rsquo;s pass has ended.');
    const orgUnused = renderDesign(partner, { ...shared, ...partner.sample, ...plain, unused: true });
    expect(orgUnused.html).toContain('A pass ran out unused.');
  });

  it('escapes customer- and partner-supplied text in the HTML', () => {
    const d = getEmailDesign('partner.booking_confirmed')!;
    const out = renderDesign(d, { ...shared, ...d.sample, customerFirst: '<script>x</script>' });
    expect(out.html).not.toContain('<script>x</script>');
    expect(out.html).toContain('&lt;script&gt;');
  });

  it('each MSG91 slug is the one MSG91 derives from the design name', async () => {
    const { msg91SlugFromName } = await import('./index.js');
    for (const d of EMAIL_DESIGNS.filter((x) => x.msg91Slug)) {
      expect(d.msg91Slug).toBe(msg91SlugFromName(d.name));
    }
  });

  it('every MSG91 slug is unique and admin designs have none', () => {
    const slugs = EMAIL_DESIGNS.flatMap((d) => (d.msg91Slug ? [d.msg91Slug] : []));
    expect(new Set(slugs).size).toBe(slugs.length);
    expect(slugs).toHaveLength(9);
    for (const d of EMAIL_DESIGNS.filter((x) => x.key.startsWith('admin.'))) expect(d.msg91Slug).toBeUndefined();
  });

  it('renderEmail falls back to the plain template for keys without a design', () => {
    const out = renderEmail('tenant.invitation', {
      tenantName: 'Tigers Co',
      inviterName: 'Olivia',
      role: 'manager',
      inviteUrl: 'https://partners.circls.app/invite/x',
      expiresAtIso: '2026-11-01',
    });
    expect(out.html).toBeUndefined();
    expect(out.subject).toBe("You've been invited to join Tigers Co");
  });
});

describe('msg91TemplateId — a design uses its own template only once switched on', () => {
  afterEach(() => {
    vi.resetModules();
  });

  async function load(envValue: Record<string, unknown>) {
    vi.doMock('../../../config/env.js', () => ({ env: { MSG91_EMAIL_TEMPLATES: {}, MSG91_EMAIL_DESIGNS: [], ...envValue } }));
    return import('./index.js');
  }

  it('is off by default: every email uses the generic template', async () => {
    const { msg91TemplateId } = await load({});
    expect(msg91TemplateId('booking.confirmed')).toBeUndefined();
  });

  it('switches on per key, or all at once', async () => {
    let m = await load({ MSG91_EMAIL_DESIGNS: ['booking.confirmed'] });
    expect(m.msg91TemplateId('booking.confirmed')).toBe('circls_booking_confirmed');
    expect(m.msg91TemplateId('listing.approved')).toBeUndefined();
    vi.resetModules();
    m = await load({ MSG91_EMAIL_DESIGNS: ['all'] });
    expect(m.msg91TemplateId('listing.approved')).toBe('circls_partner_listing_approved');
    // Admin designs never have an MSG91 template of their own.
    expect(m.msg91TemplateId('admin.org_signup')).toBeUndefined();
  });

  it('"all" leaves a listed-only design on the generic template until its key is named', async () => {
    let m = await load({ MSG91_EMAIL_DESIGNS: ['all'] });
    expect(m.msg91TemplateId('partner.payout_sent')).toBeUndefined();
    expect(m.msg91TemplateId('membership.ended')).toBeUndefined();
    expect(m.msg91TemplateId('partner.membership_ended')).toBeUndefined();
    expect(m.msg91TemplateId('booking.confirmed')).toBe('circls_booking_confirmed');
    vi.resetModules();
    m = await load({ MSG91_EMAIL_DESIGNS: ['all', 'partner.payout_sent', 'membership.ended'] });
    expect(m.msg91TemplateId('partner.payout_sent')).toBe('circls_partner_payout_sent');
    expect(m.msg91TemplateId('membership.ended')).toBe('circls_pass_ended');
    // Each listed-only design is switched on by its own key.
    expect(m.msg91TemplateId('partner.membership_ended')).toBeUndefined();
  });

  it('an explicit slug mapping wins and counts as switched on', async () => {
    const { msg91TemplateId } = await load({ MSG91_EMAIL_TEMPLATES: { 'booking.confirmed': 'my_slug' } });
    expect(msg91TemplateId('booking.confirmed')).toBe('my_slug');
  });
});
