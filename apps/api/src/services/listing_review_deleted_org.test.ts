import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const { closeDb, db, pingDb } = await import('../db/client.js');
const { tenants, users } = await import('../db/schema/index.js');
const { sql } = await import('drizzle-orm');
const { approveListing, rejectListing } = await import('./listing_service.js');
const { createMembership } = await import('./memberships_service.js');

const runIntegration = Boolean(process.env.RUN_INTEGRATION);

/*
 * The review queue leaves a deleted organisation's listings out. This is the
 * other door: an admin who still has a link to one must not be able to put it
 * live, or reject it, either.
 */
describe.skipIf(!runIntegration)('reviewing a deleted organisation’s listing', () => {
  let tenantId: string;
  let actorUserId: string;
  let planId: string;

  beforeAll(async () => {
    await pingDb();
    const stamp = Date.now();
    const [t] = await db.insert(tenants).values({ name: 'Gone Co', slug: `goneco-${stamp}` }).returning();
    tenantId = t!.id;
    const [u] = await db
      .insert(users)
      .values({ firebaseUid: `gone-fb-${stamp}`, email: `gone-${stamp}@x.com` })
      .returning();
    actorUserId = u!.id;
    const plan = await createMembership({
      tenantId,
      actorUserId,
      name: `Awaiting review ${stamp}`,
      pricePaise: 0,
      durationDays: 30,
    });
    planId = plan.id;
    expect(plan.status).toBe('pending_review');
    await db.execute(sql`
      update tenants set status = 'suspended', deleted_at = now() where id = ${tenantId}::uuid
    `);
  });

  afterAll(async () => {
    await closeDb();
  });

  const statusOf = async () =>
    ((await db.execute(sql`select status from memberships where id = ${planId}::uuid`)) as unknown as {
      status: string;
    }[])[0]!.status;

  it('refuses to approve it', async () => {
    await expect(approveListing({ type: 'membership', id: planId, actorUserId })).rejects.toMatchObject({
      code: 'tenant_deleted',
    });
    expect(await statusOf()).toBe('pending_review');
  });

  it('refuses to reject it', async () => {
    await expect(
      rejectListing({ type: 'membership', id: planId, actorUserId, reason: 'Too late' }),
    ).rejects.toMatchObject({ code: 'tenant_deleted' });
    expect(await statusOf()).toBe('pending_review');
  });
});
