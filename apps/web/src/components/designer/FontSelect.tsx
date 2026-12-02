'use client';

import type { ChangeEvent } from 'react';
import type { FontFamilyOption, FontGroup } from '@vewport/shared-types';
import { cn } from '@/lib/utils';

interface FontGroupHeading {
  readonly group: FontGroup;
  /** Pre-resolved (already-localized / English) optgroup heading. */
  readonly label: string;
}

/**
 * An org-uploaded brand font as a picker option (ADR 179). `value` is the full
 * CSS stack persisted on the element (the family + the same script-covering
 * fallback tail the curated options use); `family` is the display name.
 */
export interface OrgFontOption {
  readonly family: string;
  readonly value: string;
}

interface FontSelectProps {
  /** Current element `fontFamily` value (a full CSS font-family stack). */
  value: string;
  /** Ordered group headings. */
  groups: ReadonlyArray<FontGroupHeading>;
  /** The curated font set (from @vewport/shared-types). */
  options: ReadonlyArray<FontFamilyOption>;
  /**
   * The active org's uploaded brand fonts (ADR 179), rendered under a leading
   * "Your fonts" optgroup. Empty / omitted ⇒ the group is not rendered.
   */
  orgFonts?: ReadonlyArray<OrgFontOption>;
  /** Pre-resolved (localized) heading for the org-fonts optgroup. */
  orgFontsLabel?: string;
  onCommit: (value: string) => void;
  disabled?: boolean;
  'data-testid'?: string;
}

/**
 * Grouped font picker for the designer Typography panel.
 *
 * - Renders the shared FONT_FAMILIES set under `<optgroup>`s so the
 *   multi-script faces (Noto Sans / Noto Sans Arabic) are easy to find.
 * - Each option label is styled in its own family so the operator gets a
 *   live preview of the glyph shapes (font-family is the option `value`,
 *   which is a real CSS stack).
 * - Backward-compat: a stored `value` that doesn't match any curated option
 *   (e.g. a design saved with the legacy `'Inter, Arial, sans-serif'` stack
 *   or an imported template) is surfaced as a leading "Current" option so
 *   the select never renders blank and the existing choice is preserved
 *   until the operator picks a new one.
 */
export function FontSelect({
  value,
  groups,
  options,
  orgFonts,
  orgFontsLabel = 'Your fonts',
  onCommit,
  disabled,
  'data-testid': testId,
}: FontSelectProps): JSX.Element {
  const orgFontList = orgFonts ?? [];
  const known =
    options.some((o) => o.value === value) ||
    orgFontList.some((o) => o.value === value);

  return (
    <select
      value={value}
      disabled={disabled}
      data-testid={testId ?? 'font-select'}
      onChange={(e: ChangeEvent<HTMLSelectElement>) => onCommit(e.target.value)}
      className={cn(
        'flex h-8 w-full rounded-md bg-bg-tertiary px-2 text-sm text-text-primary',
        'border border-border outline-none',
        'focus:border-border-focus focus:ring-2 focus:ring-accent-primary-muted',
        'disabled:cursor-not-allowed disabled:opacity-50',
      )}
    >
      {!known && (
        <optgroup label="Current">
          <option value={value} style={{ fontFamily: value }}>
            {primaryFamilyOf(value)}
          </option>
        </optgroup>
      )}
      {orgFontList.length > 0 && (
        <optgroup label={orgFontsLabel} data-testid="font-select-org-group">
          {orgFontList.map((opt) => (
            <option
              key={opt.value}
              value={opt.value}
              style={{ fontFamily: opt.value }}
            >
              {opt.family}
            </option>
          ))}
        </optgroup>
      )}
      {groups.map((g) => {
        const groupOptions = options.filter((o) => o.group === g.group);
        if (groupOptions.length === 0) return null;
        return (
          <optgroup key={g.group} label={g.label}>
            {groupOptions.map((opt) => (
              <option
                key={opt.value}
                value={opt.value}
                style={{ fontFamily: opt.value }}
              >
                {opt.label}
              </option>
            ))}
          </optgroup>
        );
      })}
    </select>
  );
}

/**
 * Extract a human-readable primary family name from a CSS font-family
 * stack — the first comma-separated entry with surrounding quotes stripped.
 * Used to label an unrecognized "Current" value without showing the whole
 * fallback chain.
 */
function primaryFamilyOf(stack: string): string {
  const first = stack.split(',')[0]?.trim() ?? stack;
  return first.replace(/^['"]|['"]$/g, '') || stack;
}
