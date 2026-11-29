/**
 * Flat capability enum. Authz checks call `can(ctx, cap)`; routes call
 * `requireCap(cap)`. Adding a new entry here forces the snapshot tests in
 * can.test.ts to fail until every role's grant set is reviewed — default-deny.
 */
export type Capability =
  // tenant
  | 'tenant.read'
  | 'tenant.update'
  | 'tenant.delete'
  // members
  | 'members.read'
  | 'members.invite'
  | 'members.role_change'
  | 'members.update'
  | 'members.remove'
  // partner ops
  | 'venues.read'
  | 'venues.write'
  | 'arenas.read'
  | 'arenas.write'
  | 'schedules.read'
  | 'schedules.write'
  | 'pricing.read'
  | 'pricing.write'
  | 'bookings.read'
  | 'bookings.create'
  | 'bookings.cancel'
  | 'analytics.read'
  | 'financials.read'
  | 'payments.refund'
  | 'events.read'
  | 'events.write'
  | 'memberships.read'
  | 'memberships.write'
  | 'discounts.read'
  | 'discounts.write'
  | 'questions.read'
  | 'questions.write'
  // integration (reading them is separate so a suspended tenant can still look)
  | 'integration.read'
  | 'integration.api_keys.manage'
  // platform-only (granted only when ctx.tenant.isPlatform === true)
  | 'admin.tenants.read'
  | 'admin.tenants.suspend'
  | 'admin.tenants.delete'
  | 'admin.tenants.billing'
  | 'admin.users.read'
  | 'admin.listings.review'
  | 'admin.payouts.read'
  | 'admin.payouts.execute'
  | 'admin.audit.read'
  | 'admin.coupons.read'
  | 'admin.coupons.write'
  | 'admin.support.read'
  | 'admin.support.write'
  // Server-driven UI: screen layouts, feature flags, the update notice.
  | 'admin.content.read'
  | 'admin.content.write';

/** Used by snapshot tests + by tooling that needs to walk every capability. */
export const ALL_CAPABILITIES: readonly Capability[] = [
  'tenant.read', 'tenant.update', 'tenant.delete',
  'members.read', 'members.invite', 'members.role_change', 'members.update', 'members.remove',
  'venues.read', 'venues.write',
  'arenas.read', 'arenas.write',
  'schedules.read', 'schedules.write',
  'pricing.read', 'pricing.write',
  'bookings.read', 'bookings.create', 'bookings.cancel',
  'analytics.read', 'financials.read',
  'payments.refund',
  'events.read', 'events.write',
  'memberships.read', 'memberships.write',
  'discounts.read', 'discounts.write',
  'questions.read', 'questions.write',
  'integration.read', 'integration.api_keys.manage',
  'admin.tenants.read', 'admin.tenants.suspend', 'admin.tenants.delete', 'admin.tenants.billing',
  'admin.users.read',
  'admin.listings.review', 'admin.payouts.read', 'admin.payouts.execute',
  'admin.audit.read',
  'admin.coupons.read', 'admin.coupons.write',
  'admin.support.read', 'admin.support.write',
  'admin.content.read', 'admin.content.write',
] as const;
