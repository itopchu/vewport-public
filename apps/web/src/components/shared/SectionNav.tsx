'use client';

import { useEffect, useRef, useState, type RefObject } from 'react';
import Link from 'next/link';
import { cva } from 'class-variance-authority';
import type { LucideIcon } from 'lucide-react';
import { cn } from '@/lib/utils';

/**
 * Shared link-based section navigation (Rule 14 promotion).
 *
 * Before this existed the app carried four hand-rolled `TabTrigger`s and a
 * bespoke settings rail, all re-implementing the same active/idle token pair.
 * `ScreenDetailNav` (rail) is the consumer today; the org `SettingsNav` is the
 * pattern it matches and the next candidate to fold in.
 *
 * The `strip` variant currently has no consumer — `ScreenDetailNav` shipped as a
 * strip, then absorbed the settings rail into one four-item `rail`. It is kept
 * because the variant pair is the component's whole reason to be generic, and
 * because deleting it would push the next horizontal nav back to hand-rolling
 * the same tokens. Delete it if a second release passes with no taker.
 *
 * Links, not Radix Tabs, on purpose: every consumer is URL-addressable, so the
 * active item is derived from the route rather than from local component state.
 * Callers compute `active` themselves — sub-path matching rules differ per nav
 * (index routes need strict equality or they light up on every child route).
 */
export interface SectionNavItem {
  id: string;
  href: string;
  label: string;
  icon?: LucideIcon;
  active: boolean;
}

export interface SectionNavProps {
  items: readonly SectionNavItem[];
  ariaLabel: string;
  /**
   * `strip` — horizontal pill row, visually identical to the Radix `Tabs.List`
   * it replaces. `rail` — sticky vertical rail at `lg`, horizontally scrollable
   * chip strip below it.
   */
  variant: 'strip' | 'rail';
  /** Item testids render as `${testIdPrefix}-${item.id}`; the root gets the bare prefix. */
  testIdPrefix: string;
  /** Rail only — small uppercase heading above the rail, hidden below `lg`. */
  eyebrow?: string;
  /**
   * Rail only. Defaults to `true` — the rail owns its own `lg:sticky` box.
   * Pass `false` when the consumer wraps this nav in a sticky container of its
   * own because it renders extra chrome alongside the rail: two nested sticky
   * boxes leave the outer one pinned while the inner content scrolls out from
   * under it, and a sibling of a sticky nav scrolls UP INTO it (the nav and its
   * idle items have no opaque background, so the two overlap illegibly).
   */
  sticky?: boolean;
  className?: string;
}

const sectionNavRootVariants = cva('', {
  variants: {
    variant: {
      strip: '',
      rail: '',
    },
    sticky: {
      true: '',
      false: '',
    },
  },
  compoundVariants: [
    // Sticky so the rail stays reachable while a long settings form scrolls.
    // `self-start` is load-bearing, not decoration: a rail consumer drops this
    // <nav> straight into a grid column, and a grid item defaults to
    // `align-items: stretch` — the nav's box grows to the full row height,
    // leaving sticky zero travel room, so `top-6` silently never engages and
    // the rail scrolls away on tall pages. Owning the fix here means callers
    // can't forget `items-start` on their grid; a caller that supplies its own
    // sticky wrapper (see the `sticky` prop) has to carry `self-start` too.
    // The strip variant never sticks — it sits inline above its own content.
    {
      variant: 'rail',
      sticky: true,
      class: 'lg:sticky lg:top-6 lg:self-start',
    },
  ],
  defaultVariants: { sticky: true },
});

const sectionNavListVariants = cva('', {
  variants: {
    variant: {
      // `inline-flex` keeps the pill group shrink-to-content instead of
      // stretching the full column width.
      strip: 'mb-6 inline-flex gap-1 rounded-md border border-border bg-bg-tertiary p-1',
      // Below `lg` this is a horizontally scrollable chip strip; the negative
      // margin + matching padding let the focus indicator of the first/last chip
      // breathe without clipping against the scroll container edge.
      //
      // The SAME treatment is required vertically and was missing: `overflow-x:
      // auto` forces `overflow-y` to compute to `auto` too (CSS Overflow), so
      // this <ul> clips to its padding box on ALL FOUR sides. Chips stretch to
      // the content box, so with no top padding the focus outline's top edge fell
      // outside it and rendered as an open-topped U. 0.25rem matches the outline
      // (2px) plus its offset (2px) exactly; `-mt-1` cancels the layout shift the
      // way `-mx-1` already does horizontally.
      // The trailing fade is the scroll affordance, not decoration: without it a
      // clipped "Advanced" chip reads as a rendering bug rather than as
      // something to swipe to. Driven off `data-scroll-end` so it is absent the
      // moment the strip is flush — a permanent gradient on a rail that fits
      // would advertise scrolling that does not exist. `black`, not a token:
      // a mask reads only the alpha channel, so this is a shape, not a colour.
      // Off entirely at `lg`, where the rail is a vertical column.
      rail: '-mx-1 -mt-1 flex gap-1 overflow-x-auto px-1 pt-1 pb-2 [mask-image:linear-gradient(to_right,black_calc(100%-2rem),transparent)] data-[scroll-end]:[mask-image:none] lg:mx-0 lg:mt-0 lg:flex-col lg:overflow-visible lg:px-0 lg:pt-0 lg:pb-0 lg:[mask-image:none]',
    },
  },
});

// NO focus-visible ring here on purpose. The obvious `focus-visible:outline-none
// focus-visible:ring-2 focus-visible:ring-[color:var(--accent-ring)]` idiom that
// SettingsNav uses is an a11y REGRESSION and must not be copied back in:
// `outline-none` emits `outline: 2px solid transparent`, which kills the global
// `*:focus-visible` baseline in globals.css, and `--accent-ring` is only 55%-alpha
// brand — composited it measures 2.65:1 on the strip track and 2.86:1 on the page,
// under the 3:1 SC 1.4.11 floor. The inherited baseline (`--border-focus`, SOLID
// brand) measures 5.49:1 / 7.30:1 dark and 3.14:1 / 3.66:1 light. Letting it
// through is both the accessible and the smaller answer.
const sectionNavItemVariants = cva(
  'flex items-center transition-colors duration-[var(--dur-fast)]',
  {
    variants: {
      variant: {
        // `min-h` is a DEFECT FIX, not a port: the Tabs.List triggers this
        // replaces were `py-1.5 text-sm` ≈ 30px, under the non-negotiable 44px
        // mobile touch floor (UI_DESIGN_SYSTEM.md). It relaxes at `lg`, NOT `sm`
        // — releasing at 640px hands touch tablets a ~33px target (MOBILE.md §3
        // requires the floor be held through Expanded, ≈768–1024px) and would
        // put a 33px level-1 strip directly above a correct 44px level-2 rail on
        // the same iPad. Both variants relax at the same breakpoint for that
        // reason; keep them in step.
        strip:
          'justify-center rounded-sm px-3 py-1.5 text-sm font-medium min-h-[var(--touch-target-min)] lg:min-h-0',
        // Same fix: the settings rail shipped `px-3 py-2 text-sm` ≈ 36px. The
        // 44px floor applies to the mobile chip strip; at `lg` the rail is
        // pointer-driven, so items tighten back to 2.25rem.
        rail: 'gap-2 whitespace-nowrap rounded-md px-3 py-2 text-sm min-h-[var(--touch-target-min)] lg:min-h-[2.25rem]',
      },
      active: {
        true: '',
        false: '',
      },
    },
    compoundVariants: [
      // The inset accent bar carries the "you are here" signal; the background
      // shift alone cannot. Ported faithfully from the old TabTrigger, the
      // selected pill (`--surface-1`) sat inside a `--surface-2` track and was
      // actually DARKER than it — a 1.22:1 delta (rail: 1.33:1), with a
      // `shadow-sm` that has no perceptible edge on a near-black surface. Every
      // cue was under the 3:1 non-text floor, so at 200% zoom the current
      // section was genuinely unidentifiable. `--accent-text` (the foreground
      // accent stop, never `--accent`) measures 5.49:1 against the track and
      // 6.69:1 against the pill in dark, 6.48:1 / 7.10:1 in light. The bar
      // replaces `shadow-sm` rather than joining it — two `shadow-*` utilities
      // would collide on `--tw-shadow`.
      {
        variant: 'strip',
        active: true,
        class:
          'bg-bg-secondary text-text-primary shadow-[inset_0_-0.125rem_0_0_var(--accent-text)]',
      },
      {
        variant: 'strip',
        active: false,
        class: 'text-text-secondary hover:text-text-primary',
      },
      {
        variant: 'rail',
        active: true,
        class:
          'bg-bg-tertiary font-medium text-text-primary shadow-[inset_0.1875rem_0_0_0_var(--accent-text)]',
      },
      {
        variant: 'rail',
        active: false,
        class: 'text-text-secondary hover:bg-bg-tertiary hover:text-text-primary',
      },
    ],
  },
);

// The accent tints the ICON only; the label always stays `--text-primary`.
// `--accent-text`, not `--accent-primary`: tinting a glyph is NOT automatically
// safe just because it isn't text. The active chip's own `--surface-2` background
// drags `--accent-primary` down to 2.74:1 — under the 3:1 graphical-object floor,
// and dimmer than the 7.58:1 idle icon it is meant to emphasise, so the accent
// literally inverted the hierarchy. `--accent-text` is the stop the token system
// reserves for foreground use and clears the floor at 5.49:1 (6.48:1 light).
const sectionNavIconVariants = cva('h-[1.0625rem] w-[1.0625rem] shrink-0', {
  variants: {
    active: {
      true: 'text-accent-text',
      false: 'text-text-tertiary',
    },
  },
});

/**
 * Tracks which edges of the chip strip have content scrolled past them, so the
 * trailing fade below can be honest: shown only while something is actually cut
 * off, and never on a rail that fits.
 *
 * Why this needs JS at all: below `lg` the four-item strip overflows a 390px
 * viewport in every locale (English needs ~430px against a 366px content box;
 * `pl` needs ~467px), so "Advanced" — the section holding Delete screen — is
 * clipped. Touch scrollbars are hidden at rest and the `-mx-1` overhang stays
 * inside the shell's padding, so there is no page-level scrollbar either: with
 * no fade, nothing on screen says the strip moves. A pure-CSS scroll-linked
 * fade (`animation-timeline: scroll()`) is Chromium-only, and a permanent
 * gradient would lie on a strip that fits.
 */
function useScrollEdges(ref: RefObject<HTMLElement>, enabled: boolean): {
  atStart: boolean;
  atEnd: boolean;
} {
  const [edges, setEdges] = useState({ atStart: true, atEnd: true });

  useEffect(() => {
    const node = ref.current;
    if (!node || !enabled) return undefined;
    const sync = (): void => {
      // 1px slack: fractional layout widths make an exact comparison read as
      // "scrollable" on a strip that is actually flush.
      const maxScroll = node.scrollWidth - node.clientWidth;
      setEdges({
        atStart: node.scrollLeft <= 1,
        atEnd: node.scrollLeft >= maxScroll - 1,
      });
    };
    sync();
    node.addEventListener('scroll', sync, { passive: true });
    // The strip's own width changes at every breakpoint, and its content width
    // changes with the locale — both have to re-run the measurement. jsdom does
    // not implement ResizeObserver, so fall back to the one-shot `sync()` above
    // (same idiom as PropertyLane / TimelinePanel / TourEngine).
    const RO = (globalThis as unknown as { ResizeObserver?: typeof ResizeObserver })
      .ResizeObserver;
    if (typeof RO !== 'function') {
      return (): void => node.removeEventListener('scroll', sync);
    }
    const observer = new RO(sync);
    observer.observe(node);
    return (): void => {
      node.removeEventListener('scroll', sync);
      observer.disconnect();
    };
  }, [ref, enabled]);

  return edges;
}

export function SectionNav({
  items,
  ariaLabel,
  variant,
  testIdPrefix,
  eyebrow,
  sticky = true,
  className,
}: SectionNavProps): JSX.Element {
  const listRef = useRef<HTMLUListElement>(null);
  const activeItemRef = useRef<HTMLAnchorElement>(null);
  const { atStart, atEnd } = useScrollEdges(listRef, variant === 'rail');
  const activeId = items.find((item) => item.active)?.id;

  /**
   * Centre the current section's chip in the scrollable strip.
   *
   * The rail otherwise starts at `scrollLeft: 0`, so on a phone the "you are
   * here" chip is routinely off-screen — on `/settings/developer` five of the
   * eight chips were, the active one among them, which defeats the whole point
   * of a nav that marks its current item (MOBILE.md §5).
   *
   * `scrollIntoView()` is deliberately NOT used: it scrolls every scrollable
   * ancestor, so it would also yank the PAGE vertically on load. Adjusting the
   * strip's own `scrollLeft` moves exactly one axis of exactly one element.
   * Positions come from `getBoundingClientRect`, not `offsetLeft`, because the
   * <ul> is unpositioned — `offsetParent` is some ancestor, not the strip.
   */
  useEffect(() => {
    const list = listRef.current;
    const active = activeItemRef.current;
    if (variant !== 'rail' || !list || !active) return;
    // At `lg` the rail is a vertical column and never overflows; nothing to do.
    if (list.scrollWidth <= list.clientWidth) return;
    const listRect = list.getBoundingClientRect();
    const activeRect = active.getBoundingClientRect();
    const delta =
      activeRect.left - listRect.left - (list.clientWidth - activeRect.width) / 2;
    if (Math.abs(delta) < 1) return;
    list.scrollTo({
      left: Math.max(0, list.scrollLeft + delta),
      behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches
        ? 'auto'
        : 'smooth',
    });
  }, [activeId, variant]);

  return (
    <nav
      aria-label={ariaLabel}
      data-testid={testIdPrefix}
      className={cn(sectionNavRootVariants({ variant, sticky }), className)}
    >
      {variant === 'rail' && eyebrow ? (
        <p className="mb-2 hidden px-3 text-2xs font-semibold uppercase tracking-[0.08em] text-text-tertiary lg:block">
          {eyebrow}
        </p>
      ) : null}
      <ul
        ref={listRef}
        data-scroll-start={atStart ? '' : undefined}
        data-scroll-end={atEnd ? '' : undefined}
        className={sectionNavListVariants({ variant })}
      >
        {items.map((item) => {
          const Icon = item.icon;
          return (
            // `shrink-0` keeps chips at their natural width inside the scrollable
            // strip; at `lg` the rail is a column, so they may shrink again.
            <li key={item.id} className={variant === 'rail' ? 'shrink-0 lg:shrink' : undefined}>
              <Link
                ref={item.active ? activeItemRef : undefined}
                href={item.href}
                aria-current={item.active ? 'page' : undefined}
                data-testid={`${testIdPrefix}-${item.id}`}
                className={sectionNavItemVariants({ variant, active: item.active })}
              >
                {Icon ? <Icon className={sectionNavIconVariants({ active: item.active })} aria-hidden /> : null}
                <span>{item.label}</span>
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
