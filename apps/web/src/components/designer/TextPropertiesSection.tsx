'use client';

import { useMemo } from 'react';
import { useTranslations } from 'next-intl';
import type { DesignEngine } from '@vewport/design-engine';
import {
  DEFAULT_TEXT_FONT_STACK,
  DESIGNER_FONT_GROUPS,
  FONT_FAMILIES,
  type FontGroup,
} from '@vewport/shared-types';
import { Bold, Italic, Underline } from 'lucide-react';
import { PropertySection, FieldRow } from './PropertySection';
import { AdvancedFields } from './AdvancedFields';
import { NumberInput } from './NumberInput';
import { ColorInput } from './ColorInput';
import { FontSelect, type OrgFontOption } from './FontSelect';
import { SelectInput } from './SelectInput';
import { Button } from '@/components/shared/button';
import { readFabricNumber, readFabricString } from './element-data';
import { useOrgFonts } from '@/hooks/useOrgFonts';
import { orgFontStack } from './org-font-stack';

interface TextPropertiesSectionProps {
  engine: DesignEngine;
  id: string;
  fabricObject: unknown;
}

/**
 * English optgroup headings for the font picker. Font NAMES are proper
 * nouns and never translated; only these GROUP headings are candidates for
 * localization. Recommended i18n keys (NOT yet added to messages/*.json —
 * reported by this slice): `designer.text.fontGroup.{sans|multiScript|
 * serif|mono|system}`.
 */
const FONT_GROUP_LABELS: Partial<Record<FontGroup, string>> = {
  sans: 'Sans-serif',
  multiScript: 'Multi-script (Arabic, Cyrillic, Greek)',
  serif: 'Serif',
  slab: 'Slab serif',
  display: 'Display',
  handwriting: 'Handwriting',
  mono: 'Monospace',
  system: 'System',
};

const ALIGNMENTS = [
  { value: 'left', label: 'Left' },
  { value: 'center', label: 'Center' },
  { value: 'right', label: 'Right' },
  { value: 'justify', label: 'Justify' },
] as const;

const WEIGHTS = [
  { value: '100', label: 'Thin 100' },
  { value: '300', label: 'Light 300' },
  { value: '400', label: 'Regular 400' },
  { value: '500', label: 'Medium 500' },
  { value: '600', label: 'Semibold 600' },
  { value: '700', label: 'Bold 700' },
  { value: '900', label: 'Black 900' },
] as const;

export function TextPropertiesSection({
  engine,
  id,
  fabricObject,
}: TextPropertiesSectionProps): JSX.Element {
  const t = useTranslations('designer.text');
  // Org brand fonts (ADR 179) — surfaced as a "Your fonts" optgroup. The query
  // is shared with the settings card + the registration hook (one cache entry).
  const { data: orgFonts } = useOrgFonts();
  const orgFontOptions = useMemo<OrgFontOption[]>(
    () =>
      (orgFonts ?? []).map((f) => ({
        family: f.family,
        value: orgFontStack(f.family),
      })),
    [orgFonts],
  );

  const fontFamily =
    readFabricString(fabricObject, 'fontFamily') ?? DEFAULT_TEXT_FONT_STACK;
  const fontSize = readFabricNumber(fabricObject, 'fontSize') ?? 16;
  const fontWeight = String(
    readFabricNumber(fabricObject, 'fontWeight') ?? 400,
  );
  const fontStyle = readFabricString(fabricObject, 'fontStyle') ?? 'normal';
  const textAlign = readFabricString(fabricObject, 'textAlign') ?? 'left';
  const fill = readFabricString(fabricObject, 'fill') ?? '#000000';
  const lineHeight = readFabricNumber(fabricObject, 'lineHeight') ?? 1.2;
  const charSpacing = readFabricNumber(fabricObject, 'charSpacing') ?? 0;
  const underline = Boolean(
    (fabricObject as { underline?: boolean }).underline,
  );

  const update = (props: Record<string, unknown>): void =>
    engine.updateElementProperties(id, props);

  return (
    <PropertySection title="Typography" persistKey="typography">
      <FieldRow label="Font">
        <FontSelect
          value={fontFamily}
          groups={DESIGNER_FONT_GROUPS.map((g) => ({
            group: g.group,
            label: FONT_GROUP_LABELS[g.group] ?? g.group,
          }))}
          options={FONT_FAMILIES}
          orgFonts={orgFontOptions}
          orgFontsLabel={t('fontGroup.org')}
          onCommit={(v) => update({ fontFamily: v })}
        />
      </FieldRow>
      <FieldRow label="Size">
        <NumberInput
          value={Math.round(fontSize)}
          onCommit={(v) => update({ fontSize: v })}
          min={1}
          suffix="px"
        />
      </FieldRow>
      <FieldRow label="Weight">
        <SelectInput
          value={fontWeight}
          options={WEIGHTS}
          onCommit={(v) => update({ fontWeight: Number(v) })}
        />
      </FieldRow>
      <FieldRow label="Color">
        <ColorInput
          value={fill}
          onCommit={(v) => update({ fill: v })}
        />
      </FieldRow>
      <FieldRow label="Align">
        <SelectInput
          value={textAlign}
          options={ALIGNMENTS}
          onCommit={(v) => update({ textAlign: v })}
        />
      </FieldRow>
      <FieldRow label="Style">
        <div className="flex gap-1">
          <Button
            size="icon"
            variant={fontWeight === '700' ? 'primary' : 'ghost'}
            onClick={() =>
              update({ fontWeight: fontWeight === '700' ? 400 : 700 })
            }
            className="h-8 w-8"
            aria-label="Bold"
          >
            <Bold className="h-3.5 w-3.5" />
          </Button>
          <Button
            size="icon"
            variant={fontStyle === 'italic' ? 'primary' : 'ghost'}
            onClick={() =>
              update({ fontStyle: fontStyle === 'italic' ? 'normal' : 'italic' })
            }
            className="h-8 w-8"
            aria-label="Italic"
          >
            <Italic className="h-3.5 w-3.5" />
          </Button>
          <Button
            size="icon"
            variant={underline ? 'primary' : 'ghost'}
            onClick={() => update({ underline: !underline })}
            className="h-8 w-8"
            aria-label="Underline"
          >
            <Underline className="h-3.5 w-3.5" />
          </Button>
        </div>
      </FieldRow>
      <AdvancedFields persistKey="text-advanced">
        <FieldRow label="Line ht">
          <NumberInput
            value={Math.round(lineHeight * 100) / 100}
            onCommit={(v) => update({ lineHeight: v })}
            step={0.1}
            min={0.5}
            max={3}
          />
        </FieldRow>
        <FieldRow label="Letter sp">
          <NumberInput
            value={Math.round(charSpacing)}
            onCommit={(v) => update({ charSpacing: v })}
            step={10}
          />
        </FieldRow>
      </AdvancedFields>
    </PropertySection>
  );
}
