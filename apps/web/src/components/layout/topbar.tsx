'use client';

import { Fragment, useMemo } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { ArrowLeft, ChevronRight, HelpCircle, ListChecks, Menu, Moon, Search, Sun } from 'lucide-react';
import { useAuthStore } from '@/stores/authStore';
import { useUIStore } from '@/stores/uiStore';
import { useBreadcrumbStore } from '@/stores/breadcrumbStore';
import { OrgSwitcher } from '@/components/layout/org-switcher';
import { SiteSwitcher } from '@/components/layout/site-switcher';
import { InvitationsBell } from '@/components/layout/InvitationsBell';
import { UserMenu } from '@/components/layout/user-menu';
import { COMMAND_PALETTE_TOGGLE_EVENT } from '@/components/shared/command-palette/CommandPalette';
import { env } from '@/lib/env';

interface Crumb {
  href: string;
  /** Full translation key path (e.g. `'nav.screens'`,
   *  `'topbar.singular.designs'`, `'topbar.fallbackItem'`). Resolved
   *  at render time so `buildCrumbs` stays pure (no `t` dependency)
   *  and can re-run only when the pathname changes. */
  labelKey?: string;
  /** Literal fallback for segments that have no translation entry
   *  (e.g. `'api-keys'` under `/settings`). Pre-formatted via
   *  `titleCase`. */
  labelLiteral?: string;
}

function titleCase(segment: string): string {
  const decoded = decodeURIComponent(segment).replace(/[-_]+/g, ' ').trim();
  if (!decoded) return '';
  return decoded
    .split(' ')
    .map((word) => (word.length === 0 ? '' : word.charAt(0).toUpperCase() + word.slice(1)))
    .join(' ');
}

/** Top-level route segments that have a sibling label in `nav.*`. The
 *  breadcrumb for these reuses the same translation as the sidebar so
 *  the two never drift. */
const NAV_SEGMENT_KEYS = new Set<string>([
  'dashboard',
  'media',
  'designs',
  'compositions',
  'layouts',
  'playlists',
  'recordings',
  'screens',
  'schedules',
  'analytics',
  'team',
  'billing',
  'settings',
  'admin',
]);

// Resource pages live at /<plural>/<id>; when a path segment is a UUID,
// the parent segment tells us what kind of resource we are looking at,
// so we can render "Designs > Design" instead of the raw UUID. The
// values are the suffix appended to `topbar.singular.*` — see
// messages/{en,nl}.json.
const SINGULAR_PARENTS = new Set<string>([
  'designs',
  'compositions',
  'screens',
  'groups',
  'media',
  'recordings',
  'playlists',
  'schedules',
  'templates',
  'analytics',
  'team',
]);

// Sidebar IA section that owns each top-level route. Values are keys
// under `nav.sections.*` (matches the sidebar's section headers so
// the two never drift). /dashboard intentionally has no entry — it
// is the "front door", outside any section.
const SECTION_KEY_BY_PREFIX: Record<string, string> = {
  media: 'create',
  designs: 'create',
  templates: 'create',
  layouts: 'create',
  playlists: 'create',
  screens: 'publish',
  schedules: 'publish',
  recordings: 'create',
  analytics: 'insights',
  team: 'account',
  billing: 'account',
  settings: 'account',
};

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * True for the `settings` segment of `/screens/<id>/settings…` only.
 *
 * Position matters: `settings` is in `NAV_SEGMENT_KEYS`, so it otherwise
 * resolves to `nav.settings` ("Settings") wherever it appears — including
 * inside the screen subtree, where that name no longer exists in the UI.
 * Anchored at index 2 so the org-level `/settings/*` tree is untouched.
 */
function isScreenSettingsSegment(segments: string[], i: number): boolean {
  return i === 2 && segments[0] === 'screens' && segments[2] === 'settings';
}

/**
 * Exported for unit test only — the crumb TRAIL is pure logic over the
 * pathname, while rendering it drags in three stores, next-intl and the org /
 * site switchers. Testing the function directly is what keeps the screen-detail
 * naming rules above under a regression test at all. `Topbar` is still this
 * file's primary export.
 */
export function buildCrumbs(pathname: string | null): Crumb[] {
  if (!pathname) return [];
  const segments = pathname.split('/').filter((segment) => segment.length > 0);
  const crumbs: Crumb[] = [];
  let accumulated = '';
  for (let i = 0; i < segments.length; i += 1) {
    const segment = segments[i] ?? '';
    accumulated = accumulated + '/' + segment;
    let labelKey: string | undefined;
    let labelLiteral: string | undefined;
    if (UUID_RE.test(segment)) {
      const parent = segments[i - 1] ?? '';
      labelKey = SINGULAR_PARENTS.has(parent)
        ? `topbar.singular.${parent}`
        : 'topbar.fallbackItem';
    } else if (isScreenSettingsSegment(segments, i)) {
      // `/screens/<id>/settings` is a ROUTE grouping, not a level the UI shows.
      // The screen-detail rail presents Overview / General / Display / Advanced
      // as four peers, and its settings index IS General — so a crumb reading
      // "Settings" would name the same page the rail calls General, and the
      // deeper "Settings › Display" would imply Display nests under General.
      // Index route: name it what the rail names it. Deeper: drop it, so the
      // trail reads "Screens › Lobby A › Display" and matches the rail exactly.
      if (i < segments.length - 1) continue;
      labelKey = 'screens.detail.settings.nav.general';
    } else if (NAV_SEGMENT_KEYS.has(segment)) {
      labelKey = `nav.${segment}`;
    } else {
      labelLiteral = titleCase(segment);
    }
    crumbs.push({ href: accumulated, labelKey, labelLiteral });
  }
  return crumbs;
}

function sectionKeyForPath(pathname: string | null): string | null {
  if (!pathname) return null;
  const segments = pathname.split('/').filter((segment) => segment.length > 0);
  const top = segments[0];
  if (!top) return null;
  return SECTION_KEY_BY_PREFIX[top] ?? null;
}

export function Topbar(): JSX.Element {
  const t = useTranslations();
  const tTopbar = useTranslations('topbar');
  const pathname = usePathname();
  const organizations = useAuthStore((state) => state.organizations);
  const setMobileDrawerOpen = useUIStore((state) => state.setMobileDrawerOpen);
  const crumbOverride = useBreadcrumbStore((s) => s.crumbOverride);
  const crumbs = useMemo<Crumb[]>(() => buildCrumbs(pathname), [pathname]);
  const sectionKey = useMemo<string | null>(() => sectionKeyForPath(pathname), [pathname]);
  const showOrgSwitcher = organizations.length > 1;
  // On any nested page (≥ 2 crumbs) expose a single, clearly-indicated
  // "back to parent" control here in the shared chrome — so detail pages
  // (the canvas editors especially) never repeat a back button + title of
  // their own. The breadcrumb already shows the trail; this is the
  // affordance the user expects to click to step up one level.
  const backHref =
    crumbs.length >= 2 ? (crumbs[crumbs.length - 2]?.href ?? null) : null;

  return (
    <header
      data-testid="topbar"
      className="sticky top-0 z-20 flex min-h-[calc(3.5rem+var(--safe-top))] items-center justify-between gap-2 border-b border-[color:var(--border-1)] bg-[color:var(--surface-1)] px-3 pt-[var(--safe-top)] sm:px-4 md:px-6"
    >
      <button
        type="button"
        aria-label={tTopbar('ariaOpenNavigation')}
        onClick={() => setMobileDrawerOpen(true)}
        data-testid="topbar-hamburger"
        className="-ml-1 inline-flex h-9 w-9 max-lg:h-11 max-lg:w-11 shrink-0 items-center justify-center rounded-md text-text-secondary transition-colors hover:bg-[color:var(--surface-2)] hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-primary md:hidden"
      >
        <Menu className="h-5 w-5" />
      </button>
      {backHref !== null && (
        <Link
          href={backHref}
          aria-label={tTopbar('back')}
          title={tTopbar('back')}
          data-testid="topbar-back"
          className="-ml-1 inline-flex h-9 w-9 max-lg:h-11 max-lg:w-11 shrink-0 items-center justify-center rounded-md text-text-secondary transition-colors hover:bg-[color:var(--surface-2)] hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-primary"
        >
          <ArrowLeft className="h-5 w-5" />
        </Link>
      )}
      <nav aria-label={tTopbar('ariaBreadcrumb')} className="min-w-0 flex-1">
        <ol className="flex min-w-0 items-center gap-1 text-sm">
          {crumbs.length === 0 ? (
            <li className="truncate text-text-secondary">{tTopbar('home')}</li>
          ) : (
            <>
              {sectionKey !== null && (
                <Fragment key="__section">
                  <li className="min-w-0 shrink-0">
                    <span
                      data-testid="topbar-section-label"
                      className="truncate text-2xs font-semibold uppercase tracking-[0.08em] text-[color:var(--sidebar-section-label)]"
                    >
                      {t(`nav.sections.${sectionKey}`)}
                    </span>
                  </li>
                  <ChevronRight
                    className="h-3.5 w-3.5 shrink-0 text-text-tertiary"
                    aria-hidden
                  />
                </Fragment>
              )}
              {crumbs.map((crumb, index) => {
                const isLast = index === crumbs.length - 1;
                const resolvedLabel = crumb.labelKey
                  ? t(crumb.labelKey)
                  : (crumb.labelLiteral ?? '');
                // A record-name override replaces exactly the crumb it was
                // registered for. `href: null` means "the deepest crumb" —
                // still correct for leaf detail pages, which own their whole
                // route. Detail routes WITH children (screens/[id] and its
                // settings sub-pages) register the identifier crumb's href
                // instead, so the trail reads
                // "Screens › Lobby A › Settings › Display" rather than
                // overwriting "Display" with the screen name.
                const isOverridden =
                  crumbOverride !== null &&
                  crumbOverride.label.length > 0 &&
                  (crumbOverride.href === null
                    ? isLast
                    : crumb.href === crumbOverride.href);
                const displayLabel = isOverridden
                  ? crumbOverride.label
                  : resolvedLabel;
                return (
                  <Fragment key={crumb.href}>
                    {index > 0 && (
                      <ChevronRight
                        className="h-3.5 w-3.5 shrink-0 text-text-tertiary"
                        aria-hidden
                      />
                    )}
                    <li className="min-w-0">
                      {isLast ? (
                        <span
                          aria-current="page"
                          className="block truncate font-medium text-text-primary"
                        >
                          {displayLabel}
                        </span>
                      ) : (
                        <Link
                          href={crumb.href}
                          // A breadcrumb is a trail of discrete nav targets, not
                          // a link inside a sentence, so the 44px floor applies
                          // below `lg` (MOBILE.md §3) — it measured 21px tall.
                          // The bar is `min-h-14`, so this costs no layout.
                          // `topbar-back` covers the immediate parent, but only
                          // the parent; earlier crumbs in a 3+ deep trail have
                          // no equivalent control, so the floor goes here too.
                          className="flex items-center truncate text-text-secondary transition-colors hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-primary focus-visible:ring-offset-2 focus-visible:ring-offset-bg-secondary rounded max-lg:min-h-11"
                        >
                          {displayLabel}
                        </Link>
                      )}
                    </li>
                  </Fragment>
                );
              })}
            </>
          )}
        </ol>
      </nav>

      <div className="flex items-center gap-2 sm:gap-3">
        {showOrgSwitcher && <OrgSwitcher />}
        {/* Active-site (location) switcher — renders the current site's name
            (self-hides only pre-bootstrap), sitting beside the org one. Sites
            exist only to scope kiosks, so while the kiosk system is dark
            (env.kioskEnabled) the switcher — and with it the org-wide sites
            fetch + activeSiteId bootstrap — never mounts. */}
        {env.kioskEnabled && <SiteSwitcher />}
        <CommandPaletteButton />
        <TopbarStepperToggle />
        <InvitationsBell />
        <TopbarHelpButton />
        <TopbarThemeToggle />
        <UserMenu />
      </div>
    </header>
  );
}

/**
 * Opens the global command palette (⌘K / Ctrl+K). Desktop/tablet only
 * (`hidden md:inline-flex`) — the topbar is already tight at 390px (four
 * icon buttons + the user menu), and the keyboard shortcut this button
 * mirrors has no phone equivalent anyway, so hiding it below `md` avoids
 * adding an eighth control to an already-crowded row rather than fixing
 * that pre-existing crowding here.
 */
function CommandPaletteButton(): JSX.Element {
  const t = useTranslations('commandPalette');
  return (
    <button
      type="button"
      onClick={() => window.dispatchEvent(new Event(COMMAND_PALETTE_TOGGLE_EVENT))}
      title={t('triggerAriaLabel')}
      aria-label={t('triggerAriaLabel')}
      data-testid="topbar-command-palette-trigger"
      className="hidden h-8 w-8 shrink-0 items-center justify-center rounded-md text-text-secondary transition-colors hover:bg-bg-tertiary hover:text-text-primary focus:outline-none focus-visible:ring-2 focus-visible:ring-accent-primary md:inline-flex"
    >
      <Search className="h-[1.125rem] w-[1.125rem]" />
    </button>
  );
}

/**
 * Toggle for the WorkflowStepper visibility. The stepper is hidden
 * during normal browsing (it's wayfinding for first-creation flows,
 * not persistent chrome) — this control gives the user a one-click
 * way to bring it back when they want to see where they are in the
 * Media → Designs → Playlists → Screens → Schedules journey.
 *
 * Visible only on the build/compose/operate routes where the
 * stepper has anything to say. On Account / Insights pages the
 * button hides itself so it doesn't promise a panel that won't
 * actually render.
 */
function TopbarStepperToggle(): JSX.Element | null {
  const t = useTranslations('topbar');
  const pathname = usePathname();
  const stepperPinned = useUIStore((s) => s.stepperPinned);
  const toggleStepperPinned = useUIStore((s) => s.toggleStepperPinned);

  const onWorkflowRoute = useMemo(() => {
    if (!pathname) return false;
    return [
      '/media',
      '/designs',
      '/playlists',
      '/screens',
      '/schedules',
    ].some((p) => pathname === p || pathname.startsWith(p + '/'));
  }, [pathname]);

  if (!onWorkflowRoute) return null;

  const label = stepperPinned ? t('stepperHide') : t('stepperShow');
  return (
    <button
      type="button"
      onClick={toggleStepperPinned}
      title={label}
      aria-label={label}
      aria-pressed={stepperPinned}
      data-testid="topbar-stepper-toggle"
      className={
        'inline-flex h-8 w-8 max-lg:h-11 max-lg:w-11 items-center justify-center rounded-md transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-accent-primary ' +
        (stepperPinned
          ? 'bg-accent-soft text-accent-primary hover:bg-accent-soft/80'
          : 'text-text-secondary hover:bg-bg-tertiary hover:text-text-primary')
      }
    >
      <ListChecks className="h-[1.125rem] w-[1.125rem]" />
    </button>
  );
}

/**
 * "?" button in the topbar that re-launches the onboarding tour.
 * Lives inside Topbar so it stays render-cheap and so future help
 * actions (live chat, docs link) can move into the same control.
 */
function TopbarHelpButton(): JSX.Element {
  const t = useTranslations('topbar');
  const startTour = useUIStore((s) => s.startTour);
  return (
    <button
      type="button"
      onClick={startTour}
      title={t('helpTour')}
      aria-label={t('helpTour')}
      data-testid="topbar-help-button"
      className="inline-flex h-8 w-8 max-lg:h-11 max-lg:w-11 items-center justify-center rounded-md text-text-secondary transition-colors hover:bg-bg-tertiary hover:text-text-primary focus:outline-none focus-visible:ring-2 focus-visible:ring-accent-primary"
    >
      <HelpCircle className="h-[1.125rem] w-[1.125rem]" />
    </button>
  );
}

/**
 * One-click light/dark theme toggle. The full radio control still
 * lives in /settings (AppearanceSettingsCard) — this is the always-on
 * shortcut so a user changing rooms or screens doesn't have to dig.
 * Icon shows the theme they'll switch TO, matching marketing's pattern.
 */
function TopbarThemeToggle(): JSX.Element {
  const t = useTranslations('topbar');
  const theme = useUIStore((s) => s.theme);
  const toggleTheme = useUIStore((s) => s.toggleTheme);
  const isDark = theme === 'dark';
  const label = isDark ? t('themeToLight') : t('themeToDark');
  const Icon = isDark ? Sun : Moon;
  return (
    <button
      type="button"
      onClick={toggleTheme}
      title={label}
      aria-label={label}
      data-testid="topbar-theme-toggle"
      className="inline-flex h-8 w-8 max-lg:h-11 max-lg:w-11 items-center justify-center rounded-md text-text-secondary transition-colors hover:bg-bg-tertiary hover:text-text-primary focus:outline-none focus-visible:ring-2 focus-visible:ring-accent-primary"
    >
      <Icon className="h-[1.125rem] w-[1.125rem]" />
    </button>
  );
}
