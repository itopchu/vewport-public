'use client';

import { useQuery, type UseQueryResult } from '@tanstack/react-query';
import type {
  Design,
  MediaAsset,
  Playlist,
  ScheduleRule,
  Screen,
} from '@vewport/shared-types';
import { listScreensPage } from '@/lib/screens-api';
import { listDesigns } from '@/lib/designs-api';
import { listPlaylists } from '@/lib/playlists-api';
import { listMedia } from '@/lib/media-api';
import { listSchedules } from '@/lib/schedules-api';

/** Records surfaced by the command palette, one small page per entity —
 *  every list endpoint that accepts a server-side search param
 *  (`search` on screens/designs, `q` on playlists/media/schedules). Kept to
 *  `RESULTS_PER_GROUP` each so the palette stays a quick jump-to, not a
 *  second list view — the full filtered list is one Enter away on its own
 *  page. */
export interface CommandPaletteSearchResults {
  screens: Screen[];
  designs: Design[];
  playlists: Playlist[];
  media: MediaAsset[];
  schedules: ScheduleRule[];
}

const EMPTY_RESULTS: CommandPaletteSearchResults = {
  screens: [],
  designs: [],
  playlists: [],
  media: [],
  schedules: [],
};

/** Small per-entity page — enough to scan at a glance, not a full list. */
const COMMAND_PALETTE_RESULTS_PER_GROUP = 5;

/** Queries below this length are treated as "not searching yet" — matches
 *  the debounce/enable contract requested for the palette (avoid firing a
 *  fetch on every single keystroke of a 1-character query). */
const COMMAND_PALETTE_MIN_QUERY_LENGTH = 2;

async function fetchGroup<T>(
  promise: Promise<{ data: T[] }>,
): Promise<T[]> {
  try {
    const page = await promise;
    return page.data;
  } catch {
    // One entity's search failing (network blip, a stale org context mid
    // switch) must not blank out the other three groups' results.
    return [];
  }
}

/**
 * Debounced, server-side cross-entity search for the command palette.
 * Fires four small list requests in parallel (screens/designs/playlists/
 * media — every entity whose list endpoint accepts a server-side search
 * param) and is a no-op until BOTH `enabled` (the palette is open) and the
 * trimmed query reaches {@link COMMAND_PALETTE_MIN_QUERY_LENGTH}.
 *
 * Callers are expected to pass an already-debounced `query` (see
 * `useDebouncedValue`) — this hook only gates on length/enabled, it does not
 * debounce itself.
 */
export function useCommandPaletteSearch(
  query: string,
  enabled: boolean,
): { results: CommandPaletteSearchResults; isFetching: boolean } {
  const trimmed = query.trim();
  const active = enabled && trimmed.length >= COMMAND_PALETTE_MIN_QUERY_LENGTH;

  const queryResult: UseQueryResult<CommandPaletteSearchResults> = useQuery({
    queryKey: ['command-palette-search', trimmed],
    queryFn: async (): Promise<CommandPaletteSearchResults> => {
      const [screens, designs, playlists, media, schedules] = await Promise.all([
        fetchGroup(
          listScreensPage({
            search: trimmed,
            pageSize: COMMAND_PALETTE_RESULTS_PER_GROUP,
          }),
        ),
        fetchGroup(
          listDesigns({
            search: trimmed,
            pageSize: COMMAND_PALETTE_RESULTS_PER_GROUP,
          }),
        ),
        fetchGroup(
          listPlaylists({
            q: trimmed,
            pageSize: COMMAND_PALETTE_RESULTS_PER_GROUP,
          }),
        ),
        fetchGroup(
          listMedia({
            q: trimmed,
            pageSize: COMMAND_PALETTE_RESULTS_PER_GROUP,
          }),
        ),
        fetchGroup(
          listSchedules({
            q: trimmed,
            pageSize: COMMAND_PALETTE_RESULTS_PER_GROUP,
          }),
        ),
      ]);
      return { screens, designs, playlists, media, schedules };
    },
    enabled: active,
    // Short-lived: a palette search result set is only ever consulted for
    // the few seconds the user is actively typing/scanning it.
    staleTime: 15_000,
    gcTime: 60_000,
  });

  return {
    results: active ? (queryResult.data ?? EMPTY_RESULTS) : EMPTY_RESULTS,
    isFetching: active && queryResult.isFetching,
  };
}
