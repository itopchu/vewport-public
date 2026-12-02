'use client';

import type { ReactNode } from 'react';
import * as Popover from '@radix-ui/react-popover';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import {
  ChevronRight,
  HelpCircle,
  Keyboard,
  LifeBuoy,
  PlayCircle,
} from 'lucide-react';
import { EditorToolButton } from './EditorToolButton';
import { cn } from '@/lib/utils';

interface EditorHelpMenuProps {
  /** Bold heading of the contextual "what is this editor" blurb. */
  hintTitle: string;
  /** One-paragraph explanation shown under the heading. Already translated. */
  hintBody: string;
  /** Launch (restart) the editor's step-by-step tour. */
  onTour: () => void;
  /** Open the keyboard-shortcuts cheat-sheet overlay. */
  onShortcuts: () => void;
  /** Help-centre route. Defaults to the in-app guides hub. */
  helpHref?: string;
  /** Test id forwarded to the trigger button. */
  testId?: string;
}

/**
 * EditorHelpMenu — the single help affordance for the canvas editors.
 *
 * It replaces the two near-identical "?" buttons each editor used to
 * carry (a hover popover that explained the editor, and a separate tour
 * launcher) with one clearly-labelled control. The contextual blurb,
 * the guided tour, the keyboard cheat-sheet and the Help Center now live
 * together behind one "?".
 *
 * Critically, the panel renders through a Radix Portal, so it floats
 * above the editor's `overflow-hidden` frame instead of being clipped
 * "under the canvas" the way the old inline popover was.
 */
export function EditorHelpMenu({
  hintTitle,
  hintBody,
  onTour,
  onShortcuts,
  helpHref = '/help',
  testId,
}: EditorHelpMenuProps): JSX.Element {
  const t = useTranslations('editor.help');
  return (
    <Popover.Root>
      <Popover.Trigger asChild>
        <EditorToolButton ariaLabel={t('trigger')} data-testid={testId}>
          <HelpCircle className="h-4 w-4" aria-hidden />
        </EditorToolButton>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          align="end"
          sideOffset={8}
          collisionPadding={12}
          data-testid={testId ? `${testId}-panel` : undefined}
          className={cn(
            'z-popover w-72 rounded-lg border border-[color:var(--border-2)] bg-[color:var(--surface-1)] p-2 text-left shadow-2xl',
            'data-[state=open]:animate-in data-[state=closed]:animate-out',
            'data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0',
          )}
        >
          <div className="px-2 pb-2 pt-1">
            <p className="font-display text-sm font-semibold text-text-primary">
              {hintTitle}
            </p>
            <p className="mt-1 text-xs leading-snug text-text-secondary">
              {hintBody}
            </p>
          </div>
          <div className="my-1 h-px bg-[color:var(--border-1)]" aria-hidden />
          <MenuRow
            icon={<PlayCircle className="h-4 w-4" aria-hidden />}
            label={t('tour')}
            onClick={onTour}
            testId={testId ? `${testId}-tour` : undefined}
          />
          <MenuRow
            icon={<Keyboard className="h-4 w-4" aria-hidden />}
            label={t('shortcuts')}
            onClick={onShortcuts}
            testId={testId ? `${testId}-shortcuts` : undefined}
          />
          <Popover.Close asChild>
            <Link
              href={helpHref}
              data-testid={testId ? `${testId}-help-center` : undefined}
              className="flex items-center gap-2.5 rounded-md px-2 py-2 text-sm text-text-secondary transition-colors hover:bg-bg-tertiary hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-primary-muted"
            >
              <LifeBuoy className="h-4 w-4" aria-hidden />
              {t('helpCenter')}
              <ChevronRight className="ml-auto h-4 w-4 text-text-tertiary" aria-hidden />
            </Link>
          </Popover.Close>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

function MenuRow({
  icon,
  label,
  onClick,
  testId,
}: {
  icon: ReactNode;
  label: string;
  onClick: () => void;
  testId?: string;
}): JSX.Element {
  return (
    <Popover.Close asChild>
      <button
        type="button"
        onClick={onClick}
        data-testid={testId}
        className="flex w-full items-center gap-2.5 rounded-md px-2 py-2 text-left text-sm text-text-secondary transition-colors hover:bg-bg-tertiary hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-primary-muted"
      >
        {icon}
        {label}
      </button>
    </Popover.Close>
  );
}
