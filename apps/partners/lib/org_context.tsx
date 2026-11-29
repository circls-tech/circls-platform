'use client';
import { createContext, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { useMyTenants } from '@/lib/api/queries';
import type { Tenant } from '@/lib/api/types';
import { ACTIVE_TENANT_STORAGE_KEY, linkedTenantId, pickActiveTenantId } from '@/lib/active_tenant';

const STORAGE_KEY = ACTIVE_TENANT_STORAGE_KEY;

interface OrgContextValue {
  activeTenantId: string | null;
  setActiveTenantId: (id: string) => void;
  tenants: Tenant[];
}

const OrgContext = createContext<OrgContextValue | null>(null);

export function OrgProvider({ children }: { children: React.ReactNode }) {
  const { data: tenants = [] } = useMyTenants();

  const [activeTenantId, setActiveTenantIdState] = useState<string | null>(() => {
    if (typeof window === 'undefined') return null;
    return localStorage.getItem(STORAGE_KEY) ?? null;
  });

  // A link's `?tenantId=` is honoured once, for the page the portal was opened
  // on: after that the org menu decides, whatever the URL still says.
  const linkChecked = useRef(false);

  // Once tenants load:
  //  1. Open the org the link names (`?tenantId=`, as our emails carry), when
  //     it is one of the member's — the email is about that org, not the one
  //     they happened to use last.
  //  2. Default to the first tenant when no persisted choice exists.
  //  3. Reconcile a stale localStorage id that no longer belongs to this user
  //     (e.g. the tenant was removed) — reset to the first available tenant so
  //     they are never stranded on 403 / empty venue lists.
  useEffect(() => {
    if (tenants.length === 0) return;
    const linked = linkChecked.current ? null : linkedTenantId(window.location.search);
    linkChecked.current = true;
    const next = pickActiveTenantId(tenants.map((t) => t.id), activeTenantId, linked);
    if (next && next !== activeTenantId) {
      setActiveTenantIdState(next);
      localStorage.setItem(STORAGE_KEY, next);
    }
  }, [tenants, activeTenantId]);

  function setActiveTenantId(id: string) {
    setActiveTenantIdState(id);
    localStorage.setItem(STORAGE_KEY, id);
  }

  const value = useMemo<OrgContextValue>(
    () => ({ activeTenantId, setActiveTenantId, tenants }),
    [activeTenantId, tenants],
  );

  return <OrgContext.Provider value={value}>{children}</OrgContext.Provider>;
}

export function useOrg(): OrgContextValue {
  const ctx = useContext(OrgContext);
  if (!ctx) throw new Error('useOrg must be used within <OrgProvider>');
  return ctx;
}
