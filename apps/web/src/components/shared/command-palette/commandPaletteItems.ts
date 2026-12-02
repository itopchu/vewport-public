import {
  AlertTriangle,
  Bell,
  Building2,
  Code2,
  MapPin,
  MonitorSmartphone,
  ShieldCheck,
  SlidersHorizontal,
  UserRound,
  type LucideIcon,
} from 'lucide-react';
import { NAV_GROUPS } from '@/components/layout/sidebar';
import { env } from '@/lib/env';

/** Every group a result can belong to, in the fixed render order the
 *  palette lists them: quick actions first, then "go to" destinations,
 *  settings, and finally the (query-gated) cross-entity search results. */
export type CommandPaletteGroupId =
  | 'actions'
  | 'nav'
  | 'settings'
  | 'screens'
  | 'designs'
  | 'playlists'
  | 'media'
  | 'schedules';

export const COMMAND_PALETTE_GROUP_ORDER: readonly CommandPaletteGroupId[] = [
  'actions',
  'nav',
  'settings',
  'screens',
  'designs',
  'playlists',
  'media',
  'schedules',
];

/** One selectable row. `keywords` is the lowercase text a query is matched
 *  against — always includes the label so callers never have to remember to
 *  repeat it. */
export interface CommandPaletteEntry {
  id: string;
  group: CommandPaletteGroupId;
  label: string;
  sublabel?: string;
  icon: LucideIcon;
  keywords: string;
  href?: string;
  onSelect?: () => void;
}

function toKeywords(...parts: Array<string | undefined>): string {
  return parts.filter(Boolean).join(' ').toLowerCase();
}

/**
 * "Go to <destination>" results — built from the SIDEBAR's own `NAV_GROUPS`
 * (sidebar.tsx) so the palette can never list a route the sidebar doesn't,
 * or vice versa. Applies the identical `kioskEnabled`/`referralsEnabled`
 * visibility filter the sidebar applies before rendering.
 *
 * `t` is the ROOT `useTranslations()` function (no namespace) so it can
 * resolve both `nav.<key>` (destination labels) in one pass — matching how
 * `Topbar` already reads cross-namespace keys from a root translator.
 */
export function buildNavEntries(t: (key: string) => string): CommandPaletteEntry[] {
  const groups = NAV_GROUPS.filter(
    (group) => env.kioskEnabled || group.sectionKey !== 'kiosk',
  ).map((group) =>
    env.referralsEnabled
      ? group
      : { ...group, items: group.items.filter((item) => item.href !== '/referrals') },
  );

  const entries: CommandPaletteEntry[] = [];
  for (const group of groups) {
    for (const item of group.items) {
      const label = item.label ?? t(`nav.${item.key}`);
      entries.push({
        id: `nav:${item.href}`,
        group: 'nav',
        label,
        icon: item.icon,
        keywords: toKeywords(label),
        href: item.href,
      });
    }
  }
  return entries;
}

/**
 * The settings sub-routes (`/settings`, `/settings/organization`, …).
 *
 * Intentionally NOT imported from `components/settings/SettingsNav.tsx` —
 * that file (and everything under `components/settings/**`) is owned by a
 * parallel workstream this change must not touch, so its private
 * `SETTINGS_NAV_ITEMS` array isn't exported. This list mirrors it (same
 * ids/hrefs/icons) read-only; if SettingsNav's rail ever changes shape, a
 * follow-up should export the shared list instead of keeping two.
 */
const SETTINGS_ITEMS: ReadonlyArray<{ id: string; href: string; icon: LucideIcon }> = [
  { id: 'account', href: '/settings', icon: UserRound },
  { id: 'organization', href: '/settings/organization', icon: Building2 },
  { id: 'sites', href: '/settings/sites', icon: MapPin },
  { id: 'security', href: '/settings/security', icon: ShieldCheck },
  { id: 'devices', href: '/settings/devices', icon: MonitorSmartphone },
  { id: 'notifications', href: '/settings/notifications', icon: Bell },
  { id: 'preferences', href: '/settings/preferences', icon: SlidersHorizontal },
  { id: 'developer', href: '/settings/developer', icon: Code2 },
  { id: 'danger', href: '/settings/danger', icon: AlertTriangle },
];

/** `t` must resolve `settings.sections.<id>.title` — pass the ROOT
 *  `useTranslations()` function, reusing the copy `SettingsNav` already
 *  ships (read-only; no new keys needed for these labels). */
export function buildSettingsEntries(t: (key: string) => string): CommandPaletteEntry[] {
  return SETTINGS_ITEMS.filter((item) => env.kioskEnabled || item.id !== 'sites').map(
    (item) => {
      const label = t(`settings.sections.${item.id}.title`);
      return {
        id: `settings:${item.href}`,
        group: 'settings',
        label,
        icon: item.icon,
        keywords: toKeywords('settings', label),
        href: item.href,
      };
    },
  );
}

/** Case-insensitive substring match over an entry's `keywords`. Empty query
 *  matches everything (the palette's "browse" state). */
export function matchesQuery(entry: CommandPaletteEntry, query: string): boolean {
  const trimmed = query.trim().toLowerCase();
  if (trimmed.length === 0) return true;
  return entry.keywords.includes(trimmed);
}
