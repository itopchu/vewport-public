'use client';

/**
 * CommandPalette — the ⌘K / Ctrl+K keyboard-first jump-to for the whole
 * dashboard (Phase 5, ADR 192, docs/UX_PROGRAM_2026-08.md). Mounted ONCE
 * from the dashboard shell (`app/(dashboard)/layout.tsx`).
 *
 * Three result kinds, in a fixed order:
 *   1. Actions   — high-frequency shortcuts (New playlist, Upload media, …).
 *   2. Go to      — every sidebar destination + every settings sub-route
 *                   (`commandPaletteItems.ts`, reusing the sidebar's own
 *                   `NAV_GROUPS` — no forked route list) + the 3 screen-
 *                   detail sub-routes (General/Display/Advanced settings)
 *                   when the palette opens from inside a screen's detail
 *                   subtree (`screenSectionEntries` below).
 *   3. Records    — server-side search across screens/designs/playlists/
 *                   media/schedules (debounced, min 2 chars) via
 *                   `useCommandPaletteSearch`.
 *
 * Accessibility: an ARIA 1.2 combobox-with-listbox-popup — a single text
 * input (`role="combobox"`) owns focus for the palette's entire lifetime;
 * arrow keys move `aria-activedescendant` across a `role="listbox"`
 * (grouped with `role="group"`); Enter activates the current option. The
 * surrounding Radix `Dialog` supplies the focus trap, focus-restore-on-close
 * and Escape-to-close for free (see components/shared/dialog.tsx).
 */

import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react';
import { useRouter, usePathname } from 'next/navigation';
import { useTranslations } from 'next-intl';
import {
  Calendar,
  HelpCircle,
  Image as ImageIcon,
  Keyboard,
  ListVideo,
  Monitor,
  Moon,
  Palette,
  Plus,
  Search,
  Sliders,
  Sun,
  Upload,
  UserCog,
  Wrench,
  type LucideIcon,
} from 'lucide-react';
import { Dialog, DialogContent, DialogTitle } from '@/components/shared/dialog';
import { Input } from '@/components/shared/input';
import { LoadingSpinner } from '@/components/shared/loading-spinner';
import { cn } from '@/lib/utils';
import { useUIStore } from '@/stores/uiStore';
import { useDebouncedValue } from '@/hooks/useDebouncedValue';
import { useCommandPaletteSearch } from '@/hooks/useCommandPaletteSearch';
import {
  buildNavEntries,
  buildSettingsEntries,
  matchesQuery,
  COMMAND_PALETTE_GROUP_ORDER,
  type CommandPaletteEntry,
  type CommandPaletteGroupId,
} from './commandPaletteItems';

/** Dispatched by any trigger (e.g. the topbar button) to open the palette
 *  without depending on its internal state — same idiom as
 *  `KeyboardShortcutsOverlay`'s `toggleEvent`. */
export const COMMAND_PALETTE_TOGGLE_EVENT = 'app:toggle-command-palette';

// Mirror the exported toggle-event constants each editor's shortcuts overlay
// defines (designer/KeyboardShortcutsOverlay.tsx, compositions/editor/
// CompositionShortcutsOverlay.tsx, video-walls/editor/
// VideoWallShortcutsOverlay.tsx) — restated as literals here rather than
// imported so the globally-mounted palette doesn't pull those three
// (route-scoped) editor chrome modules into the shared dashboard bundle.
const DESIGNER_SHORTCUTS_EVENT = 'designer:toggle-shortcuts';
const COMPOSITION_SHORTCUTS_EVENT = 'composition:toggle-shortcuts';
const VIDEOWALL_SHORTCUTS_EVENT = 'videowall:toggle-shortcuts';

function shortcutsEventForPath(pathname: string | null): string | null {
  if (!pathname) return null;
  if (/^\/designs\/[^/]+/.test(pathname)) return DESIGNER_SHORTCUTS_EVENT;
  if (/^\/compositions\/[^/]+/.test(pathname)) return COMPOSITION_SHORTCUTS_EVENT;
  if (/^\/video-walls\/[^/]+/.test(pathname)) return VIDEOWALL_SHORTCUTS_EVENT;
  return null;
}

/**
 * The 3 screen-DETAIL routes (General / Display / Advanced settings — see
 * `components/screens/ScreenDetailNav.tsx`, the rail this mirrors) only
 * exist under a specific screen, so they can't be static "Go to" entries.
 * Surfaced contextually, the same way "Show keyboard shortcuts" is, when the
 * current route is already inside a screen's detail subtree — reusing the
 * exact `/screens/<identifier>/settings[/…]` shape `screen-route.ts` defines
 * (a screen is reachable by either its slug or its id, so the raw URL
 * identifier is reused as-is; no extra fetch needed just to link within the
 * page the user is already on).
 */
function screenSectionEntries(
  pathname: string | null,
  tScreens: (key: string) => string,
): CommandPaletteEntry[] {
  const match = pathname ? /^\/screens\/([^/]+)(\/.*)?$/.exec(pathname) : null;
  if (!match) return [];
  const identifier = match[1];
  const sections: ReadonlyArray<{
    id: string;
    labelKey: string;
    icon: LucideIcon;
    suffix: string;
  }> = [
    { id: 'general', labelKey: 'detail.settings.nav.general', icon: UserCog, suffix: '/settings' },
    {
      id: 'display',
      labelKey: 'detail.settings.nav.display',
      icon: Sliders,
      suffix: '/settings/display',
    },
    {
      id: 'advanced',
      labelKey: 'detail.settings.nav.advanced',
      icon: Wrench,
      suffix: '/settings/advanced',
    },
  ];
  return sections.map((section) => {
    const label = tScreens(section.labelKey);
    return {
      id: `screen-section:${section.id}`,
      group: 'nav',
      label,
      icon: section.icon,
      keywords: `${label} screen settings`.toLowerCase(),
      href: `/screens/${identifier}${section.suffix}`,
    };
  });
}

const RECORD_ICON: Record<
  'screens' | 'designs' | 'playlists' | 'media' | 'schedules',
  LucideIcon
> = {
  screens: Monitor,
  designs: Palette,
  playlists: ListVideo,
  media: ImageIcon,
  schedules: Calendar,
};

export function CommandPalette(): JSX.Element {
  const router = useRouter();
  const pathname = usePathname();
  const theme = useUIStore((s) => s.theme);
  const toggleTheme = useUIStore((s) => s.toggleTheme);

  const t = useTranslations();
  const tPalette = useTranslations('commandPalette');
  const tTopbar = useTranslations('topbar');
  const tScreens = useTranslations('screens');

  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const optionRefs = useRef<Array<HTMLLIElement | null>>([]);

  // --- Open/close wiring --------------------------------------------------
  useEffect(() => {
    const onKeyDown = (e: globalThis.KeyboardEvent): void => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setOpen((prev) => !prev);
        return;
      }
      if (e.key === 'Escape' && open) {
        setOpen(false);
      }
    };
    const onToggleEvent = (): void => setOpen((prev) => !prev);
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener(COMMAND_PALETTE_TOGGLE_EVENT, onToggleEvent);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener(COMMAND_PALETTE_TOGGLE_EVENT, onToggleEvent);
    };
  }, [open]);

  // Clean slate every time the palette opens.
  useEffect(() => {
    if (open) {
      setQuery('');
      setActiveIndex(0);
    }
  }, [open]);

  // --- Static entries (actions / nav / settings) --------------------------
  const navEntries = useMemo(
    () => [...buildNavEntries(t), ...screenSectionEntries(pathname, tScreens)],
    [t, pathname, tScreens],
  );
  const settingsEntries = useMemo(() => buildSettingsEntries(t), [t]);

  const actionEntries = useMemo((): CommandPaletteEntry[] => {
    const entries: CommandPaletteEntry[] = [
      {
        id: 'action:new-playlist',
        group: 'actions',
        label: tPalette('actions.newPlaylist'),
        icon: Plus,
        keywords: `${tPalette('actions.newPlaylist')} playlist create`.toLowerCase(),
        onSelect: () => router.push('/playlists?new=1'),
      },
      {
        id: 'action:new-design',
        group: 'actions',
        label: tPalette('actions.newDesign'),
        icon: Plus,
        keywords: `${tPalette('actions.newDesign')} design create canvas`.toLowerCase(),
        onSelect: () => router.push('/designs?new=1'),
      },
      {
        id: 'action:upload-media',
        group: 'actions',
        label: tPalette('actions.uploadMedia'),
        icon: Upload,
        keywords: `${tPalette('actions.uploadMedia')} media upload image video`.toLowerCase(),
        onSelect: () => router.push('/media?new=1'),
      },
      {
        id: 'action:pair-screen',
        group: 'actions',
        label: tPalette('actions.pairScreen'),
        icon: Monitor,
        keywords: `${tPalette('actions.pairScreen')} screen pair add`.toLowerCase(),
        onSelect: () => router.push('/screens?new=1'),
      },
      {
        id: 'action:switch-theme',
        group: 'actions',
        label: theme === 'dark' ? tTopbar('themeToLight') : tTopbar('themeToDark'),
        icon: theme === 'dark' ? Sun : Moon,
        keywords: 'theme dark light appearance switch',
        onSelect: toggleTheme,
      },
      {
        id: 'action:open-help',
        group: 'actions',
        label: tPalette('actions.openHelp'),
        icon: HelpCircle,
        keywords: `${tPalette('actions.openHelp')} help support docs guide`.toLowerCase(),
        onSelect: () => router.push('/help'),
      },
    ];

    // "Show shortcuts" only makes sense inside a canvas editor (the only
    // surfaces with a shortcuts overlay today) — omitted elsewhere rather
    // than shown as a dead click.
    const shortcutsEvent = shortcutsEventForPath(pathname);
    if (shortcutsEvent) {
      entries.push({
        id: 'action:show-shortcuts',
        group: 'actions',
        label: tPalette('actions.showShortcuts'),
        icon: Keyboard,
        keywords: `${tPalette('actions.showShortcuts')} keyboard shortcuts cheat sheet`.toLowerCase(),
        onSelect: () => window.dispatchEvent(new Event(shortcutsEvent)),
      });
    }

    return entries;
  }, [tPalette, tTopbar, router, theme, toggleTheme, pathname]);

  // --- Record search --------------------------------------------------
  const debouncedQuery = useDebouncedValue(query, 300);
  const { results, isFetching } = useCommandPaletteSearch(debouncedQuery, open);

  const recordEntries = useMemo((): CommandPaletteEntry[] => {
    const out: CommandPaletteEntry[] = [];
    for (const screen of results.screens) {
      out.push({
        id: `screen:${screen.id}`,
        group: 'screens',
        label: screen.name,
        icon: RECORD_ICON.screens,
        keywords: screen.name.toLowerCase(),
        href: `/screens/${screen.id}`,
      });
    }
    for (const design of results.designs) {
      out.push({
        id: `design:${design.id}`,
        group: 'designs',
        label: design.name,
        icon: RECORD_ICON.designs,
        keywords: design.name.toLowerCase(),
        href: `/designs/${design.id}`,
      });
    }
    for (const playlist of results.playlists) {
      out.push({
        id: `playlist:${playlist.id}`,
        group: 'playlists',
        label: playlist.name,
        icon: RECORD_ICON.playlists,
        keywords: playlist.name.toLowerCase(),
        href: `/playlists/${playlist.id}`,
      });
    }
    for (const asset of results.media) {
      out.push({
        id: `media:${asset.id}`,
        group: 'media',
        // Media has no detail route — the result routes to the library,
        // where the file name is exactly what the user just searched for.
        label: asset.fileName,
        icon: RECORD_ICON.media,
        keywords: asset.fileName.toLowerCase(),
        href: '/media',
      });
    }
    for (const schedule of results.schedules) {
      out.push({
        id: `schedule:${schedule.id}`,
        group: 'schedules',
        label: schedule.name,
        icon: RECORD_ICON.schedules,
        keywords: schedule.name.toLowerCase(),
        href: `/schedules/${schedule.id}`,
      });
    }
    return out;
  }, [results]);

  // --- Compose sections in fixed order ------------------------------------
  const sections = useMemo(() => {
    const staticFiltered = [...actionEntries, ...navEntries, ...settingsEntries].filter(
      (entry) => matchesQuery(entry, query),
    );
    const byGroup = new Map<CommandPaletteGroupId, CommandPaletteEntry[]>();
    for (const entry of [...staticFiltered, ...recordEntries]) {
      const list = byGroup.get(entry.group) ?? [];
      list.push(entry);
      byGroup.set(entry.group, list);
    }
    return COMMAND_PALETTE_GROUP_ORDER.map((group) => ({
      group,
      items: byGroup.get(group) ?? [],
    })).filter((section) => section.items.length > 0);
  }, [actionEntries, navEntries, settingsEntries, recordEntries, query]);

  const flatItems = useMemo(() => sections.flatMap((s) => s.items), [sections]);

  // Reset the highlight whenever the query changes; clamp if the list
  // shrinks out from under the current index (e.g. debounced results
  // resolving to fewer rows than were showing a moment ago).
  useEffect(() => {
    setActiveIndex(0);
  }, [query]);
  useEffect(() => {
    setActiveIndex((i) => Math.min(i, Math.max(0, flatItems.length - 1)));
  }, [flatItems.length]);

  useEffect(() => {
    // jsdom (unit tests) has no `scrollIntoView` implementation — guard so
    // the test environment doesn't throw on every highlight move.
    optionRefs.current[activeIndex]?.scrollIntoView?.({ block: 'nearest' });
  }, [activeIndex]);

  const showEmptyState =
    query.trim().length > 0 && flatItems.length === 0 && !isFetching;

  function selectEntry(entry: CommandPaletteEntry): void {
    setOpen(false);
    if (entry.onSelect) {
      entry.onSelect();
    } else if (entry.href) {
      router.push(entry.href);
    }
  }

  function handleKeyDown(e: ReactKeyboardEvent<HTMLInputElement>): void {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActiveIndex((i) => Math.min(i + 1, flatItems.length - 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActiveIndex((i) => Math.max(i - 1, 0));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const entry = flatItems[activeIndex];
      if (entry) selectEntry(entry);
    }
  }

  let renderedIndex = -1;

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent
        variant="sheet"
        hideCloseButton
        aria-describedby={undefined}
        className="max-h-[85vh] max-w-xl gap-0 overflow-hidden p-0 sm:max-h-[32rem] sm:p-0"
        data-testid="command-palette"
        onOpenAutoFocus={(e) => {
          e.preventDefault();
          inputRef.current?.focus();
        }}
      >
        <DialogTitle className="sr-only">{tPalette('ariaLabel')}</DialogTitle>
        <div className="flex items-center gap-2 border-b border-border px-4 py-3">
          <Search className="h-4 w-4 shrink-0 text-text-tertiary" aria-hidden />
          <Input
            ref={inputRef}
            role="combobox"
            aria-expanded="true"
            aria-controls="command-palette-listbox"
            aria-autocomplete="list"
            aria-activedescendant={
              flatItems.length > 0 ? `command-palette-option-${activeIndex}` : undefined
            }
            aria-label={tPalette('ariaLabel')}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={handleKeyDown}
            placeholder={tPalette('placeholder')}
            autoComplete="off"
            spellCheck={false}
            className="h-9 max-lg:h-9 max-lg:min-h-0 border-0 bg-transparent px-0 shadow-none focus:ring-0"
            data-testid="command-palette-input"
          />
          {isFetching && (
            <LoadingSpinner size={16} srLabel={tPalette('loading')} className="shrink-0" />
          )}
        </div>

        <ul
          id="command-palette-listbox"
          role="listbox"
          aria-label={tPalette('ariaLabel')}
          className="max-h-[60vh] overflow-y-auto p-2 sm:max-h-[24rem]"
          data-testid="command-palette-listbox"
        >
          {sections.map((section) => (
            <li key={section.group} role="presentation">
              <ul role="group" aria-label={tPalette(`groups.${section.group}`)}>
                <li
                  role="presentation"
                  className="px-2 pb-1 pt-2 text-2xs font-semibold uppercase tracking-[0.08em] text-text-tertiary first:pt-1"
                >
                  {tPalette(`groups.${section.group}`)}
                </li>
                {section.items.map((entry) => {
                  renderedIndex += 1;
                  const index = renderedIndex;
                  const Icon = entry.icon;
                  const active = index === activeIndex;
                  return (
                    <li
                      key={entry.id}
                      id={`command-palette-option-${index}`}
                      role="option"
                      aria-selected={active}
                      ref={(el) => {
                        optionRefs.current[index] = el;
                      }}
                      onMouseEnter={() => setActiveIndex(index)}
                      onClick={() => selectEntry(entry)}
                      data-testid={`command-palette-option-${entry.id}`}
                      className={cn(
                        'flex cursor-pointer items-center gap-2.5 rounded-md px-2 py-2 text-sm max-lg:min-h-11',
                        active
                          ? 'bg-bg-tertiary text-text-primary'
                          : 'text-text-secondary hover:bg-bg-tertiary hover:text-text-primary',
                      )}
                    >
                      <Icon className="h-4 w-4 shrink-0" aria-hidden />
                      <span className="min-w-0 flex-1 truncate">{entry.label}</span>
                      {entry.sublabel && (
                        <span className="shrink-0 text-xs text-text-tertiary">
                          {entry.sublabel}
                        </span>
                      )}
                    </li>
                  );
                })}
              </ul>
            </li>
          ))}
          {showEmptyState && (
            <li
              role="presentation"
              className="px-3 py-6 text-center text-sm text-text-secondary"
              data-testid="command-palette-empty"
            >
              {tPalette('emptyResults', { query: query.trim() })}
            </li>
          )}
        </ul>

        <div className="flex items-center justify-end gap-3 border-t border-border px-4 py-2 text-2xs text-text-tertiary">
          <span className="flex items-center gap-1">
            <kbd className="rounded border border-border bg-bg-tertiary px-1 py-0.5 font-mono">
              ↑↓
            </kbd>
            {tPalette('footer.navigate')}
          </span>
          <span className="flex items-center gap-1">
            <kbd className="rounded border border-border bg-bg-tertiary px-1 py-0.5 font-mono">
              ↵
            </kbd>
            {tPalette('footer.select')}
          </span>
          <span className="flex items-center gap-1">
            <kbd className="rounded border border-border bg-bg-tertiary px-1 py-0.5 font-mono">
              esc
            </kbd>
            {tPalette('footer.close')}
          </span>
        </div>
      </DialogContent>
    </Dialog>
  );
}
