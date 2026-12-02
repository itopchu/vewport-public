import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, renderHook } from '@testing-library/react';
import { OrgRole, SystemRole } from '@vewport/shared-types';

/**
 * Truth table for the REAL `usePairingPolicy` implementation (ADR 175
 * effective-lock semantics) — the affordance components mock this hook, so
 * the resolution itself is proven here:
 *
 *   effective  = screen.pairingLocked ?? org.disableSelfServicePairing
 *   restricted = effective === true && !isSuperAdmin
 *
 * Key deltas from the pre-ADR-175 behaviour:
 *   - NO owner exemption: the org lock now restricts the OWNER too (the
 *     server refuses owners as well; they lift the lock instead).
 *   - SUPER_ADMIN keeps the bypass (mirrors `assertPairingAllowed`).
 *   - A screen-level override wins in both directions: `false` opens the
 *     screen despite the org lock; `true` locks it despite an open org.
 *
 * The org flag is seeded through `primePairingFlag` (the module-level cache)
 * so every case resolves synchronously — no fetch, no waitFor.
 */

// Mutable auth state the mocked store serves; each test overwrites fields.
const authState: {
  activeOrgId: string | null;
  organizations: Array<{ id: string; role: OrgRole }>;
  user: { systemRole: SystemRole } | null;
} = {
  activeOrgId: 'org-1',
  organizations: [{ id: 'org-1', role: OrgRole.OWNER }],
  user: { systemRole: SystemRole.USER },
};

vi.mock('@/stores/authStore', () => ({
  useAuthStore: (selector: (state: typeof authState) => unknown) =>
    selector(authState),
}));

// The hook only fetches when the flag cache misses; every test primes the
// cache first, so this never runs — mocked to keep the module import inert.
vi.mock('@/lib/organizations-api', () => ({
  getCurrentOrganization: vi.fn(async () => ({
    disableSelfServicePairing: false,
  })),
}));

import { primePairingFlag, usePairingPolicy } from '../usePairingPolicy';

function setUser(role: OrgRole, systemRole: SystemRole = SystemRole.USER): void {
  authState.activeOrgId = 'org-1';
  authState.organizations = [{ id: 'org-1', role }];
  authState.user = { systemRole };
}

describe('usePairingPolicy — ADR 175 effective-lock truth table', () => {
  afterEach(() => {
    cleanup();
  });

  it('org lock ON restricts the OWNER too (owner exemption removed)', () => {
    setUser(OrgRole.OWNER);
    primePairingFlag('org-1', true);

    const { result } = renderHook(() => usePairingPolicy());

    expect(result.current.restricted).toBe(true);
    expect(result.current.isOwner).toBe(true);
    expect(result.current.disableSelfServicePairing).toBe(true);
  });

  it('org lock ON restricts EDITOR (unchanged)', () => {
    setUser(OrgRole.EDITOR);
    primePairingFlag('org-1', true);

    const { result } = renderHook(() => usePairingPolicy());

    expect(result.current.restricted).toBe(true);
    expect(result.current.isOwner).toBe(false);
  });

  it('SUPER_ADMIN bypasses the org lock', () => {
    setUser(OrgRole.OWNER, SystemRole.SUPER_ADMIN);
    primePairingFlag('org-1', true);

    const { result } = renderHook(() => usePairingPolicy());

    expect(result.current.restricted).toBe(false);
    expect(result.current.isSuperAdmin).toBe(true);
  });

  it('SUPER_ADMIN bypasses even a screen-level lock', () => {
    setUser(OrgRole.OWNER, SystemRole.SUPER_ADMIN);
    primePairingFlag('org-1', false);

    const { result } = renderHook(() =>
      usePairingPolicy({ pairingLocked: true }),
    );

    expect(result.current.restricted).toBe(false);
  });

  it('screen-level Open (pairingLocked=false) wins over the org lock', () => {
    setUser(OrgRole.EDITOR);
    primePairingFlag('org-1', true);

    const { result } = renderHook(() =>
      usePairingPolicy({ pairingLocked: false }),
    );

    expect(result.current.restricted).toBe(false);
    // The raw org flag is still surfaced unchanged.
    expect(result.current.disableSelfServicePairing).toBe(true);
  });

  it('screen-level Locked (pairingLocked=true) wins over an open org', () => {
    setUser(OrgRole.OWNER);
    primePairingFlag('org-1', false);

    const { result } = renderHook(() =>
      usePairingPolicy({ pairingLocked: true }),
    );

    expect(result.current.restricted).toBe(true);
  });

  it('screen pairingLocked=null inherits the org default (lock ON)', () => {
    setUser(OrgRole.ADMIN);
    primePairingFlag('org-1', true);

    const { result } = renderHook(() =>
      usePairingPolicy({ pairingLocked: null }),
    );

    expect(result.current.restricted).toBe(true);
  });

  it('default: org lock OFF, no screen override → unrestricted', () => {
    setUser(OrgRole.VIEWER);
    primePairingFlag('org-1', false);

    const { result } = renderHook(() => usePairingPolicy());

    expect(result.current.restricted).toBe(false);
    expect(result.current.loading).toBe(false);
  });
});
