'use client';

import { forwardRef, useState } from 'react';
import { Eye, EyeOff } from 'lucide-react';
import { Input, type InputProps } from '@/components/shared/input';
import { cn } from '@/lib/utils';

export interface PasswordInputProps extends Omit<InputProps, 'type'> {
  /** `aria-label` for the toggle while the password is hidden. */
  showLabel: string;
  /** `aria-label` for the toggle while the password is visible. */
  hideLabel: string;
  /**
   * Controlled visibility. Omit for the normal self-contained behaviour; pass
   * it only when another field must follow the same toggle (the set-password
   * form reveals its confirm field from the first field's control).
   */
  visible?: boolean;
  onVisibleChange?: (visible: boolean) => void;
  /** Applied to the wrapper, not the input. */
  wrapperClassName?: string;
  /** `data-testid` for the toggle button itself. */
  toggleTestId?: string;
}

/**
 * A password field with its reveal toggle.
 *
 * Extracted 2026-08-01: this exact markup — `relative` wrapper + `pr-10` Input
 * + an absolutely-positioned `w-10` button — was copy-pasted at **nine** call
 * sites (login, register, accept-invite, reset-password ×2, set-password,
 * admin login, and the security card ×3). That is a REUSABILITY Rule 14
 * violation, and it is precisely why the toggle had nowhere to receive a touch
 * floor: at 390px it measured **40×44 — 4px under the minimum** on every one of
 * them, including the login screen, which is the first touch surface a user
 * ever meets.
 *
 * ⚠ The width floor and the input's right padding must move together. `w-11`
 * without `pr-11` would slide the value under the icon. `Input` already carries
 * `max-lg:min-h-11`, so the height needs nothing here.
 *
 * `tabIndex={-1}` is preserved from the original call sites and is deliberate:
 * Tab should run field → field → submit, not detour through a view toggle that
 * changes nothing about the value.
 */
export const PasswordInput = forwardRef<HTMLInputElement, PasswordInputProps>(
  (
    {
      showLabel,
      hideLabel,
      visible,
      onVisibleChange,
      className,
      wrapperClassName,
      toggleTestId,
      ...props
    },
    ref,
  ) => {
    const [internal, setInternal] = useState(false);
    const isControlled = visible !== undefined;
    const shown = isControlled ? visible : internal;
    const toggle = (): void => {
      const next = !shown;
      if (!isControlled) setInternal(next);
      onVisibleChange?.(next);
    };
    const Icon = shown ? EyeOff : Eye;

    return (
      <div className={cn('relative', wrapperClassName)}>
        <Input
          ref={ref}
          type={shown ? 'text' : 'password'}
          className={cn('pr-10 max-lg:pr-11', className)}
          {...props}
        />
        <button
          type="button"
          onClick={toggle}
          aria-label={shown ? hideLabel : showLabel}
          data-testid={toggleTestId}
          className="absolute inset-y-0 right-0 flex w-10 items-center justify-center text-text-tertiary transition-colors hover:text-text-primary max-lg:w-11"
          tabIndex={-1}
        >
          <Icon className="h-[1.125rem] w-[1.125rem]" aria-hidden />
        </button>
      </div>
    );
  },
);
PasswordInput.displayName = 'PasswordInput';
