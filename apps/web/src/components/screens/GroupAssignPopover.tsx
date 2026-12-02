'use client';

import * as PopoverPrimitive from '@radix-ui/react-popover';
import { Check } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { useTranslations } from 'next-intl';
import { notify } from '@/lib/notify';
import { assignGroup } from '@/lib/screens-api';
import { useGroupsList, useScreensStore } from '@/stores/screensStore';
import { cn } from '@/lib/utils';
import { ApiError } from '@/lib/api-client';

interface GroupAssignPopoverProps {
  screenId: string;
  currentGroupId: string | null;
  children: ReactNode;
}

/**
 * A popover attached to an arbitrary trigger (passed as `children` via Radix
 * Slot) that lets the user move a screen into a group — or clear the
 * assignment by choosing "No group".
 *
 * On success the updated screen is written back to the screens store via
 * `upsertScreen` and a toast is shown. On failure a toast surfaces the error
 * message.
 */
export function GroupAssignPopover({
  screenId,
  currentGroupId,
  children,
}: GroupAssignPopoverProps): JSX.Element {
  const t = useTranslations('screens.groupPopover');
  const groups = useGroupsList();
  const [open, setOpen] = useState(false);
  const [pendingId, setPendingId] = useState<string | null>(null);

  const noneLabel = t('none');

  const handleSelect = async (
    nextGroupId: string | null,
    nextGroupName: string,
  ): Promise<void> => {
    if (pendingId !== null) return;
    if (nextGroupId === currentGroupId) {
      setOpen(false);
      return;
    }
    const rowKey = nextGroupId ?? '__none__';
    setPendingId(rowKey);
    try {
      const updated = await assignGroup(screenId, nextGroupId);
      useScreensStore.getState().upsertScreen(updated);
      notify.success(t('toastSuccess', { groupName: nextGroupName }));
      setOpen(false);
    } catch (error: unknown) {
      const message =
        error instanceof ApiError
          ? error.message
          : error instanceof Error
            ? error.message
            : t('toastFallback');
      notify.error(message);
    } finally {
      setPendingId(null);
    }
  };

  return (
    <PopoverPrimitive.Root open={open} onOpenChange={setOpen}>
      <PopoverPrimitive.Trigger asChild>{children}</PopoverPrimitive.Trigger>
      <PopoverPrimitive.Portal>
        <PopoverPrimitive.Content
          sideOffset={4}
          align="start"
          className="z-popover min-w-[12.5rem] rounded-md border border-border bg-bg-elevated p-1 shadow-lg outline-none"
        >
          <ul role="listbox" aria-label={t('listAria')} className="flex flex-col">
            <li>
              <button
                type="button"
                role="option"
                aria-selected={currentGroupId === null}
                onClick={() => void handleSelect(null, noneLabel)}
                disabled={pendingId !== null}
                className={cn(
                  'flex w-full items-center justify-between rounded-sm px-3 py-2 text-left text-sm',
                  'text-text-primary transition-colors',
                  'hover:bg-bg-tertiary focus-visible:bg-bg-tertiary',
                  'outline-none focus-visible:ring-2 focus-visible:ring-accent-primary',
                  'disabled:cursor-not-allowed disabled:opacity-60',
                )}
              >
                <span className="block truncate text-text-secondary">{noneLabel}</span>
                {currentGroupId === null && (
                  <Check className="h-4 w-4 shrink-0 text-accent-primary" aria-hidden />
                )}
              </button>
            </li>
            {groups.length > 0 && (
              <li
                aria-hidden
                className="mx-1 my-1 h-px bg-border"
                role="separator"
              />
            )}
            {groups.map((group) => {
              const selected = group.id === currentGroupId;
              return (
                <li key={group.id}>
                  <button
                    type="button"
                    role="option"
                    aria-selected={selected}
                    onClick={() => void handleSelect(group.id, group.name)}
                    disabled={pendingId !== null}
                    className={cn(
                      'flex w-full items-center justify-between rounded-sm px-3 py-2 text-left text-sm',
                      'text-text-primary transition-colors',
                      'hover:bg-bg-tertiary focus-visible:bg-bg-tertiary',
                      'outline-none focus-visible:ring-2 focus-visible:ring-accent-primary',
                      'disabled:cursor-not-allowed disabled:opacity-60',
                    )}
                  >
                    <span className="block truncate">{group.name}</span>
                    {selected && (
                      <Check className="h-4 w-4 shrink-0 text-accent-primary" aria-hidden />
                    )}
                  </button>
                </li>
              );
            })}
            {groups.length === 0 && (
              <li className="px-3 py-2 text-xs text-text-tertiary">{t('empty')}</li>
            )}
          </ul>
        </PopoverPrimitive.Content>
      </PopoverPrimitive.Portal>
    </PopoverPrimitive.Root>
  );
}
