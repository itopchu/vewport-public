import type { Config } from 'tailwindcss';

const config: Config = {
  content: ['./src/**/*.{ts,tsx}'],
  darkMode: 'class',
  theme: {
    extend: {
      colors: {
        bg: {
          primary: 'var(--bg-primary)',
          secondary: 'var(--bg-secondary)',
          tertiary: 'var(--bg-tertiary)',
          elevated: 'var(--bg-elevated)',
        },
        accent: {
          primary: 'var(--accent-primary)',
          'primary-hover': 'var(--accent-primary-hover)',
          'primary-muted': 'var(--accent-primary-muted)',
          // `secondary` (--accent-secondary, an alias for --info-500) retired
          // Phase 8 (ADR 195) — it had zero component consumers. Use
          // `bg-[color:var(--info-500)]` / `bg-status-info` directly.
          //
          // The AA-passing accent FOREGROUND stop (brand-400 dark / brand-700
          // light). `text-accent-text` is the correct class for accent-colored
          // link / body text — `text-accent-primary` (= --accent, ~3.3:1 as
          // text) is for ICONS only (3:1 UI minimum). Without this utility the
          // wrong token was the only one reachable (R-006/R-028).
          text: 'var(--accent-text)',
        },
        status: {
          success: 'var(--color-success)',
          warning: 'var(--color-warning)',
          error: 'var(--color-error)',
          // `info` (--color-info) retired Phase 8 (ADR 195) — migrated to
          // `bg-[color:var(--info-500)]` at its 5 call sites.
        },
        text: {
          primary: 'var(--text-primary)',
          secondary: 'var(--text-secondary)',
          tertiary: 'var(--text-tertiary)',
          // `inverse` (--text-inverse, aliased --surface-base) retired Phase 8
          // (ADR 195) — its 3 consumers were text-on-accent-fill pills that
          // this alias rendered near-BLACK in dark mode (--surface-base is the
          // dark theme's near-black base surface); migrated to
          // `text-[color:var(--accent-on)]`, the token already used by the
          // same pill pattern elsewhere (upgrade-prompt.tsx,
          // OrgSuspendedWall.tsx, PlaylistTimeline.tsx).
        },
        border: {
          DEFAULT: 'var(--border-default)',
          // `hover` (--border-hover, aliased --border-2) retired Phase 8
          // (ADR 195) — migrated to `border-[color:var(--border-2)]` at its
          // 16 call sites (+ the scrollbar-thumb hover rule in this file).
          focus: 'var(--border-focus)',
        },
        // Opaque neutral grey behind every editor canvas. See
        // --bg-canvas-pasteboard in globals.css.
        pasteboard: 'var(--bg-canvas-pasteboard)',
        // Overlay scrims — `bg-scrim` / `bg-scrim-strong`, replacing the
        // hand-picked `bg-black/40..70` alphas. Tuned per theme: black over a
        // 13%-lightness dark page dims it only ~1.02:1, so in dark the scrim's
        // real job is muting mid-tone CONTENT, which needs more alpha than the
        // same effect on white.
        scrim: {
          DEFAULT: 'var(--scrim)',
          subtle: 'var(--scrim-subtle)',
          strong: 'var(--scrim-strong)',
        },
      },
      fontFamily: {
        sans: ['var(--font-sans)', 'system-ui', 'sans-serif'],
        display: ['var(--font-display)', 'var(--font-sans)', 'sans-serif'],
        mono: ['var(--font-mono)', 'monospace'],
      },
      // Type, opacity, blur, border-width, icon sizing and elevation all consume
      // the generated tokens. Each value is byte-identical to what it replaces,
      // so this is single-sourcing, NOT a redesign — the ladder simply stops
      // living in two places (it was previously visible only to Tailwind and
      // invisible to the token pipeline).
      //
      // NOTE: these fontSize entries are bare strings, not [size, {lineHeight}]
      // tuples. That is deliberate and pre-existing: it overrides Tailwind's
      // paired default line-heights so `text-xs` sets size ONLY. Converting to
      // tuples would change rendering on every text element in the app.
      fontSize: {
        // Micro scale below `xs` — used widely by dense designer /
        // sidebar / badge UI. Named so call sites stop hand-rolling
        // `text-[0.625rem]` etc. (same rem values; pure rename).
        '4xs': 'var(--font-size-4xs)',
        '3xs': 'var(--font-size-3xs)',
        '2xs': 'var(--font-size-2xs)',
        xs: 'var(--font-size-xs)',
        sm: 'var(--font-size-sm)',
        base: 'var(--font-size-base)',
        lg: 'var(--font-size-lg)',
        xl: 'var(--font-size-xl)',
        '2xl': 'var(--font-size-2xl)',
        '3xl': 'var(--font-size-3xl)',
        '4xl': 'var(--font-size-4xl)',
      },
      fontWeight: {
        normal: 'var(--font-weight-normal)',
        medium: 'var(--font-weight-medium)',
        semibold: 'var(--font-weight-semibold)',
        bold: 'var(--font-weight-bold)',
      },
      lineHeight: {
        none: 'var(--line-height-none)',
        tight: 'var(--line-height-tight)',
        snug: 'var(--line-height-snug)',
        normal: 'var(--line-height-normal)',
        relaxed: 'var(--line-height-relaxed)',
      },
      letterSpacing: {
        tight: 'var(--letter-spacing-tight)',
        normal: 'var(--letter-spacing-normal)',
        wide: 'var(--letter-spacing-wide)',
        wider: 'var(--letter-spacing-wider)',
        widest: 'var(--letter-spacing-widest)',
      },
      // Semantic, not a clone of Tailwind's 21-step ramp: these are the six
      // values that carry intent. 0 + 100 are the reveal idiom
      // (`opacity-hidden lg:group-hover:opacity-full`).
      opacity: {
        hidden: 'var(--opacity-hidden)',
        faint: 'var(--opacity-faint)',
        disabled: 'var(--opacity-disabled)',
        muted: 'var(--opacity-muted)',
        strong: 'var(--opacity-strong)',
        full: 'var(--opacity-full)',
      },
      blur: {
        sm: 'var(--blur-sm)',
        DEFAULT: 'var(--blur-base)',
        md: 'var(--blur-md)',
        lg: 'var(--blur-lg)',
        xl: 'var(--blur-xl)',
      },
      backdropBlur: {
        sm: 'var(--blur-sm)',
        DEFAULT: 'var(--blur-base)',
        md: 'var(--blur-md)',
        lg: 'var(--blur-lg)',
        xl: 'var(--blur-xl)',
      },
      borderWidth: {
        0: 'var(--border-width-0)',
        DEFAULT: 'var(--border-width-1)',
        2: 'var(--border-width-2)',
        4: 'var(--border-width-4)',
      },
      // Glyph sizes for `size-icon-md` / `w-icon-sm` / `h-icon-lg`. In rem so
      // the glyph tracks text at zoom. The 44px touch floor is a SEPARATE axis
      // (--touch-target-min) satisfied by padding, never by growing the glyph.
      spacing: {
        'icon-xs': 'var(--icon-xs)',
        'icon-sm': 'var(--icon-sm)',
        'icon-md': 'var(--icon-md)',
        'icon-lg': 'var(--icon-lg)',
        'icon-xl': 'var(--icon-xl)',
        // 8pt grid scale (globals.css --space-*), wired the same way the
        // icon/radius/elevation scales above consume their generated tokens
        // instead of duplicating the literals. Named keys only — Tailwind's
        // built-in numeric spacing scale (p-1, gap-4, ...) is untouched, so
        // this adds new `-2xs`/`-xs`/`-sm`/`-md`/`-lg`/`-xl`/`-2xl`/`-3xl`
        // utilities without changing any existing class's resolved value.
        '2xs': 'var(--space-2xs)',
        xs: 'var(--space-xs)',
        sm: 'var(--space-sm)',
        md: 'var(--space-md)',
        lg: 'var(--space-lg)',
        xl: 'var(--space-xl)',
        '2xl': 'var(--space-2xl)',
        '3xl': 'var(--space-3xl)',
      },
      // Both scales consume the generated tokens rather than duplicating their
      // literals. They previously held hardcoded copies that silently stopped
      // tracking `design/tokens/vewport.tokens.json` — the glow values were
      // still the pre-token `rgba()` form, and the radius values were a second
      // source of truth for the same four steps.
      borderRadius: {
        sm: 'var(--radius-sm)',
        md: 'var(--radius-md)',
        lg: 'var(--radius-lg)',
        xl: 'var(--radius-xl)',
      },
      boxShadow: {
        'glow-primary': 'var(--glow-primary)',
        'glow-secondary': 'var(--glow-secondary)',
        'glow-success': 'var(--glow-success)',
        // Elevation ladder. Tailwind's own shadow scale is 10%-black, which
        // measures 1.004:1 against --surface-base (13% lightness) — i.e.
        // invisible. These are alpha-tuned per theme in globals.css.
        // In DARK the ladder reads for surfaces floating over CONTENT
        // (menus over tables, modals over a scrimmed page); a card resting
        // directly on the page background is still separated by surface
        // lightness + --border-1, which is the correct dark-theme idiom.
        'elev-1': 'var(--elev-1)',
        'elev-2': 'var(--elev-2)',
        'elev-3': 'var(--elev-3)',
        'elev-4': 'var(--elev-4)',
        'elev-5': 'var(--elev-5)',
      },
      // Scrims dim the page behind an overlay. Dark needs far more alpha than
      // light: black over a 13%-lightness page dims it only 1.02:1, so in dark
      // a scrim's job is muting mid-tone CONTENT rather than the backdrop.
      backgroundImage: {
        'gradient-accent': 'var(--gradient-accent)',
        'gradient-accent-soft': 'var(--gradient-accent-soft)',
        'gradient-hero': 'var(--gradient-hero)',
      },
      ringWidth: {
        focus: 'var(--focus-ring-width)',
      },
      ringOffsetWidth: {
        focus: 'var(--focus-ring-offset)',
      },
      // The overlay ladder is ONE ordering law, authored once as the --z-*
      // scale in globals.css (docs/UI_DESIGN_SYSTEM.md, docs/MOBILE.md §3).
      // Consume it as `z-modal` / `z-drawer` / … — never a raw Tailwind step
      // and never an arbitrary `z-[1001]`, both of which put the ordering back
      // in the hands of DOM position and leapfrogging. Enforced by
      // scripts/design/check-conventions.mjs rule (4) no-arbitrary-z-index.
      //
      // Low → high, and what each layer owns:
      //   dropdown  menus anchored to page chrome (nav, toolbars, row actions)
      //   sticky    viewport-pinned chrome (sticky bars / persistent banners)
      //   drawer    app-shell overlays: the mobile nav drawer + its scrim, and
      //             the onboarding tour spotlight (non-modal, dims the page)
      //   modal     dialogs + sheets AND their own backdrop (focus-trapping)
      //   popover   anchored transient surfaces that may be opened from INSIDE
      //             a modal — combobox, date picker, help popovers
      //   toast     transient notifications; must survive over a modal
      //   tooltip   hover/focus tooltips; never occluded by anything
      //
      // A surface and its own backdrop share a layer (they are siblings
      // rendered by the same component, so their order is local and
      // intentional) — that is why DialogOverlay/DialogContent are both
      // `z-modal` and the sidebar scrim/drawer are both `z-drawer`.
      zIndex: {
        dropdown: 'var(--z-dropdown)',
        sticky: 'var(--z-sticky)',
        drawer: 'var(--z-drawer)',
        modal: 'var(--z-modal)',
        popover: 'var(--z-popover)',
        toast: 'var(--z-toast)',
        tooltip: 'var(--z-tooltip)',
        // Canvas-internal steps — deliberately NOT on the overlay ladder.
        // Every editor canvas paints its overlays inside a LOCAL stacking
        // context, so these values are only ever compared with each other and
        // with the z-index Fabric assigns its own `.upper-canvas` (7, set in
        // globals.css). Named here so those numbers stop living as `z-[6]` /
        // `z-[1001]` literals in components.
        'canvas-label': '6', // designer widget-label pills: must stay BELOW
        //                      Fabric's selection layer (.upper-canvas = 7)
        'canvas-guide': '9999', // composition snap guides: above every
        //                         placement (transform.zIndex is user data,
        //                         unbounded) — safe because the composition
        //                         frame isolates its own stacking context
      },
      // Motion consumes the --dur-*/--ease-* tokens instead of restating
      // their literals. The DEFAULT keys matter most: Tailwind bakes them
      // into the bare `transition` utility, so every existing `transition`
      // call site becomes token-driven without being touched. Their values
      // are byte-identical to the Tailwind defaults they replace (150ms /
      // cubic-bezier(0.4,0,0.2,1)) — this is a wiring change, not a redesign.
      // Entrances should opt into `ease-out` per UI_DESIGN_SYSTEM.md.
      transitionDuration: {
        DEFAULT: 'var(--dur-fast)',
        fast: 'var(--dur-fast)',
        base: 'var(--dur-base)',
        slow: 'var(--dur-slow)',
        // For large/complex transitions; nothing above 300ms existed before.
        slower: 'var(--dur-slower)',
      },
      transitionTimingFunction: {
        DEFAULT: 'var(--ease-in-out)',
        out: 'var(--ease-out)',
        in: 'var(--ease-in)',
        'in-out': 'var(--ease-in-out)',
      },
      keyframes: {
        'fade-in': {
          '0%': { opacity: '0' },
          '100%': { opacity: '1' },
        },
        // The only consumer is the centered Radix DialogContent, which
        // relies on translate(-50%,-50%) for centering. A CSS animation
        // replaces `transform` outright while it runs, so a scale-only
        // keyframe drops the translate and the dialog animates in from
        // the lower-right before snapping to centre. Keep the centring
        // translate in every keyframe step.
        'scale-in': {
          '0%': {
            opacity: '0',
            transform: 'translate(-50%, -50%) scale(0.95)',
          },
          '100%': {
            opacity: '1',
            transform: 'translate(-50%, -50%) scale(1)',
          },
        },
        'slide-in-right': {
          '0%': { opacity: '0', transform: 'translateX(16px)' },
          '100%': { opacity: '1', transform: 'translateX(0)' },
        },
        // Bottom-sheet entry (MOBILE.md §6). Unlike `scale-in` this one is
        // used ONLY below `sm`, where the sheet is docked with `inset-x-0`
        // and carries no centring translate — so a plain translateY is safe.
        'slide-up': {
          '0%': { opacity: '0', transform: 'translateY(100%)' },
          '100%': { opacity: '1', transform: 'translateY(0)' },
        },
      },
      // Every entrance is an entrance: --ease-out for all four (the literal
      // they replace, cubic-bezier(0,0,0.2,1), IS --ease-out). Durations snap
      // onto the scale — `slide-in-right` was 250ms and `slide-up` 220ms, two
      // off-scale numbers that tracked nothing; they now read --dur-slow and
      // --dur-base respectively.
      animation: {
        'fade-in': 'fade-in var(--dur-base) var(--ease-out)',
        'scale-in': 'scale-in var(--dur-base) var(--ease-out)',
        'slide-in-right': 'slide-in-right var(--dur-slow) var(--ease-out)',
        'slide-up': 'slide-up var(--dur-base) var(--ease-out)',
      },
    },
  },
  plugins: [],
};

export default config;
