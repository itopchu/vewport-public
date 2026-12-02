'use client';

import { usePathname } from 'next/navigation';
import { useTranslations } from 'next-intl';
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
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { env } from '@/lib/env';
import { SectionNav, type SectionNavItem } from '@/components/shared/SectionNav';

/**
 * The settings section index, in display order. Each entry maps a category
 * id (used for its `settings.sections.<id>.*` i18n strings) to its route and
 * icon. This is the single source of truth for the settings rail — the sub
 * pages under `(dashboard)/settings/*` render the matching cards.
 */
interface SettingsNavEntry {
  id: string;
  href: string;
  icon: LucideIcon;
}

const SETTINGS_NAV_ITEMS: readonly SettingsNavEntry[] = [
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

function isActive(pathname: string | null, href: string): boolean {
  if (!pathname) return false;
  // The Account tab is the index route, so it must match exactly — otherwise
  // it would light up on every nested settings route (all share the prefix).
  if (href === '/settings') return pathname === '/settings';
  return pathname === href || pathname.startsWith(href + '/');
}

/**
 * Persistent settings navigation: a sticky vertical rail at `lg`, a
 * horizontally scrollable chip strip below it.
 *
 * This is now a thin adapter over the shared `SectionNav` `rail` variant
 * (REUSABILITY: extend the shared canon, never fork it). It previously
 * hand-rolled the same markup, and the copy had silently drifted from its
 * source in two ways: it had dropped the 44px touch floor (items rendered
 * ~37px), and its active icon used `--accent-primary`, which measures 2.74:1
 * on the active chip — under the 3:1 graphical-object floor. `SectionNav`
 * carries the corrected treatment (`--accent-text` plus an inset accent bar
 * that does not rely on a background shift alone), so consuming it fixes both
 * rather than re-stating them here. Testids are unchanged: `SectionNav` emits
 * the root as `settings-nav` and items as `settings-nav-<id>`.
 */
export function SettingsNav(): JSX.Element {
  const t = useTranslations('settings');
  const pathname = usePathname();
  // Sites exist only to scope kiosks, so the rail entry hides while the kiosk
  // system is dark (env.kioskEnabled). SETTINGS_NAV_ITEMS itself stays intact.
  const items: readonly SectionNavItem[] = SETTINGS_NAV_ITEMS.filter(
    (item) => env.kioskEnabled || item.id !== 'sites',
  ).map((item) => ({
    id: item.id,
    href: item.href,
    label: t(`sections.${item.id}.title`),
    icon: item.icon,
    active: isActive(pathname, item.href),
  }));

  return (
    <SectionNav
      items={items}
      ariaLabel={t('nav.ariaLabel')}
      variant="rail"
      testIdPrefix="settings-nav"
      eyebrow={t('meta.title')}
    />
  );
}
