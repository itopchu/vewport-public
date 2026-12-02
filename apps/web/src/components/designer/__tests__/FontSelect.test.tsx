import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render } from '@testing-library/react';
import {
  DEFAULT_TEXT_FONT_STACK,
  DESIGNER_FONT_GROUPS,
  FONT_FAMILIES,
  type FontGroup,
} from '@vewport/shared-types';
import { FontSelect } from '../FontSelect';

const GROUP_LABELS: Partial<Record<FontGroup, string>> = {
  sans: 'Sans-serif',
  multiScript: 'Multi-script (Arabic, Cyrillic, Greek)',
  serif: 'Serif',
  mono: 'Monospace',
  system: 'System',
};

const groups = DESIGNER_FONT_GROUPS.map((g) => ({
  group: g.group,
  label: GROUP_LABELS[g.group] ?? g.group,
}));

afterEach(() => {
  cleanup();
});

describe('FontSelect', () => {
  it('renders the multi-script group with the Arabic option', () => {
    const onCommit = vi.fn();
    const { getByTestId, container } = render(
      <FontSelect
        value={DEFAULT_TEXT_FONT_STACK}
        groups={groups}
        options={FONT_FAMILIES}
        onCommit={onCommit}
      />,
    );
    const select = getByTestId('font-select') as HTMLSelectElement;
    const optgroups = Array.from(select.querySelectorAll('optgroup'));
    const multiScript = optgroups.find(
      (g) => g.label === 'Multi-script (Arabic, Cyrillic, Greek)',
    );
    expect(multiScript).toBeDefined();
    const arabic = FONT_FAMILIES.find((f) => f.label === 'Noto Sans Arabic');
    expect(arabic).toBeDefined();
    // The Arabic face is rendered as a real <option> with its full stack
    // value (CSS.escape is unavailable in jsdom, so match on option.value).
    const arabicOption = Array.from(container.querySelectorAll('option')).find(
      (o) => o.value === arabic?.value,
    );
    expect(arabicOption).toBeDefined();
    // It lives under the multi-script optgroup.
    expect(arabicOption?.closest('optgroup')?.label).toBe(
      'Multi-script (Arabic, Cyrillic, Greek)',
    );
  });

  it('commits the full font stack value on change', () => {
    const onCommit = vi.fn();
    const arabic = FONT_FAMILIES.find((f) => f.label === 'Noto Sans Arabic')!;
    const { getByTestId } = render(
      <FontSelect
        value={DEFAULT_TEXT_FONT_STACK}
        groups={groups}
        options={FONT_FAMILIES}
        onCommit={onCommit}
      />,
    );
    const select = getByTestId('font-select') as HTMLSelectElement;
    fireEvent.change(select, { target: { value: arabic.value } });
    expect(onCommit).toHaveBeenCalledWith(arabic.value);
  });

  it('renders a "Your fonts" group from the org fonts prop (ADR 179)', () => {
    const onCommit = vi.fn();
    const org = {
      family: 'Acme Display',
      value: "'Acme Display', 'Noto Sans', sans-serif",
    };
    const { getByTestId, container } = render(
      <FontSelect
        value={DEFAULT_TEXT_FONT_STACK}
        groups={groups}
        options={FONT_FAMILIES}
        orgFonts={[org]}
        orgFontsLabel="Your fonts"
        onCommit={onCommit}
      />,
    );
    const select = getByTestId('font-select') as HTMLSelectElement;
    const yourFonts = Array.from(select.querySelectorAll('optgroup')).find(
      (g) => g.label === 'Your fonts',
    );
    expect(yourFonts).toBeDefined();
    const opt = Array.from(container.querySelectorAll('option')).find(
      (o) => o.value === org.value,
    );
    expect(opt).toBeDefined();
    expect(opt?.textContent).toBe('Acme Display');
    // Selecting the org face commits its full CSS stack.
    fireEvent.change(select, { target: { value: org.value } });
    expect(onCommit).toHaveBeenCalledWith(org.value);
  });

  it('does not flag a stored org-font value as "Current"', () => {
    const onCommit = vi.fn();
    const orgValue = "'Acme Display', 'Noto Sans', sans-serif";
    const { getByTestId } = render(
      <FontSelect
        value={orgValue}
        groups={groups}
        options={FONT_FAMILIES}
        orgFonts={[{ family: 'Acme Display', value: orgValue }]}
        orgFontsLabel="Your fonts"
        onCommit={onCommit}
      />,
    );
    const select = getByTestId('font-select') as HTMLSelectElement;
    // A known org value must NOT produce a duplicate "Current" optgroup.
    const current = Array.from(select.querySelectorAll('optgroup')).find(
      (g) => g.label === 'Current',
    );
    expect(current).toBeUndefined();
    expect(select.value).toBe(orgValue);
  });

  it('surfaces a legacy/unknown value under a "Current" group (no blank select)', () => {
    const onCommit = vi.fn();
    const legacy = 'Inter, Arial, sans-serif';
    const { getByTestId } = render(
      <FontSelect
        value={legacy}
        groups={groups}
        options={FONT_FAMILIES}
        onCommit={onCommit}
      />,
    );
    const select = getByTestId('font-select') as HTMLSelectElement;
    // The select keeps the legacy value selected rather than rendering blank.
    expect(select.value).toBe(legacy);
    const current = Array.from(select.querySelectorAll('optgroup')).find(
      (g) => g.label === 'Current',
    );
    expect(current).toBeDefined();
    // Primary family is shown stripped of its fallback chain.
    expect(current?.querySelector('option')?.textContent).toBe('Inter');
  });
});
