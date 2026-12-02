'use client';

import { useTranslations } from 'next-intl';
import { Check, Loader2 } from 'lucide-react';

export type EditorSaveState = 'dirty' | 'saving' | 'saved';

interface EditorStatusBadgeProps {
  state: EditorSaveState;
  /** Per-state label overrides; defaults come from `editor.status.*`. */
  labels?: Partial<Record<EditorSaveState, string>>;
  testId?: string;
}

/**
 * EditorStatusBadge — the shared save-state indicator for the canvas
 * editors. Replaces the editors' divergent (and palette-violating)
 * dirty/saved chips with one tokenized treatment:
 *
 *   dirty  → warning-tone pill ("Unsaved changes")
 *   saving → spinner + quiet secondary text
 *   saved  → success-tone check + quiet text
 */
export function EditorStatusBadge({
  state,
  labels,
  testId,
}: EditorStatusBadgeProps): JSX.Element {
  const t = useTranslations('editor.status');
  const label = labels?.[state] ?? t(state);

  if (state === 'dirty') {
    return (
      <span
        className="inline-flex shrink-0 items-center rounded-full bg-[color:var(--tone-warning-bg)] px-2.5 py-0.5 text-2xs font-medium text-[color:var(--tone-warning-fg)]"
        data-testid={testId}
        data-state={state}
      >
        {label}
      </span>
    );
  }

  if (state === 'saving') {
    return (
      <span
        className="inline-flex shrink-0 items-center gap-1 text-xs text-text-secondary"
        data-testid={testId}
        data-state={state}
      >
        <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />
        {label}
      </span>
    );
  }

  return (
    <span
      className="inline-flex shrink-0 items-center gap-1 text-xs text-text-tertiary"
      data-testid={testId}
      data-state={state}
    >
      <Check
        className="h-3.5 w-3.5 text-[color:var(--tone-success-fg)]"
        aria-hidden
      />
      {label}
    </span>
  );
}
