'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useTranslations } from 'next-intl';
import {
  BarChart3,
  Calendar,
  ClipboardList,
  CreditCard,
  Gift,
  Image as ImageIcon,
  LayoutDashboard,
  LayoutGrid,
  ListVideo,
  Monitor,
  PanelLeftClose,
  PanelLeftOpen,
  Palette,
  SquareStack,
  Settings,
  Store,
  UtensilsCrossed,
  Users,
  Video,
  X,
  HelpCircle,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { useUIStore } from '@/stores/uiStore';
import { useStorageUsage } from '@/stores/mediaStore';
import { VewportMark } from '@/components/brand/vewport-mark';
import { cn } from '@/lib/utils';
import { env } from '@/lib/env';

export interface NavItem {
  /** Translation key under `nav.*` (e.g. `'dashboard'` → `t('dashboard')`). */
  key: string;
  href: string;
  icon: LucideIcon;
  /**
   * Optional hard-coded English label that BYPASSES the `nav.*` i18n lookup.
   * Used by features whose copy is owned by a separate i18n workstream and not
   * yet in the message catalogs (e.g. Referrals) — avoids rendering a raw
   * translation key. Localised items leave this unset and resolve via `t(key)`.
   */
  label?: string;
  /** Renders a muted "Soon" pill. The route still resolves to a
   *  coming-soon placeholder so the planned direction stays visible. */
  comingSoon?: boolean;
}

export interface NavGroup {
  /** Section label key under `nav.sections.*` (e.g. `'create'` →
   *  `t('sections.create')`). Omit for the top-of-list items
   *  (Dashboard) — they render flush without a header. */
  sectionKey?: string;
  items: NavItem[];
}

/**
 * Sidebar IA — pipeline-ordered: make it → put it live → see how it did.
 *
 *   Create   everything that produces playable content (media uploads,
 *            designs — incl. start-from-template — playlists, and
 *            recordings made from the designer)
 *   Publish  where content goes live and when (screens — incl. group
 *            filtering/assignment — and schedules)
 *   Insights how it actually performed
 *   Account  who can see it and what it costs
 *
 * Dashboard sits at the top, outside any section, as the front door.
 * Video walls (single canvas → one or many screens: zones + per-screen
 * viewports + bezel-aware walls) is a normal nav item: the /video-walls
 * route is a real list page; the visual editor is a later slice.
 */
/**
 * EXPORTED (in addition to `NAV_HREFS`/`NAV_TOUR_IDS` below) so the command
 * palette (components/shared/command-palette) can build its "Go to" results
 * from the SAME group/icon/label data the sidebar renders, instead of
 * forking a second nav-item list that could drift. Consumers must apply the
 * same `kioskEnabled`/`referralsEnabled` filtering this component does below
 * before rendering — the raw array intentionally includes every item.
 */
export const NAV_GROUPS: NavGroup[] = [
  {
    items: [
      { key: 'dashboard', href: '/dashboard', icon: LayoutDashboard },
    ],
  },
  {
    sectionKey: 'create',
    items: [
      { key: 'mediaLibrary', href: '/media', icon: ImageIcon },
      { key: 'designs', href: '/designs', icon: Palette },
      { key: 'compositions', href: '/compositions', icon: SquareStack },
      { key: 'playlists', href: '/playlists', icon: ListVideo },
      { key: 'layouts', href: '/video-walls', icon: LayoutGrid },
      { key: 'recordings', href: '/recordings', icon: Video },
    ],
  },
  {
    sectionKey: 'publish',
    items: [
      { key: 'screens', href: '/screens', icon: Monitor },
      { key: 'schedules', href: '/schedules', icon: Calendar },
    ],
  },
  // Kiosk is its OWN top-level system — an interactive order/POS surface, NOT
  // signage — so it sits in a dedicated section, deliberately separate from the
  // signage pipeline (Create → Publish → Insights). Its order VIEW is authored
  // with a different (interactive component / template) design system, not the
  // Fabric signage designer.
  {
    sectionKey: 'kiosk',
    items: [
      { key: 'kioskApps', href: '/kiosk', icon: Store },
      { key: 'kioskMenus', href: '/kiosk/menus', icon: UtensilsCrossed },
      { key: 'kioskOrders', href: '/kiosk/orders', icon: ClipboardList },
    ],
  },
  {
    sectionKey: 'insights',
    items: [
      { key: 'analytics', href: '/analytics', icon: BarChart3 },
    ],
  },
  {
    sectionKey: 'account',
    items: [
      { key: 'team', href: '/team', icon: Users },
      { key: 'billing', href: '/billing', icon: CreditCard },
      // English label is intentional — referral copy is owned by a separate
      // i18n workstream and not yet in the nav.* catalogs (see NavItem.label).
      { key: 'referrals', href: '/referrals', icon: Gift, label: 'Referrals' },
      { key: 'settings', href: '/settings', icon: Settings },
      { key: 'help', href: '/help', icon: HelpCircle },
    ],
  },
];

/**
 * Flat, top-to-bottom list of every sidebar nav href in render order.
 * EXPORTED so other features (e.g. the onboarding nav tour) can assert
 * their own ordering against the authoritative sidebar IA instead of
 * silently drifting when groups are reordered. See
 * `lib/tours/navTour.ts`, which keys its step order off this.
 */
export const NAV_HREFS: string[] = NAV_GROUPS.flatMap((g) => g.items.map((i) => i.href));

/**
 * The `data-tour-id` for each nav href, top-to-bottom. Derived with the
 * SAME rule the rendered <li> uses (`href.replace(/^\//,'').split('/')[0]`)
 * so a tour `target` can be checked for being a strict subsequence of the
 * sidebar order. e.g. '/video-walls' → 'video-walls'.
 */
export const NAV_TOUR_IDS: string[] = NAV_HREFS.map(
  (href) => href.replace(/^\//, '').split('/')[0] ?? '',
);

function isActive(pathname: string | null, href: string, allHrefs: string[]): boolean {
  if (!pathname) return false;
  if (pathname === href) return true;
  if (!pathname.startsWith(href + '/')) return false;
  const moreSpecific = allHrefs.find(
    (other) => other !== href && other.startsWith(href + '/') && (pathname === other || pathname.startsWith(other + '/')),
  );
  return moreSpecific === undefined;
}

export function Sidebar(): JSX.Element {
  const t = useTranslations('nav');
  const pathname = usePathname();
  // Same hydration-gate pattern as (dashboard)/layout.tsx — render
  // the expanded server-default until persist has merged, then flip
  // to the user's persisted choice. Avoids a width-jump on first
  // paint and the SSR/CSR mismatch warning that came with it.
  const hydrated = useUIStore((state) => state.hydrated);
  const collapsedRaw = useUIStore((state) => state.sidebarCollapsed);
  const collapsed = hydrated ? collapsedRaw : false;
  const toggleSidebar = useUIStore((state) => state.toggleSidebar);
  const mobileOpen = useUIStore((state) => state.mobileDrawerOpen);
  const setMobileOpen = useUIStore((state) => state.setMobileDrawerOpen);
  const usage = useStorageUsage();
  // The platform-owner console is a SEPARATE surface (admin.vewport.com, its
  // own shell) — deliberately NOT in the tenant sidebar, so a staff member's
  // workspace view stays a pure tenant view. Staff reach the console at the
  // admin host (or /admin directly).
  //
  // Referrals is DARK by default (no live program yet): hide the nav item
  // unless NEXT_PUBLIC_REFERRALS_ENABLED is set. Kiosk is likewise DARK
  // (parked for the signage-first launch — see env.kioskEnabled): its ENTIRE
  // section is dropped, since filtering only the items would leave an empty
  // section header. NAV_GROUPS / NAV_HREFS stay intact so the onboarding
  // nav-tour ordering is unaffected.
  const navGroups: NavGroup[] = NAV_GROUPS.filter(
    (group) => env.kioskEnabled || group.sectionKey !== 'kiosk',
  ).map((group) =>
    env.referralsEnabled
      ? group
      : {
          ...group,
          items: group.items.filter((item) => item.href !== '/referrals'),
        },
  );
  const usagePercent = usage ? Math.round(usage.percentUsed) : null;
  const showUsageBadge = usagePercent !== null && usagePercent >= 75;

  const desktopWidth = collapsed ? 4.5 : 16.25;

  return (
    <>
      {/* Mobile backdrop — only visible below md when drawer is open */}
      <button
        type="button"
        aria-label={t('ariaCloseNavigation')}
        onClick={() => setMobileOpen(false)}
        className={cn(
          'fixed inset-0 z-drawer bg-black/50 backdrop-blur-sm transition-opacity md:hidden',
          mobileOpen ? 'opacity-100' : 'pointer-events-none opacity-0',
        )}
        data-testid="sidebar-backdrop"
      />

      <aside
        aria-label={t('ariaPrimary')}
        data-testid="sidebar"
        style={{
          // Desktop width follows the collapsed flag.
          // On mobile (`md:` overrides) we always render at 260px and translate the whole drawer.
          ['--sc-sidebar-w' as string]: `${desktopWidth}rem`,
        }}
        className={cn(
          // R-009: this full-height drawer sits at the screen edges, so pad it
          // with the safe-area insets (0px on non-notched devices) — top clears
          // the notch, bottom the home indicator, left the landscape side-inset.
          // bg-[color:var(--sidebar-bg)] over bg-bg-secondary: both alias to
          // --surface-1 (byte-identical paint) — this just points the sidebar
          // at its own dedicated token instead of the generic surface alias.
          'fixed left-0 top-0 z-drawer flex h-screen w-[16.25rem] flex-col border-r border-border bg-[color:var(--sidebar-bg)] pl-[var(--safe-left)] pt-[var(--safe-top)] pb-[var(--safe-bottom)]',
          'transition-transform duration-200 ease-out md:transition-[width,transform] md:w-[var(--sc-sidebar-w)]',
          mobileOpen ? 'translate-x-0' : '-translate-x-full md:translate-x-0',
        )}
      >
        <div
          className={cn(
            'flex h-14 items-center border-b border-border',
            collapsed ? 'md:justify-center md:px-0' : 'px-4',
          )}
        >
          <Link
            href="/dashboard"
            onClick={() => setMobileOpen(false)}
            className="flex items-center gap-2 max-lg:min-h-11 max-lg:min-w-11 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-primary focus-visible:ring-offset-2 focus-visible:ring-offset-bg-secondary rounded-md"
            title="Vewport"
          >
            <VewportMark className="h-8 w-8 shrink-0 shadow-sm" />
            <span
              className={cn(
                'font-display text-base font-semibold tracking-tight text-text-primary',
                collapsed && 'md:hidden',
              )}
            >
              Vewport
            </span>
          </Link>
          <button
            type="button"
            onClick={() => setMobileOpen(false)}
            aria-label={t('ariaCloseNavigation')}
            className="ml-auto inline-flex h-11 w-11 items-center justify-center rounded-md text-text-secondary hover:bg-bg-tertiary hover:text-text-primary md:hidden"
            data-testid="sidebar-close"
          >
            <X className="h-[1.125rem] w-[1.125rem]" />
          </button>
        </div>

        <nav aria-label={t('ariaMainNavigation')} className="flex-1 overflow-y-auto px-3 py-4">
          <div className="flex flex-col gap-3">
            {navGroups.map((group, groupIndex) => (
              <div
                key={group.sectionKey ?? 'top'}
                className={cn(
                  // Hairline above each group except the first.
                  // Hidden when collapsed so the rail stays quiet.
                  groupIndex > 0 && 'pt-3 border-t border-[color:var(--sidebar-divider)]',
                  groupIndex > 0 && collapsed && 'md:border-transparent md:pt-2',
                )}
              >
                {group.sectionKey && (
                  <div
                    className={cn(
                      'mb-1.5 px-3 text-2xs font-semibold uppercase tracking-[0.08em] text-[color:var(--sidebar-section-label)]',
                      collapsed && 'md:hidden',
                    )}
                  >
                    {t(`sections.${group.sectionKey}`)}
                  </div>
                )}
                <ul className="space-y-0.5">
                  {group.items.map((item) => {
                    const active = isActive(pathname, item.href, NAV_HREFS);
                    const Icon = item.icon;
                    // Prefer an explicit English label (i18n owned elsewhere);
                    // otherwise resolve via the nav.* catalog.
                    const itemLabel = item.label ?? t(item.key);
                    return (
                      <li
                        key={item.href}
                        className="relative"
                        data-tour-id={item.href.replace(/^\//, '').split('/')[0]}
                      >
                        {active && (
                          <span
                            aria-hidden
                            className="absolute left-0 top-1/2 h-6 w-[0.125rem] -translate-y-1/2 rounded-full bg-[color:var(--sidebar-item-active-rail)]"
                          />
                        )}
                        <Link
                          href={item.href}
                          aria-current={active ? 'page' : undefined}
                          title={collapsed ? itemLabel : undefined}
                          onClick={() => setMobileOpen(false)}
                          className={cn(
                            // py-2 renders ~37px; the drawer IS the primary
                            // mobile navigation, so hold nav rows at the 44px
                            // touch floor below `lg` (MOBILE.md §3).
                            'group flex items-center rounded-md px-3 py-2 text-sm font-medium transition-colors max-lg:min-h-11',
                            'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-primary focus-visible:ring-offset-2 focus-visible:ring-offset-bg-secondary',
                            active
                              ? 'bg-[color:var(--sidebar-item-active-bg)] text-[color:var(--sidebar-item-active-fg)]'
                              : 'text-[color:var(--sidebar-item)] hover:bg-[color:var(--sidebar-item-hover-bg)] hover:text-text-primary',
                            // Collapsed rail drops the label and the horizontal
                            // padding, so the row shrinks to the icon (~37px
                            // wide). Height alone is not the target — hold the
                            // width floor too while it is still touch-facing.
                            collapsed && 'md:justify-center md:px-0 max-lg:min-w-11',
                          )}
                        >
                          <Icon
                            className={cn(
                              'h-[1.125rem] w-[1.125rem] shrink-0 transition-colors',
                              active
                                ? 'text-[color:var(--sidebar-item-active-fg)]'
                                : 'text-[color:var(--sidebar-item)] group-hover:text-text-primary',
                            )}
                          />
                          <span className={cn('ml-3 block truncate', collapsed && 'md:hidden')}>
                            {itemLabel}
                          </span>
                          {item.comingSoon && (
                            <span
                              data-testid="sidebar-coming-soon-badge"
                              className={cn(
                                'ml-auto rounded-full bg-bg-tertiary px-2 py-0.5 text-3xs font-semibold uppercase tracking-wide text-text-tertiary',
                                collapsed && 'md:hidden',
                              )}
                            >
                              {t('soon')}
                            </span>
                          )}
                          {showUsageBadge && item.href === '/media' && (
                            <span
                              data-testid="sidebar-media-usage-badge"
                              className={cn(
                                'ml-auto rounded-full px-2 py-0.5 text-3xs font-semibold',
                                usagePercent !== null && usagePercent >= 90
                                  ? 'bg-status-error/20 text-status-error'
                                  : 'bg-status-warning/20 text-status-warning',
                                collapsed && 'md:hidden',
                              )}
                            >
                              {usagePercent}%
                            </span>
                          )}
                        </Link>
                      </li>
                    );
                  })}
                </ul>
              </div>
            ))}
          </div>
        </nav>

        <div className="border-t border-border p-3">
          <button
            type="button"
            onClick={toggleSidebar}
            title={collapsed ? t('ariaExpandSidebar') : t('ariaCollapseSidebar')}
            aria-label={collapsed ? t('ariaExpandSidebar') : t('ariaCollapseSidebar')}
            aria-expanded={!collapsed}
            className={cn(
              'hidden w-full items-center rounded-md px-3 py-2.5 text-sm font-medium text-text-secondary transition-colors md:flex',
              // py-2.5 renders 40px; this control is presented to touch through
              // the tablet range (MOBILE.md §3).
              'max-lg:min-h-11',
              'hover:bg-bg-tertiary hover:text-text-primary',
              'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-primary focus-visible:ring-offset-2 focus-visible:ring-offset-bg-secondary',
              collapsed && 'md:justify-center md:px-0',
            )}
          >
            {collapsed ? (
              <PanelLeftOpen className="h-5 w-5 shrink-0" />
            ) : (
              <>
                <PanelLeftClose className="h-5 w-5 shrink-0" />
                <span className="ml-3">{t('collapse')}</span>
              </>
            )}
          </button>
        </div>
      </aside>
    </>
  );
}
