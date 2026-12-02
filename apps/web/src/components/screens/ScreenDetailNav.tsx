'use client';

import { usePathname } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { LayoutDashboard, Sliders, UserCog, Wrench } from 'lucide-react';
import type { Screen } from '@vewport/shared-types';
import { SectionNav, type SectionNavItem } from '@/components/shared/SectionNav';
import { screenDetailHref, screenRouteSubPath, screenSettingsHref } from '@/lib/screen-route';

export interface ScreenDetailNavProps {
  screen: Screen;
}

/**
 * The ONE section rail for the whole screen-detail subtree:
 * Overview | General | Display | Advanced.
 *
 * This replaces a two-level arrangement — a horizontal Overview|Settings strip
 * above a General|Display|Advanced rail — that put two competing wayfinders on
 * one page and made "which section am I in?" a two-step read. The org
 * `/settings` tree answers that with a single flat rail (`SettingsNav`), and
 * this is now the same shape: one list, one active item, one place to look.
 *
 * Settings is no longer an item because it is no longer a destination — its
 * index route IS General, which the rail names directly. Nothing about the URLs
 * changed; only the chrome collapsed.
 *
 * `variant="rail"` renders a vertical rail at `lg` and a horizontally
 * scrollable chip strip below it — the "mobile top bar" half of the same
 * component, so the two breakpoints share one source of truth. Sticky is opted
 * OUT of here and supplied by the parent instead; see the `sticky` prop below.
 *
 * No eyebrow: the org rail's heading names its area ("Settings"), but this rail
 * spans Overview AND settings, and the topbar directly above already names the
 * screen. A heading here would either be wrong or repeat what is on screen.
 */
export function ScreenDetailNav({ screen }: ScreenDetailNavProps): JSX.Element {
  // Accepted debt: the strings still live under `detail.tabs.*` even though
  // these are routes, not tabs. The VALUES ("Overview", "Screen sections") are
  // both still correct, and renaming the keys would churn 10 locale files for
  // zero user-visible gain. Don't re-litigate.
  const t = useTranslations('screens');
  const pathname = usePathname();

  // Match on the sub-path BELOW the identifier segment, never on href equality:
  // the href carries `screen.slug` while `pathname` may carry a UUID (a screen
  // is reachable by either identifier) or a stale slug right after a rename.
  // Comparing the two would silently match nothing and highlight no item.
  const sub = screenRouteSubPath(pathname);

  // Every entry uses STRICT equality, and the merge makes that stricter than it
  // looks: Overview is the subtree INDEX and General is the settings-subtree
  // index, so a prefix test on either would keep it lit across sibling routes —
  // and now that the two indexes sit in the SAME list, that misfire shows up as
  // two simultaneously-current items rather than one stale highlight a level up.
  // Display and Advanced are leaves, so exact matching is exhaustive; if a route
  // is ever nested under one of them, THAT entry (never an index) is the one to
  // switch to a prefix test.
  const items: readonly SectionNavItem[] = [
    {
      id: 'overview',
      // Hrefs come from `screen.slug`, never `useParams().id` — after a rename
      // the route param still holds the OLD slug and the link would 404.
      href: screenDetailHref(screen),
      label: t('detail.tabs.overview'),
      icon: LayoutDashboard,
      active: sub === '',
    },
    {
      id: 'general',
      href: screenSettingsHref(screen),
      label: t('detail.settings.nav.general'),
      icon: UserCog,
      active: sub === '/settings',
    },
    {
      id: 'display',
      href: screenSettingsHref(screen, 'display'),
      label: t('detail.settings.nav.display'),
      icon: Sliders,
      active: sub === '/settings/display',
    },
    {
      id: 'advanced',
      href: screenSettingsHref(screen, 'advanced'),
      label: t('detail.settings.nav.advanced'),
      icon: Wrench,
      active: sub === '/settings/advanced',
    },
  ];

  return (
    <SectionNav
      items={items}
      ariaLabel={t('detail.tabs.ariaLabel')}
      variant="rail"
      // `ScreenDetailSections` owns the sticky box here, because the
      // unsaved-changes marker has to travel with the rail — as a static
      // sibling of a sticky nav it scrolled up into the pinned chips and both
      // became unreadable. Keeping sticky in one place stops the two nesting.
      sticky={false}
      testIdPrefix="screen-detail-nav"
    />
  );
}
