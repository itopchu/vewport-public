'use client';

import { useAuthStore } from '@/stores/authStore';

export function useHydratedAuth(): {
  hydrated: boolean;
  isAuthenticated: boolean;
} {
  const hydrated = useAuthStore((state) => state.hydrated);
  const accessToken = useAuthStore((state) => state.accessToken);
  return {
    hydrated,
    isAuthenticated: Boolean(accessToken),
  };
}
