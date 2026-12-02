'use client';

import { useEffect, useId, useState } from 'react';
import Link from 'next/link';
import { ArrowRight, Menu, X } from 'lucide-react';

export interface MobileNavLink {
  label: string;
  href: string;
}

interface MobileNavProps {
  links: ReadonlyArray<MobileNavLink>;
  signInLabel: string;
  signInHref: string;
  getStartedLabel: string;
  getStartedHref: string;
  /** aria-label for the open/close toggle. */
  menuLabel: string;
}

/**
 * Disclosure-style nav for screens below `lg`, where the inline nav
 * links don't fit alongside the theme + locale controls. A hamburger
 * toggles a full-width panel that drops under the sticky header.
 *
 * Closes on: link click, Escape, or toggling the button. Body scroll
 * is locked while open so the page behind doesn't move.
 *
 * The whole component is `lg:hidden`, i.e. it only ever renders on the touch
 * side of the breakpoint — so every control in here carries the 44px floor
 * unconditionally (`h-11` / `min-h-11`), with no `max-lg:` guard needed.
 */
export function MobileNav({
  links,
  signInLabel,
  signInHref,
  getStartedLabel,
  getStartedHref,
  menuLabel,
}: MobileNavProps): JSX.Element {
  const [open, setOpen] = useState(false);
  const panelId = useId();

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('keydown', onKey);
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.removeEventListener('keydown', onKey);
      document.body.style.overflow = prevOverflow;
    };
  }, [open]);

  return (
    <div className="lg:hidden">
      <button
        type="button"
        aria-label={menuLabel}
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => setOpen((v) => !v)}
        className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-md border border-line bg-bg-elevated text-ink-2 transition-colors hover:border-line-strong hover:text-ink-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-ring"
      >
        {open ? <X className="h-4 w-4" /> : <Menu className="h-4 w-4" />}
      </button>

      {open ? (
        <>
          {/* Scrim — click to dismiss. */}
          <button
            type="button"
            aria-hidden
            tabIndex={-1}
            onClick={() => setOpen(false)}
            className="fixed inset-0 top-16 z-30 cursor-default bg-bg-base/60"
          />
          <div
            id={panelId}
            className="fixed inset-x-0 top-16 z-40 animate-fade-in border-b border-line bg-bg-raised shadow-lg"
          >
            <nav
              aria-label="Mobile"
              className="mx-auto flex max-w-screen flex-col gap-1 px-4 py-4 sm:px-6"
            >
              {links.map((item) => (
                <Link
                  key={item.href}
                  href={item.href}
                  onClick={() => setOpen(false)}
                  className="flex min-h-11 items-center rounded-md px-3 py-2.5 text-sm font-medium text-ink-2 transition-colors hover:bg-bg-elevated hover:text-ink-1"
                >
                  {item.label}
                </Link>
              ))}
              <div className="mt-2 flex flex-col gap-2 border-t border-line pt-3">
                <Link
                  href={signInHref}
                  onClick={() => setOpen(false)}
                  className="flex min-h-11 items-center rounded-md px-3 py-2.5 text-sm font-medium text-ink-2 transition-colors hover:bg-bg-elevated hover:text-ink-1"
                >
                  {signInLabel}
                </Link>
                <Link
                  href={getStartedHref}
                  onClick={() => setOpen(false)}
                  className="inline-flex min-h-11 items-center justify-center gap-1.5 rounded-md bg-accent px-3 py-2.5 text-sm font-semibold text-white shadow-sm transition-colors hover:bg-accent-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-ring"
                >
                  {getStartedLabel}
                  <ArrowRight className="h-3.5 w-3.5" />
                </Link>
              </div>
            </nav>
          </div>
        </>
      ) : null}
    </div>
  );
}
