import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render } from '@testing-library/react';
import { z } from 'zod';

/**
 * RTL coverage for the shared `PasswordStrengthChecklist` (Phase 5, ADR
 * 192). The three rules it renders are NOT invented — they mirror the
 * inline zod schema duplicated at every password-setting site (register,
 * reset-password, set-password, accept-invite, change-password). This file
 * defines that exact schema (copied verbatim from
 * `apps/web/src/app/(auth)/register/page.tsx`) and asserts the checklist's
 * met/unmet state agrees with `schema.safeParse` for a representative set of
 * candidate passwords — a fail-first proof that the component isn't just
 * checking length, and that it can't silently drift from the real rules.
 */

const CATALOG: Record<string, string> = {
  'auth.shared.passwordChecklist.groupLabel': 'Password requirements',
  'auth.shared.passwordChecklist.length': 'At least 8 characters',
  'auth.shared.passwordChecklist.letter': 'Contains a letter',
  'auth.shared.passwordChecklist.number': 'Contains a number',
};

vi.mock('next-intl', () => ({
  useTranslations: (ns: string) => (key: string): string => CATALOG[`${ns}.${key}`] ?? `${ns}.${key}`,
}));

// eslint-disable-next-line import/first
import { PasswordStrengthChecklist } from '../PasswordStrengthChecklist';

afterEach(() => {
  cleanup();
});

// Verbatim copy of the shared inline schema (register/reset-password/
// set-password/accept-invite/SecuritySettingsCard all define this same
// min(8) + letter + number combination).
const REAL_PASSWORD_SCHEMA = z
  .string()
  .min(8, 'too short')
  .regex(/[A-Za-z]/, 'needs a letter')
  .regex(/[0-9]/, 'needs a number');

function ruleState(container: HTMLElement, key: string): boolean {
  const el = container.querySelector(`[data-testid="password-rule-${key}"]`);
  if (!el) throw new Error(`rule ${key} not rendered`);
  return el.getAttribute('data-met') === 'true';
}

describe('PasswordStrengthChecklist', () => {
  it('renders all three rules unmet for an empty password', () => {
    const { container } = render(<PasswordStrengthChecklist password="" />);
    expect(ruleState(container, 'length')).toBe(false);
    expect(ruleState(container, 'letter')).toBe(false);
    expect(ruleState(container, 'number')).toBe(false);
  });

  it.each([
    '', // nothing
    'shrt1a', // too short, has letter+number
    'alllettersnodigits', // long enough + letter, no number
    '123456789012', // long enough + number, no letter
    'ValidPass123', // meets all three
    'exactlytwelve1', // boundary: 14 chars, meets all three
  ])('agrees with the real zod schema for %j', (candidate) => {
    const { container } = render(<PasswordStrengthChecklist password={candidate} />);
    const lengthMet = ruleState(container, 'length');
    const letterMet = ruleState(container, 'letter');
    const numberMet = ruleState(container, 'number');
    const allMet = lengthMet && letterMet && numberMet;

    const zodResult = REAL_PASSWORD_SCHEMA.safeParse(candidate);
    expect(allMet).toBe(zodResult.success);

    // And each individual rule matches its own zod primitive directly —
    // not just the aggregate — so a future 2-of-3-right regression can't
    // hide behind the combined assertion above.
    expect(lengthMet).toBe(candidate.length >= 8);
    expect(letterMet).toBe(/[A-Za-z]/.test(candidate));
    expect(numberMet).toBe(/[0-9]/.test(candidate));
  });

  it('flips a rule to met live as the password prop changes', () => {
    const { container, rerender } = render(<PasswordStrengthChecklist password="short" />);
    expect(ruleState(container, 'length')).toBe(false);
    rerender(<PasswordStrengthChecklist password="longenoughpassword" />);
    expect(ruleState(container, 'length')).toBe(true);
  });
});
