import { and, asc, eq, isNull } from 'drizzle-orm';
import { db } from '../db/client.js';
import { isUniqueViolation } from '../db/errors.js';
import {
  resolveEmailPrefs,
  type Tenant,
  type TenantEmailPrefs,
  type TenantSocials,
  tenantMembers,
  tenants,
} from '../db/schema/index.js';
import type { TenantRole } from '../db/schema/tenant_members.js';
import { BadRequest, Conflict, NotFound } from '../lib/errors.js';
import { writeAudit } from '../lib/audit.js';
import { getStorage } from '../lib/storage.js';
import { CURRENT_TERMS_VERSION, type TermsRegion, termsRegionForCountry } from '../lib/terms.js';
import { onOrgCreated } from './notification_hooks.js';

export interface CreateTenantInput {
  name: string;
  slug: string;
  /** Canonical country ('India' | 'USA') — picks the regional Terms document. */
  country: string;
  /**
   * The Terms revision whose text the client showed. When sent it must be the
   * current one (see acceptTenantTerms); clients that predate it don't send it.
   */
  documentVersion?: string | undefined;
}

/**
 * An org consents to the Terms text it was shown. A client whose own copy of
 * the text is older than the current revision (a portal tab opened before a
 * release, an app build that predates it) must not record consent to text its
 * user never saw.
 */
function assertShownCurrentTerms(documentVersion: string | undefined): void {
  if (documentVersion !== CURRENT_TERMS_VERSION) {
    throw new Conflict(
      'The Terms & Conditions have been updated — reload the page or update the app to review the current version',
      'terms_version_stale',
      { currentVersion: CURRENT_TERMS_VERSION },
    );
  }
}

/**
 * Create a tenant and make the creator its owner, atomically. Creation implies
 * acceptance of the current Terms & Conditions (the route requires an explicit
 * acceptTerms flag), so the acceptance columns are stamped in the same insert.
 */
export async function createTenant(ownerUserId: string, input: CreateTenantInput): Promise<Tenant> {
  if (input.documentVersion !== undefined) assertShownCurrentTerms(input.documentVersion);
  try {
    const created = await db.transaction(async (tx) => {
      const [tenant] = await tx
        .insert(tenants)
        .values({
          name: input.name,
          slug: input.slug,
          country: input.country,
          termsVersion: CURRENT_TERMS_VERSION,
          termsRegion: termsRegionForCountry(input.country),
          termsAcceptedAt: new Date(),
          termsAcceptedByUserId: ownerUserId,
        })
        .returning();
      if (!tenant) throw new Error('tenant insert returned no row');
      await tx
        .insert(tenantMembers)
        .values({ userId: ownerUserId, tenantId: tenant.id, role: 'owner' });
      return tenant;
    });
    // The admin team hears about every new org, once it's committed.
    await onOrgCreated(created.id);
    return created;
  } catch (err) {
    if (isUniqueViolation(err)) throw new Conflict('Slug already taken', 'slug_taken');
    throw err;
  }
}

/**
 * Tenants the user is a member of, each with the user's own role there
 * (`myRole`), so the portals can tell which controls to offer without
 * fetching the whole team. `mySuperAdmin` is only ever true on the Circls
 * row: the user may open partner orgs that ask Circls for help.
 */
export async function listTenantsForUser(
  userId: string,
): Promise<Array<Tenant & { myRole: TenantRole; mySuperAdmin: boolean }>> {
  const rows = await db
    .select({ tenant: tenants, role: tenantMembers.role, superAdmin: tenantMembers.superAdmin })
    .from(tenantMembers)
    .innerJoin(tenants, eq(tenants.id, tenantMembers.tenantId))
    .where(eq(tenantMembers.userId, userId));
  return rows.map((r) => ({
    ...r.tenant,
    myRole: r.role,
    mySuperAdmin: r.tenant.isPlatform && r.superAdmin,
  }));
}

/** Admin-only: every tenant on the platform, deleted ones aside. */
export async function listAllTenants(): Promise<Tenant[]> {
  return db.select().from(tenants).where(isNull(tenants.deletedAt));
}

/** Unscoped lookup — callers assert tenant membership on the result. */
export async function getTenantById(tenantId: string): Promise<Tenant | undefined> {
  return db.query.tenants.findFirst({ where: eq(tenants.id, tenantId) });
}

// ── Org/brand profile (PR #107) ───────────────────────────────────────────────

/**
 * The org/brand profile as the partner editor sees it. Carries the editable
 * profile fields plus the derived logo URL. Billing/commission fields are
 * deliberately excluded — they live on the admin surfaces, not the org editor.
 */
export interface TenantProfileDTO {
  id: string;
  name: string;
  slug: string;
  description: string | null;
  contactEmail: string | null;
  contactPhone: string | null;
  websiteUrl: string | null;
  socials: TenantSocials | null;
  addressLine1: string | null;
  addressLine2: string | null;
  city: string | null;
  state: string | null;
  postalCode: string | null;
  country: string | null;
  logoStorageKey: string | null;
  logoUrl: string | null;
  status: Tenant['status'];
  termsVersion: string | null;
  termsRegion: TermsRegion | null;
  termsAcceptedAt: string | null;
  /** Which kinds of email the org gets (Settings → Notifications). */
  emailPrefs: Required<TenantEmailPrefs>;
}

function toTenantProfile(t: Tenant): TenantProfileDTO {
  return {
    id: t.id,
    name: t.name,
    slug: t.slug,
    description: t.description,
    contactEmail: t.contactEmail,
    contactPhone: t.contactPhone,
    websiteUrl: t.websiteUrl,
    socials: t.socials ?? null,
    addressLine1: t.addressLine1,
    addressLine2: t.addressLine2,
    city: t.city,
    state: t.state,
    postalCode: t.postalCode,
    country: t.country,
    logoStorageKey: t.logoStorageKey,
    logoUrl: t.logoStorageKey ? getStorage().publicUrl(t.logoStorageKey) : null,
    status: t.status,
    termsVersion: t.termsVersion,
    termsRegion: t.termsRegion,
    termsAcceptedAt: t.termsAcceptedAt ? t.termsAcceptedAt.toISOString() : null,
    emailPrefs: resolveEmailPrefs(t.emailPrefs),
  };
}

// ── Terms & Conditions acceptance ─────────────────────────────────────────────

export interface AcceptTermsInput {
  /**
   * The revision the client asks to accept. Optional — when present it must
   * match the current version.
   */
  version?: string | undefined;
  /**
   * The revision whose text the client showed the accepting user; required,
   * and must be the current one (see assertShownCurrentTerms). `version` alone
   * can't prove that: the partner app sends the server's current version
   * whatever text it displays.
   */
  documentVersion?: string | undefined;
  /** Canonical country ('India' | 'USA'). Required if the org has none yet. */
  country?: string | undefined;
}

/**
 * Record acceptance of the current Terms & Conditions for an existing org.
 * Caller has already asserted the actor may bind the org (tenant.update cap).
 */
export async function acceptTenantTerms(
  tenantId: string,
  actorUserId: string,
  input: AcceptTermsInput,
): Promise<TenantProfileDTO> {
  if (input.version !== undefined && input.version !== CURRENT_TERMS_VERSION) {
    throw new Conflict('The Terms & Conditions have been updated — reload to review the current version', 'terms_version_stale', {
      currentVersion: CURRENT_TERMS_VERSION,
    });
  }
  assertShownCurrentTerms(input.documentVersion);
  const tenant = await getTenantById(tenantId);
  if (!tenant) throw new NotFound('Tenant not found', 'tenant_not_found');
  // The org's country on file picks its document. A client that showed
  // another region's Terms showed the wrong text: refuse rather than record
  // consent to it.
  if (
    tenant.country &&
    input.country &&
    termsRegionForCountry(input.country) !== termsRegionForCountry(tenant.country)
  ) {
    throw new Conflict(
      `These Terms are for another country — your organisation is based in ${tenant.country}`,
      'terms_region_mismatch',
      { country: tenant.country },
    );
  }
  const country = tenant.country ?? input.country;
  if (!country) {
    throw new BadRequest('Organisation country is required to pick the applicable Terms', 'country_required');
  }
  const [row] = await db
    .update(tenants)
    .set({
      // Backfill the org country when acceptance is the first time we learn it.
      ...(tenant.country ? {} : { country }),
      termsVersion: CURRENT_TERMS_VERSION,
      termsRegion: termsRegionForCountry(country),
      termsAcceptedAt: new Date(),
      termsAcceptedByUserId: actorUserId,
    })
    .where(eq(tenants.id, tenantId))
    .returning();
  if (!row) throw new NotFound('Tenant not found', 'tenant_not_found');
  return toTenantProfile(row);
}

export async function getTenantProfile(tenantId: string): Promise<TenantProfileDTO> {
  const row = await getTenantById(tenantId);
  if (!row) throw new NotFound('Tenant not found', 'tenant_not_found');
  return toTenantProfile(row);
}

export interface UpdateTenantProfileInput {
  name?: string;
  description?: string | null;
  contactEmail?: string | null;
  contactPhone?: string | null;
  websiteUrl?: string | null;
  socials?: TenantSocials | null;
  addressLine1?: string | null;
  addressLine2?: string | null;
  city?: string | null;
  state?: string | null;
  postalCode?: string | null;
  country?: string | null;
  /** Merged into the stored preferences: only the kinds given change. */
  emailPrefs?: TenantEmailPrefs;
}

/**
 * `actorUserId` attributes the audit entry written when the email preferences
 * change (who switched an org's emails off is worth knowing later).
 */
export async function updateTenantProfile(
  tenantId: string,
  input: UpdateTenantProfileInput,
  actorUserId?: string,
): Promise<TenantProfileDTO> {
  const set: Partial<typeof tenants.$inferInsert> = {};
  if (input.name !== undefined) set.name = input.name;
  if (input.description !== undefined) set.description = input.description;
  if (input.contactEmail !== undefined) set.contactEmail = input.contactEmail;
  if (input.contactPhone !== undefined) set.contactPhone = input.contactPhone;
  if (input.websiteUrl !== undefined) set.websiteUrl = input.websiteUrl;
  if (input.socials !== undefined) set.socials = input.socials;
  if (input.addressLine1 !== undefined) set.addressLine1 = input.addressLine1;
  if (input.addressLine2 !== undefined) set.addressLine2 = input.addressLine2;
  if (input.city !== undefined) set.city = input.city;
  if (input.state !== undefined) set.state = input.state;
  if (input.postalCode !== undefined) set.postalCode = input.postalCode;
  if (input.country !== undefined) set.country = input.country;
  const prefsPatch = input.emailPrefs;
  const hasPrefs = prefsPatch !== undefined && Object.keys(prefsPatch).length > 0;

  if (Object.keys(set).length === 0 && !hasPrefs) return getTenantProfile(tenantId);
  const row = await db.transaction(async (tx) => {
    let before: Required<TenantEmailPrefs> | null = null;
    if (hasPrefs) {
      const [cur] = await tx
        .select({ emailPrefs: tenants.emailPrefs })
        .from(tenants)
        .where(eq(tenants.id, tenantId))
        .for('update')
        .limit(1);
      if (!cur) throw new NotFound('Tenant not found', 'tenant_not_found');
      before = resolveEmailPrefs(cur.emailPrefs);
      set.emailPrefs = { ...(cur.emailPrefs ?? {}), ...prefsPatch };
    }
    const [updated] = await tx.update(tenants).set(set).where(eq(tenants.id, tenantId)).returning();
    if (!updated) throw new NotFound('Tenant not found', 'tenant_not_found');
    const after = resolveEmailPrefs(updated.emailPrefs);
    if (before && actorUserId && (before.booking !== after.booking || before.listing !== after.listing)) {
      await writeAudit(tx, { tenantId, actorUserId }, 'tenant.email_prefs_updated', 'tenant', tenantId, before, after);
    }
    return updated;
  });
  return toTenantProfile(row);
}

// ── Public org/brand (PR #108) ────────────────────────────────────────────────

/**
 * Compact brand summary embedded in public venue/event/membership payloads so a
 * card can show "by {org}" without a second round-trip. Never carries
 * private/billing fields.
 */
export interface BrandSummary {
  id: string;
  slug: string;
  name: string;
  logoUrl: string | null;
}

export function toBrandSummary(b: {
  id: string;
  slug: string;
  name: string;
  logoStorageKey: string | null;
}): BrandSummary {
  return {
    id: b.id,
    slug: b.slug,
    name: b.name,
    logoUrl: b.logoStorageKey ? getStorage().publicUrl(b.logoStorageKey) : null,
  };
}

/**
 * Public org profile returned by GET /v1/consumer/orgs/:slug. Exposes every
 * profile field EXCEPT internal/billing (commission_bps, subscription/internal
 * status, is_platform) — those never leave the server.
 */
export interface PublicOrg {
  id: string;
  slug: string;
  name: string;
  description: string | null;
  logoUrl: string | null;
  websiteUrl: string | null;
  contactEmail: string | null;
  contactPhone: string | null;
  socials: TenantSocials | null;
  address: {
    line1: string | null;
    line2: string | null;
    city: string | null;
    state: string | null;
    postalCode: string | null;
    country: string | null;
  };
}

/** Compact row for the public organisers directory. */
export interface PublicOrgSummary {
  id: string;
  slug: string;
  name: string;
  description: string | null;
  logoUrl: string | null;
  city: string | null;
  country: string | null;
}

/** All active, non-platform orgs A→Z — the public organisers directory. */
export async function listPublicOrgs(): Promise<PublicOrgSummary[]> {
  const rows = await db.query.tenants.findMany({
    where: and(
      eq(tenants.status, 'active'),
      eq(tenants.isPlatform, false),
      eq(tenants.hiddenFromCatalog, false),
    ),
    orderBy: asc(tenants.name),
  });
  return rows.map((row) => ({
      id: row.id,
      slug: row.slug,
      name: row.name,
      description: row.description,
      logoUrl: row.logoStorageKey ? getStorage().publicUrl(row.logoStorageKey) : null,
      city: row.city,
      country: row.country,
    }));
}

/** A single active org by slug, or null (inactive/missing → caller 404s). */
export async function getPublicOrgBySlug(slug: string): Promise<PublicOrg | null> {
  // Live rows only: a deleted organisation may share its slug with a new one.
  const row = await db.query.tenants.findFirst({
    where: and(eq(tenants.slug, slug), isNull(tenants.deletedAt)),
  });
  if (!row || row.status !== 'active' || row.isPlatform || row.hiddenFromCatalog) return null;
  return {
    id: row.id,
    slug: row.slug,
    name: row.name,
    description: row.description,
    logoUrl: row.logoStorageKey ? getStorage().publicUrl(row.logoStorageKey) : null,
    websiteUrl: row.websiteUrl,
    contactEmail: row.contactEmail,
    contactPhone: row.contactPhone,
    socials: row.socials ?? null,
    address: {
      line1: row.addressLine1,
      line2: row.addressLine2,
      city: row.city,
      state: row.state,
      postalCode: row.postalCode,
      country: row.country,
    },
  };
}

// ── Org logo (PR #107) ────────────────────────────────────────────────────────

/** Image content-types we accept, mapped to the stored key extension. */
const LOGO_TYPES: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
};
const MAX_LOGO_BYTES = 10 * 1024 * 1024; // 10 MiB

function logoPrefix(tenantId: string): string {
  return `tenants/${tenantId}/logo/`;
}

/** Step 1: presign a PUT the client uploads the logo straight to R2. */
export async function presignTenantLogo(tenantId: string, contentType: string) {
  const ext = LOGO_TYPES[contentType];
  if (!ext) {
    throw new Conflict(
      `Unsupported image type "${contentType}" (allowed: ${Object.keys(LOGO_TYPES).join(', ')})`,
      'unsupported_media_type',
    );
  }
  const { randomUUID } = await import('node:crypto');
  const key = `${logoPrefix(tenantId)}${randomUUID()}.${ext}`;
  return getStorage().presignUpload({ key, contentType });
}

/**
 * Step 2: confirm the upload. HEAD R2 for the real size/type, persist the key,
 * and delete the previously-set logo object (single-image semantics).
 */
export async function finalizeTenantLogo(
  tenantId: string,
  storageKey: string,
): Promise<TenantProfileDTO> {
  if (!storageKey.startsWith(logoPrefix(tenantId))) {
    throw new Conflict('storageKey does not belong to this tenant', 'bad_storage_key');
  }
  const storage = getStorage();
  const head = await storage.head(storageKey);
  if (!head) throw new Conflict('No uploaded object found for that storageKey', 'upload_not_found');
  if (!LOGO_TYPES[head.contentType]) {
    await storage.delete(storageKey);
    throw new Conflict(
      `Uploaded object is "${head.contentType}", not an allowed image type`,
      'unsupported_media_type',
    );
  }
  if (head.sizeBytes > MAX_LOGO_BYTES) {
    await storage.delete(storageKey);
    throw new Conflict(`Image is ${head.sizeBytes} bytes; max is ${MAX_LOGO_BYTES}`, 'image_too_large');
  }

  const existing = await getTenantById(tenantId);
  if (!existing) throw new NotFound('Tenant not found', 'tenant_not_found');

  const [row] = await db
    .update(tenants)
    .set({ logoStorageKey: storageKey })
    .where(eq(tenants.id, tenantId))
    .returning();
  if (!row) throw new NotFound('Tenant not found', 'tenant_not_found');

  // Best-effort GC of the replaced object (never block the response on it).
  if (existing.logoStorageKey && existing.logoStorageKey !== storageKey) {
    await storage.delete(existing.logoStorageKey).catch(() => {});
  }
  return toTenantProfile(row);
}

/** Remove the org logo (clears the column + deletes the object). */
export async function removeTenantLogo(tenantId: string): Promise<TenantProfileDTO> {
  const existing = await getTenantById(tenantId);
  if (!existing) throw new NotFound('Tenant not found', 'tenant_not_found');
  const [row] = await db
    .update(tenants)
    .set({ logoStorageKey: null })
    .where(eq(tenants.id, tenantId))
    .returning();
  if (!row) throw new NotFound('Tenant not found', 'tenant_not_found');
  if (existing.logoStorageKey) {
    await getStorage().delete(existing.logoStorageKey).catch(() => {});
  }
  return toTenantProfile(row);
}
