/**
 * Which organisation the portal opens: the one a link names, else the one last
 * chosen on this device, else the member's first. Nothing asks; switching is
 * the org menu in the top bar.
 */

/** localStorage key of the org last chosen on this device. */
export const ACTIVE_TENANT_STORAGE_KEY = 'circls.activeTenantId';

/** Query parameter a link uses to name its org (our emails carry it). */
export const TENANT_LINK_PARAM = 'tenantId';

/** The org a URL's query string names, if any. */
export function linkedTenantId(search: string): string | null {
  return new URLSearchParams(search).get(TENANT_LINK_PARAM) || null;
}

/**
 * The org to open. A linked org wins only when the member belongs to it, so a
 * link to someone else's org leaves them where they were.
 */
export function pickActiveTenantId(
  tenantIds: readonly string[],
  current: string | null,
  linked: string | null,
): string | null {
  if (linked && tenantIds.includes(linked)) return linked;
  if (current && tenantIds.includes(current)) return current;
  return tenantIds[0] ?? null;
}

/**
 * Remember an org as the one to open next, from outside <OrgProvider> (the
 * invite page, which sits outside the signed-in layout).
 */
export function rememberActiveTenant(id: string): void {
  try {
    localStorage.setItem(ACTIVE_TENANT_STORAGE_KEY, id);
  } catch {
    /* storage unavailable: the portal falls back to the first org */
  }
}
