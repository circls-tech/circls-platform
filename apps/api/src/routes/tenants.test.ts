import type { FastifyInstance } from 'fastify';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.mock('../lib/firebase_admin.js', () => ({
  verifyIdToken: vi.fn(async (token: string) => {
    const map: Record<string, Record<string, unknown>> = {
      owner: { uid: 'fbuid_owner', email: 'owner@x.com', email_verified: true },
      other: { uid: 'fbuid_other', email: 'other@x.com', email_verified: true },
      admin: { uid: 'fbuid_admin', email: 'admin@x.com', email_verified: true },
    };
    const u = map[token];
    if (!u) throw new Error('bad token');
    return u;
  }),
}));

const { closeDb, db } = await import('../db/client.js');
const { buildServer } = await import('../server.js');
const { __resetPlatformTenantCacheForTesting } = await import('../lib/authz/platform_tenant.js');
const { CURRENT_TERMS_VERSION } = await import('../lib/terms.js');

const runIntegration = Boolean(process.env.RUN_INTEGRATION);
const bearer = (t: string) => ({ authorization: `Bearer ${t}` });

describe.skipIf(!runIntegration)('tenants', () => {
  let app: FastifyInstance;
  let adminUserId: string;
  let platformTenantId: string;
  const SUFFIX = Date.now();
  const slug = `acme-${SUFFIX}`;
  const PLATFORM_SLUG = `circls-internal-test-tenants-${SUFFIX}`;
  let prevSlug: string | undefined;

  beforeAll(async () => {
    // Override the env slug so getPlatformTenantId() finds the seeded row.
    // Zod parses env at import time, so we mutate process.env directly here.
    prevSlug = process.env['CIRCLS_INTERNAL_TENANT_SLUG'];
    process.env['CIRCLS_INTERNAL_TENANT_SLUG'] = PLATFORM_SLUG;
    __resetPlatformTenantCacheForTesting();

    app = await buildServer();
    await app.ready();

    // Provision the admin user row
    const me = await app.inject({ method: 'GET', url: '/v1/me', headers: bearer('admin') });
    expect(me.statusCode).toBe(200);
    adminUserId = (me.json() as { id: string }).id;

    // Insert a platform tenant whose slug matches the env override above
    const ptRows = await db.execute<{ id: string }>(sql`
      INSERT INTO tenants (name, slug, is_platform, status, subscription_status)
      VALUES ('Circls', ${PLATFORM_SLUG}, TRUE, 'active', 'trial')
      RETURNING id
    `);
    platformTenantId = ((ptRows as unknown as { id: string }[])[0]!).id;

    // Make admin a manager of the platform tenant (manager has admin.tenants.read)
    await db.execute(sql`
      INSERT INTO tenant_members (tenant_id, user_id, role)
      VALUES (${platformTenantId}::uuid, ${adminUserId}::uuid, 'manager')
    `);
  });

  afterAll(async () => {
    if (platformTenantId) {
      await db.execute(sql`DELETE FROM tenant_members WHERE tenant_id = ${platformTenantId}::uuid`);
      await db.execute(sql`DELETE FROM tenants WHERE id = ${platformTenantId}::uuid`);
    }
    // Restore the env slug override and flush the cache.
    process.env['CIRCLS_INTERNAL_TENANT_SLUG'] = prevSlug ?? 'circls-internal';
    __resetPlatformTenantCacheForTesting();
    await app.close();
    await closeDb();
  });

  it('owner creates a tenant and is auto-made owner', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/v1/tenants',
      headers: bearer('owner'),
      payload: { name: 'Acme Sports', slug, country: 'India', acceptTerms: true },
    });
    expect(res.statusCode).toBe(200);
    const t = res.json();
    expect(t.slug).toBe(slug);
    expect(t.status).toBe('active');
    // Creation stamps acceptance of the current Terms for the org's region.
    expect(t.country).toBe('India');
    expect(t.termsRegion).toBe('IN');
    expect(t.termsVersion).toBeTruthy();
    expect(t.termsAcceptedAt).toBeTruthy();

    const mine = await app.inject({ method: 'GET', url: '/v1/me/tenants', headers: bearer('owner') });
    // Each organisation comes with the caller's own role in it.
    expect(mine.json()).toContainEqual(expect.objectContaining({ slug, myRole: 'owner' }));
  });

  it('isolates tenants per user (other user sees none of it)', async () => {
    const other = await app.inject({ method: 'GET', url: '/v1/me/tenants', headers: bearer('other') });
    expect(other.json().some((x: { slug: string }) => x.slug === slug)).toBe(false);
  });

  it('rejects a duplicate slug with 409 slug_taken', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/v1/tenants',
      headers: bearer('owner'),
      payload: { name: 'Dup', slug, country: 'India', acceptTerms: true },
    });
    expect(res.statusCode).toBe(409);
    expect(res.json().error.code).toBe('slug_taken');
  });

  it('rejects tenant creation without explicit terms acceptance', async () => {
    const noAccept = await app.inject({
      method: 'POST',
      url: '/v1/tenants',
      headers: bearer('owner'),
      payload: { name: 'No Terms Co', slug: `noterms-${SUFFIX}`, country: 'India' },
    });
    expect(noAccept.statusCode).toBe(400);

    const noCountry = await app.inject({
      method: 'POST',
      url: '/v1/tenants',
      headers: bearer('owner'),
      payload: { name: 'No Country Co', slug: `nocountry-${SUFFIX}`, acceptTerms: true },
    });
    expect(noCountry.statusCode).toBe(400);
  });

  it('US orgs sign the US terms document', async () => {
    const usSlug = `us-co-${SUFFIX}`;
    const res = await app.inject({
      method: 'POST',
      url: '/v1/tenants',
      headers: bearer('owner'),
      payload: { name: 'US Co', slug: usSlug, country: 'USA', acceptTerms: true },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().termsRegion).toBe('US');
    const usTenantId = res.json().id as string;
    await db.execute(sql`DELETE FROM tenant_members WHERE tenant_id = ${usTenantId}::uuid`);
    await db.execute(sql`DELETE FROM tenants WHERE id = ${usTenantId}::uuid`);
  });

  it('gates venue creation until an un-accepted org re-accepts the current terms', async () => {
    // A pre-terms org: created via the route, then acceptance wiped to simulate
    // an org that existed before the feature shipped.
    const legacySlug = `legacy-${SUFFIX}`;
    const created = await app.inject({
      method: 'POST',
      url: '/v1/tenants',
      headers: bearer('owner'),
      payload: { name: 'Legacy Co', slug: legacySlug, country: 'India', acceptTerms: true },
    });
    const legacyId = created.json().id as string;
    await db.execute(sql`
      UPDATE tenants
      SET terms_version = NULL, terms_region = NULL,
          terms_accepted_at = NULL, terms_accepted_by_user_id = NULL, country = NULL
      WHERE id = ${legacyId}::uuid
    `);

    const blocked = await app.inject({
      method: 'POST',
      url: `/v1/tenants/${legacyId}/venues`,
      headers: bearer('owner'),
      payload: { name: 'Blocked Venue' },
    });
    expect(blocked.statusCode).toBe(403);
    expect(blocked.json().error.code).toBe('terms_required');

    // Accepting without a country when the org has none is a 400 …
    const noCountry = await app.inject({
      method: 'POST',
      url: `/v1/tenants/${legacyId}/terms/accept`,
      headers: bearer('owner'),
      payload: { documentVersion: CURRENT_TERMS_VERSION },
    });
    expect(noCountry.statusCode).toBe(400);
    expect(noCountry.json().error.code).toBe('country_required');

    // … a stale version is a 409 …
    const stale = await app.inject({
      method: 'POST',
      url: `/v1/tenants/${legacyId}/terms/accept`,
      headers: bearer('owner'),
      payload: { version: 'obsolete-version', documentVersion: CURRENT_TERMS_VERSION, country: 'India' },
    });
    expect(stale.statusCode).toBe(409);
    expect(stale.json().error.code).toBe('terms_version_stale');

    // … as is a client that doesn't say which text it showed, or showed an
    // older one (an app build from before the Terms changed) …
    for (const payload of [
      { version: CURRENT_TERMS_VERSION, country: 'India' },
      { version: CURRENT_TERMS_VERSION, documentVersion: 'obsolete-version', country: 'India' },
    ]) {
      const unseen = await app.inject({
        method: 'POST',
        url: `/v1/tenants/${legacyId}/terms/accept`,
        headers: bearer('owner'),
        payload,
      });
      expect(unseen.statusCode).toBe(409);
      expect(unseen.json().error.code).toBe('terms_version_stale');
    }

    // … and a proper acceptance unblocks creation and backfills the country.
    const accepted = await app.inject({
      method: 'POST',
      url: `/v1/tenants/${legacyId}/terms/accept`,
      headers: bearer('owner'),
      payload: { documentVersion: CURRENT_TERMS_VERSION, country: 'India' },
    });
    expect(accepted.statusCode).toBe(200);
    expect(accepted.json().termsRegion).toBe('IN');
    expect(accepted.json().country).toBe('India');
    expect(accepted.json().termsAcceptedAt).toBeTruthy();

    const unblocked = await app.inject({
      method: 'POST',
      url: `/v1/tenants/${legacyId}/venues`,
      headers: bearer('owner'),
      payload: { name: 'Unblocked Venue' },
    });
    expect(unblocked.statusCode).toBe(200);

    await db.execute(sql`DELETE FROM audit_log WHERE tenant_id = ${legacyId}::uuid`);
    await db.execute(sql`DELETE FROM venues WHERE tenant_id = ${legacyId}::uuid`);
    await db.execute(sql`DELETE FROM tenant_members WHERE tenant_id = ${legacyId}::uuid`);
    await db.execute(sql`DELETE FROM tenants WHERE id = ${legacyId}::uuid`);
  });

  it("an org re-accepting is held to its own country's document", async () => {
    const created = await app.inject({
      method: 'POST',
      url: '/v1/tenants',
      headers: bearer('owner'),
      payload: { name: 'US Re-accept', slug: `us-reaccept-${SUFFIX}`, country: 'USA', acceptTerms: true },
    });
    const usId = created.json().id as string;
    // As after a Terms version bump.
    await db.execute(sql`UPDATE tenants SET terms_version = 'older-version' WHERE id = ${usId}::uuid`);

    const india = await app.inject({
      method: 'POST',
      url: `/v1/tenants/${usId}/terms/accept`,
      headers: bearer('owner'),
      payload: { documentVersion: CURRENT_TERMS_VERSION, country: 'India' },
    });
    expect(india.statusCode).toBe(409);
    expect(india.json().error.code).toBe('terms_region_mismatch');

    const own = await app.inject({
      method: 'POST',
      url: `/v1/tenants/${usId}/terms/accept`,
      headers: bearer('owner'),
      payload: { documentVersion: CURRENT_TERMS_VERSION },
    });
    expect(own.statusCode).toBe(200);
    expect(own.json().termsRegion).toBe('US');

    await db.execute(sql`DELETE FROM audit_log WHERE tenant_id = ${usId}::uuid`);
    await db.execute(sql`DELETE FROM tenant_members WHERE tenant_id = ${usId}::uuid`);
    await db.execute(sql`DELETE FROM tenants WHERE id = ${usId}::uuid`);
  });

  it('refuses to create an org from a client showing outdated Terms', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/v1/tenants',
      headers: bearer('owner'),
      payload: {
        name: 'Stale Co',
        slug: `stale-co-${SUFFIX}`,
        country: 'India',
        acceptTerms: true,
        documentVersion: 'obsolete-version',
      },
    });
    expect(res.statusCode).toBe(409);
    expect(res.json().error.code).toBe('terms_version_stale');
  });

  it('exposes the current terms version publicly', async () => {
    const res = await app.inject({ method: 'GET', url: '/v1/terms/current' });
    expect(res.statusCode).toBe(200);
    expect(typeof res.json().version).toBe('string');
  });

  it('GET /v1/tenants is admin-only (platform member gets 200, non-member gets 403)', async () => {
    const forbidden = await app.inject({ method: 'GET', url: '/v1/tenants', headers: bearer('owner') });
    expect(forbidden.statusCode).toBe(403);
    const ok = await app.inject({ method: 'GET', url: '/v1/tenants', headers: bearer('admin') });
    expect(ok.statusCode).toBe(200);
    expect(Array.isArray(ok.json())).toBe(true);
  });

  // ── An Owner deleting their own organisation ───────────────────────────────

  describe('deleting the organisation', () => {
    const delSlug = `del-${SUFFIX}`;
    let tenantId: string;
    let ownerUserId: string;
    let otherUserId: string;

    const del = (token: string) =>
      app.inject({ method: 'DELETE', url: `/v1/tenants/${tenantId}`, headers: bearer(token) });
    const check = (token: string) =>
      app.inject({ method: 'GET', url: `/v1/tenants/${tenantId}/deletion-check`, headers: bearer(token) });
    const myTenantIds = async (token: string) =>
      ((await app.inject({ method: 'GET', url: '/v1/me/tenants', headers: bearer(token) })).json() as { id: string }[]).map(
        (t) => t.id,
      );

    beforeAll(async () => {
      const created = await app.inject({
        method: 'POST',
        url: '/v1/tenants',
        headers: bearer('owner'),
        payload: { name: 'Delete Me Co', slug: delSlug, country: 'India', acceptTerms: true },
      });
      expect(created.statusCode).toBe(200);
      tenantId = (created.json() as { id: string }).id;
      ownerUserId = ((await app.inject({ method: 'GET', url: '/v1/me', headers: bearer('owner') })).json() as { id: string }).id;
      otherUserId = ((await app.inject({ method: 'GET', url: '/v1/me', headers: bearer('other') })).json() as { id: string }).id;
      await db.execute(sql`
        INSERT INTO tenant_members (tenant_id, user_id, role)
        VALUES (${tenantId}::uuid, ${otherUserId}::uuid, 'manager')
      `);
    });

    it('is an Owner\'s alone: a Manager and an outsider are refused', async () => {
      for (const res of [await del('other'), await check('other')]) {
        expect(res.statusCode).toBe(403);
        expect(res.json().error.code).toBe('forbidden_capability');
      }
      // A platform admin who is not a member uses the admin console instead.
      const outsider = await del('admin');
      expect(outsider.statusCode).toBe(403);
      expect(outsider.json().error.code).toBe('tenant_forbidden');
    });

    it('is refused while the organisation is active', async () => {
      const res = await del('owner');
      expect(res.statusCode).toBe(409);
      expect(res.json().error.code).toBe('tenant_not_suspended');
      expect(await myTenantIds('owner')).toContain(tenantId);
    });

    it('once suspended, the Owner can see what is on record and delete it', async () => {
      await db.execute(sql`UPDATE tenants SET status = 'suspended' WHERE id = ${tenantId}::uuid`);

      // Still not a Manager's, suspended or not.
      expect((await del('other')).statusCode).toBe(403);

      const counted = await check('owner');
      expect(counted.statusCode).toBe(200);
      expect(counted.json()).toMatchObject({ members: 2, venues: 0, bookings: 0, upcomingBookings: 0 });

      const res = await del('owner');
      expect(res.statusCode).toBe(200);
      const body = res.json() as Record<string, unknown>;
      expect(body['id']).toBe(tenantId);
      expect(body['deletedAt']).toBeTruthy();
      // The row itself (billing columns and all) is not handed back.
      expect(Object.keys(body).sort()).toEqual(['deletedAt', 'id']);

      // Gone from both members' lists, and neither can open it any more.
      expect(await myTenantIds('owner')).not.toContain(tenantId);
      expect(await myTenantIds('other')).not.toContain(tenantId);
      const again = await del('owner');
      expect(again.statusCode).toBe(403);
      expect(again.json().error.code).toBe('tenant_forbidden');

      const audit = (await db.execute<Record<string, unknown>>(sql`
        SELECT actor_user_id, before, after FROM audit_log
         WHERE tenant_id = ${tenantId}::uuid AND action = 'tenant.deleted'
      `)) as unknown as Record<string, unknown>[];
      expect(audit.length).toBe(1);
      expect(audit[0]!['actor_user_id']).toBe(ownerUserId);
      expect((audit[0]!['after'] as { by: string }).by).toBe('owner');
      expect((audit[0]!['before'] as { members: { userId: string }[] }).members.map((m) => m.userId).sort()).toEqual(
        [ownerUserId, otherUserId].sort(),
      );
    });
  });
});
