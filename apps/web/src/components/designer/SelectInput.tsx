'use client';

import type { ChangeEvent } from 'react';
import { cn } from '@/lib/utils';

interface SelectOption<T extends string> {
  value: T;
  label: string;
}

interface SelectInputProps<T extends string> {
  value: T;
  options: ReadonlyArray<SelectOption<T>>;
  onCommit: (value: T) => void;
  disabled?: boolean;
  'data-testid'?: string;
}

export function SelectInput<T extends string>({
  value,
  options,
  onCommit,
  disabled,
  'data-testid': testId,
}: SelectInputProps<T>): JSX.Element {
  return (
    <select
      value={value}
      disabled={disabled}
      data-testid={testId}
      onChange={(e: ChangeEvent<HTMLSelectElement>) =>
        onCommit(e.target.value as T)
      }
      className={cn(
        'flex h-8 w-full rounded-md bg-bg-tertiary px-2 text-sm text-text-primary',
        'border border-border outline-none',
        'focus:border-border-focus focus:ring-2 focus:ring-accent-primary-muted',
        'disabled:cursor-not-allowed disabled:opacity-50',
      )}
    >
      {options.map((opt) => (
        <option key={opt.value} value={opt.value}>
          {opt.label}
        </option>
      ))}
    </select>
  );
}
