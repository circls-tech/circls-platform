import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import { getPlatformTenantId } from '../lib/authz/platform_tenant.js';
import type { TenantSocials } from '../db/schema/index.js';
import { PARTNER_CAPS } from '../lib/authz/role_caps.js';
import { BadRequest, Forbidden, NotFound } from '../lib/errors.js';
import { assertCap } from '../middleware/require_cap.js';
import { currentUser } from '../middleware/current_user.js';
import { requireAuth } from '../middleware/require_auth.js';
import { requireTenantMembership, type TenantContext } from '../middleware/tenant_context.js';
import { getAnalytics } from '../services/analytics_service.js';
import { listAuditLog } from '../services/audit_log_service.js';
import { CURRENT_TERMS_VERSION } from '../lib/terms.js';
import { deleteSuspendedTenant, getTenantDeletionCheck } from '../services/tenant_deletion_service.js';
import {
  acceptTenantTerms,
  createTenant,
  finalizeTenantLogo,
  getTenantProfile,
  listAllTenants,
  listTenantsForUser,
  presignTenantLogo,
  removeTenantLogo,
  updateTenantProfile,
  type UpdateTenantProfileInput,
} from '../services/tenant_service.js';

const createTenantSchema = z.object({
  name: z.string().min(1).max(200),
  slug: z
    .string()
    .min(2)
    .max(80)
    .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, 'slug must be lowercase alphanumeric with dashes'),
  /** Canonical country — picks the regional Terms document (and currency). */
  country: z.enum(['India', 'USA']),
  /** Creating an org binds it to the current Terms; consent must be explicit. */
  acceptTerms: z.literal(true),
  /** The Terms revision whose text the client showed (see acceptTenantTerms). */
  documentVersion: z.string().min(1).max(40).optional(),
});

const acceptTermsSchema = z.object({
  version: z.string().min(1).max(40).optional(),
  /** The Terms revision whose text the client showed; required (see acceptTenantTerms). */
  documentVersion: z.string().min(1).max(40).optional(),
  country: z.enum(['India', 'USA']).optional(),
});

// ── Org/brand profile (PR #107) ───────────────────────────────────────────────
// Empty strings from form inputs collapse to null so we never persist "".
const nullableTrimmed = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .transform((s) => (s.length === 0 ? null : s))
    .nullable()
    .optional();

const socialsSchema = z
  .object({
    instagram: z.string().trim().max(200).optional(),
    facebook: z.string().trim().max(200).optional(),
    x: z.string().trim().max(200).optional(),
    youtube: z.string().trim().max(200).optional(),
  })
  .nullable()
  .optional()
  // Drop undefined/empty values so the persisted blob only carries set handles
  // (satisfies exactOptionalPropertyTypes on TenantSocials).
  .transform((v): TenantSocials | null | undefined => {
    if (v == null) return v;
    const out: TenantSocials = {};
    if (v.instagram) out.instagram = v.instagram;
    if (v.facebook) out.facebook = v.facebook;
    if (v.x) out.x = v.x;
    if (v.youtube) out.youtube = v.youtube;
    return out;
  });

const updateTenantProfileSchema = z.object({
  name: z.string().trim().min(1).max(200).optional(),
  description: nullableTrimmed(1000),
  contactEmail: z
    .union([z.string().trim().email().max(200), z.literal('')])
    .transform((s) => (s === '' ? null : s))
    .nullable()
    .optional(),
  contactPhone: nullableTrimmed(40),
  websiteUrl: z
    .union([z.string().trim().url().max(300), z.literal('')])
    .transform((s) => (s === '' ? null : s))
    .nullable()
    .optional(),
  socials: socialsSchema,
  addressLine1: nullableTrimmed(200),
  addressLine2: nullableTrimmed(200),
  city: nullableTrimmed(120),
  state: nullableTrimmed(120),
  postalCode: nullableTrimmed(20),
  country: nullableTrimmed(120),
  // Settings → Notifications: switch a kind of org email on or off.
  emailPrefs: z
    .object({
      booking: z.boolean().optional(),
      listing: z.boolean().optional(),
      membership: z.boolean().optional(),
    })
    .strict()
    .transform((v) => {
      const out: { booking?: boolean; listing?: boolean; membership?: boolean } = {};
      if (v.booking !== undefined) out.booking = v.booking;
      if (v.listing !== undefined) out.listing = v.listing;
      if (v.membership !== undefined) out.membership = v.membership;
      return out;
    })
    .optional(),
});

const logoPresignSchema = z.object({ contentType: z.string().min(1).max(100) });
const logoFinalizeSchema = z.object({ storageKey: z.string().min(1).max(512) });

export const tenantRoutes: FastifyPluginAsync = async (app) => {
  // Partner: create a tenant (creator becomes owner).
  app.post('/v1/tenants', { preHandler: requireAuth }, async (req) => {
    const parsed = createTenantSchema.safeParse(req.body);
    if (!parsed.success) {
      throw new BadRequest('Invalid tenant payload', 'bad_request', { issues: parsed.error.issues });
    }
    const user = await currentUser(req);
    const { name, slug, country, documentVersion } = parsed.data;
    return createTenant(user.id, { name, slug, country, documentVersion });
  });

  // Public: the current Terms revision (document text ships with the clients).
  app.get('/v1/terms/current', async () => ({ version: CURRENT_TERMS_VERSION }));

  // Partner: accept the current Terms for an existing org (owner/manager only —
  // accepting binds the organisation, so it rides the tenant.update cap).
  app.post('/v1/tenants/:id/terms/accept', { preHandler: requireAuth }, async (req) => {
    const { id } = req.params as { id: string };
    const parsed = acceptTermsSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      throw new BadRequest('Invalid terms payload', 'bad_request', { issues: parsed.error.issues });
    }
    const user = await currentUser(req);
    const ctx = await requireTenantMembership(user.id, id);
    assertCap(ctx, 'tenant.update');
    return acceptTenantTerms(id, user.id, parsed.data);
  });

  // Partner: tenants the caller belongs to.
  app.get('/v1/me/tenants', { preHandler: requireAuth }, async (req) => {
    const user = await currentUser(req);
    return listTenantsForUser(user.id);
  });

  // Admin: every tenant on the platform.
  app.get('/v1/tenants', { preHandler: requireAuth }, async (req) => {
    const user = await currentUser(req);
    const platformTenantId = await getPlatformTenantId();
    const ctx = await requireTenantMembership(user.id, platformTenantId);
    assertCap(ctx, 'admin.tenants.read');
    return listAllTenants();
  });

  // ── Org/brand profile (PR #107) ─────────────────────────────────────────────

  // Partner: load the org/brand profile (any member can read).
  app.get('/v1/tenants/:id', { preHandler: requireAuth }, async (req) => {
    const { id } = req.params as { id: string };
    const user = await currentUser(req);
    const ctx = await requireTenantMembership(user.id, id);
    assertCap(ctx, 'tenant.read');
    return getTenantProfile(id);
  });

  // Partner: edit the org/brand profile (owner/manager only — tenant.update).
  app.patch('/v1/tenants/:id', { preHandler: requireAuth }, async (req) => {
    const { id } = req.params as { id: string };
    const parsed = updateTenantProfileSchema.safeParse(req.body);
    if (!parsed.success) {
      throw new BadRequest('Invalid org profile payload', 'bad_request', { issues: parsed.error.issues });
    }
    const user = await currentUser(req);
    const ctx = await requireTenantMembership(user.id, id);
    assertCap(ctx, 'tenant.update');
    // Forward only provided keys (exactOptional UpdateTenantProfileInput).
    const p = parsed.data;
    const input: UpdateTenantProfileInput = {
      ...(p.name !== undefined && { name: p.name }),
      ...(p.description !== undefined && { description: p.description }),
      ...(p.contactEmail !== undefined && { contactEmail: p.contactEmail }),
      ...(p.contactPhone !== undefined && { contactPhone: p.contactPhone }),
      ...(p.websiteUrl !== undefined && { websiteUrl: p.websiteUrl }),
      ...(p.socials !== undefined && { socials: p.socials }),
      ...(p.addressLine1 !== undefined && { addressLine1: p.addressLine1 }),
      ...(p.addressLine2 !== undefined && { addressLine2: p.addressLine2 }),
      ...(p.city !== undefined && { city: p.city }),
      ...(p.state !== undefined && { state: p.state }),
      ...(p.postalCode !== undefined && { postalCode: p.postalCode }),
      ...(p.country !== undefined && { country: p.country }),
      ...(p.emailPrefs !== undefined && { emailPrefs: p.emailPrefs }),
    };
    return updateTenantProfile(id, input, user.id);
  });

  // Partner: org logo upload (presign → PUT → finalize), owner/manager only.
  app.post('/v1/tenants/:id/logo/upload-presign', { preHandler: requireAuth }, async (req) => {
    const { id } = req.params as { id: string };
    const parsed = logoPresignSchema.safeParse(req.body);
    if (!parsed.success) {
      throw new BadRequest('Invalid presign payload', 'bad_request', { issues: parsed.error.issues });
    }
    const user = await currentUser(req);
    const ctx = await requireTenantMembership(user.id, id);
    assertCap(ctx, 'tenant.update');
    return presignTenantLogo(id, parsed.data.contentType);
  });

  app.post('/v1/tenants/:id/logo', { preHandler: requireAuth }, async (req) => {
    const { id } = req.params as { id: string };
    const parsed = logoFinalizeSchema.safeParse(req.body);
    if (!parsed.success) {
      throw new BadRequest('Invalid finalize payload', 'bad_request', { issues: parsed.error.issues });
    }
    const user = await currentUser(req);
    const ctx = await requireTenantMembership(user.id, id);
    assertCap(ctx, 'tenant.update');
    return finalizeTenantLogo(id, parsed.data.storageKey);
  });

  app.delete('/v1/tenants/:id/logo', { preHandler: requireAuth }, async (req) => {
    const { id } = req.params as { id: string };
    const user = await currentUser(req);
    const ctx = await requireTenantMembership(user.id, id);
    assertCap(ctx, 'tenant.update');
    return removeTenantLogo(id);
  });

  // ── Deleting the organisation ───────────────────────────────────────────────
  // An Owner's alone (tenant.delete in PARTNER_CAPS), and only once Circls has
  // suspended the organisation: the same two steps the admin console takes
  // (services/tenant_deletion_service.ts). A suspended tenant is refused every
  // capability but the read ones, so these read the role's grant directly
  // instead of going through assertCap. A Circls super admin visiting the
  // organisation is never its Owner.
  function assertMayDeleteTenant(ctx: TenantContext): void {
    if (ctx.superAdmin || !PARTNER_CAPS[ctx.role].includes('tenant.delete')) {
      throw new Forbidden('Missing capability tenant.delete', 'forbidden_capability', {
        cap: 'tenant.delete',
      });
    }
  }

  // Partner: what deleting the organisation would leave behind (Owners).
  app.get('/v1/tenants/:id/deletion-check', { preHandler: requireAuth }, async (req) => {
    const { id } = req.params as { id: string };
    const user = await currentUser(req);
    const ctx = await requireTenantMembership(user.id, id);
    assertMayDeleteTenant(ctx);
    const check = await getTenantDeletionCheck(id);
    if (!check) throw new NotFound('Tenant not found', 'tenant_not_found');
    return check;
  });

  // Partner: delete the organisation (Owners, while Circls has it suspended).
  app.delete('/v1/tenants/:id', { preHandler: requireAuth }, async (req) => {
    const { id } = req.params as { id: string };
    const user = await currentUser(req);
    const ctx = await requireTenantMembership(user.id, id);
    assertMayDeleteTenant(ctx);
    const deleted = await deleteSuspendedTenant(id, user.id, 'owner');
    // Not the row: its billing columns never leave the admin surfaces.
    return { id: deleted.id, deletedAt: deleted.deletedAt };
  });

  // Partner: tenant-scoped, slot-based analytics (today + trailing 7 days, IST).
  app.get('/v1/tenants/:tenantId/analytics', { preHandler: requireAuth }, async (req) => {
    const { tenantId } = req.params as { tenantId: string };
    const user = await currentUser(req);
    await requireTenantMembership(user.id, tenantId);
    return getAnalytics(tenantId);
  });

  // Partner: paged, filterable audit log for a tenant.
  const auditLogQuerySchema = z.object({
    from:       z.string().datetime({ offset: true }).optional(),
    to:         z.string().datetime({ offset: true }).optional(),
    action:     z.string().optional(),
    entityType: z.string().optional(),
    cursor:     z.string().optional(),
    limit:      z.coerce.number().int().min(1).max(100).optional(),
  });

  app.get('/v1/tenants/:tenantId/audit-log', { preHandler: requireAuth }, async (req) => {
    const { tenantId } = req.params as { tenantId: string };
    const user = await currentUser(req);
    await requireTenantMembership(user.id, tenantId);

    const parsed = auditLogQuerySchema.safeParse(req.query);
    if (!parsed.success) {
      throw new BadRequest('Invalid query parameters', 'bad_request', { issues: parsed.error.issues });
    }

    const { from, to, action, entityType, cursor, limit } = parsed.data;
    return listAuditLog(tenantId, {
      ...(from       !== undefined && { from }),
      ...(to         !== undefined && { to }),
      ...(action     !== undefined && { action }),
      ...(entityType !== undefined && { entityType }),
      ...(cursor     !== undefined && { cursor }),
      ...(limit      !== undefined && { limit }),
    });
  });
};
