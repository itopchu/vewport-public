import { cn } from '@/lib/utils';

/**
 * Skeleton primitives for instant route transitions and in-page data
 * loading states.
 *
 * The route convention:
 *   - Every `(dashboard)/<route>/loading.tsx` renders the page-shell
 *     skeleton (header + toolbar + body). Next.js shows this
 *     INSTANTLY on click while the route's JS chunk loads. No more
 *     "page froze for 300ms" feeling.
 *   - Once the page mounts, its internal `loading: true` branch
 *     renders the SAME body skeleton — no spinner flash between
 *     route-transition and data-fetch states; the user just sees
 *     placeholders that fill in.
 *
 * Visual rule: every skeleton uses `animate-pulse` on a tonal
 * `bg-bg-tertiary` rounded rect so the language is consistent.
 * Sizes match the real component they stand in for so the layout
 * doesn't jump when the real content lands.
 */

const PULSE = 'animate-pulse rounded-md bg-bg-tertiary';

/** Generic rect — building block for everything else. */
export function SkeletonBox({
  className,
  ...rest
}: React.HTMLAttributes<HTMLDivElement>): JSX.Element {
  return <div aria-hidden className={cn(PULSE, className)} {...rest} />;
}

/** Inline text-line placeholder — height matches a single `text-sm` line. */
export function SkeletonText({
  className,
  ...rest
}: React.HTMLAttributes<HTMLDivElement>): JSX.Element {
  return <div aria-hidden className={cn(PULSE, 'h-3', className)} {...rest} />;
}

/**
 * Page-header skeleton — matches `<PageHeader>`'s height/title/desc
 * footprint plus optional action buttons on the right. Use in
 * `loading.tsx` and in the page's loading branch.
 */
export function PageHeaderSkeleton({
  withActions = true,
}: {
  /** Reserves the right-aligned action-button row so the layout
   *  doesn't shift when buttons appear with the real content. */
  withActions?: boolean;
}): JSX.Element {
  return (
    <div
      aria-hidden
      className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between"
      data-testid="page-header-skeleton"
    >
      <div className="min-w-0 flex-1 space-y-2">
        <SkeletonBox className="h-7 w-48 sm:h-8 sm:w-56" />
        <SkeletonText className="w-full max-w-xl" />
      </div>
      {withActions && (
        <div className="flex flex-wrap items-center gap-2 sm:shrink-0">
          <SkeletonBox className="h-9 w-32" />
          <SkeletonBox className="h-9 w-32" />
        </div>
      )}
    </div>
  );
}

/**
 * Toolbar skeleton — covers the filter-chip row above lists
 * (status tabs, search, view toggle).
 */
export function ToolbarSkeleton(): JSX.Element {
  return (
    <div
      aria-hidden
      className="flex flex-wrap items-center justify-between gap-3"
      data-testid="toolbar-skeleton"
    >
      <div className="flex flex-wrap items-center gap-2">
        <SkeletonBox className="h-8 w-16" />
        <SkeletonBox className="h-8 w-20" />
        <SkeletonBox className="h-8 w-24" />
      </div>
      <div className="flex items-center gap-2">
        <SkeletonBox className="h-9 w-44 sm:w-56" />
        <SkeletonBox className="h-9 w-9" />
      </div>
    </div>
  );
}

/**
 * Card-grid skeleton — N tiles in a responsive grid matching the
 * collection-card layout (image preview + title + meta). Use when
 * the page renders a card grid (Designs, Templates, Media icons
 * mode, Screens cards).
 */
export function GridSkeleton({
  count = 8,
  /** Aspect of the preview area. Defaults to 16:9 which fits most
   *  signage previews; pass `'1/1'` for square cards. */
  aspect = '16/9',
}: {
  count?: number;
  aspect?: '16/9' | '1/1';
} = {}): JSX.Element {
  return (
    <div
      aria-hidden
      className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-4"
      data-testid="grid-skeleton"
    >
      {Array.from({ length: count }).map((_, i) => (
        <div
          key={i}
          className="overflow-hidden rounded-lg border border-border bg-bg-secondary"
        >
          <SkeletonBox
            className="w-full rounded-none"
            style={{ aspectRatio: aspect }}
          />
          <div className="space-y-2 p-4">
            <SkeletonText className="w-3/5" />
            <SkeletonText className="h-2 w-2/5" />
          </div>
        </div>
      ))}
    </div>
  );
}

/**
 * Table/list skeleton — N rows of the row-density layout
 * (checkbox + title + meta columns + actions). Use for Details
 * view mode and any tabular page (Schedules list, Screens list,
 * Playlists table).
 */
export function ListSkeleton({ count = 8 }: { count?: number } = {}): JSX.Element {
  return (
    <div
      aria-hidden
      className="divide-y divide-border rounded-lg border border-border bg-bg-secondary"
      data-testid="list-skeleton"
    >
      {Array.from({ length: count }).map((_, i) => (
        <div key={i} className="flex items-center gap-3 px-4 py-3">
          <SkeletonBox className="h-4 w-4 rounded-sm" />
          <SkeletonBox className="h-9 w-12 shrink-0 sm:h-10 sm:w-16" />
          <div className="min-w-0 flex-1 space-y-2">
            <SkeletonText className="w-1/3" />
            <SkeletonText className="h-2 w-1/5" />
          </div>
          <SkeletonBox className="hidden h-3 w-20 sm:block" />
          <SkeletonBox className="hidden h-3 w-16 md:block" />
          <SkeletonBox className="h-7 w-7 rounded-md" />
        </div>
      ))}
    </div>
  );
}

/**
 * Composed "simple page" skeleton — header + a stack of body panels.
 * Used by routes that aren't lists (settings, billing, admin,
 * analytics dashboard, etc.) so they still get instant route-level
 * feedback. Defaults to 3 panels; pass `panelCount` to tune.
 */
export function SimplePageSkeleton({
  panelCount = 3,
  withActions = false,
}: {
  panelCount?: number;
  withActions?: boolean;
} = {}): JSX.Element {
  return (
    <div className="space-y-6" data-testid="simple-page-skeleton">
      <PageHeaderSkeleton withActions={withActions} />
      <div className="space-y-4">
        {Array.from({ length: panelCount }).map((_, i) => (
          <SkeletonBox
            key={i}
            className="h-40 w-full rounded-lg border border-border bg-bg-secondary"
          />
        ))}
      </div>
    </div>
  );
}

/**
 * Dashboard-home skeleton — matches the front-door layout: welcome
 * header + 4-tile quick-actions row + 4-card key-metrics grid +
 * needs-attention strip + a "next steps" card. Mirrors
 * `/dashboard/page.tsx`'s body so the placeholder doesn't lie about
 * the layout that's about to appear.
 */
export function DashboardHomeSkeleton(): JSX.Element {
  return (
    <div
      className="mx-auto w-full max-w-6xl space-y-6"
      data-testid="dashboard-home-skeleton"
    >
      <PageHeaderSkeleton withActions={false} />
      {/* Quick-actions row */}
      <div className="grid grid-cols-2 gap-2 sm:flex sm:flex-wrap">
        {Array.from({ length: 4 }).map((_, i) => (
          <SkeletonBox key={i} className="h-8 w-32" />
        ))}
      </div>
      {/* Key metrics */}
      <div className="grid grid-cols-2 gap-3 sm:gap-4 md:gap-6 2xl:grid-cols-4">
        {Array.from({ length: 4 }).map((_, i) => (
          <SkeletonBox
            key={i}
            className="h-24 w-full rounded-lg border border-border bg-bg-secondary"
          />
        ))}
      </div>
      {/* Next steps card */}
      <SkeletonBox className="h-48 max-w-3xl rounded-lg border border-border bg-bg-secondary" />
    </div>
  );
}

/**
 * Composed "list page" skeleton — header + toolbar + grid OR list,
 * driven by the same view-mode pref the real page reads
 * (`'icons' | 'details'`). Used by the route-level `loading.tsx`
 * and by the page's internal `loading: true` branch so the two
 * states are visually identical.
 *
 * `viewMode` defaults to `'icons'` since that's the new visual
 * default; a route whose default is Details can pass `'details'`.
 */
export function ListPageSkeleton({
  viewMode = 'icons',
  count = 8,
  /** Card preview aspect — only used when `viewMode='icons'`. */
  aspect = '16/9',
  withActions = true,
  withToolbar = true,
}: {
  viewMode?: 'icons' | 'details';
  count?: number;
  aspect?: '16/9' | '1/1';
  withActions?: boolean;
  withToolbar?: boolean;
} = {}): JSX.Element {
  return (
    <div className="space-y-6" data-testid="list-page-skeleton">
      <PageHeaderSkeleton withActions={withActions} />
      {withToolbar && <ToolbarSkeleton />}
      {viewMode === 'icons' ? (
        <GridSkeleton count={count} aspect={aspect} />
      ) : (
        <ListSkeleton count={count} />
      )}
    </div>
  );
}
