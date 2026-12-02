/**
 * Multi-script font catalogue shared by the designer (font picker +
 * design-engine default), the renderer, and the player.
 *
 * Single source of truth so the three consumers never drift:
 *   - apps/web TextPropertiesSection — populates the operator font picker.
 *   - packages/design-engine TextElement — the default text font stack.
 *   - packages/renderer text element — the unset-font fallback stack.
 *   - apps/web layout + apps/player index.html — which Google Fonts faces
 *     to actually load (so both the designer canvas and the on-screen
 *     player render the same glyphs byte-identically / WYSIWYG). BOTH of
 *     those `<link>`s are generated from {@link buildGoogleFontsHref} so
 *     they can never drift from this catalogue again.
 *
 * Why script-specific Noto faces: a single Latin face (Inter) renders
 * Arabic / Cyrillic / Greek as tofu (□). Noto Sans covers broad
 * Latin/Cyrillic/Greek; Noto Sans Arabic covers Arabic. Operators who
 * pick one of these get correct glyphs; operators who keep the default
 * still get graceful per-glyph fallback through the cascading default
 * stack below (CSS picks the first family that has the needed glyph).
 *
 * ADR 179 — the curated set was expanded from 11 to ~31 families across
 * sans / serif / slab / display / mono / handwriting so operators have a
 * real type palette (owner feedback: "font selection too poor"). ORG
 * FONTS (operator-uploaded brand faces) are delivered separately as
 * {@link OrgFont} on the player config / designer, NOT baked into this
 * curated Google set.
 */

/**
 * Logical grouping for the font picker. Keep these stable — the web
 * picker maps them to optgroup labels (see DESIGNER_FONT_GROUPS +
 * the web `FONT_GROUP_LABELS` record, which must carry a key per group).
 */
export type FontGroup =
  | 'sans'
  | 'multiScript'
  | 'serif'
  | 'slab'
  | 'display'
  | 'mono'
  | 'handwriting'
  | 'system';

export interface FontFamilyOption {
  /**
   * The value stored on the element (`fabricObject.fontFamily`). This is a
   * CSS font-family stack: its FIRST family is the primary face the
   * operator chose; the rest are script-covering / generic fallbacks so a
   * missing glyph degrades gracefully rather than rendering tofu.
   */
  readonly value: string;
  /** Human label shown in the picker (proper noun — not translated). */
  readonly label: string;
  /** Picker grouping. */
  readonly group: FontGroup;
  /**
   * The Google Fonts family name to load for this option, when it needs a
   * web-font load. Omitted for system / web-safe families (Arial, Georgia,
   * …) which are always present on the host and never fetched.
   */
  readonly googleFamily?: string;
  /**
   * The `wght` axis this family actually ships on Google Fonts, as a
   * CSS2-API weight list (`'300;400;500;600;700'`). REQUIRED whenever the
   * family's supported weights are NOT the full 100–900 axis: the Google
   * Fonts CSS2 endpoint returns a 400 for the WHOLE stylesheet request if
   * ANY family asks for a weight it does not publish (e.g. Space Grotesk
   * has no 100/200/800/900; Bebas Neue is 400-only). Omitted ⇒ the full
   * {@link FULL_WEIGHT_AXIS} is requested (safe only for 100–900 faces).
   */
  readonly googleWeights?: string;
}

/** Fabric's internal text line-box factor; shared by DOM rendering and server layout. */
export const FABRIC_TEXT_LINE_HEIGHT_MULTIPLIER = 1.13;

/**
 * The cascading default text font stack. Applied as the design-engine
 * TextElement default AND the renderer's unset-font fallback so editor and
 * player agree. Order matters: Inter (Latin UI face, already loaded as app
 * chrome) → Noto Sans (broad Latin/Cyrillic/Greek) → Noto Sans Arabic
 * (Arabic) → generic system fallbacks. CSS resolves missing glyphs by
 * walking this list, so un-picked non-Latin text still renders.
 *
 * Backward-compat: existing designs persisted with the old
 * `'Inter, Arial, sans-serif'` value keep their stored value and keep
 * rendering — this default only governs NEWLY created text and the
 * renderer fallback for text saved without a fontFamily.
 */
export const DEFAULT_TEXT_FONT_STACK =
  "Inter, 'Noto Sans', 'Noto Sans Arabic', system-ui, Arial, sans-serif";

/**
 * Generic fallback tail appended to each primary family so any single
 * picked font still falls back to the script-covering Noto faces (and then
 * the system) for glyphs it lacks. Kept identical across sans options.
 */
const FALLBACK_TAIL =
  "'Noto Sans', 'Noto Sans Arabic', system-ui, Arial, sans-serif";

const MONO_FALLBACK_TAIL =
  "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace";

/**
 * Serif / slab fallback tail — degrades to a system serif, not sans. Keeps
 * `'Noto Sans Arabic'` (already loaded for the sans faces, so free here) before
 * the generic so Arabic text in a serif brand font still renders on a minimal
 * kiosk with no Arabic system font, rather than tofu.
 */
const SERIF_FALLBACK_TAIL =
  "Georgia, 'Times New Roman', 'Noto Serif', 'Noto Sans Arabic', serif";

/**
 * Handwriting / script fallback tail — degrades to a system cursive, but keeps
 * the already-loaded `'Noto Sans Arabic'` so Arabic never tofus.
 */
const CURSIVE_FALLBACK_TAIL =
  "'Segoe Script', 'Brush Script MT', 'Noto Sans Arabic', cursive";

/** The full Google Fonts CSS2 `wght` axis (used when a face publishes 100–900). */
const FULL_WEIGHT_AXIS = '100;200;300;400;500;600;700;800;900';

/**
 * Build a primary family with the shared fallback tail. The primary is
 * quoted only if it contains a space, matching CSS conventions.
 */
function stack(primary: string, tail: string = FALLBACK_TAIL): string {
  const head = primary.includes(' ') ? `'${primary}'` : primary;
  return `${head}, ${tail}`;
}

/**
 * The curated font set offered in the designer and loaded by web + player.
 * `value` is what gets persisted onto the element; the picker matches the
 * current element value against these to highlight the active option.
 *
 * IMPORTANT: the ORIGINAL 11 families keep their EXACT `value` string so
 * designs already saved against them still match the picker option (no
 * "Current" fallback churn). New families are appended.
 */
export const FONT_FAMILIES: readonly FontFamilyOption[] = [
  // ── Sans — Latin-first UI faces. ──
  { value: stack('Inter'), label: 'Inter', group: 'sans', googleFamily: 'Inter' },
  {
    value: stack('Space Grotesk'),
    label: 'Space Grotesk',
    group: 'sans',
    googleFamily: 'Space Grotesk',
    googleWeights: '300;400;500;600;700',
  },
  {
    value: stack('Roboto'),
    label: 'Roboto',
    group: 'sans',
    googleFamily: 'Roboto',
    googleWeights: '100;300;400;500;700;900',
  },
  {
    value: stack('Open Sans'),
    label: 'Open Sans',
    group: 'sans',
    googleFamily: 'Open Sans',
    googleWeights: '300;400;500;600;700;800',
  },
  {
    value: stack('Montserrat'),
    label: 'Montserrat',
    group: 'sans',
    googleFamily: 'Montserrat',
  },
  {
    value: stack('Poppins'),
    label: 'Poppins',
    group: 'sans',
    googleFamily: 'Poppins',
  },
  {
    value: stack('Work Sans'),
    label: 'Work Sans',
    group: 'sans',
    googleFamily: 'Work Sans',
  },
  {
    value: stack('Lato'),
    label: 'Lato',
    group: 'sans',
    googleFamily: 'Lato',
    googleWeights: '100;300;400;700;900',
  },
  {
    value: stack('Raleway'),
    label: 'Raleway',
    group: 'sans',
    googleFamily: 'Raleway',
  },
  // ── Multi-script — the Noto faces cover scripts the Latin faces cannot. ──
  {
    value: stack('Noto Sans'),
    label: 'Noto Sans (multi-script)',
    group: 'multiScript',
    googleFamily: 'Noto Sans',
  },
  {
    value: stack('Noto Sans Arabic'),
    label: 'Noto Sans Arabic',
    group: 'multiScript',
    googleFamily: 'Noto Sans Arabic',
  },
  {
    value: stack('Noto Naskh Arabic'),
    label: 'Noto Naskh Arabic',
    group: 'multiScript',
    googleFamily: 'Noto Naskh Arabic',
    googleWeights: '400;500;600;700',
  },
  // ── Serif. ──
  { value: stack('Georgia'), label: 'Georgia', group: 'serif' },
  {
    value: stack('Times New Roman'),
    label: 'Times New Roman',
    group: 'serif',
  },
  {
    value: stack('Playfair Display', SERIF_FALLBACK_TAIL),
    label: 'Playfair Display',
    group: 'serif',
    googleFamily: 'Playfair Display',
    googleWeights: '400;500;600;700;800;900',
  },
  {
    value: stack('Merriweather', SERIF_FALLBACK_TAIL),
    label: 'Merriweather',
    group: 'serif',
    googleFamily: 'Merriweather',
    googleWeights: '300;400;700;900',
  },
  {
    value: stack('Lora', SERIF_FALLBACK_TAIL),
    label: 'Lora',
    group: 'serif',
    googleFamily: 'Lora',
    googleWeights: '400;500;600;700',
  },
  // ── Slab serif. ──
  {
    value: stack('Roboto Slab', SERIF_FALLBACK_TAIL),
    label: 'Roboto Slab',
    group: 'slab',
    googleFamily: 'Roboto Slab',
  },
  {
    value: stack('Bitter', SERIF_FALLBACK_TAIL),
    label: 'Bitter',
    group: 'slab',
    googleFamily: 'Bitter',
  },
  // ── Display — headline faces (limited weight axes). ──
  {
    value: stack('Bebas Neue'),
    label: 'Bebas Neue',
    group: 'display',
    googleFamily: 'Bebas Neue',
    googleWeights: '400',
  },
  {
    value: stack('Oswald'),
    label: 'Oswald',
    group: 'display',
    googleFamily: 'Oswald',
    googleWeights: '200;300;400;500;600;700',
  },
  {
    value: stack('Anton'),
    label: 'Anton',
    group: 'display',
    googleFamily: 'Anton',
    googleWeights: '400',
  },
  // ── Mono. ──
  {
    value: stack('JetBrains Mono', MONO_FALLBACK_TAIL),
    label: 'JetBrains Mono',
    group: 'mono',
    googleFamily: 'JetBrains Mono',
    googleWeights: '100;200;300;400;500;600;700;800',
  },
  {
    value: stack('Courier New', MONO_FALLBACK_TAIL),
    label: 'Courier New',
    group: 'mono',
  },
  {
    value: stack('Roboto Mono', MONO_FALLBACK_TAIL),
    label: 'Roboto Mono',
    group: 'mono',
    googleFamily: 'Roboto Mono',
    googleWeights: '100;200;300;400;500;600;700',
  },
  {
    value: stack('Space Mono', MONO_FALLBACK_TAIL),
    label: 'Space Mono',
    group: 'mono',
    googleFamily: 'Space Mono',
    googleWeights: '400;700',
  },
  // ── Handwriting / script. ──
  {
    value: stack('Pacifico', CURSIVE_FALLBACK_TAIL),
    label: 'Pacifico',
    group: 'handwriting',
    googleFamily: 'Pacifico',
    googleWeights: '400',
  },
  {
    value: stack('Dancing Script', CURSIVE_FALLBACK_TAIL),
    label: 'Dancing Script',
    group: 'handwriting',
    googleFamily: 'Dancing Script',
    googleWeights: '400;500;600;700',
  },
  {
    value: stack('Caveat', CURSIVE_FALLBACK_TAIL),
    label: 'Caveat',
    group: 'handwriting',
    googleFamily: 'Caveat',
    googleWeights: '400;500;600;700',
  },
  // ── System / web-safe — never fetched. ──
  { value: stack('Arial'), label: 'Arial', group: 'system' },
  { value: stack('Verdana'), label: 'Verdana', group: 'system' },
] as const;

/**
 * Picker group ordering + dotted i18n key for the optgroup label. Font
 * NAMES are proper nouns and never translated; only the GROUP HEADINGS are
 * translatable. Web maps these to optgroup labels via next-intl.
 */
export const DESIGNER_FONT_GROUPS: readonly {
  readonly group: FontGroup;
  readonly i18nKey: string;
}[] = [
  { group: 'sans', i18nKey: 'designer.text.fontGroup.sans' },
  { group: 'multiScript', i18nKey: 'designer.text.fontGroup.multiScript' },
  { group: 'serif', i18nKey: 'designer.text.fontGroup.serif' },
  { group: 'slab', i18nKey: 'designer.text.fontGroup.slab' },
  { group: 'display', i18nKey: 'designer.text.fontGroup.display' },
  { group: 'mono', i18nKey: 'designer.text.fontGroup.mono' },
  { group: 'handwriting', i18nKey: 'designer.text.fontGroup.handwriting' },
  { group: 'system', i18nKey: 'designer.text.fontGroup.system' },
] as const;

/**
 * Distinct Google Fonts family names that must be loaded so every
 * web-font option (and the default stack's Noto faces) renders. Order is
 * deterministic (declaration order, de-duplicated) so the generated
 * stylesheet URL is stable across web + player.
 */
export const FONT_GOOGLE_FAMILIES: readonly string[] = Array.from(
  new Set(
    FONT_FAMILIES.map((f) => f.googleFamily).filter(
      (g): g is string => typeof g === 'string',
    ),
  ),
);

/**
 * The actual font-family NAMES (no fallbacks) that the loader should wait
 * for before the first text paint. These are exactly the Google families
 * above — used by `ensureFontsReady`-style helpers that probe
 * `document.fonts`.
 */
export const FONT_LOAD_FAMILIES: readonly string[] = FONT_GOOGLE_FAMILIES;

/**
 * Google family → its published `wght` axis (CSS2 list). Built once from
 * {@link FONT_FAMILIES}; a family without an explicit `googleWeights` gets
 * the full 100–900 axis. Consulted by {@link buildGoogleFontsHref} so the
 * generated stylesheet never over-requests a weight a face lacks (which
 * 400s the whole CSS2 response).
 */
const FAMILY_WEIGHTS: Readonly<Record<string, string>> = Object.freeze(
  FONT_FAMILIES.reduce<Record<string, string>>((acc, f) => {
    if (f.googleFamily && acc[f.googleFamily] === undefined) {
      acc[f.googleFamily] = f.googleWeights ?? FULL_WEIGHT_AXIS;
    }
    return acc;
  }, {}),
);

/**
 * Build the Google Fonts CSS2 stylesheet URL for the multi-script designer
 * font set. Used by BOTH the web app (`apps/web/src/app/layout.tsx`,
 * dynamically) and the player (`apps/player/index.html`, as a generated
 * literal) so they load byte-identical faces (WYSIWYG). `display=swap`
 * avoids an invisible-text flash; the loader still awaits
 * `document.fonts.ready` before the first design text paint so the
 * *initial* render uses the correct face.
 *
 * Each family requests exactly the weights it publishes ({@link
 * FAMILY_WEIGHTS}); requesting an unpublished weight makes the Google
 * CSS2 endpoint 400 the ENTIRE stylesheet, so per-family axes are load-
 * bearing, not cosmetic.
 *
 * Note: this is a CDN link (fonts.googleapis.com). The player kiosk and the
 * designer both need network access at first load to fetch the faces; once
 * fetched they are HTTP-cached (and the player service worker caches CSS).
 */
export function buildGoogleFontsHref(
  families: readonly string[] = FONT_GOOGLE_FAMILIES,
): string {
  const params = families
    .map((fam) => {
      const weights = FAMILY_WEIGHTS[fam] ?? FULL_WEIGHT_AXIS;
      return `family=${encodeURIComponent(fam).replace(/%20/g, '+')}:wght@${weights}`;
    })
    .join('&');
  return `https://fonts.googleapis.com/css2?${params}&display=swap`;
}

// ────────────────────────────────────────────────────────────
// Org fonts (ADR 179) — operator-uploaded brand faces.
// ────────────────────────────────────────────────────────────

/** Web-font container formats an organisation may upload as a brand face. */
export type OrgFontFormat = 'woff2' | 'woff' | 'ttf' | 'otf';

/**
 * An organisation-uploaded brand font, as delivered to the designer (font
 * picker "Your fonts" group) AND the player/renderer (player config
 * `orgFonts`). The consumer registers each with
 * `new FontFace(family, url, { display: 'swap' }).load()` →
 * `document.fonts.add(face)` BEFORE the design first-paint gate.
 *
 * Contract (ADR 179):
 *  - `id`      — the backing FONT-type MediaAsset id (org-scoped).
 *  - `family`  — the CSS/display family name the operator gave the face;
 *                this is what a text element persists as its `fontFamily`
 *                (plus a fallback stack) and what the FontFace is registered
 *                under. NOT translated.
 *  - `url`     — the env-selected media delivery URL. In prod TOKEN mode the
 *                stable, immutable `/m/<token>/<key>` gateway path (so the
 *                URL is identical across payload refreshes — no presign
 *                staleness); in dev, a short-lived presigned GET.
 *  - `format`  — the container format, so the consumer can emit a correct
 *                `format(...)` hint on the FontFace source.
 */
export interface OrgFont {
  readonly id: string;
  readonly family: string;
  readonly url: string;
  readonly format: OrgFontFormat;
}

/**
 * Promotion provenance carried by a PLATFORM-owned global font copy (ADR 186),
 * stored as `media_assets.global_font_source` on the copy.
 *
 * Promoting a font to global COPIES it into the reserved platform org (its own
 * blob + its own entry) instead of flagging the source org's row, so the global
 * font outlives the org it came from. That copy is therefore disconnected from
 * the source by design — this SNAPSHOT is what keeps the admin console able to
 * answer "where did this come from?". It deliberately stores the org NAME as
 * text, not an FK: an FK would be nulled (or cascade) at exactly the moment the
 * source org is deleted, which is the case this ADR exists to survive.
 *
 * `assetId` doubles as the promote idempotency key — re-promoting the same
 * source asset finds the existing copy instead of duplicating the bytes.
 */
export interface GlobalFontSource {
  /** The source org's FONT `media_assets` id at promote time. May now be gone. */
  readonly assetId: string;
  /** The org the font was promoted FROM. May now be gone. */
  readonly organizationId: string;
  /** That org's display name, snapshotted at promote time. */
  readonly organizationName: string;
  /** When the promotion happened (ISO-8601). */
  readonly promotedAt: string;
}
