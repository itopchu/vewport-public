import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { renderDesignToDOM } from '../render';
import { makeDesign, mountContainer, widget } from './fixtures';

const MENU_CSV =
  'Section,Item,Price,Description,86\n' +
  'Mains,Margherita,12,Basil,\n' +
  'Mains,Truffle Pasta,16,Pecorino,sold out\n' +
  'Drinks,Espresso,3,,';

function menuWidget(id: string, overrides: Record<string, unknown> = {}) {
  return widget({
    id,
    elementType: 'widget_menu',
    config: {
      kind: 'menu',
      csv: MENU_CSV,
      hasHeader: true,
      sectionColumn: 0,
      nameColumn: 1,
      priceColumn: 2,
      descriptionColumn: 3,
      soldOutColumn: 4,
      title: 'Menu',
      currency: '$',
      ...overrides,
    },
  });
}

describe('renderDesignToDOM — Menu board widget', () => {
  let host: HTMLDivElement;

  beforeEach(() => {
    host = mountContainer();
  });

  afterEach(() => {
    host?.remove();
  });

  it('groups items under section headers with prices', () => {
    const design = makeDesign(1920, 1080, [menuWidget('m-1')]);
    const handle = renderDesignToDOM(design, host);
    const board = handle
      .getElementById('m-1')
      ?.querySelector('[data-renderer-type="widget-menu"]');
    const sections = board?.querySelectorAll(
      '[data-renderer-type="widget-menu-section"]',
    );
    expect(Array.from(sections ?? []).map((s) => s.textContent)).toEqual([
      'Mains',
      'Drinks',
    ]);
    expect(board?.textContent).toContain('Margherita');
    const prices = Array.from(
      board?.querySelectorAll('[data-renderer-type="widget-menu-price"]') ?? [],
    ).map((p) => p.textContent);
    expect(prices).toContain('$12');
    expect(prices).toContain('$3');
    handle.dispose();
  });

  it('tags a sold-out item "86" and strikes it through', () => {
    const design = makeDesign(1920, 1080, [menuWidget('m-2')]);
    const handle = renderDesignToDOM(design, host);
    const board = handle.getElementById('m-2');
    const soldout = board?.querySelector(
      '[data-renderer-type="widget-menu-soldout"]',
    );
    expect(soldout?.textContent).toBe('86');
    // The struck item is the Truffle Pasta row, not the available Margherita.
    const rows = Array.from(
      board?.querySelectorAll('[data-renderer-type="widget-menu-item"]') ?? [],
    );
    const truffle = rows.find((r) => r.textContent?.includes('Truffle Pasta'));
    expect(truffle?.querySelector('span')?.style.textDecoration).toContain(
      'line-through',
    );
    handle.dispose();
  });

  it('shows a placeholder when there are no items', () => {
    const design = makeDesign(1920, 1080, [
      menuWidget('m-3', { csv: 'Section,Item,Price,Description,86' }),
    ]);
    const handle = renderDesignToDOM(design, host);
    const board = handle
      .getElementById('m-3')
      ?.querySelector('[data-renderer-type="widget-menu"]');
    expect(board?.textContent).toContain('—');
    handle.dispose();
  });
});
