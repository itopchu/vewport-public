/**
 * Map a pixel size to a rem-based square Tailwind class pair so icons scale
 * with the user's root font size (browser zoom + a11y).
 *
 * Use this when you have an existing pixel-sized icon and need a className.
 * Prefer to write the class pair directly in JSX (`className="h-4 w-4"`)
 * for new code — this helper is here so the LoadingSpinner wrapper and the
 * `size={N}` -> className migration script produce consistent output.
 */
export function iconSizeClass(px: number): string {
  switch (px) {
    case 10: return 'h-2.5 w-2.5';
    case 12: return 'h-3 w-3';
    case 14: return 'h-3.5 w-3.5';
    case 16: return 'h-4 w-4';
    case 20: return 'h-5 w-5';
    case 24: return 'h-6 w-6';
    case 28: return 'h-7 w-7';
    case 32: return 'h-8 w-8';
    case 36: return 'h-9 w-9';
    case 40: return 'h-10 w-10';
    case 44: return 'h-11 w-11';
    case 48: return 'h-12 w-12';
    case 56: return 'h-14 w-14';
    default: {
      const rem = px / 16;
      const rounded = Number(rem.toFixed(4)).toString();
      return `h-[${rounded}rem] w-[${rounded}rem]`;
    }
  }
}
