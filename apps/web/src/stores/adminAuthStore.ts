'use client';

/**
 * Platform-admin session store — a DELIBERATELY separate identity from the
 * tenant {@link useAuthStore}. Admin accounts live in their own `admin_users`
 * table, authenticate against `/v1/admin/auth/*`, and are issued tokens signed
 * with a different secret (`aud: 'vewport-admin'`). Persisting under a distinct
 * localStorage key (`vewport.admin.auth`, vs the tenant `vewport.auth`) keeps
 * the two sessions fully isolated on a shared origin — the admin console no
 * longer borrows (and bounces on) the tenant token.
 *
 * Mirrors {@link useAuthStore}: createJSONStorage + SSR dummy storage,
 * `onRehydrateStorage` → `markHydrated`, and a `getAdminAuthSnapshot()`
 * accessor for non-React callers (the admin request helper reads the token
 * through it).
 */

import { create } from 'zustand';
import { persist, createJSONStorage } from 'zustand/middleware';
import type { AdminAuthUser, AdminSession } from '@vewport/shared-types';

interface AdminAuthState {
  admin: AdminAuthUser | null;
  accessToken: string | null;
  refreshToken: string | null;
  accessTokenExpiresAt: string | null;
  refreshTokenExpiresAt: string | null;
  /** True while this admin still has to enroll TOTP (mandatory for the console). */
  mustEnrollTotp: boolean;
  hydrated: boolean;
  setSession: (session: AdminSession) => void;
  setMustEnrollTotp: (mustEnrollTotp: boolean) => void;
  setAdmin: (admin: AdminAuthUser) => void;
  clear: () => void;
  markHydrated: () => void;
}

type AdminAuthActions =
  | 'setSession'
  | 'setMustEnrollTotp'
  | 'setAdmin'
  | 'clear'
  | 'markHydrated';

const INITIAL_STATE: Omit<AdminAuthState, AdminAuthActions> = {
  admin: null,
  accessToken: null,
  refreshToken: null,
  accessTokenExpiresAt: null,
  refreshTokenExpiresAt: null,
  mustEnrollTotp: false,
  hydrated: false,
};

const dummyStorage = {
  getItem: (): string | null => null,
  setItem: (): void => undefined,
  removeItem: (): void => undefined,
};

export const useAdminAuthStore = create<AdminAuthState>()(
  persist(
    (set) => ({
      ...INITIAL_STATE,
      setSession: (session) => {
        set({
          admin: session.admin,
          accessToken: session.accessToken,
          refreshToken: session.refreshToken,
          accessTokenExpiresAt: session.accessTokenExpiresAt,
          refreshTokenExpiresAt: session.refreshTokenExpiresAt,
          mustEnrollTotp: session.mustEnrollTotp,
        });
      },
      setMustEnrollTotp: (mustEnrollTotp) => set({ mustEnrollTotp }),
      setAdmin: (admin) => set({ admin }),
      clear: () => set({ ...INITIAL_STATE, hydrated: true }),
      markHydrated: () => set({ hydrated: true }),
    }),
    {
      name: 'vewport.admin.auth',
      storage: createJSONStorage(() =>
        typeof window === 'undefined' ? dummyStorage : window.localStorage,
      ),
      partialize: (state) => ({
        admin: state.admin,
        accessToken: state.accessToken,
        refreshToken: state.refreshToken,
        accessTokenExpiresAt: state.accessTokenExpiresAt,
        refreshTokenExpiresAt: state.refreshTokenExpiresAt,
        mustEnrollTotp: state.mustEnrollTotp,
      }),
      onRehydrateStorage: () => (state) => {
        state?.markHydrated();
      },
    },
  ),
);

export function getAdminAuthSnapshot(): {
  accessToken: string | null;
  refreshToken: string | null;
} {
  const state = useAdminAuthStore.getState();
  return {
    accessToken: state.accessToken,
    refreshToken: state.refreshToken,
  };
}
