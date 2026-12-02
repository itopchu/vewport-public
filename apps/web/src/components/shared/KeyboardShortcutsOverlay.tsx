'use client';

/**
 * KeyboardShortcutsOverlay (shared) — pressed-`?` cheat-sheet modal.
 *
 * A single, reusable cheat sheet driven entirely by props so the designer,
 * the composition editor, and the video-wall editor can each surface their
 * own shortcut list with identical look + behaviour:
 *
 *   - Shift+/ (which the browser reports as `?`) toggles the modal while the
 *     host editor is mounted. Esc closes it. Typing in an input/textarea/
 *     contenteditable is ignored so the key reaches the field.
 *   - The surface is the shared Radix `Dialog` primitive, so it inherits the
 *     focus trap, focus restore on close, Esc dismissal and inert background
 *     that a hand-rolled `role="dialog"` div cannot provide (WCAG 2.4.3 focus
 *     order / 2.1.2 no keyboard trap).
 *   - A custom DOM event (`toggleEvent`) lets a host's View-menu / Help
 *     button toggle the sheet without reaching into this component's state:
 *       window.dispatchEvent(new Event(toggleEvent));
 *
 * Strings resolve under the supplied i18n `namespace`. The chrome keys
 * (`keyboardShortcutsTitle`, `closeAriaLabel`, `reopenPanelInstructions`, …)
 * plus every group/row key in `groups` MUST exist under that namespace.
 */

import { useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Keyboard, X } from 'lucide-react';
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogTitle,
} from '@/components/shared/dialog';

/** One key-combo row inside a group. */
export interface ShortcutRow {
  /** Combo as the user reads it. Use "Ctrl" — rendered as "⌘" on macOS. */
  keys: string;
  /** i18n key (relative to `namespace`) for the row description. */
  descriptionKey: string;
}

/** A titled group of shortcut rows. */
export interface ShortcutGroup {
  /** i18n key (relative to `namespace`) for the group title. */
  titleKey: string;
  rows: ShortcutRow[];
}

interface KeyboardShortcutsOverlayProps {
  /** i18n namespace backing every group/row + chrome key. */
  namespace: string;
  /** The shortcut groups to render. */
  groups: ShortcutGroup[];
  /**
   * Custom DOM event name that toggles the sheet. Hosts dispatch a bare
   * `new Event(toggleEvent)` from a Help button / menu item. Distinct per
   * editor so dispatching one editor's event never opens another's sheet.
   */
  toggleEvent: string;
  /** Optional test id for the modal root (defaults to a generic id). */
  testId?: string;
  /**
   * Optional note rendered above the shortcut grid (e.g. the designer's
   * canvas-navigation hint chip). Rendered verbatim — keep it accessible.
   */
  topNote?: React.ReactNode;
}

const isMac =
  typeof navigator !== 'undefined' && /Mac|iP(hone|ad|od)/i.test(navigator.platform);

function formatKeys(keys: string): string {
  if (!isMac) return keys;
  return keys.replace(/\bCtrl\b/g, '⌘');
}

export function KeyboardShortcutsOverlay({
  namespace,
  groups,
  toggleEvent,
  testId = 'keyboard-shortcuts-overlay',
  topNote,
}: KeyboardShortcutsOverlayProps): JSX.Element {
  const t = useTranslations(namespace);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    const keyHandler = (e: KeyboardEvent): void => {
      // Skip when the user is typing in an input/textarea/contenteditable.
      const target = e.target as HTMLElement | null;
      if (target) {
        const tag = target.tagName;
        if (tag === 'INPUT' || tag === 'TEXTAREA' || target.isContentEditable) {
          return;
        }
      }
      // `?` is Shift+/ on US layout. Reading e.key avoids layout differences.
      if (e.key === '?') {
        e.preventDefault();
        setOpen((prev) => !prev);
        return;
      }
      // Radix dismisses on Esc via a *document*-level listener; this branch
      // stays because it also covers Esc events dispatched straight at
      // `window` (never reaching document), and closing twice is idempotent.
      if (e.key === 'Escape' && open) {
        setOpen(false);
      }
    };
    const externalToggle = (): void => setOpen((prev) => !prev);
    window.addEventListener('keydown', keyHandler);
    window.addEventListener(toggleEvent, externalToggle);
    return () => {
      window.removeEventListener('keydown', keyHandler);
      window.removeEventListener(toggleEvent, externalToggle);
    };
  }, [open, toggleEvent]);

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      {/* No z override any more: the primitive's own `z-modal` already
          outranks the tour spotlight (`z-drawer`), and the composition canvas
          now isolates its alignment guides inside the canvas frame. Those were
          the two surfaces the old hand-picked stacking value was leapfrogging.
          `aria-describedby={undefined}` tells Radix this dialog is titled but
          intentionally undescribed. */}
      <DialogContent
        className="max-h-[min(85vh,42rem)] max-w-2xl gap-0 p-5 sm:p-5"
        hideCloseButton
        aria-describedby={undefined}
        data-testid={testId}
      >
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-2">
            <Keyboard className="h-5 w-5 text-[color:var(--accent)]" />
            {/* No explicit `id`: Radix generates one and points the dialog's
                `aria-labelledby` at it. Overriding it (the old markup used
                `shortcuts-title`) leaves that reference dangling — the dialog
                ends up with no accessible name at all. */}
            <DialogTitle>{t('keyboardShortcutsTitle')}</DialogTitle>
          </div>
          <DialogClose
            aria-label={t('closeAriaLabel')}
            className="rounded p-1 text-[color:var(--text-3)] outline-none hover:bg-[color:var(--surface-2)] hover:text-[color:var(--text-1)] focus-visible:ring-2 focus-visible:ring-accent-primary"
            data-testid="keyboard-shortcuts-close"
          >
            <X className="h-4 w-4" />
          </DialogClose>
        </div>

        {topNote ? <div className="mt-4">{topNote}</div> : null}

        <div className="mt-4 grid gap-x-6 gap-y-5 sm:grid-cols-2">
          {groups.map((group) => (
            <section key={group.titleKey}>
              <h3 className="text-xs font-semibold uppercase tracking-wider text-[color:var(--text-3)]">
                {t(group.titleKey)}
              </h3>
              <dl className="mt-1.5 divide-y divide-[color:var(--border-1)]/60">
                {group.rows.map((row) => (
                  <div
                    key={row.keys}
                    className="flex items-center justify-between gap-3 py-1.5"
                  >
                    <dt className="text-sm text-[color:var(--text-2)]">
                      {t(row.descriptionKey)}
                    </dt>
                    <dd>
                      <kbd className="rounded border border-[color:var(--border-2)] bg-[color:var(--surface-2)] px-1.5 py-0.5 font-mono text-2xs text-[color:var(--text-1)]">
                        {formatKeys(row.keys)}
                      </kbd>
                    </dd>
                  </div>
                ))}
              </dl>
            </section>
          ))}
        </div>

        <p className="mt-4 text-center text-xs text-[color:var(--text-3)]">
          {t('reopenPanelInstructions')}
        </p>
      </DialogContent>
    </Dialog>
  );
}
