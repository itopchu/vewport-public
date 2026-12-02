'use client';

import Link from 'next/link';
import {
  ArrowLeft,
  MoreVertical,
  Power,
  PowerOff,
  KeyRound,
  Trash2,
  RotateCcw,
  Camera,
} from 'lucide-react';
import * as DropdownMenu from '@radix-ui/react-dropdown-menu';
import { useTranslations } from 'next-intl';
import { ScreenCommand, type Screen } from '@vewport/shared-types';
import { Button } from '@/components/shared/button';
import { Badge } from '@/components/shared/badge';
import { DisabledByVewportBadge } from '@/components/moderation/DisabledByVewportBadge';
import { StatusBadge } from './StatusBadge';
import { useScreenCommands, SCREEN_COMMANDS } from './useScreenCommands';
import { cn } from '@/lib/utils';

interface ScreenDetailTopBarProps {
  screen: Screen;
  backLabel: string;
  toggling: boolean;
  onToggleEnabled: () => void | Promise<void>;
  onRegeneratePairing: () => void;
  onDelete: () => void | Promise<void>;
  /**
   * When true, the next click of the Delete item commits the deletion.
   * The page owns the armed-state timer so the kebab can render the
   * "Confirm delete" label on the second click and reset after 3 s.
   */
  deleteArmed: boolean;
  deleting: boolean;
}

// Sticky page-level action header for the screen detail page. Replaces the
// old inline PageHeader + scattered command card. Primary commands stay
// visible at all breakpoints (icon-only below sm); the kebab carries the
// destructive and rarely-used actions so the bar stays readable on mobile.
export function ScreenDetailTopBar({
  screen,
  backLabel,
  toggling,
  onToggleEnabled,
  onRegeneratePairing,
  onDelete,
  deleteArmed,
  deleting,
}: ScreenDetailTopBarProps): JSX.Element {
  const t = useTranslations('screens.detail');
  const tCmd = useTranslations('screens.commands');
  const { dispatch } = useScreenCommands(screen.id);

  // Visible primary commands. Identify + Refresh are the most frequent
  // during install/diagnosis. Restart is destructive enough to live in
  // the kebab. Screenshot is rare and also goes in the kebab.
  const identifySpec = SCREEN_COMMANDS.find((c) => c.command === ScreenCommand.IDENTIFY)!;
  const refreshSpec = SCREEN_COMMANDS.find((c) => c.command === ScreenCommand.REFRESH)!;
  const restartSpec = SCREEN_COMMANDS.find((c) => c.command === ScreenCommand.RESTART)!;
  const screenshotSpec = SCREEN_COMMANDS.find((c) => c.command === ScreenCommand.SCREENSHOT)!;

  const identifyLabel = tCmd(identifySpec.labelKey);
  const refreshLabel = tCmd(refreshSpec.labelKey);
  const restartLabel = tCmd(restartSpec.labelKey);
  const screenshotLabel = tCmd(screenshotSpec.labelKey);

  return (
    <div
      data-testid="screen-detail-topbar"
      className={cn(
        // The negative margin bleeds this bar to the edges of the page padding,
        // so it MUST track `(dashboard)/layout.tsx`'s `<main>` exactly
        // (`p-3 sm:p-4 md:p-6 lg:p-8`). It used to bleed `-mx-4 sm:-mx-6`
        // against a `p-3` main, over-shooting by 4px each side and pushing the
        // whole page into horizontal overflow at 390px.
        // Pinned BELOW the app topbar, never at the viewport edge: the dashboard
        // Topbar is `sticky top-0 z-20` and 3.5rem tall (`layout/topbar.tsx`), so
        // a `top-0` bar here slides up and paints over the breadcrumb bar. Same
        // offset + z-10 as `WorkflowStepper` — the one established below-topbar
        // sticky in this app. The rail in `ScreenDetailSections` pins below THIS
        // bar in turn; its offset must track this bar's height.
        'sticky top-[calc(3.5rem+var(--safe-top))] z-10 -mx-3 mb-4 flex items-center gap-3 border-b border-border bg-bg-primary/95 px-3 py-3 backdrop-blur',
        'sm:-mx-4 sm:gap-4 sm:px-4 md:-mx-6 md:px-6 lg:-mx-8 lg:px-8',
      )}
    >
      <Link
        href="/screens"
        title={backLabel}
        aria-label={backLabel}
        className={cn(
          // Icon-only, so it needs BOTH floors below `lg` — a height-only floor
          // leaves a 36px-wide target (MOBILE.md §3 DECIDED 2026-07-29).
          'inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-md max-lg:h-11 max-lg:w-11',
          'text-text-secondary transition-colors hover:bg-bg-secondary hover:text-text-primary',
          'focus-visible:outline-none focus-visible:ring-2',
          'focus-visible:ring-[color:color-mix(in_oklch,var(--accent)_30%,transparent)]',
        )}
      >
        <ArrowLeft className="h-4 w-4" aria-hidden />
      </Link>

      <div className="min-w-0 flex-1">
        <div className="flex min-w-0 items-center gap-2">
          <h1
            className="truncate font-display text-base font-semibold text-text-primary sm:text-lg"
            data-testid="screen-detail-title"
          >
            {screen.name}
          </h1>
          {!screen.enabled && (
            <Badge tone="neutral" size="xs" data-testid="screen-disabled-badge">
              {t('badge.disabled')}
            </Badge>
          )}
          {screen.moderationDisabledAt != null && (
            <DisabledByVewportBadge
              className="shrink-0"
              reason={screen.moderationDisabledReason ?? null}
            />
          )}
        </div>
        <div className="mt-0.5 flex items-center gap-2">
          <StatusBadge status={screen.status} lastSeenAt={screen.lastSeenAt} disabled={!screen.enabled} />
        </div>
      </div>

      <div className="flex shrink-0 items-center gap-1.5 sm:gap-2">
        {/* Identify — visible at all breakpoints, icon-only on mobile */}
        <Button
          variant="secondary"
          size="sm"
          onClick={() => dispatch(identifySpec)}
          tooltip={tCmd(identifySpec.descriptionKey)}
          aria-label={identifyLabel}
          className="shrink-0 px-2 max-lg:min-w-11 sm:px-3"
        >
          <identifySpec.icon className="h-4 w-4" aria-hidden />
          <span className="hidden sm:inline">{identifyLabel}</span>
        </Button>

        {/* Refresh */}
        <Button
          variant="secondary"
          size="sm"
          onClick={() => dispatch(refreshSpec)}
          tooltip={tCmd(refreshSpec.descriptionKey)}
          aria-label={refreshLabel}
          className="shrink-0 px-2 max-lg:min-w-11 sm:px-3"
        >
          <refreshSpec.icon className="h-4 w-4" aria-hidden />
          <span className="hidden sm:inline">{refreshLabel}</span>
        </Button>

        {/* Enable / Disable toggle */}
        <Button
          variant={screen.enabled ? 'secondary' : 'primary'}
          size="sm"
          onClick={() => void onToggleEnabled()}
          disabled={toggling}
          data-testid="screen-toggle-enabled"
          tooltip={
            screen.enabled
              ? t('action.disableScreen')
              : t('action.enableScreen')
          }
          aria-label={screen.enabled ? t('action.disableScreen') : t('action.enableScreen')}
          className="shrink-0 px-2 max-lg:min-w-11 sm:px-3"
        >
          {screen.enabled ? (
            <Power className="h-4 w-4" aria-hidden />
          ) : (
            <PowerOff className="h-4 w-4" aria-hidden />
          )}
          <span className="hidden sm:inline">
            {toggling
              ? t('action.saving')
              : screen.enabled
                ? t('action.disableScreen')
                : t('action.enableScreen')}
          </span>
        </Button>

        {/* Overflow */}
        <DropdownMenu.Root>
          <DropdownMenu.Trigger asChild>
            <Button
              variant="ghost"
              size="icon"
              tooltip={t('topbar.moreActions')}
              aria-label={t('topbar.moreActions')}
              data-testid="screen-topbar-overflow"
              // `size="icon"` already carries the touch floor, but a bare
              // `h-9 w-9` here wins under tailwind-merge and silently drops it
              // back to 36px — restate the floor alongside the dense size.
              className="h-9 w-9 max-lg:h-11 max-lg:w-11"
            >
              <MoreVertical className="h-4 w-4" aria-hidden />
            </Button>
          </DropdownMenu.Trigger>
          <DropdownMenu.Portal>
            <DropdownMenu.Content
              align="end"
              sideOffset={6}
              className={cn(
                'z-dropdown min-w-[12rem] overflow-hidden rounded-md border border-border',
                'bg-[color:var(--surface-1)] p-1 shadow-lg',
                'animate-in fade-in-0 zoom-in-95',
              )}
            >
              <OverflowItem
                icon={RotateCcw}
                onSelect={() => dispatch(restartSpec)}
                testId="topbar-restart"
              >
                {restartLabel}
              </OverflowItem>
              <OverflowItem
                icon={Camera}
                onSelect={() => dispatch(screenshotSpec)}
                testId="topbar-screenshot"
              >
                {screenshotLabel}
              </OverflowItem>
              <OverflowItem
                icon={KeyRound}
                onSelect={onRegeneratePairing}
                testId="topbar-regenerate-pairing"
              >
                {t('topbar.regeneratePairing')}
              </OverflowItem>
              <DropdownMenu.Separator className="my-1 h-px bg-border" />
              <OverflowItem
                icon={Trash2}
                onSelect={() => void onDelete()}
                disabled={deleting}
                tone="danger"
                testId="topbar-delete"
              >
                {deleting
                  ? t('action.deleting')
                  : deleteArmed
                    ? t('action.deleteConfirm')
                    : t('action.deleteScreen')}
              </OverflowItem>
            </DropdownMenu.Content>
          </DropdownMenu.Portal>
        </DropdownMenu.Root>
      </div>
    </div>
  );
}

interface OverflowItemProps {
  icon: typeof Power;
  onSelect: () => void;
  children: React.ReactNode;
  disabled?: boolean;
  tone?: 'default' | 'danger';
  testId?: string;
}

function OverflowItem({
  icon: Icon,
  onSelect,
  children,
  disabled,
  tone = 'default',
  testId,
}: OverflowItemProps): JSX.Element {
  return (
    <DropdownMenu.Item
      disabled={disabled}
      data-testid={testId}
      onSelect={(event) => {
        event.preventDefault();
        if (disabled) return;
        onSelect();
      }}
      className={cn(
        'flex cursor-pointer items-center gap-2 rounded-sm px-3 py-2 text-sm outline-none',
        'data-[disabled]:cursor-not-allowed data-[disabled]:opacity-50',
        tone === 'danger'
          ? 'text-[color:var(--tone-error-fg)] data-[highlighted]:bg-[color:var(--tone-error-bg)]'
          : 'text-text-primary data-[highlighted]:bg-bg-secondary',
      )}
    >
      <Icon className="h-4 w-4" aria-hidden />
      {children}
    </DropdownMenu.Item>
  );
}
