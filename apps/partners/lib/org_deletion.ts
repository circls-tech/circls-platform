import type { Tenant, TenantDeletionCheck } from '@/lib/api/types';
import { isSuspended } from '@/lib/roles';

/**
 * Deleting the organisation from Settings. An Owner's alone, and only once
 * Circls has suspended it — the same two steps the admin console takes
 * (apps/api/src/services/tenant_deletion_service.ts). A suspended organisation
 * is otherwise view-only, so this is the one change its Owner can still make.
 */

/**
 * Whether the signed-in member may delete `tenant` (a /v1/me/tenants row):
 * one of its Owners, while Circls has it suspended. Never Circls's own
 * organisation, and never a Circls super admin who is only visiting.
 */
export function canDeleteOrganisation(
  tenant: Pick<Tenant, 'status' | 'isPlatform' | 'myRole' | 'superAdminVisit'> | undefined,
): boolean {
  if (!tenant || tenant.superAdminVisit) return false;
  return tenant.myRole === 'owner' && isSuspended(tenant);
}

/** "1 venue", "3 venues" — and nothing at all for zero. */
function counted(n: number, one: string, many: string): string | null {
  if (n === 0) return null;
  return `${n} ${n === 1 ? one : many}`;
}

/** Who loses access, as the sentence's subject: "You", "You and 2 teammates". */
export function teamLosingAccess(members: number): string {
  const others = Math.max(0, members - 1);
  if (others === 0) return 'You lose';
  return `You and ${counted(others, 'teammate', 'teammates')} lose`;
}

/** What the organisation has on record, as one line; null when it has nothing. */
export function onRecordLine(c: TenantDeletionCheck): string | null {
  const parts = [
    counted(c.venues, 'venue', 'venues'),
    counted(c.events, 'event', 'events'),
    counted(c.memberships, 'membership plan', 'membership plans'),
    counted(c.bookings, 'booking', 'bookings'),
  ].filter((p): p is string => p !== null);
  return parts.length > 0 ? parts.join(' · ') : null;
}

/** What customers are still holding; null when nobody holds anything. */
export function stillHeldLine(c: TenantDeletionCheck): string | null {
  const parts = [
    counted(c.upcomingBookings, 'upcoming booking', 'upcoming bookings'),
    counted(c.activeMembers, 'running membership', 'running memberships'),
  ].filter((p): p is string => p !== null);
  return parts.length > 0 ? parts.join(' and ') : null;
}

/** The typed name matches the organisation's, give or take case and outer spaces. */
export function nameConfirmed(typed: string, name: string): boolean {
  const t = typed.trim().toLowerCase();
  return t !== '' && t === name.trim().toLowerCase();
}
