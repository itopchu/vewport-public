'use client';

/**
 * HelpHint — a small, reusable contextual-help affordance for
 * non-technical operators (item 6).
 *
 * Renders a Lucide HelpCircle button next to a confusing control. Click
 * (or keyboard activation) opens a compact popover with a short
 * explanation and, optionally, a "Learn more" link to the docs. Built
 * self-contained (no Radix dependency) but accessible:
 *
 *   - The trigger is a real <button> with an aria-label.
 *   - The panel is role="dialog" + aria-labelledled and traps nothing
 *     (it's an inline hint, not a modal) — Esc and click-outside close it.
 *   - Hover also reveals the panel for mouse users; the title attribute
 *     gives an instant tooltip fallback.
 *
 * Strings are passed in already-translated by the caller (callers use
 * next-intl), so HelpHint stays i18n-agnostic and trivially testable.
 */

import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import Link from 'next/link';
import { HelpCircle } from 'lucide-react';
import { cn } from '@/lib/utils';

export interface HelpHintProps {
  /** Short explanatory text shown in the popover. */
  text: ReactNode;
  /** Accessible label for the trigger button (e.g. "Help: content tab"). */
  label: string;
  /** Optional title rendered bold at the top of the popover. */
  title?: string;
  /** Optional "Learn more" link target. Internal route or external URL. */
  learnMoreHref?: string;
  /** Label for the learn-more link (defaults handled by caller via i18n). */
  learnMoreLabel?: string;
  /** Side the popover opens toward. Defaults to bottom. */
  side?: 'top' | 'bottom';
  /** Extra classes on the trigger button. */
  className?: string;
  /** Test id forwarded to the trigger button. */
  testId?: string;
}

export function HelpHint({
  text,
  label,
  title,
  learnMoreHref,
  learnMoreLabel,
  side = 'bottom',
  className,
  testId,
}: HelpHintProps): JSX.Element {
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLSpanElement | null>(null);
  const panelId = useId();
  const titleId = useId();

  const close = useCallback(() => setOpen(false), []);

  // Click-outside + Esc to close. Only wired while open.
  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: MouseEvent): void => {
      if (!containerRef.current) return;
      if (!containerRef.current.contains(e.target as Node)) close();
    };
    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') close();
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open, close]);

  const isExternal = learnMoreHref?.startsWith('http') === true;

  return (
    <span
      ref={containerRef}
      className="relative inline-flex"
      // Hover reveals for mouse users; focus/click for keyboard + touch.
      onMouseEnter={() => setOpen(true)}
      onMouseLeave={() => setOpen(false)}
    >
      <button
        type="button"
        aria-label={label}
        aria-expanded={open}
        aria-haspopup="dialog"
        title={label}
        data-testid={testId}
        onClick={() => setOpen((v) => !v)}
        onFocus={() => setOpen(true)}
        className={cn(
          'inline-flex h-5 w-5 items-center justify-center rounded-full text-[color:var(--text-3)] transition-colors hover:text-[color:var(--text-1)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[color:var(--accent)]',
          className,
        )}
      >
        <HelpCircle className="h-4 w-4" aria-hidden />
      </button>
      {open ? (
        <div
          role="dialog"
          aria-labelledby={title ? titleId : undefined}
          aria-label={title ? undefined : label}
          id={panelId}
          data-testid={testId ? `${testId}-panel` : undefined}
          className={cn(
            'absolute left-1/2 z-popover w-64 -translate-x-1/2 rounded-lg border border-[color:var(--border-2)] bg-[color:var(--surface-1)] p-3 text-left shadow-2xl',
            side === 'bottom' ? 'top-7' : 'bottom-7',
          )}
        >
          {title ? (
            <p
              id={titleId}
              className="mb-1 font-display text-sm font-semibold text-[color:var(--text-1)]"
            >
              {title}
            </p>
          ) : null}
          <div className="text-xs leading-snug text-[color:var(--text-2)]">{text}</div>
          {learnMoreHref ? (
            <div className="mt-2">
              {isExternal ? (
                <a
                  href={learnMoreHref}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-xs font-medium text-[color:var(--accent)] underline-offset-4 hover:underline"
                  data-testid={testId ? `${testId}-learn-more` : undefined}
                >
                  {learnMoreLabel}
                </a>
              ) : (
                <Link
                  href={learnMoreHref}
                  className="text-xs font-medium text-[color:var(--accent)] underline-offset-4 hover:underline"
                  data-testid={testId ? `${testId}-learn-more` : undefined}
                >
                  {learnMoreLabel}
                </Link>
              )}
            </div>
          ) : null}
        </div>
      ) : null}
    </span>
  );
}
