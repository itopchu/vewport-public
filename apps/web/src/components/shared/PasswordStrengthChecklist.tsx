'use client';

/**
 * PasswordStrengthChecklist — a live rule checklist for a password field
 * (Phase 5, ADR 192).
 *
 * The three rules below are NOT invented here — they mirror, verbatim, the
 * inline zod schema duplicated at every password-setting site (register,
 * reset-password, set-password, accept-invite, and change-password's
 * `SecuritySettingsCard`): `min(8)` + `regex(/[A-Za-z]/)` +
 * `regex(/[0-9]/)`. If that schema ever changes, update the three checks
 * here to match — there is still no single shared schema module to import
 * from (see `docs/UX_PROGRAM_2026-08.md` Phase 5 job 1 handoff).
 *
 * Unmet rules render in a neutral tone rather than the error tone: an empty
 * field hasn't "failed" anything yet, and the field's own blur-triggered
 * `FormField` error already carries the failure signal once the user has
 * touched it. This checklist is pure positive reinforcement — each rule
 * flips to the success tone the instant it's satisfied and never scolds.
 */

import { Check, Circle } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { cn } from '@/lib/utils';

export interface PasswordStrengthChecklistProps {
  /** Current (live, unsubmitted) password field value. */
  password: string;
  testId?: string;
  className?: string;
}

interface PasswordRule {
  key: string;
  met: boolean;
}

/** The three rules, computed from `password` — mirrors the shared zod
 *  schema's `.min(8)` + `.regex(/[A-Za-z]/)` + `.regex(/[0-9]/)`. */
function evaluatePasswordRules(password: string): PasswordRule[] {
  return [
    { key: 'length', met: password.length >= 8 },
    { key: 'letter', met: /[A-Za-z]/.test(password) },
    { key: 'number', met: /[0-9]/.test(password) },
  ];
}

export function PasswordStrengthChecklist({
  password,
  testId,
  className,
}: PasswordStrengthChecklistProps): JSX.Element {
  const t = useTranslations('auth.shared.passwordChecklist');
  const rules = evaluatePasswordRules(password);

  return (
    <ul
      data-testid={testId ?? 'password-strength-checklist'}
      className={cn('mt-1.5 space-y-1', className)}
      aria-label={t('groupLabel')}
    >
      {rules.map((rule) => (
        <li
          key={rule.key}
          data-testid={testId ? `${testId}-${rule.key}` : `password-rule-${rule.key}`}
          data-met={rule.met}
          className={cn(
            'flex items-center gap-1.5 text-xs transition-colors',
            rule.met ? 'text-[color:var(--tone-success-fg)]' : 'text-text-tertiary',
          )}
        >
          {rule.met ? (
            <Check className="h-3.5 w-3.5 shrink-0" aria-hidden />
          ) : (
            <Circle className="h-3.5 w-3.5 shrink-0" aria-hidden />
          )}
          <span>{t(rule.key)}</span>
        </li>
      ))}
    </ul>
  );
}
