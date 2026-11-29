import type { FastifyPluginAsync } from 'fastify';
import { and, desc, eq, inArray, isNotNull, isNull, lt, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../db/client.js';
import {
  events,
  memberships,
  membershipTiers,
  tenantMembers,
  tenants,
  users,
  venues,
} from '../db/schema/index.js';
import { AUTO_APPROVE_ASPECTS, resolveAutoApprove } from '../db/schema/tenants.js';
import { writeAudit } from '../lib/audit.js';
import { getPlatformTenantId } from '../lib/authz/platform_tenant.js';
import { BadRequest, NotFound } from '../lib/errors.js';
import { currencyForCountry } from '../lib/gateway.js';
import { getPlatformRevenue, getTenantItemRevenue } from '../services/revenue_service.js';
import {
  assertTenantNotDeleted,
  deleteSuspendedTenant,
  getTenantDeletionCheck,
  type TenantDeletionCheck,
} from '../services/tenant_deletion_service.js';
import { consumerLinks } from '../services/consumer_links.js';
import { MEMBERSHIP_SHELF_STATUSES, VENUE_SHELF_STATUSES } from '../services/listing_shelves.js';
import { salesCountSql, salesLedgerSql } from '../services/sales_ledger.js';
import {
  countEventsChargingCommission,
  dayIn,
  resolveCommissionWaiver,
  waiverBasis,
  waiverColumnsSql,
  waiverFromRow,
  type CommissionWaiver,
} from '../services/commission_waiver.js';
import { assertCap } from '../middleware/require_cap.js';
import { requireAuth } from '../middleware/require_auth.js';
import { currentUser } from '../middleware/current_user.js';
import { requireTenantMembership } from '../middleware/tenant_context.js';

/**
 * Platform-admin tenant management. Mounted under /v1/admin/tenants and
 * /v1/admin/stats. Every endpoint is gated via assertCap + getPlatformTenantId.
 * Suspend/reactivate/delete write to audit_log with action='tenant.*';
 * audit rows carry tenantId so they also surface in the tenant-scoped log.
 *
 * Deleting is a tombstone (tenants.deleted_at), offered for suspended
 * organisations only: the org's records stay, its team and every other way
 * into it go, and it leaves the lists unless `status=deleted` asks for it.
 * The rules live in services/tenant_deletion_service.ts, which the org's own
 * Owners reach too (DELETE /v1/tenants/:id).
 */

interface AdminTenantListItem {
  id: string;
  name: string;
  slug: string;
  status: string;
  subscriptionStatus: string;
  createdAt: string;
  /** When a platform admin deleted it (ISO-8601); null for a live org. */
  deletedAt: string | null;
  /** What the org sold in the last 30 days (sales_ledger.ts): tickets for an
   *  event, one per court booking or plan, free plan sign-ups included. */
  sales30d: number;
  commissionWaiver: CommissionWaiver;
}

interface AdminTenantListPage {
  rows: AdminTenantListItem[];
  nextCursor: string | null;
}

function encodeCursor(createdAt: string, id: string): string {
  return `${createdAt}|${id}`;
}
/** A string value out of a legacy `address_json` blob, or null. */
function stringField(blob: Record<string, unknown> | null, key: string): string | null {
  const v = blob?.[key];
  return typeof v === 'string' && v.trim() !== '' ? v : null;
}

function decodeCursor(cursor: string): { ts: string; id: string } | null {
  const idx = cursor.lastIndexOf('|');
  if (idx === -1) return null;
  const ts = cursor.slice(0, idx);
  const id = cursor.slice(idx + 1);
  if (!ts || !id) return null;
  return { ts, id };
}

/**
 * `status` defaults to 'active' so suspended orgs stay out of the way until
 * they're asked for. Deleted orgs are in none of active / suspended / all;
 * only 'deleted' lists them. `minSales30d` filters the sales column; that is a
 * correlated subquery in the SELECT list, so it can't be filtered in the same
 * WHERE and is applied to a wrapping query instead.
 * `sort` only offers created-at, which is what the keyset cursor is built on.
 */
const listQuerySchema = z.object({
  cursor: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(200).optional(),
  q: z.string().min(1).max(200).optional(),
  status: z.enum(['active', 'suspended', 'all', 'deleted']).optional(),
  minSales30d: z.coerce.number().int().min(0).optional(),
  sort: z.enum(['created_desc', 'created_asc']).optional(),
});

const tenantIdParamSchema = z.object({ id: z.string().uuid() });

const bps = z.number().int().min(0).max(10_000);

/** A real calendar day as YYYY-MM-DD (rejects 2026-02-31). The refine still
 *  runs when the regex fails, so it must not throw on garbage. */
const isoDay = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine(
    (d) => {
      const ms = Date.parse(`${d}T00:00:00Z`);
      return !Number.isNaN(ms) && new Date(ms).toISOString().slice(0, 10) === d;
    },
    { message: 'Not a calendar date' },
  );

/** Cursor pagination only — unlike the tenants list there is no `q` search. */
const eventsListQuerySchema = z.object({
  cursor: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(200).optional(),
  /**
   * 'active' (the default) is what an org still has in flight: draft, awaiting
   * review or live, and not archived — the Billing tab's view. The other three
   * mirror the partner portal's event shelves: 'unarchived' is everything the
   * partner still sees on their working list (any status, not archived),
   * 'archived' is their archive shelf, and 'all' is both.
   */
  scope: z.enum(['active', 'unarchived', 'archived', 'all']).optional(),
});

/**
 * Venue shelves, as the partner portal splits them: 'active' is live and
 * awaiting review, 'closed' is what the partner closed (`suspended`) plus what
 * Circls rejected — neither is on the consumer portal.
 */
const venuesListQuerySchema = z.object({
  shelf: z.enum(['active', 'closed', 'all']).optional(),
});

/** Membership shelves: 'active' is live and awaiting review; 'inactive' is
 *  what the partner switched off plus what Circls rejected. */
const membershipsListQuerySchema = z.object({
  shelf: z.enum(['active', 'inactive', 'all']).optional(),
});

// The tabs fold rejected into closed / inactive (listing_shelves.ts).
const VENUE_STATUS_BY_SHELF = {
  active: VENUE_SHELF_STATUSES.active,
  closed: [...VENUE_SHELF_STATUSES.closed, ...VENUE_SHELF_STATUSES.rejected],
} as const;

const MEMBERSHIP_STATUS_BY_SHELF = {
  active: MEMBERSHIP_SHELF_STATUSES.active,
  inactive: [...MEMBERSHIP_SHELF_STATUSES.inactive, ...MEMBERSHIP_SHELF_STATUSES.rejected],
} as const;

/** All-optional patch of the tenant billing knobs; must not be empty. */
const tenantBillingBodySchema = z
  .object({
    commissionBps: bps.optional(),
    consumerCommissionBps: bps.optional(),
    customerFeeShareBps: bps.optional(),
    orgFeeShareBps: bps.optional(),
    advancePayoutBps: bps.optional(),
    // Commission-free period overrides; null = back to the default (first paid
    // booking / start + 3 months / not decided). See commission_waiver.ts.
    commissionWaiverStartsOn: isoDay.nullable().optional(),
    commissionWaiverEndsOn: isoDay.nullable().optional(),
    commissionAfterWaiverBps: bps.nullable().optional(),
  })
  .refine((o) => Object.values(o).some((v) => v !== undefined), { message: 'Empty patch' });

/** Per-event overrides: explicit null clears the override (inherit the
 *  tenant's rate); 0 is a real "disabled for this event" override. */
const eventBillingBodySchema = z
  .object({
    partnerCommissionBps: bps.nullable().optional(),
    consumerCommissionBps: bps.nullable().optional(),
    advancePayoutBps: bps.nullable().optional(),
  })
  .refine((o) => Object.values(o).some((v) => v !== undefined), { message: 'Empty patch' });

/** The admin-editable billing fields, for audit before/after blobs. */
function billingFields(t: {
  commissionBps: number;
  consumerCommissionBps: number;
  customerFeeShareBps: number;
  orgFeeShareBps: number;
  advancePayoutBps: number;
  commissionWaiverStartsOn: string | null;
  commissionWaiverEndsOn: string | null;
  commissionAfterWaiverBps: number | null;
}): Record<string, number | string | null> {
  return {
    commissionBps: t.commissionBps,
    consumerCommissionBps: t.consumerCommissionBps,
    customerFeeShareBps: t.customerFeeShareBps,
    orgFeeShareBps: t.orgFeeShareBps,
    advancePayoutBps: t.advancePayoutBps,
    commissionWaiverStartsOn: t.commissionWaiverStartsOn,
    commissionWaiverEndsOn: t.commissionWaiverEndsOn,
    commissionAfterWaiverBps: t.commissionAfterWaiverBps,
  };
}

export const adminTenantRoutes: FastifyPluginAsync = async (app) => {
  // ── GET /v1/admin/tenants — paginated list with counts ─────────────────────
  app.get(
    '/v1/admin/tenants',
    { preHandler: requireAuth },
    async (req): Promise<AdminTenantListPage> => {
      const user = await currentUser(req);
      const platformTenantId = await getPlatformTenantId();
      const ctx = await requireTenantMembership(user.id, platformTenantId);
      assertCap(ctx, 'admin.tenants.read');

      const parsed = listQuerySchema.safeParse(req.query);
      if (!parsed.success) {
        throw new BadRequest('Invalid query parameters', 'bad_request', { issues: parsed.error.issues });
      }
      const limit = Math.min(parsed.data.limit ?? 50, 200);
      const fetchLimit = limit + 1;

      const ascending = parsed.data.sort === 'created_asc';
      const status = parsed.data.status ?? 'active';

      const conditions: ReturnType<typeof sql>[] = [sql`1=1`];
      if (status === 'deleted') {
        conditions.push(sql`t.deleted_at is not null`);
      } else {
        conditions.push(sql`t.deleted_at is null`);
        if (status !== 'all') {
          conditions.push(sql`t.status = ${status}::tenant_status`);
        }
      }
      if (parsed.data.q) {
        const like = `%${parsed.data.q.toLowerCase()}%`;
        conditions.push(sql`(lower(t.name) like ${like} or lower(t.slug) like ${like})`);
      }
      if (parsed.data.cursor) {
        const decoded = decodeCursor(parsed.data.cursor);
        if (decoded) {
          // The keyset comparison has to follow the sort direction, or paging
          // an ascending list walks backwards and repeats the first page.
          conditions.push(
            ascending
              ? sql`(t.created_at, t.id) > (${decoded.ts}::timestamptz, ${decoded.id}::uuid)`
              : sql`(t.created_at, t.id) < (${decoded.ts}::timestamptz, ${decoded.id}::uuid)`,
          );
        }
      }
      const whereClause = conditions.reduce((acc, c) => sql`${acc} AND ${c}`);

      // Filters on the computed count; applied outside the inner select
      // because a correlated subquery alias isn't visible to its own WHERE.
      const countConditions: ReturnType<typeof sql>[] = [sql`1=1`];
      if (parsed.data.minSales30d !== undefined) {
        countConditions.push(sql`s.sales_30d >= ${parsed.data.minSales30d}`);
      }
      const countClause = countConditions.reduce((acc, c) => sql`${acc} AND ${c}`);

      // Direction is chosen from a closed set, never interpolated user input.
      const orderClause = ascending
        ? sql`s.created_at ASC, s.id ASC`
        : sql`s.created_at DESC, s.id DESC`;

      const rawRows = await db.execute<Record<string, unknown>>(sql`
        SELECT * FROM (
          SELECT
            t.id,
            t.name,
            t.slug,
            t.status,
            t.subscription_status,
            t.created_at,
            t.deleted_at,
            -- Cursor timestamp at full microsecond precision. Going through a JS
            -- Date truncates to milliseconds, which makes the keyset comparison
            -- match the row it was built from and re-serve it as the next page.
            to_char(t.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')     AS created_at_cursor,
            ${salesCountSql({ tenantId: sql`t.id`, since: sql`now() - interval '30 days'` })} AS sales_30d,
            ${waiverColumnsSql()}
          FROM tenants t
          WHERE ${whereClause}
        ) s
        WHERE ${countClause}
        ORDER BY ${orderClause}
        LIMIT ${fetchLimit}
      `);

      const rows = rawRows as unknown as Record<string, unknown>[];
      const hasMore = rows.length > limit;
      const pageRows = hasMore ? rows.slice(0, limit) : rows;

      const items: AdminTenantListItem[] = pageRows.map((r) => ({
        id: r['id'] as string,
        name: r['name'] as string,
        slug: r['slug'] as string,
        status: r['status'] as string,
        subscriptionStatus: r['subscription_status'] as string,
        createdAt: new Date(r['created_at'] as string).toISOString(),
        deletedAt: r['deleted_at'] ? new Date(r['deleted_at'] as string).toISOString() : null,
        sales30d: Number(r['sales_30d'] ?? 0),
        commissionWaiver: waiverFromRow(r),
      }));

      let nextCursor: string | null = null;
      if (hasMore && pageRows.length > 0) {
        const last = pageRows[pageRows.length - 1]!;
        nextCursor = encodeCursor(
          // Full-precision value straight from Postgres, not a JS Date.
          last['created_at_cursor'] as string,
          last['id'] as string,
        );
      }
      return { rows: items, nextCursor };
    },
  );

  // ── GET /v1/admin/tenants/:id — detail + members ───────────────────────────
  app.get(
    '/v1/admin/tenants/:id',
    { preHandler: requireAuth },
    async (req) => {
      const user = await currentUser(req);
      const platformTenantId = await getPlatformTenantId();
      const ctx = await requireTenantMembership(user.id, platformTenantId);
      assertCap(ctx, 'admin.tenants.read');

      const parsed = tenantIdParamSchema.safeParse(req.params);
      if (!parsed.success) {
        throw new BadRequest('Invalid tenant id', 'bad_request', { issues: parsed.error.issues });
      }
      const { id } = parsed.data;
      const tenant = await db.query.tenants.findFirst({ where: eq(tenants.id, id) });
      if (!tenant) throw new NotFound('Tenant not found', 'tenant_not_found');

      const membersQuery = db
        .select({
          userId: tenantMembers.userId,
          role: tenantMembers.role,
          createdAt: tenantMembers.createdAt,
          email: users.email,
          phoneE164: users.phoneE164,
          displayName: users.displayName,
        })
        .from(tenantMembers)
        .innerJoin(users, eq(users.id, tenantMembers.userId))
        .where(eq(tenantMembers.tenantId, id));
      // The waiver resolves from the row already in hand plus its derived
      // inputs; all three reads are independent.
      const [memberRows, basis, eventsChargingCommission] = await Promise.all([
        membersQuery,
        waiverBasis(id),
        countEventsChargingCommission(id),
      ]);

      return {
        tenant: { ...tenant, autoApprove: resolveAutoApprove(tenant.autoApprove) },
        commissionWaiver: resolveCommissionWaiver({
          startsOn: tenant.commissionWaiverStartsOn,
          endsOn: tenant.commissionWaiverEndsOn,
          afterWaiverBps: tenant.commissionAfterWaiverBps,
          ...basis,
        }),
        // In-flight events overriding partner commission above 0% — the
        // Billing tab warns about them while the period is active.
        eventsChargingCommission,
        members: memberRows.map((m) => ({
          userId: m.userId,
          role: m.role,
          email: m.email,
          phoneE164: m.phoneE164,
          displayName: m.displayName,
          createdAt: m.createdAt ? new Date(m.createdAt as unknown as string).toISOString() : null,
        })),
      };
    },
  );

  // ── POST /v1/admin/tenants/:id/suspend ─────────────────────────────────────
  app.post(
    '/v1/admin/tenants/:id/suspend',
    { preHandler: requireAuth },
    async (req) => {
      const user = await currentUser(req);
      const platformTenantId = await getPlatformTenantId();
      const ctx = await requireTenantMembership(user.id, platformTenantId);
      assertCap(ctx, 'admin.tenants.suspend');

      const parsed = tenantIdParamSchema.safeParse(req.params);
      if (!parsed.success) {
        throw new BadRequest('Invalid tenant id', 'bad_request', { issues: parsed.error.issues });
      }
      const { id } = parsed.data;
      const actorUserId = user.id;

      return db.transaction(async (tx) => {
        // Locked, as the delete locks it: read unlocked, a delete could
        // commit between this check and the write below.
        const [before] = await tx.select().from(tenants).where(eq(tenants.id, id)).limit(1).for('update');
        if (!before) throw new NotFound('Tenant not found', 'tenant_not_found');
        assertTenantNotDeleted(before);

        const [after] = await tx
          .update(tenants)
          .set({ status: 'suspended' })
          .where(eq(tenants.id, id))
          .returning();
        if (!after) throw new NotFound('Tenant not found', 'tenant_not_found');

        await writeAudit(
          tx,
          { tenantId: id, actorUserId },
          'tenant.suspended',
          'tenant',
          id,
          { status: before.status },
          { status: after.status },
        );
        return after;
      });
    },
  );

  // ── POST /v1/admin/tenants/:id/reactivate ──────────────────────────────────
  app.post(
    '/v1/admin/tenants/:id/reactivate',
    { preHandler: requireAuth },
    async (req) => {
      const user = await currentUser(req);
      const platformTenantId = await getPlatformTenantId();
      const ctx = await requireTenantMembership(user.id, platformTenantId);
      assertCap(ctx, 'admin.tenants.suspend');

      const parsed = tenantIdParamSchema.safeParse(req.params);
      if (!parsed.success) {
        throw new BadRequest('Invalid tenant id', 'bad_request', { issues: parsed.error.issues });
      }
      const { id } = parsed.data;
      const actorUserId = user.id;

      return db.transaction(async (tx) => {
        // Locked, as the delete locks it: read unlocked, a delete could
        // commit between this check and the write below.
        const [before] = await tx.select().from(tenants).where(eq(tenants.id, id)).limit(1).for('update');
        if (!before) throw new NotFound('Tenant not found', 'tenant_not_found');
        // Reactivating a deleted org would put its listings back in front of
        // customers with nobody left to run them.
        assertTenantNotDeleted(before);

        const [after] = await tx
          .update(tenants)
          .set({ status: 'active' })
          .where(eq(tenants.id, id))
          .returning();
        if (!after) throw new NotFound('Tenant not found', 'tenant_not_found');

        await writeAudit(
          tx,
          { tenantId: id, actorUserId },
          'tenant.reactivated',
          'tenant',
          id,
          { status: before.status },
          { status: after.status },
        );
        return after;
      });
    },
  );

  // ── GET /v1/admin/tenants/:id/deletion-check — what a delete would leave ───
  // Read when the admin opens the Delete panel, so the confirmation can say
  // what is on record and who is still holding a booking or a membership.
  app.get(
    '/v1/admin/tenants/:id/deletion-check',
    { preHandler: requireAuth },
    async (req): Promise<TenantDeletionCheck> => {
      const user = await currentUser(req);
      const platformTenantId = await getPlatformTenantId();
      const ctx = await requireTenantMembership(user.id, platformTenantId);
      assertCap(ctx, 'admin.tenants.delete');

      const parsed = tenantIdParamSchema.safeParse(req.params);
      if (!parsed.success) {
        throw new BadRequest('Invalid tenant id', 'bad_request', { issues: parsed.error.issues });
      }
      const { id } = parsed.data;

      const check = await getTenantDeletionCheck(id);
      if (!check) throw new NotFound('Tenant not found', 'tenant_not_found');
      return check;
    },
  );

  // ── DELETE /v1/admin/tenants/:id — delete a suspended organisation ─────────
  // A tombstone, not a purge, and suspended first, deliberately: see
  // services/tenant_deletion_service.ts for what stays and what goes.
  app.delete(
    '/v1/admin/tenants/:id',
    { preHandler: requireAuth },
    async (req) => {
      const user = await currentUser(req);
      const platformTenantId = await getPlatformTenantId();
      const ctx = await requireTenantMembership(user.id, platformTenantId);
      assertCap(ctx, 'admin.tenants.delete');

      const parsed = tenantIdParamSchema.safeParse(req.params);
      if (!parsed.success) {
        throw new BadRequest('Invalid tenant id', 'bad_request', { issues: parsed.error.issues });
      }
      return deleteSuspendedTenant(parsed.data.id, user.id, 'circls');
    },
  );

  app.patch('/v1/admin/tenants/:id/listing-approval', { preHandler: requireAuth }, async (req) => {
    const user = await currentUser(req);
    const platformTenantId = await getPlatformTenantId();
    const ctx = await requireTenantMembership(user.id, platformTenantId);
    assertCap(ctx, 'admin.tenants.suspend');

    const params = tenantIdParamSchema.safeParse(req.params);
    if (!params.success) {
      throw new BadRequest('Invalid tenant id', 'bad_request', { issues: params.error.issues });
    }
    // One key per aspect the admin ticked or unticked; the rest keep their
    // value. The row stores the full resolved blob so a later read needs no
    // merge, and the audit row shows every aspect before and after.
    const body = z
      .object({
        venues: z.boolean().optional(),
        events: z.boolean().optional(),
        memberships: z.boolean().optional(),
        changes: z.boolean().optional(),
      })
      .strict()
      .refine((patch) => Object.keys(patch).length > 0, { message: 'Nothing to change' })
      .safeParse(req.body);
    if (!body.success) {
      throw new BadRequest('Invalid listing approval patch', 'bad_request', { issues: body.error.issues });
    }
    const { id } = params.data;
    return db.transaction(async (tx) => {
      const [before] = await tx.select().from(tenants).where(eq(tenants.id, id)).limit(1).for('update');
      if (!before) throw new NotFound('Tenant not found', 'tenant_not_found');
      assertTenantNotDeleted(before);
      const previous = resolveAutoApprove(before.autoApprove);
      const next = { ...previous };
      for (const aspect of AUTO_APPROVE_ASPECTS) {
        const value = body.data[aspect];
        if (value !== undefined) next[aspect] = value;
      }
      const [after] = await tx.update(tenants).set({ autoApprove: next }).where(eq(tenants.id, id)).returning();
      const autoApprove = resolveAutoApprove(after!.autoApprove);
      await writeAudit(
        tx,
        { tenantId: id, actorUserId: user.id },
        'tenant.listing_approval_updated',
        'tenant',
        id,
        { autoApprove: previous },
        { autoApprove },
      );
      return { autoApprove };
    });
  });

  // ── PATCH /v1/admin/tenants/:id/catalog — hide from consumers ──────────────
  // Takes an org off everything consumers see while it keeps working for its
  // members: App Review demo and internal test orgs. Same cap as suspend.
  app.patch(
    '/v1/admin/tenants/:id/catalog',
    { preHandler: requireAuth },
    async (req) => {
      const user = await currentUser(req);
      const platformTenantId = await getPlatformTenantId();
      const ctx = await requireTenantMembership(user.id, platformTenantId);
      assertCap(ctx, 'admin.tenants.suspend');

      const params = tenantIdParamSchema.safeParse(req.params);
      if (!params.success) {
        throw new BadRequest('Invalid tenant id', 'bad_request', { issues: params.error.issues });
      }
      const body = z.object({ hiddenFromCatalog: z.boolean() }).safeParse(req.body);
      if (!body.success) {
        throw new BadRequest('Invalid catalog patch', 'bad_request', { issues: body.error.issues });
      }
      const { id } = params.data;

      return db.transaction(async (tx) => {
        // Locked, as the delete locks it: read unlocked, a delete could
        // commit between this check and the write below.
        const [before] = await tx.select().from(tenants).where(eq(tenants.id, id)).limit(1).for('update');
        if (!before) throw new NotFound('Tenant not found', 'tenant_not_found');
        assertTenantNotDeleted(before);

        const [after] = await tx
          .update(tenants)
          .set({ hiddenFromCatalog: body.data.hiddenFromCatalog })
          .where(eq(tenants.id, id))
          .returning();
        if (!after) throw new NotFound('Tenant not found', 'tenant_not_found');

        await writeAudit(
          tx,
          { tenantId: id, actorUserId: user.id },
          'tenant.catalog_visibility_changed',
          'tenant',
          id,
          { hiddenFromCatalog: before.hiddenFromCatalog },
          { hiddenFromCatalog: after.hiddenFromCatalog },
        );
        return after;
      });
    },
  );

  // ── PATCH /v1/admin/tenants/:id/billing — edit the billing knobs ───────────
  app.patch(
    '/v1/admin/tenants/:id/billing',
    { preHandler: requireAuth },
    async (req) => {
      const user = await currentUser(req);
      const platformTenantId = await getPlatformTenantId();
      const ctx = await requireTenantMembership(user.id, platformTenantId);
      assertCap(ctx, 'admin.tenants.billing');

      const params = tenantIdParamSchema.safeParse(req.params);
      if (!params.success) {
        throw new BadRequest('Invalid tenant id', 'bad_request', { issues: params.error.issues });
      }
      const body = tenantBillingBodySchema.safeParse(req.body);
      if (!body.success) {
        throw new BadRequest('Invalid billing patch', 'bad_request', { issues: body.error.issues });
      }
      const { id } = params.data;
      const patch = body.data;

      return db.transaction(async (tx) => {
        // Locked, as the delete locks it: read unlocked, a delete could
        // commit between this check and the write below.
        const [before] = await tx.select().from(tenants).where(eq(tenants.id, id)).limit(1).for('update');
        if (!before) throw new NotFound('Tenant not found', 'tenant_not_found');

        // Validate the MERGED fee split so a partial patch can't sneak past
        // 100% (the DB CHECK is the backstop).
        const mergedCustomer = patch.customerFeeShareBps ?? before.customerFeeShareBps;
        const mergedOrg = patch.orgFeeShareBps ?? before.orgFeeShareBps;
        if (mergedCustomer + mergedOrg > 10_000) {
          throw new BadRequest(
            'Customer + org gateway-fee shares exceed 100%',
            'fee_share_split_exceeds_total',
            { customerFeeShareBps: mergedCustomer, orgFeeShareBps: mergedOrg },
          );
        }
        // Same for the waiver dates: compare the merged end with the start the
        // period will actually have — the set one, else the first paid
        // booking. Before any paid booking there is no start to check against.
        const mergedStart =
          patch.commissionWaiverStartsOn !== undefined
            ? patch.commissionWaiverStartsOn
            : before.commissionWaiverStartsOn;
        const mergedEnd =
          patch.commissionWaiverEndsOn !== undefined
            ? patch.commissionWaiverEndsOn
            : before.commissionWaiverEndsOn;
        if (mergedEnd !== null) {
          let effectiveStart = mergedStart;
          if (effectiveStart === null) {
            const basis = await waiverBasis(id, tx);
            effectiveStart = basis.firstPaidAt ? dayIn(basis.tz, basis.firstPaidAt) : null;
          }
          if (effectiveStart !== null && mergedEnd < effectiveStart) {
            throw new BadRequest(
              'The commission-free period must end on or after its start',
              'commission_waiver_ends_before_start',
              { startsOn: effectiveStart, commissionWaiverEndsOn: mergedEnd },
            );
          }
        }

        const [after] = await tx
          .update(tenants)
          .set({
            ...(patch.commissionBps !== undefined ? { commissionBps: patch.commissionBps } : {}),
            ...(patch.consumerCommissionBps !== undefined
              ? { consumerCommissionBps: patch.consumerCommissionBps }
              : {}),
            ...(patch.customerFeeShareBps !== undefined
              ? { customerFeeShareBps: patch.customerFeeShareBps }
              : {}),
            ...(patch.orgFeeShareBps !== undefined ? { orgFeeShareBps: patch.orgFeeShareBps } : {}),
            ...(patch.advancePayoutBps !== undefined
              ? { advancePayoutBps: patch.advancePayoutBps }
              : {}),
            ...(patch.commissionWaiverStartsOn !== undefined
              ? { commissionWaiverStartsOn: patch.commissionWaiverStartsOn }
              : {}),
            ...(patch.commissionWaiverEndsOn !== undefined
              ? { commissionWaiverEndsOn: patch.commissionWaiverEndsOn }
              : {}),
            ...(patch.commissionAfterWaiverBps !== undefined
              ? { commissionAfterWaiverBps: patch.commissionAfterWaiverBps }
              : {}),
          })
          .where(eq(tenants.id, id))
          .returning();
        if (!after) throw new NotFound('Tenant not found', 'tenant_not_found');

        await writeAudit(
          tx,
          { tenantId: id, actorUserId: user.id },
          'tenant.billing_updated',
          'tenant',
          id,
          billingFields(before),
          billingFields(after),
        );
        return after;
      });
    },
  );

  // ── GET /v1/admin/tenants/:id/events — the tenant page's event lists ──────
  // Cursor-paginated (created_at, id) like the tenants list. Serves both the
  // Events tab (a plain listing) and the Billing tab, so rows carry the
  // per-event billing overrides; those are already readable on the tenant
  // detail, which is why the read cap is enough here (editing stays behind
  // the billing cap on the PATCH below).
  app.get(
    '/v1/admin/tenants/:id/events',
    { preHandler: requireAuth },
    async (req) => {
      const user = await currentUser(req);
      const platformTenantId = await getPlatformTenantId();
      const ctx = await requireTenantMembership(user.id, platformTenantId);
      assertCap(ctx, 'admin.tenants.read');

      const params = tenantIdParamSchema.safeParse(req.params);
      if (!params.success) {
        throw new BadRequest('Invalid tenant id', 'bad_request', { issues: params.error.issues });
      }
      const query = eventsListQuerySchema.safeParse(req.query);
      if (!query.success) {
        throw new BadRequest('Invalid query', 'bad_request', { issues: query.error.issues });
      }
      const limit = Math.min(query.data.limit ?? 50, 200);

      const conditions = [eq(events.tenantId, params.data.id)];
      const scope = query.data.scope ?? 'active';
      if (scope === 'active') {
        // Live or in flight, and not shelved. The archived check matters for
        // drafts: everything else a partner can archive has already left these
        // three statuses, but an abandoned draft they filed away would
        // otherwise keep showing as active work.
        conditions.push(
          sql`${events.status} in ('draft', 'pending_review', 'published')
              and ${events.archivedAt} is null`,
        );
      } else if (scope === 'unarchived') {
        conditions.push(isNull(events.archivedAt));
      } else if (scope === 'archived') {
        conditions.push(isNotNull(events.archivedAt));
      }
      if (query.data.cursor) {
        const decoded = decodeCursor(query.data.cursor);
        if (decoded) {
          conditions.push(
            or(
              lt(events.createdAt, new Date(decoded.ts)),
              and(eq(events.createdAt, new Date(decoded.ts)), lt(events.id, decoded.id)),
            )!,
          );
        }
      }

      const rows = await db
        .select({
          id: events.id,
          name: events.name,
          startsAt: events.startsAt,
          endsAt: events.endsAt,
          status: events.status,
          archivedAt: events.archivedAt,
          venueId: events.venueId,
          venueName: venues.name,
          seriesId: events.seriesId,
          tzName: sql<string | null>`coalesce(${events.tzName}, ${venues.tzName})`,
          partnerCommissionBps: events.partnerCommissionBps,
          consumerCommissionBps: events.consumerCommissionBps,
          advancePayoutBps: events.advancePayoutBps,
          createdAt: events.createdAt,
        })
        .from(events)
        .leftJoin(venues, eq(venues.id, events.venueId))
        .where(and(...conditions))
        .orderBy(sql`${events.createdAt} desc, ${events.id} desc`)
        .limit(limit + 1);

      const hasMore = rows.length > limit;
      const page = hasMore ? rows.slice(0, limit) : rows;
      const last = page[page.length - 1];
      const links = await consumerLinks('event', page.map((e) => e.id));
      return {
        rows: page.map((e) => ({
          id: e.id,
          name: e.name,
          // Its page on the consumer site, while customers can open it.
          url: links.get(e.id) ?? null,
          startsAt: e.startsAt ? new Date(e.startsAt).toISOString() : null,
          endsAt: e.endsAt ? new Date(e.endsAt).toISOString() : null,
          status: e.status,
          archived: e.archivedAt !== null,
          venueId: e.venueId ?? null,
          venueName: e.venueName ?? null,
          seriesId: e.seriesId ?? null,
          tzName: e.tzName ?? null,
          partnerCommissionBps: e.partnerCommissionBps,
          consumerCommissionBps: e.consumerCommissionBps,
          advancePayoutBps: e.advancePayoutBps,
        })),
        nextCursor:
          hasMore && last ? encodeCursor(new Date(last.createdAt as unknown as string).toISOString(), last.id) : null,
      };
    },
  );

  // ── GET /v1/admin/tenants/:id/venues — the tenant page's Venues tab ───────
  // A flat list: an org has a handful of venues, never enough to page.
  app.get(
    '/v1/admin/tenants/:id/venues',
    { preHandler: requireAuth },
    async (req) => {
      const user = await currentUser(req);
      const platformTenantId = await getPlatformTenantId();
      const ctx = await requireTenantMembership(user.id, platformTenantId);
      assertCap(ctx, 'admin.tenants.read');

      const params = tenantIdParamSchema.safeParse(req.params);
      if (!params.success) {
        throw new BadRequest('Invalid tenant id', 'bad_request', { issues: params.error.issues });
      }
      const query = venuesListQuerySchema.safeParse(req.query);
      if (!query.success) {
        throw new BadRequest('Invalid query', 'bad_request', { issues: query.error.issues });
      }
      const shelf = query.data.shelf ?? 'active';

      const conditions = [eq(venues.tenantId, params.data.id)];
      if (shelf !== 'all') {
        conditions.push(inArray(venues.status, [...VENUE_STATUS_BY_SHELF[shelf]]));
      }

      const rows = await db
        .select({
          id: venues.id,
          name: venues.name,
          status: venues.status,
          tzName: venues.tzName,
          city: venues.city,
          state: venues.state,
          country: venues.country,
          addressJson: venues.addressJson,
          lat: venues.lat,
          lng: venues.lng,
          tags: venues.tags,
          createdAt: venues.createdAt,
        })
        .from(venues)
        .where(and(...conditions))
        .orderBy(desc(venues.createdAt), desc(venues.id));

      const links = await consumerLinks('venue', rows.map((v) => v.id));
      return rows.map((v) => ({
        id: v.id,
        name: v.name,
        // Its page on the consumer site, while customers can open it.
        url: links.get(v.id) ?? null,
        status: v.status,
        tzName: v.tzName,
        // Structured columns first; older venues only have the address blob.
        city: v.city ?? stringField(v.addressJson, 'city'),
        state: v.state ?? stringField(v.addressJson, 'state'),
        country: v.country,
        lat: v.lat,
        lng: v.lng,
        tags: v.tags,
        createdAt: new Date(v.createdAt as unknown as string).toISOString(),
      }));
    },
  );

  // ── GET /v1/admin/tenants/:id/memberships — the tenant page's Memberships tab
  // Flat like venues. Tiers are summarised (count + price range) the way the
  // partner portal's list does it; the full tier detail is not needed here.
  app.get(
    '/v1/admin/tenants/:id/memberships',
    { preHandler: requireAuth },
    async (req) => {
      const user = await currentUser(req);
      const platformTenantId = await getPlatformTenantId();
      const ctx = await requireTenantMembership(user.id, platformTenantId);
      assertCap(ctx, 'admin.tenants.read');

      const params = tenantIdParamSchema.safeParse(req.params);
      if (!params.success) {
        throw new BadRequest('Invalid tenant id', 'bad_request', { issues: params.error.issues });
      }
      const query = membershipsListQuerySchema.safeParse(req.query);
      if (!query.success) {
        throw new BadRequest('Invalid query', 'bad_request', { issues: query.error.issues });
      }
      const shelf = query.data.shelf ?? 'active';

      const conditions = [eq(memberships.tenantId, params.data.id)];
      if (shelf !== 'all') {
        conditions.push(inArray(memberships.status, [...MEMBERSHIP_STATUS_BY_SHELF[shelf]]));
      }

      // Price range over the plan's live tiers. A plan created before tiers
      // existed has none, so its legacy price column is the fallback below.
      const tierStats = db
        .select({
          membershipId: membershipTiers.membershipId,
          tierCount: sql<number>`count(*)::int`.as('tier_count'),
          minPaise: sql<number>`min(${membershipTiers.pricePaise})::bigint`.as('min_paise'),
          maxPaise: sql<number>`max(${membershipTiers.pricePaise})::bigint`.as('max_paise'),
        })
        .from(membershipTiers)
        .where(isNull(membershipTiers.deletedAt))
        .groupBy(membershipTiers.membershipId)
        .as('tier_stats');

      const rows = await db
        .select({
          id: memberships.id,
          name: memberships.name,
          description: memberships.description,
          status: memberships.status,
          venueId: memberships.venueId,
          venueName: venues.name,
          venueCountry: venues.country,
          tenantCountry: tenants.country,
          pricePaise: memberships.pricePaise,
          tierCount: tierStats.tierCount,
          minPaise: tierStats.minPaise,
          maxPaise: tierStats.maxPaise,
          createdAt: memberships.createdAt,
        })
        .from(memberships)
        .innerJoin(tenants, eq(tenants.id, memberships.tenantId))
        .leftJoin(venues, eq(venues.id, memberships.venueId))
        .leftJoin(tierStats, eq(tierStats.membershipId, memberships.id))
        .where(and(...conditions))
        .orderBy(desc(memberships.createdAt), desc(memberships.id));

      const links = await consumerLinks('membership', rows.map((m) => m.id));
      return rows.map((m) => {
        const tierCount = m.tierCount ?? 0;
        return {
          id: m.id,
          name: m.name,
          // Its page on the consumer site, while customers can open it.
          url: links.get(m.id) ?? null,
          description: m.description,
          status: m.status,
          venueId: m.venueId ?? null,
          venueName: m.venueName ?? null,
          // Same rule as the partner portal: a venue-scoped plan is priced in
          // the venue's currency, an org-wide one in the tenant's. A blank
          // venue country counts as unset there too, not as "not the US".
          currency: currencyForCountry(m.venueCountry?.trim() || m.tenantCountry),
          tierCount,
          minPricePaise: tierCount > 0 ? Number(m.minPaise) : Number(m.pricePaise),
          maxPricePaise: tierCount > 0 ? Number(m.maxPaise) : Number(m.pricePaise),
          createdAt: new Date(m.createdAt as unknown as string).toISOString(),
        };
      });
    },
  );

  // ── PATCH /v1/admin/events/:id/billing — per-event override edit ───────────
  app.patch(
    '/v1/admin/events/:id/billing',
    { preHandler: requireAuth },
    async (req) => {
      const user = await currentUser(req);
      const platformTenantId = await getPlatformTenantId();
      const ctx = await requireTenantMembership(user.id, platformTenantId);
      assertCap(ctx, 'admin.tenants.billing');

      const params = tenantIdParamSchema.safeParse(req.params);
      if (!params.success) {
        throw new BadRequest('Invalid event id', 'bad_request', { issues: params.error.issues });
      }
      const body = eventBillingBodySchema.safeParse(req.body);
      if (!body.success) {
        throw new BadRequest('Invalid billing patch', 'bad_request', { issues: body.error.issues });
      }
      const { id } = params.data;
      const patch = body.data;

      return db.transaction(async (tx) => {
        const [before] = await tx.select().from(events).where(eq(events.id, id)).limit(1);
        if (!before) throw new NotFound('Event not found', 'event_not_found');

        const [after] = await tx
          .update(events)
          .set({
            ...(patch.partnerCommissionBps !== undefined
              ? { partnerCommissionBps: patch.partnerCommissionBps }
              : {}),
            ...(patch.consumerCommissionBps !== undefined
              ? { consumerCommissionBps: patch.consumerCommissionBps }
              : {}),
            ...(patch.advancePayoutBps !== undefined
              ? { advancePayoutBps: patch.advancePayoutBps }
              : {}),
          })
          .where(eq(events.id, id))
          .returning();
        if (!after) throw new NotFound('Event not found', 'event_not_found');

        // Audit under the event's OWNING tenant so the change surfaces in that
        // tenant's scoped log.
        await writeAudit(
          tx,
          { tenantId: before.tenantId, actorUserId: user.id },
          'event.billing_updated',
          'event',
          id,
          {
            partnerCommissionBps: before.partnerCommissionBps,
            consumerCommissionBps: before.consumerCommissionBps,
            advancePayoutBps: before.advancePayoutBps,
          },
          {
            partnerCommissionBps: after.partnerCommissionBps,
            consumerCommissionBps: after.consumerCommissionBps,
            advancePayoutBps: after.advancePayoutBps,
          },
        );
        return {
          id: after.id,
          partnerCommissionBps: after.partnerCommissionBps,
          consumerCommissionBps: after.consumerCommissionBps,
          advancePayoutBps: after.advancePayoutBps,
        };
      });
    },
  );

  // ── GET /v1/admin/stats — platform-wide tiles for the dashboard ────────────
  // Co-mounted here so the dashboard has a single fetch; documented in plan.
  app.get(
    '/v1/admin/stats',
    { preHandler: requireAuth },
    async (req) => {
      const user = await currentUser(req);
      const platformTenantId = await getPlatformTenantId();
      const ctx = await requireTenantMembership(user.id, platformTenantId);
      assertCap(ctx, 'admin.tenants.read');
      const rows = await db.execute<Record<string, unknown>>(sql`
        -- The week's sales, read once for both tiles.
        WITH sales AS (${salesLedgerSql({ since: sql`now() - interval '7 days'` })})
        SELECT
          -- Deleted orgs are tombstones, not tenants: none of the three counts them.
          (SELECT count(*) FROM tenants WHERE deleted_at IS NULL)                         AS tenants_total,
          (SELECT count(*) FROM tenants WHERE status = 'active')                          AS tenants_active,
          (SELECT count(*) FROM tenants
             WHERE status = 'suspended' AND deleted_at IS NULL)                           AS tenants_suspended,
          -- Sales: tickets for an event, one per court booking or plan, by
          -- when they were made (sales_ledger.ts).
          (SELECT coalesce(sum(units) FILTER (WHERE created_at >= now() - interval '24 hours'), 0)
             FROM sales)                                                                  AS sales_24h,
          (SELECT coalesce(sum(units), 0) FROM sales)                                     AS sales_7d,
          (SELECT count(*) FROM users)                                                    AS users_total,
          (SELECT count(*) FROM users
             WHERE created_at >= now() - interval '24 hours')                             AS users_new_24h,
          (SELECT count(*) FROM users
             WHERE created_at >= now() - interval '7 days')                               AS users_new_7d,
          -- Active = signed in, or booked. Both tiles read consumer_activity
          -- until now, which no client has ever written to, so they showed 0
          -- from the day they shipped. login_events alone would not do: it
          -- records fresh sign-ins only, so someone who signed in weeks ago,
          -- stayed signed in and booked today would not count. When behavioural
          -- telemetry is finally wired into the consumer app, add
          -- consumer_activity back as a third arm here — and an index on its
          -- created_at, which it does not have.
          --
          -- Deleted accounts are excluded. Deletion wipes that person's
          -- consumer_activity but leaves their logins and their bookings'
          -- customer_user_id in place, so without the tombstone check they
          -- would go on counting as active for a month after asking to be
          -- forgotten — which the measure this replaces never did.
          (SELECT count(*) FROM (
             SELECT le.user_id FROM login_events le
               JOIN users u ON u.id = le.user_id AND u.deleted_at IS NULL
              WHERE le.created_at >= now() - interval '24 hours'
             UNION
             SELECT b.customer_user_id FROM bookings b
               JOIN users u ON u.id = b.customer_user_id AND u.deleted_at IS NULL
              WHERE b.created_at >= now() - interval '24 hours')               a)         AS active_users_24h,
          (SELECT count(*) FROM (
             SELECT le.user_id FROM login_events le
               JOIN users u ON u.id = le.user_id AND u.deleted_at IS NULL
              WHERE le.created_at >= now() - interval '30 days'
             UNION
             SELECT b.customer_user_id FROM bookings b
               JOIN users u ON u.id = b.customer_user_id AND u.deleted_at IS NULL
              WHERE b.created_at >= now() - interval '30 days')                a)         AS active_users_30d,
          (SELECT count(*) FROM login_events
             WHERE created_at >= now() - interval '24 hours')                             AS logins_24h,
          (SELECT count(*) FROM login_events
             WHERE created_at >= now() - interval '7 days')                               AS logins_7d
      `);
      const r = (rows as unknown as Record<string, unknown>[])[0] ?? {};
      return {
        tenantsTotal: Number(r['tenants_total'] ?? 0),
        tenantsActive: Number(r['tenants_active'] ?? 0),
        tenantsSuspended: Number(r['tenants_suspended'] ?? 0),
        sales24h: Number(r['sales_24h'] ?? 0),
        sales7d: Number(r['sales_7d'] ?? 0),
        usersTotal: Number(r['users_total'] ?? 0),
        usersNew24h: Number(r['users_new_24h'] ?? 0),
        usersNew7d: Number(r['users_new_7d'] ?? 0),
        activeUsers24h: Number(r['active_users_24h'] ?? 0),
        activeUsers30d: Number(r['active_users_30d'] ?? 0),
        logins24h: Number(r['logins_24h'] ?? 0),
        logins7d: Number(r['logins_7d'] ?? 0),
      };
    },
  );

  // ── Revenue ──────────────────────────────────────────────────────
  //
  // What has been sold, as of now — the question payouts cannot answer until a
  // week is reconciled. See revenue_service for what gross and net mean and
  // how they differ from a payout.

  /** A window. Absent `from`, it reaches back to the beginning. */
  const revenueWindow = z.object({
    from: z.string().datetime().optional(),
    to: z.string().datetime().optional(),
  });

  /** The epoch, for "lifetime": earlier than any row this platform can hold. */
  const BEGINNING = '1970-01-01T00:00:00.000Z';

  function windowOf(q: { from?: string | undefined; to?: string | undefined }) {
    return { from: q.from ?? BEGINNING, to: q.to ?? new Date().toISOString() };
  }

  app.get('/v1/admin/revenue', { preHandler: requireAuth }, async (req) => {
    const user = await currentUser(req);
    const platformTenantId = await getPlatformTenantId();
    const ctx = await requireTenantMembership(user.id, platformTenantId);
    assertCap(ctx, 'admin.tenants.read');

    const parsed = revenueWindow.safeParse(req.query);
    if (!parsed.success) {
      throw new BadRequest('Invalid revenue window', 'bad_request', {
        issues: parsed.error.issues,
      });
    }
    const { from, to } = windowOf(parsed.data);
    return { from, to, slices: await getPlatformRevenue(from, to) };
  });

  app.get('/v1/admin/tenants/:id/revenue', { preHandler: requireAuth }, async (req) => {
    const user = await currentUser(req);
    const platformTenantId = await getPlatformTenantId();
    const ctx = await requireTenantMembership(user.id, platformTenantId);
    assertCap(ctx, 'admin.tenants.read');

    // Same shape as every sibling tenant route: a malformed id is a bad
     // request, not a missing tenant.
    const params = tenantIdParamSchema.safeParse(req.params);
    if (!params.success) {
      throw new BadRequest('Invalid tenant id', 'bad_request', { issues: params.error.issues });
    }

    const parsed = revenueWindow
      .extend({ groupBy: z.enum(['event', 'membership', 'venue']) })
      .safeParse(req.query);
    if (!parsed.success) {
      throw new BadRequest('Invalid revenue query', 'bad_request', {
        issues: parsed.error.issues,
      });
    }
    const { from, to } = windowOf(parsed.data);
    const { items, unattributed } = await getTenantItemRevenue(
      params.data.id,
      parsed.data.groupBy,
      from,
      to,
    );
    return { from, to, groupBy: parsed.data.groupBy, items, unattributed };
  });
};
