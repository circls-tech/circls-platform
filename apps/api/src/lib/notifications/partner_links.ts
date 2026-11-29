/**
 * Links into the partner portal for messages about one organisation.
 *
 * The portal opens whichever org its user last had open and never asks, so a
 * link about an org names it (`?tenantId=`): someone in several orgs then
 * lands in the right one. The portal ignores the parameter for an org the
 * signed-in user isn't a member of.
 */
import { env } from '../../config/env.js';

const trimSlash = (u: string): string => u.replace(/\/+$/, '');

/** `path` is the portal page ("/events/<id>"); omitted ⇒ the org's dashboard. */
export function partnerPortalUrl(tenantId: string, path = '/dashboard'): string {
  const page = path.startsWith('/') ? path : `/${path}`;
  const sep = page.includes('?') ? '&' : '?';
  return `${trimSlash(env.PARTNERS_BASE_URL)}${page}${sep}tenantId=${encodeURIComponent(tenantId)}`;
}
