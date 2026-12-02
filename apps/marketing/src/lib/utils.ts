import { clsx, type ClassValue } from 'clsx';
import { twMerge } from 'tailwind-merge';

/**
 * Class-name combiner used across the v2 marketing components and the
 * vendored Magic-UI-style primitives. `clsx` resolves conditionals/arrays
 * and `tailwind-merge` de-conflicts overlapping Tailwind utilities so a
 * caller's override always wins (e.g. `cn('p-4', 'p-6')` → `p-6`).
 */
export function cn(...inputs: ClassValue[]): string {
  return twMerge(clsx(inputs));
}
