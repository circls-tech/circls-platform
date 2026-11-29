import { and, eq, isNull, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import {
  apiKeys,
  circlsSupportGrants,
  tenantInvitations,
  tenantMembers,
  tenants,
  webhookSubscriptions,
} from '../db/schema/index.js';
import { writeAudit } from '../lib/audit.js';
import { Conflict, NotFound } from '../lib/errors.js';

/**
 * Deleting an organisation. Two doors, one rule: a platform admin
 * (DELETE /v1/admin/tenants/:id) or one of the organisation's own Owners
 * (DELETE /v1/tenants/:id) may delete it, and only once Circls has it
 * suspended — deleting is the second of two steps, never the first.
 *
 * It is a tombstone, not a purge. Bookings, payments, payouts and the audit
 * trail all reference the tenant, so the row stays and `deleted_at` is
 * stamped. What goes is every way into the org — its team, pending
 * invitations, API keys, webhooks and any Circls support access — so nobody
 * can open it in the partner portal, and its slug is free again (partial
 * unique index). `status` stays 'suspended', which is what keeps it off
 * everything consumers see.
 */

/** What an organisation has on record, and who is still holding something. */
export interface TenantDeletionCheck {
  members: number;
  venues: number;
  events: number;
  memberships: number;
  /** Bookings that stand (confirmed, completed, no-show), ever. */
  bookings: number;
  /** Confirmed court bookings and event tickets that have not happened yet. */
  upcomingBookings: number;
  /** Customers holding a membership that is still running. */
  activeMembers: number;
}

/** Who deleted it: Circls from the admin console, or one of its own Owners. */
export type TenantDeletedBy = 'circls' | 'owner';

/**
 * Refuses a change to a deleted organisation. Called where an admin could
 * otherwise bring one back or act on it: suspending, reactivating, hiding it
 * from the catalogue, its listing-approval switches, and reviewing one of its
 * listings. Billing is deliberately not covered: money it already took is
 * still settled.
 */
export function assertTenantNotDeleted(tenant: { deletedAt: Date | null }): void {
  if (tenant.deletedAt) {
    throw new Conflict('This organisation has been deleted', 'tenant_deleted');
  }
}

/**
 * The counts the confirmation shows before a delete: what stays on record,
 * and which customers still hold a booking or a membership. Null when there
 * is no such organisation.
 */
export async function getTenantDeletionCheck(tenantId: string): Promise<TenantDeletionCheck | null> {
  const rows = (await db.execute<Record<string, unknown>>(sql`
    SELECT
      (SELECT count(*)::int FROM tenant_members tm WHERE tm.tenant_id = t.id)         AS members,
      (SELECT count(*)::int FROM venues v WHERE v.tenant_id = t.id)                   AS venues,
      (SELECT count(*)::int FROM events e WHERE e.tenant_id = t.id)                   AS events,
      (SELECT count(*)::int FROM memberships m WHERE m.tenant_id = t.id)              AS memberships,
      (SELECT count(*)::int FROM bookings b
        WHERE b.tenant_id = t.id
          AND b.status IN ('confirmed', 'completed', 'no_show'))                      AS bookings,
      -- Still to come: a court slot that has not ended, or a ticket to an
      -- event that has not. Memberships are counted on their own below.
      (SELECT count(*)::int FROM bookings b
        WHERE b.tenant_id = t.id
          AND b.status = 'confirmed'
          AND (
            (b.item_type = 'slot' AND upper(b.time_range) > now())
            OR (b.item_type = 'event' AND EXISTS (
                  SELECT 1 FROM events e
                   WHERE e.id = nullif(b.item_data->>'eventId', '')::uuid
                     AND coalesce(e.ends_at, e.starts_at) > now()))
          ))                                                                          AS upcoming_bookings,
      (SELECT count(*)::int FROM user_memberships um
         JOIN memberships m ON m.id = um.membership_id
        WHERE m.tenant_id = t.id
          AND um.status = 'active'
          AND um.ends_at > now())                                                     AS active_members
    FROM tenants t
    WHERE t.id = ${tenantId}::uuid
  `)) as unknown as Record<string, unknown>[];
  const r = rows[0];
  if (!r) return null;
  return {
    members: Number(r['members']),
    venues: Number(r['venues']),
    events: Number(r['events']),
    memberships: Number(r['memberships']),
    bookings: Number(r['bookings']),
    upcomingBookings: Number(r['upcoming_bookings']),
    activeMembers: Number(r['active_members']),
  };
}

/**
 * Delete a suspended organisation. Callers have already decided the actor may
 * (the admin capability, or being one of its Owners); the rules about the
 * organisation itself live here: never Circls's own, never twice, and only
 * while suspended.
 */
export async function deleteSuspendedTenant(
  tenantId: string,
  actorUserId: string,
  by: TenantDeletedBy,
) {
  return db.transaction(async (tx) => {
    const [before] = await tx
      .select()
      .from(tenants)
      .where(eq(tenants.id, tenantId))
      .limit(1)
      .for('update');
    if (!before) throw new NotFound('Tenant not found', 'tenant_not_found');
    if (before.isPlatform) {
      throw new Conflict('The Circls organisation cannot be deleted', 'platform_tenant_protected');
    }
    assertTenantNotDeleted(before);
    if (before.status !== 'suspended') {
      throw new Conflict(
        by === 'owner'
          ? 'An organisation can be deleted only once Circls has suspended it. Contact Circls to close it.'
          : 'Suspend the organisation before deleting it',
        'tenant_not_suspended',
      );
    }

    const now = new Date();
    const removed = await tx
      .delete(tenantMembers)
      .where(eq(tenantMembers.tenantId, tenantId))
      .returning({ userId: tenantMembers.userId, role: tenantMembers.role });
    await tx
      .update(tenantInvitations)
      .set({ revokedAt: now })
      .where(
        and(
          eq(tenantInvitations.tenantId, tenantId),
          isNull(tenantInvitations.acceptedAt),
          isNull(tenantInvitations.revokedAt),
        ),
      );
    await tx
      .update(apiKeys)
      .set({ status: 'revoked' })
      .where(and(eq(apiKeys.tenantId, tenantId), eq(apiKeys.status, 'active')));
    await tx
      .update(webhookSubscriptions)
      .set({ status: 'disabled' })
      .where(eq(webhookSubscriptions.tenantId, tenantId));
    await tx
      .update(circlsSupportGrants)
      .set({ endedAt: now, endedByUserId: actorUserId })
      .where(and(eq(circlsSupportGrants.tenantId, tenantId), isNull(circlsSupportGrants.endedAt)));

    const [after] = await tx
      .update(tenants)
      .set({ deletedAt: now })
      .where(eq(tenants.id, tenantId))
      .returning();
    if (!after) throw new NotFound('Tenant not found', 'tenant_not_found');

    // The team is gone from tenant_members, so the audit row is where it is
    // remembered: ids and roles only, never contact details.
    await writeAudit(
      tx,
      { tenantId, actorUserId },
      'tenant.deleted',
      'tenant',
      tenantId,
      { status: before.status, name: before.name, slug: before.slug, members: removed },
      { deletedAt: now.toISOString(), by },
    );
    return after;
  });
}
