'use client';

import { create } from 'zustand';

/**
 * A record-name label for ONE crumb in the topbar trail.
 *
 * `href` names the crumb the label belongs to (`/screens/lobby-a7k3`), matched
 * against the accumulated href `buildCrumbs` assigns each segment. It is not
 * "the deepest crumb": once a detail route grows children (screens/[id] has
 * three settings sub-pages), the deepest crumb is the SECTION, and stamping the
 * record name onto it erases the section name and prints the record twice.
 *
 * `href: null` keeps the original last-crumb behaviour, which is still correct
 * for leaf detail pages that own their whole route (designs, playlists,
 * recordings, schedules, video walls, compositions).
 */
export interface CrumbOverride {
  href: string | null;
  label: string;
}

interface BreadcrumbState {
  crumbOverride: CrumbOverride | null;
  setCrumbOverride: (override: CrumbOverride | null) => void;
}

export const useBreadcrumbStore = create<BreadcrumbState>((set) => ({
  crumbOverride: null,
  setCrumbOverride: (crumbOverride) => set({ crumbOverride }),
}));
