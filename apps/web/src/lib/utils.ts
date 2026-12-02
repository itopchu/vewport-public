import { clsx, type ClassValue } from 'clsx';
import { twMerge } from 'tailwind-merge';

export function cn(...inputs: ClassValue[]): string {
  return twMerge(clsx(inputs));
}

/**
 * Extract a display string from a caught `unknown`. `fallback` overrides the
 * hardcoded English default for the "neither an Error nor a string" case —
 * pass a translated string at any i18n'd, user-facing call site (see the
 * `useErrorMessage` hook, which wraps this for exactly that). Left as a
 * plain function (not a hook) because most call sites only ever see an
 * `Error`/`ApiError` instance, where the fallback never surfaces and no
 * `useTranslations` context is needed.
 */
export function formatErrorMessage(
  error: unknown,
  fallback = 'An unexpected error occurred.',
): string {
  if (error instanceof Error) {
    return error.message;
  }
  if (typeof error === 'string') {
    return error;
  }
  return fallback;
}
