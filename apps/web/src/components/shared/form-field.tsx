'use client';

import { useId, type ReactNode } from 'react';
import { Label } from './label';
import { cn } from '@/lib/utils';

interface FormFieldProps {
  label: string;
  hint?: string;
  error?: string;
  required?: boolean;
  className?: string;
  /**
   * Optional stable test hook for the error `<p>`. The description id is
   * always React-generated (`useId`), so callers that need a fixed
   * selector for a server-side error (e.g. an inline field error that
   * doubles as the form's submit-error surface) can pin one here.
   */
  errorTestId?: string;
  children: (props: { id: string; 'aria-invalid': boolean; 'aria-describedby': string | undefined }) => ReactNode;
}

export function FormField({
  label,
  hint,
  error,
  required = false,
  className,
  errorTestId,
  children,
}: FormFieldProps): JSX.Element {
  const generatedId = useId();
  const fieldId = `field-${generatedId}`;
  const descriptionId = hint || error ? `${fieldId}-desc` : undefined;

  return (
    <div className={cn('space-y-1.5', className)}>
      <Label htmlFor={fieldId}>
        {label}
        {required && <span className="ml-0.5 text-status-error">*</span>}
      </Label>
      {children({ id: fieldId, 'aria-invalid': Boolean(error), 'aria-describedby': descriptionId })}
      {error ? (
        <p id={descriptionId} data-testid={errorTestId} className="text-xs text-status-error">
          {error}
        </p>
      ) : hint ? (
        <p id={descriptionId} className="text-xs text-text-tertiary">
          {hint}
        </p>
      ) : null}
    </div>
  );
}
