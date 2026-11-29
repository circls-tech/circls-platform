import { describe, expect, it, vi } from 'vitest';

vi.mock('../../config/env.js', () => ({ env: { PARTNERS_BASE_URL: 'https://partners.circls.app/' } }));

const { partnerPortalUrl } = await import('./partner_links.js');

describe('partnerPortalUrl', () => {
  it('names the org on a portal page', () => {
    expect(partnerPortalUrl('t-1', '/events/e-1')).toBe('https://partners.circls.app/events/e-1?tenantId=t-1');
  });

  it('opens the org’s dashboard when no page is given', () => {
    expect(partnerPortalUrl('t-1')).toBe('https://partners.circls.app/dashboard?tenantId=t-1');
  });

  it('adds to a query the page already has, and accepts a path without its slash', () => {
    expect(partnerPortalUrl('t-1', '/check-in?code=abc')).toBe(
      'https://partners.circls.app/check-in?code=abc&tenantId=t-1',
    );
    expect(partnerPortalUrl('t-1', 'earnings')).toBe('https://partners.circls.app/earnings?tenantId=t-1');
  });
});
