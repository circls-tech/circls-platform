import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ACTIVE_TENANT_STORAGE_KEY,
  linkedTenantId,
  pickActiveTenantId,
  rememberActiveTenant,
} from './active_tenant';

describe('linkedTenantId', () => {
  it('reads the org a link names', () => {
    expect(linkedTenantId('?tenantId=t2')).toBe('t2');
    expect(linkedTenantId('?code=abc&tenantId=t2')).toBe('t2');
  });

  it('is null when the link names none', () => {
    expect(linkedTenantId('')).toBeNull();
    expect(linkedTenantId('?code=abc')).toBeNull();
    expect(linkedTenantId('?tenantId=')).toBeNull();
  });
});

describe('pickActiveTenantId', () => {
  const mine = ['t1', 't2', 't3'];

  it('opens the org last chosen when no link names one', () => {
    expect(pickActiveTenantId(mine, 't2', null)).toBe('t2');
  });

  it('opens the linked org over the one last chosen', () => {
    expect(pickActiveTenantId(mine, 't2', 't3')).toBe('t3');
  });

  it('ignores a linked org the member does not belong to', () => {
    expect(pickActiveTenantId(mine, 't2', 'someone-elses')).toBe('t2');
  });

  it('falls back to the first org when nothing is remembered or it is no longer theirs', () => {
    expect(pickActiveTenantId(mine, null, null)).toBe('t1');
    expect(pickActiveTenantId(mine, 'removed', null)).toBe('t1');
    expect(pickActiveTenantId(mine, 'removed', 'someone-elses')).toBe('t1');
  });

  it('is null for a member of no org', () => {
    expect(pickActiveTenantId([], 't1', 't1')).toBeNull();
  });
});

describe('rememberActiveTenant', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('stores the org as the one to open next', () => {
    const m = new Map<string, string>();
    vi.stubGlobal('localStorage', { setItem: (k: string, v: string) => void m.set(k, v) });
    rememberActiveTenant('t2');
    expect(m.get(ACTIVE_TENANT_STORAGE_KEY)).toBe('t2');
  });

  it('does not throw when storage is unavailable', () => {
    vi.stubGlobal('localStorage', {
      setItem: () => {
        throw new Error('blocked');
      },
    });
    expect(() => rememberActiveTenant('t2')).not.toThrow();
  });
});
