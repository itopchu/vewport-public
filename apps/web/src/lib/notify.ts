/**
 * The ONLY module in apps/web allowed to import 'sonner' directly (ADR 191,
 * UX_PROGRAM_2026-08 Phase 4). Every call site imports `notify` from here
 * instead of `toast` from 'sonner' so severity → duration/affordance stays
 * centrally pinned instead of re-decided ad hoc at each call site. See
 * docs/UI_DESIGN_SYSTEM.md "Notification surfaces" for when a toast is the
 * right surface at all (vs. inline Alert / banner / modal).
 *
 * `Toaster` is re-exported here (not imported from 'sonner' at the call
 * site) so the themed <ToasterThemed> component in components/shared can
 * still render it without adding a second 'sonner' import site.
 */
import { toast as sonnerToast, Toaster, type ExternalToast } from 'sonner';

export { Toaster };
export type { ExternalToast as NotifyOptions };

type NotifyMessage = Parameters<typeof sonnerToast>[0];

/** Per-severity duration (ms), matched to how long the outcome needs to
 *  stay legible: transient confirmations clear fast, warnings linger a
 *  beat longer, errors stay until the operator dismisses them. `undo` is
 *  the pinned window `useUndoableAction` (Phase 4 #3, ADR 191) delays its
 *  real commit behind — the toast's own duration MUST match the caller's
 *  `durationMs`, since the toast is only the affordance; the timer that
 *  actually gates the commit lives in the hook, not in sonner. */
const DURATION = {
  success: 4000,
  info: 4000,
  warning: 6000,
  error: 8000,
  undo: 6000,
} as const;

function withSeverityDefaults(
  severity: keyof typeof DURATION,
  opts?: ExternalToast,
): ExternalToast {
  return {
    duration: DURATION[severity],
    ...(severity === 'error' ? { closeButton: true } : {}),
    ...opts,
  };
}

/**
 * Facade over sonner. Keep the signature close to `toast.X` so migrating a
 * call site is mechanical (`toast.success(...)` → `notify.success(...)`).
 */
export const notify = {
  success: (message: NotifyMessage, opts?: ExternalToast): string | number =>
    sonnerToast.success(message, withSeverityDefaults('success', opts)),

  info: (message: NotifyMessage, opts?: ExternalToast): string | number =>
    sonnerToast.info(message, withSeverityDefaults('info', opts)),

  warning: (message: NotifyMessage, opts?: ExternalToast): string | number =>
    sonnerToast.warning(message, withSeverityDefaults('warning', opts)),

  error: (message: NotifyMessage, opts?: ExternalToast): string | number =>
    sonnerToast.error(message, withSeverityDefaults('error', opts)),

  /** Plain, unstyled toast — no severity icon/color. Matches bare
   *  `toast(message)` / `toast.message(message)` in sonner. */
  message: (message: NotifyMessage, opts?: ExternalToast): string | number =>
    sonnerToast.message(message, opts),

  /** Pass-through: sonner's own loading→success/error lifecycle already
   *  encodes the right affordances per resolution branch. */
  promise: sonnerToast.promise,

  /**
   * Reversible-delete toast (`useUndoableAction`, ADR 191): no severity
   * icon/color (this isn't a success/error report, it's a pending action),
   * a pinned 6s default duration, and a required `action` (the Undo
   * button). `opts.duration`, if passed, overrides the default so the
   * toast's own auto-dismiss timing stays in lockstep with the hook's
   * commit timer — they must never drift apart, or the affordance
   * disappears before (or lingers after) the commit actually fires.
   */
  undoable: (
    message: NotifyMessage,
    opts: ExternalToast & { action: { label: string; onClick: () => void } },
  ): string | number =>
    sonnerToast(message, { duration: DURATION.undo, ...opts }),

  dismiss: sonnerToast.dismiss,
};
