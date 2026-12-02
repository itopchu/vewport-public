'use client';

import { create } from 'zustand';
import { persist, createJSONStorage } from 'zustand/middleware';
import type {
  AuthOrganization,
  AuthSession,
  AuthUser,
} from '@vewport/shared-types';

interface AuthState {
  user: AuthUser | null;
  organizations: AuthOrganization[];
  activeOrgId: string | null;
  /**
   * The org's currently-selected site (a.k.a. location). Mirrors
   * `activeOrgId`: persisted, injected as the `X-Site-Id` header on
   * site-scoped requests, and reset to `null` whenever the active org
   * changes (a new org's sites differ). `null` means "not yet bootstrapped";
   * the `useActiveSite` hook resolves it to the org's default site once the
   * site list loads.
   */
  activeSiteId: string | null;
  accessToken: string | null;
  refreshToken: string | null;
  accessTokenExpiresAt: string | null;
  refreshTokenExpiresAt: string | null;
  hydrated: boolean;
  setSession: (session: AuthSession) => void;
  updateTokens: (tokens: Pick<AuthSession, 'accessToken' | 'refreshToken' | 'accessTokenExpiresAt' | 'refreshTokenExpiresAt'>) => void;
  setActiveOrg: (orgId: string) => void;
  setActiveSite: (siteId: string | null) => void;
  setUser: (user: AuthUser) => void;
  setOrganizations: (orgs: AuthOrganization[]) => void;
  clear: () => void;
  markHydrated: () => void;
}

const INITIAL_STATE: Omit<AuthState, 'setSession' | 'updateTokens' | 'setActiveOrg' | 'setActiveSite' | 'setUser' | 'setOrganizations' | 'clear' | 'markHydrated'> = {
  user: null,
  organizations: [],
  activeOrgId: null,
  activeSiteId: null,
  accessToken: null,
  refreshToken: null,
  accessTokenExpiresAt: null,
  refreshTokenExpiresAt: null,
  hydrated: false,
};

export const useAuthStore = create<AuthState>()(
  persist(
    (set, get) => ({
      ...INITIAL_STATE,
      setSession: (session) => {
        const current = get();
        const firstOrgId = session.organizations[0]?.id ?? null;
        const has = (id: string | null | undefined): boolean =>
          !!id && session.organizations.some((o) => o.id === id);
        // Priority: an in-session active org the user already picked >
        // the server-persisted last-active org (ADR 182 workspace default) >
        // the first org. Single-org users always land on their only org.
        const preservedOrgId = has(current.activeOrgId)
          ? current.activeOrgId
          : has(session.user.lastActiveOrgId)
            ? session.user.lastActiveOrgId
            : firstOrgId;
        set({
          user: session.user,
          organizations: session.organizations,
          activeOrgId: preservedOrgId,
          accessToken: session.accessToken,
          refreshToken: session.refreshToken,
          accessTokenExpiresAt: session.accessTokenExpiresAt,
          refreshTokenExpiresAt: session.refreshTokenExpiresAt,
        });
      },
      updateTokens: (tokens) => {
        set({
          accessToken: tokens.accessToken,
          refreshToken: tokens.refreshToken,
          accessTokenExpiresAt: tokens.accessTokenExpiresAt,
          refreshTokenExpiresAt: tokens.refreshTokenExpiresAt,
        });
      },
      setActiveOrg: (orgId) => {
        const orgs = get().organizations;
        if (!orgs.some((o) => o.id === orgId)) {
          return;
        }
        // The new org's sites differ from the prior org's; drop the stale
        // active site so `useActiveSite` re-bootstraps to the new org's
        // default once its site list loads.
        set({ activeOrgId: orgId, activeSiteId: null });
      },
      setActiveSite: (siteId) => set({ activeSiteId: siteId }),
      setUser: (user) => set({ user }),
      setOrganizations: (organizations) => {
        const active = get().activeOrgId;
        const nextActive = active && organizations.some((o) => o.id === active)
          ? active
          : (organizations[0]?.id ?? null);
        set({ organizations, activeOrgId: nextActive });
      },
      clear: () => set({ ...INITIAL_STATE, hydrated: true }),
      markHydrated: () => set({ hydrated: true }),
    }),
    {
      name: 'vewport.auth',
      storage: createJSONStorage(() => (typeof window === 'undefined' ? dummyStorage : window.localStorage)),
      partialize: (state) => ({
        user: state.user,
        organizations: state.organizations,
        activeOrgId: state.activeOrgId,
        activeSiteId: state.activeSiteId,
        accessToken: state.accessToken,
        refreshToken: state.refreshToken,
        accessTokenExpiresAt: state.accessTokenExpiresAt,
        refreshTokenExpiresAt: state.refreshTokenExpiresAt,
      }),
      onRehydrateStorage: () => (state) => {
        state?.markHydrated();
      },
    },
  ),
);

const dummyStorage = {
  getItem: (): string | null => null,
  setItem: (): void => undefined,
  removeItem: (): void => undefined,
};

export function getAuthSnapshot(): {
  accessToken: string | null;
  refreshToken: string | null;
  activeOrgId: string | null;
} {
  const state = useAuthStore.getState();
  return {
    accessToken: state.accessToken,
    refreshToken: state.refreshToken,
    activeOrgId: state.activeOrgId,
  };
}
