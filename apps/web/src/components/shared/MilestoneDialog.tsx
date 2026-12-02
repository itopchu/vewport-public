'use client';

/**
 * MilestoneDialog — the shared peak-end celebration surface (Phase 5, ADR
 * 192). Promoted from onboarding's `WelcomeDialog` `SuccessPanel` (same
 * icon-badge + title/subtitle/CTA shape) so every "you just did a first"
 * moment in the app — first playlist published, first schedule live, tour
 * completed — shares one small, subtle dialog instead of a bespoke toast per
 * site.
 *
 * Deliberately minimal: one icon, one headline, one line of body copy, one
 * CTA. No confetti, no sound, no auto-dismiss timer — a peak-end moment reads
 * as sincere precisely because it doesn't try hard. Motion is whatever the
 * shared `<Dialog>` primitive already does (`animate-scale-in`), which is
 * itself disabled globally under `prefers-reduced-motion: reduce`.
 *
 * Callers own WHEN to show it: each site checks
 * `useUIStore((s) => s.isMilestoneSeen(id))` before rendering and calls
 * `markMilestoneSeen(id)` the instant the underlying condition first becomes
 * true (not on dialog close), so a refreshed or abandoned dialog never
 * re-fires. See `uiStore.milestonesSeen` for the persistence contract —
 * browser-local, mirroring the tour flags, NEVER the org's
 * `onboardingCompletedAt`.
 */

import type { LucideIcon } from 'lucide-react';
import { Button } from '@/components/shared/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/shared/dialog';

export interface MilestoneDialogProps {
  /** Always true while rendered — callers unmount rather than pass false,
   *  matching the `{condition && <MilestoneDialog .../>}` call-site idiom
   *  used across the app for one-shot dialogs. */
  open?: boolean;
  icon: LucideIcon;
  title: string;
  description: string;
  ctaLabel: string;
  onCta: () => void;
  testId?: string;
}

export function MilestoneDialog({
  open = true,
  icon: Icon,
  title,
  description,
  ctaLabel,
  onCta,
  testId,
}: MilestoneDialogProps): JSX.Element {
  return (
    <Dialog open={open} onOpenChange={(next) => { if (!next) onCta(); }}>
      <DialogContent className="max-w-sm" data-testid={testId ?? 'milestone-dialog'}>
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <span className="inline-flex h-8 w-8 items-center justify-center rounded-lg bg-[color:var(--tone-success-bg)] text-[color:var(--tone-success-fg)]">
              <Icon className="h-4 w-4" aria-hidden />
            </span>
            {title}
          </DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        <div className="flex justify-end">
          <Button
            variant="primary"
            size="sm"
            onClick={onCta}
            data-testid={testId ? `${testId}-cta` : 'milestone-dialog-cta'}
          >
            {ctaLabel}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
