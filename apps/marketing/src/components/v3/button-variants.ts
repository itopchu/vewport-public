import { cn } from '@/lib/utils';

type ButtonVariant = 'primary' | 'secondary' | 'ghost';
type ButtonSize = 'md' | 'lg';

const BASE =
  'inline-flex items-center justify-center gap-1.5 rounded-md font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-ring disabled:opacity-50 disabled:pointer-events-none';

const VARIANTS: Record<ButtonVariant, string> = {
  // The only AA-clearing white-on-accent pairing — the filled CTA.
  primary: 'bg-accent text-white shadow-sm hover:bg-accent-hover',
  secondary: 'border border-line-strong bg-bg-raised text-ink-1 hover:border-line-glow hover:text-accent-fg',
  ghost: 'text-ink-2 hover:text-ink-1',
};

// h-11 = 2.75rem (44px) — the mobile touch-target minimum, baked into every size.
const SIZES: Record<ButtonSize, string> = {
  md: 'h-11 px-5 text-sm sm:h-10',
  lg: 'h-11 px-6 text-base sm:h-12',
};

/**
 * The single source for accent CTA / button styling. Bakes the focus-visible
 * ring into every variant (the per-call-site copies had drifted and the pricing
 * CTAs were missing it — an a11y fix). Apply to a <Link>/<button>/<a>:
 *   <Link className={buttonVariants({ variant: 'primary' })}>Start free</Link>
 */
export function buttonVariants(
  options: { variant?: ButtonVariant; size?: ButtonSize; className?: string } = {},
): string {
  const { variant = 'primary', size = 'md', className } = options;
  return cn(BASE, VARIANTS[variant], SIZES[size], className);
}
