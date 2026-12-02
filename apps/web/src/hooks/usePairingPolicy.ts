'use client';

import { useEffect, useState } from 'react';
import { OrgRole, SystemRole } from '@vewport/shared-types';
import { useAuthStore } from '@/stores/authStore';
import { getCurrentOrganization } from '@/lib/organizations-api';

/**
 * Resolved pairing-security policy for the active org + current user
 * (pairing-redesign P2.3, web half; effective-lock semantics per ADR 175).
 *
 * The org-level lock default (`disableSelfServicePairing`) is NOT carried on
 * the persisted auth store (which only knows id/name/slug/plan/role per org),
 * so this hook lazily fetches the active org detail and derives whether the
 * current user may still pair screens. Callers that hold a screen row pass
 * it so the per-screen tri-state override participates, mirroring the
 * server's `assertPairingAllowed`:
 *
 *   effective  = screen.pairingLocked ?? org.disableSelfServicePairing
 *   restricted = effective is ON **and** the user is not a platform
 *                SUPER_ADMIN.
 *
 * ADR 175 removed the former OWNER exemption: the server refuses OWNERS too
 * while the effective lock is ON (the OWNER lifts the lock in settings
 * instead of bypassing it), so the affordances hide for owners as well.
 * Only SUPER_ADMIN keeps the bypass, matching the server gate.
 *
 * When `restricted` is true the pairing affordances (Pair a device / Claim
 * device / Add screen's pairing step) must be hidden or disabled with the
 * pairing-locked hint. When false (the default + every pre-existing org),
 * the affordances behave byte-for-byte as before.
 */
export interface PairingPolicy {
  /** Effective pairing lock is ON and this user is not SUPER_ADMIN → block pairing. */
  restricted: boolean;
  /** This user is the OWNER of the active org (can lift the lock in settings). */
  isOwner: boolean;
  /** This user is a platform SUPER_ADMIN (bypasses the pairing lock). */
  isSuperAdmin: boolean;
  /** The raw org flag (undefined until the org detail has loaded). */
  disableSelfServicePairing: boolean | undefined;
  /** True until the first org-detail fetch resolves (or fails). */
  loading: boolean;
}

/**
 * The screen-shaped slice the hook needs to apply the ADR 175 per-screen
 * override. Structural (not the full `Screen`) so detail cards can pass
 * whatever row shape they hold; `true` locks THIS screen even when the org
 * default is open, `false` explicitly opens it even when the org-wide lock
 * is ON, and `null`/absent inherits the org default.
 */
export interface PairingPolicyScreen {
  pairingLocked?: boolean | null;
}

// Module-level cache of the org flag, keyed by org id, so the multiple
// affordance mount points (PairingAccessCard, ScreenClaimDevicePrompt,
// AddScreenModal, the screens-page Add button) share a single fetch instead
// of each firing their own. A pending promise is cached too, so concurrent
// mounts dedupe to one in-flight request.
const flagCache = new Map<string, boolean>();
const inflight = new Map<string, Promise<boolean>>();

function loadFlag(orgId: string): Promise<boolean> {
  const cached = flagCache.get(orgId);
  if (cached !== undefined) return Promise.resolve(cached);
  const existing = inflight.get(orgId);
  if (existing) return existing;
  const promise = getCurrentOrganization()
    .then((org) => {
      const value = org.disableSelfServicePairing;
      flagCache.set(orgId, value);
      return value;
    })
    .finally(() => {
      inflight.delete(orgId);
    });
  inflight.set(orgId, promise);
  return promise;
}

/**
 * Invalidate the cached org flag (call after an OWNER saves the toggle so the
 * affordances re-derive without a full reload). When `value` is provided the
 * cache is primed to it directly (the PATCH response already carries the new
 * value), avoiding a follow-up fetch.
 */
export function primePairingFlag(orgId: string, value: boolean): void {
  flagCache.set(orgId, value);
  inflight.delete(orgId);
}

export function usePairingPolicy(screen?: PairingPolicyScreen): PairingPolicy {
  const activeOrgId = useAuthStore((state) => state.activeOrgId);
  const organizations = useAuthStore((state) => state.organizations);
  const systemRole = useAuthStore((state) => state.user?.systemRole);

  const activeOrg = organizations.find((o) => o.id === activeOrgId) ?? null;
  const isOwner = activeOrg?.role === OrgRole.OWNER;
  const isSuperAdmin = systemRole === SystemRole.SUPER_ADMIN;

  const [flag, setFlag] = useState<boolean | undefined>(() =>
    activeOrgId ? flagCache.get(activeOrgId) : undefined,
  );
  const [loading, setLoading] = useState<boolean>(() =>
    activeOrgId ? flagCache.get(activeOrgId) === undefined : false,
  );

  useEffect(() => {
    if (!activeOrgId) {
      setFlag(undefined);
      setLoading(false);
      return;
    }
    const cached = flagCache.get(activeOrgId);
    if (cached !== undefined) {
      setFlag(cached);
      setLoading(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    loadFlag(activeOrgId)
      .then((value) => {
        if (!cancelled) setFlag(value);
      })
      .catch(() => {
        // Fail open: a failed org-detail fetch must never wrongly hide the
        // pairing affordances. Treat the flag as false (its default) so they
        // behave as today; the server still enforces the real gate
        // (`assertPairingAllowed`) on the actual pairing request.
        if (!cancelled) setFlag(false);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [activeOrgId]);

  // Effective lock mirrors the server's `assertPairingAllowed` (ADR 175):
  // the screen's tri-state override wins when present; `null`/absent
  // inherits the org default. No OWNER exemption — the server refuses
  // owners too while the lock is ON; only SUPER_ADMIN bypasses.
  const effectiveLocked = screen?.pairingLocked ?? flag;
  const restricted = effectiveLocked === true && !isSuperAdmin;

  return {
    restricted,
    isOwner,
    isSuperAdmin,
    disableSelfServicePairing: flag,
    loading,
  };
}
