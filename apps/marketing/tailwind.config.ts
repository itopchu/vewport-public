import type { Config } from 'tailwindcss';

/**
 * Marketing-site Tailwind config.
 *
 * A thin mapping layer over the CSS custom properties defined in
 * `src/app/globals.css` — the design system lives there; this file
 * only exposes the tokens as Tailwind utilities.
 *
 * Intentionally a subset of apps/web's config (no designer /
 * animation / playback tokens — none of those components ship here).
 * If we add a third Tailwind consumer, extract this + apps/web's into
 * a shared @vewport/tailwind-preset package.
 */
const config: Config = {
  content: ['./src/**/*.{ts,tsx}'],
  darkMode: 'class',
  theme: {
    extend: {
      colors: {
        bg: {
          base: 'var(--bg-base)',
          raised: 'var(--bg-raised)',
          elevated: 'var(--bg-elevated)',
          subtle: 'var(--bg-subtle)',
          inset: 'var(--bg-inset)',
          glass: 'var(--bg-glass)',
        },
        accent: {
          DEFAULT: 'var(--accent)',
          hover: 'var(--accent-hover)',
          fg: 'var(--accent-fg)',
          bright: 'var(--accent-bright)',
          soft: 'var(--accent-soft)',
          ring: 'var(--accent-ring)',
        },
        ink: {
          1: 'var(--ink-1)',
          2: 'var(--ink-2)',
          3: 'var(--ink-3)',
        },
        line: {
          DEFAULT: 'var(--line-default)',
          strong: 'var(--line-strong)',
          glow: 'var(--line-glow)',
        },
        glass: {
          edge: 'var(--glass-edge)',
          'edge-hover': 'var(--glass-edge-hover)',
        },
      },
      fontFamily: {
        sans: ['var(--font-sans)', 'system-ui', 'sans-serif'],
        display: ['var(--font-display)', 'var(--font-sans)', 'sans-serif'],
        mono: ['var(--font-mono)', 'ui-monospace', 'monospace'],
      },
      borderRadius: {
        sm: 'var(--radius-sm)',
        md: 'var(--radius-md)',
        lg: 'var(--radius-lg)',
        xl: 'var(--radius-xl)',
      },
      boxShadow: {
        sm: 'var(--shadow-sm)',
        md: 'var(--shadow-md)',
        lg: 'var(--shadow-lg)',
        glow: 'var(--shadow-glow)',
      },
      maxWidth: {
        prose: '48rem',
        screen: '80rem',
      },
      keyframes: {
        'fade-in-up': {
          '0%': { opacity: '0', transform: 'translateY(0.75rem)' },
          '100%': { opacity: '1', transform: 'translateY(0)' },
        },
        'fade-in': {
          '0%': { opacity: '0' },
          '100%': { opacity: '1' },
        },
      },
      animation: {
        'fade-in-up': 'fade-in-up 500ms cubic-bezier(0.16, 1, 0.3, 1) both',
        'fade-in': 'fade-in 400ms ease-out both',
      },
    },
  },
  plugins: [],
};

export default config;
