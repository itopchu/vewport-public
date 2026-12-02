'use client';

import { Fragment, useState } from 'react';
import { cn } from '@/lib/utils';
import type { Locale } from '@/lib/i18n/config';
import { SectionHead } from '@/components/v3/SectionHead';
import { Panel } from '@/components/v3/Panel';

/**
 * The content model as a left-to-right pipeline — the home page's signature
 * interactive. Each stage is a card carrying a small ABSTRACT artifact preview
 * (assets → a layout → layered designs → a loop → a screen → a wall), so the
 * build-up is shown, not just labelled. CLICKING a stage selects it: the
 * connectors fill up to it and a fixed-height detail panel shows what it
 * carries. Selection is click-driven (not hover) and the detail panel reserves
 * its height, so the content changes without the layout ever moving.
 *
 * No scroll motion, no icons — the glyphs are token-only shapes and the arrows
 * are functional flow markers. English-only chrome (the labels are product
 * nouns); the surrounding chapters carry the localized copy.
 */

interface PipelineNode {
  word: string;
  tag: string;
  caption: string;
}

const NODES: readonly PipelineNode[] = [
  {
    word: 'Media',
    tag: 'Your assets',
    caption: 'Images, video, audio, and embeds — uploaded or linked once, then reused everywhere downstream.',
  },
  {
    word: 'Design',
    tag: 'One layout',
    caption: 'A single screen layout: drop media in, arrange it, and save it for the whole team to reuse.',
  },
  {
    word: 'Composition',
    tag: 'Layered designs',
    caption: 'One or more designs arranged on a page — each still bound live to the media library behind it.',
  },
  {
    word: 'Playlist',
    tag: 'An ordered loop',
    caption: 'An ordered sequence of compositions that plays through and loops on its own, unattended.',
  },
  {
    word: 'Screen',
    tag: 'A paired display',
    caption: 'A paired display — open the player URL, enter a 6-character code, and it plays the playlist.',
  },
  {
    word: 'Video Wall',
    tag: 'Screens as one',
    caption: 'Several screens stitched into one canvas, with the bezels accounted for so the image lines up.',
  },
];

/**
 * The per-stage artifact glyph — abstract token shapes that visualize what each
 * step produces. The accent element brightens when the stage is selected.
 */
function StageGlyph({ index, active }: { index: number; active: boolean }): JSX.Element {
  const accent = active ? 'bg-accent' : 'bg-accent-soft';
  const tile = 'rounded-[0.1875rem] bg-bg-subtle';
  const frame = 'rounded-[0.1875rem] border border-line bg-bg-base';

  switch (index) {
    case 0: // Media — a cluster of assets
      return (
        <div className="grid h-full grid-cols-2 gap-1">
          <div className={cn('rounded-[0.1875rem]', accent)} />
          <div className={tile} />
          <div className={tile} />
          <div className={tile} />
        </div>
      );
    case 1: // Design — one composed layout
      return (
        <div className={cn('flex h-full flex-col gap-1 p-1.5', frame)}>
          <div className="h-1 w-1/2 rounded-full bg-bg-subtle" />
          <div className="flex flex-1 gap-1">
            <div className={cn('w-1/3 rounded-[0.125rem]', accent)} />
            <div className="flex-1 rounded-[0.125rem] bg-bg-subtle" />
          </div>
        </div>
      );
    case 2: // Composition — layered designs
      return (
        <div className="relative h-full">
          <div className={cn('absolute inset-x-3 top-0 bottom-4', frame)} />
          <div className={cn('absolute inset-x-1.5 top-2 bottom-2', frame)} />
          <div className={cn('absolute inset-x-0 bottom-0 top-4 flex items-center justify-center', frame)}>
            <div className={cn('h-1.5 w-1/2 rounded-full', accent)} />
          </div>
        </div>
      );
    case 3: // Playlist — an ordered, looping sequence
      return (
        <div className="flex h-full items-stretch gap-1">
          <div className={cn('flex-1 rounded-[0.125rem]', accent)} />
          <div className="flex-1 rounded-[0.125rem] bg-bg-subtle" />
          <div className="flex-1 rounded-[0.125rem] bg-bg-subtle" />
          <div className="flex-1 rounded-[0.125rem] bg-bg-subtle" />
        </div>
      );
    case 4: // Screen — a paired display
      return (
        <div className="flex h-full flex-col items-center justify-center">
          <div className={cn('flex w-full flex-1 flex-col gap-1 p-1.5', frame)}>
            <div className={cn('h-1 w-2/3 rounded-full', accent)} />
            <div className="h-1 w-full rounded-full bg-bg-subtle" />
            <div className="h-1 w-3/4 rounded-full bg-bg-subtle" />
          </div>
          <div className="mt-1 h-1 w-5 rounded-full bg-line-strong" />
        </div>
      );
    case 5: // Video Wall — many screens as one image
      return (
        <div className="grid h-full grid-cols-2 grid-rows-2 gap-0.5">
          <div className={cn('flex items-end justify-end rounded-[0.125rem]', frame)}>
            <div className={cn('m-1 h-1.5 w-1.5 rounded-full', accent)} />
          </div>
          <div className={cn('flex items-end justify-start rounded-[0.125rem]', frame)}>
            <div className={cn('m-1 h-1.5 w-1.5 rounded-full', accent)} />
          </div>
          <div className={cn('flex items-start justify-end rounded-[0.125rem]', frame)}>
            <div className={cn('m-1 h-1.5 w-1.5 rounded-full', accent)} />
          </div>
          <div className={cn('flex items-start justify-start rounded-[0.125rem]', frame)}>
            <div className={cn('m-1 h-1.5 w-1.5 rounded-full', accent)} />
          </div>
        </div>
      );
    default:
      return <div className="h-full" />;
  }
}

/** A directional flow connector — a hairline + arrowhead, filled cyan when traversed. */
function Connector({ live }: { live: boolean }): JSX.Element {
  return (
    <span aria-hidden className="mx-1 flex w-8 shrink-0 items-center justify-center">
      <span className={cn('ip-connector h-px flex-1', live && 'ip-connector--live')} />
      <span
        className={cn(
          '-ml-1 h-1.5 w-1.5 rotate-45 border-r border-t transition-colors',
          live ? 'border-accent-bright' : 'border-line-strong',
        )}
      />
    </span>
  );
}

export function PipelineDiagram({ locale }: { locale: Locale }): JSX.Element {
  // The labels here are product nouns, not translated copy; the prop keeps the
  // call site uniform with the other localized chapters.
  void locale;

  const [selected, setSelected] = useState(0);
  const node = NODES[selected] ?? NODES[0]!;

  function stageCard(n: PipelineNode, i: number): JSX.Element {
    const isSelected = selected === i;
    return (
      <button
        type="button"
        onClick={() => setSelected(i)}
        aria-pressed={isSelected}
        className={cn(
          'ip-panel ip-panel--interactive flex w-full flex-col gap-3 p-3 text-left',
          isSelected && 'ip-panel--active',
        )}
      >
        <span className="h-14 w-full">
          <StageGlyph index={i} active={isSelected} />
        </span>
        <span className="flex flex-col">
          <span className={cn('t-card-title text-[0.9375rem]', isSelected ? 'text-ink-1' : 'text-ink-2')}>
            {n.word}
          </span>
          <span className="t-meta text-ink-3">{n.tag}</span>
        </span>
      </button>
    );
  }

  return (
    <section id="model" className="scroll-mt-20 section-seam bg-bg-base">
      <div className="mx-auto max-w-screen px-4 py-12 sm:px-6 sm:py-16 lg:px-8 lg:py-24">
        <SectionHead
          eyebrow="The model"
          title="One chain, from a file to a wall of screens."
          lead="Content builds up in layers, and each step binds to the one before it — so a change upstream flows everywhere it is used. Click a step to see what it carries."
        />

        <div className="mt-8 lg:mt-14">
          {/* Desktop: horizontal flow with directional connectors. Cards are
              equal-width flex-1 siblings; connectors are fixed-width between
              them, so every stage card — including the last — is the same size. */}
          <ol className="hidden items-stretch lg:flex">
            {NODES.map((n, i) => (
              <Fragment key={n.word}>
                <li className="flex flex-1">{stageCard(n, i)}</li>
                {i < NODES.length - 1 && (
                  <li aria-hidden className="flex shrink-0 items-center">
                    <Connector live={i < selected} />
                  </li>
                )}
              </Fragment>
            ))}
          </ol>

          {/* Tablet / mobile: a grid of the same cards (no connectors). */}
          <ol className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:hidden">
            {NODES.map((n, i) => (
              <li key={n.word}>{stageCard(n, i)}</li>
            ))}
          </ol>

          {/* Detail panel — fixed height so selecting a step swaps the content
              without ever moving the layout. */}
          <Panel
            emphasis
            className="mt-5 flex min-h-[9rem] items-center gap-6 sm:min-h-[9.5rem] lg:min-h-[8.5rem]"
          >
            <span className="hidden h-20 w-28 shrink-0 sm:block lg:w-32">
              <StageGlyph index={selected} active />
            </span>
            <div aria-live="polite">
              <h3 className="t-h3 text-ink-1">{node.word}</h3>
              <p className="mt-2 max-w-prose t-lead text-ink-2">{node.caption}</p>
            </div>
          </Panel>
        </div>
      </div>
    </section>
  );
}
