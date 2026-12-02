'use client';

/**
 * OverflowMenu — the one canonical "everything else" menu.
 *
 * MOBILE.md §3b makes this binding: a page shows ONE primary action and
 * collapses the rest. This is the thing it collapses them into. Built on
 * Radix `DropdownMenu` so focus trapping, escape/outside-click, typeahead and
 * `aria-expanded` come for free — the hand-rolled `role="menu"` triggers
 * elsewhere in the tree predate this component and should migrate onto it.
 *
 * The trigger clears the 44px touch floor (§3) and, unlike the per-item `…`
 * menus on cards, is never hover-revealed: an overflow the user cannot see is
 * an overflow that does not exist.
 */

import * as DropdownMenu from '@radix-ui/react-dropdown-menu';
import { MoreHorizontal } from 'lucide-react';
import Link from 'next/link';
import type { ReactNode } from 'react';
import { cn } from '@/lib/utils';

export interface OverflowMenuItem {
  /** Stable key + test id suffix. */
  key: string;
  label: string;
  icon?: ReactNode;
  /** Button behaviour. Mutually exclusive with `href`. */
  onSelect?: () => void;
  /** Link behaviour. Mutually exclusive with `onSelect`. */
  href?: string;
  disabled?: boolean;
  /** Renders the item in the danger tone. */
  destructive?: boolean;
  testId?: string;
}

interface OverflowMenuProps {
  items: OverflowMenuItem[];
  /** Accessible name for the trigger, e.g. "More media actions". */
  label: string;
  /** Optional visible trigger text. Icon-only when omitted. */
  triggerLabel?: string;
  align?: 'start' | 'end';
  className?: string;
  testId?: string;
}

export function OverflowMenu({
  items,
  label,
  triggerLabel,
  align = 'end',
  className,
  testId = 'overflow-menu',
}: OverflowMenuProps): JSX.Element | null {
  if (items.length === 0) return null;

  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger
        aria-label={triggerLabel ? undefined : label}
        data-testid={`${testId}-trigger`}
        className={cn(
          'inline-flex h-10 items-center justify-center gap-2 rounded-md border border-border',
          'bg-bg-tertiary px-3 text-sm font-medium text-text-primary transition-colors',
          'hover:bg-bg-secondary focus-visible:outline-none focus-visible:ring-2',
          'focus-visible:ring-[color:var(--accent-ring)]',
          'disabled:cursor-not-allowed disabled:opacity-50',
          // Touch floor (§3).
          'max-lg:min-h-11 max-lg:min-w-11',
          className,
        )}
      >
        <MoreHorizontal className="h-4 w-4 shrink-0" aria-hidden />
        {triggerLabel ? <span className="truncate">{triggerLabel}</span> : null}
      </DropdownMenu.Trigger>

      <DropdownMenu.Portal>
        <DropdownMenu.Content
          align={align}
          sideOffset={6}
          data-testid={`${testId}-content`}
          className={cn(
            'z-dropdown min-w-[12rem] overflow-hidden rounded-md border border-border',
            'bg-bg-secondary p-1 shadow-lg animate-scale-in',
            // `animate-scale-in` carries a centring translate for the dialog;
            // Radix positions this itself, so neutralise the transform origin
            // shift by letting Radix own placement and only fading in.
            'data-[state=open]:animate-fade-in',
          )}
        >
          {items.map((item) => {
            const itemClass = cn(
              'flex w-full cursor-pointer select-none items-center gap-2 rounded-sm px-2 py-2 text-sm outline-none',
              'text-text-primary data-[highlighted]:bg-bg-tertiary',
              'data-[disabled]:pointer-events-none data-[disabled]:opacity-50',
              // Touch floor (§3) — menu rows are targets too.
              'max-lg:min-h-11',
              item.destructive &&
                'text-[color:var(--tone-danger-fg)] data-[highlighted]:bg-[color:var(--tone-danger-bg)]',
            );
            return (
              <DropdownMenu.Item
                key={item.key}
                disabled={item.disabled}
                onSelect={item.onSelect}
                asChild={Boolean(item.href)}
                className={item.href ? undefined : itemClass}
                data-testid={item.testId ?? `${testId}-item-${item.key}`}
              >
                {item.href ? (
                  <Link
                    href={item.href}
                    className={itemClass}
                    data-testid={item.testId ?? `${testId}-item-${item.key}`}
                  >
                    {item.icon}
                    <span className="truncate">{item.label}</span>
                  </Link>
                ) : (
                  <>
                    {item.icon}
                    <span className="truncate">{item.label}</span>
                  </>
                )}
              </DropdownMenu.Item>
            );
          })}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}
