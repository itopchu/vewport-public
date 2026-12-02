import { buildDesignFromSpec } from '../design-builder';

/**
 * P3 — the agent design contract builder. The output must be a valid `DesignData`
 * in the Fabric-JSON shape the shared renderer draws (so an agent-built design
 * renders identically in designer + player), with the block text present, a
 * stacked layout, and the bg under BOTH keys (the loadFromJSON clobber guard).
 */
describe('buildDesignFromSpec (P3)', () => {
  it('refuses the reproduced eight-row stack instead of returning off-canvas objects', () => {
    expect(() => buildDesignFromSpec({ blocks: Array.from({ length: 8 }, () => ({ type: 'body' as const, text: 'Menu row' })) })).toThrow(/exceeds.*canvas height/);
  });

  it.each([[320, 240], [1080, 1920], [7680, 4320]])('keeps a short menu inside a %i×%i canvas', (width, height) => {
    const data = buildDesignFromSpec({ width, height, blocks: [{ type: 'heading', text: 'Menu' }, { type: 'body', text: 'Soup + sandwich' }] });
    const objects = data.canvasJSON.objects as Array<{ left: number; top: number; width: number; height: number }>;
    for (const object of objects) {
      expect(object.left).toBeGreaterThanOrEqual(0); expect(object.top).toBeGreaterThanOrEqual(0);
      expect(object.left + object.width).toBeLessThanOrEqual(width);
      expect(object.top + object.height).toBeLessThanOrEqual(height);
    }
  });

  it('reserves explicit multiline height and refuses excessive lines before returning data', () => {
    const data = buildDesignFromSpec({ blocks: [{ type: 'body', text: 'One\u2028Two\u2029Three' }] });
    expect((data.canvasJSON.objects as Array<{ height: number }>)[0].height).toBe(163);
    expect((data.canvasJSON.objects as Array<{ text: string }>)[0].text).toBe('One\nTwo\nThree');
    expect(() => buildDesignFromSpec({ blocks: [{ type: 'body', text: 'Line\n'.repeat(30) }] })).toThrow(/exceeds/);
  });

  it('builds a 1920×1080 DesignData with the page background under both keys', () => {
    const d = buildDesignFromSpec({
      background: '#123456',
      blocks: [{ type: 'heading', text: 'Hello' }],
    });
    expect(d.width).toBe(1920);
    expect(d.height).toBe(1080);
    expect(d.backgroundColor).toBe('#123456');
    const cj = d.canvasJSON as Record<string, unknown>;
    expect(cj.background).toBe('#123456');
    expect(cj.backgroundColor).toBe('#123456');
  });

  it('lays out text + rect blocks top-to-bottom and carries the text', () => {
    const d = buildDesignFromSpec({
      blocks: [
        { type: 'heading', text: 'Lunch' },
        { type: 'body', text: 'Soup + sandwich' },
        { type: 'rect', color: '#DC2626', height: 80 },
      ],
    });
    const objects = (d.canvasJSON as { objects: Array<Record<string, unknown>> }).objects;
    expect(objects).toHaveLength(3);
    const texts = objects.filter((o) => o.type === 'textbox').map((o) => o.text);
    expect(texts).toEqual(['Lunch', 'Soup + sandwich']);
    const rect = objects.find((o) => o.type === 'rect');
    expect(rect?.fill).toBe('#DC2626');
    expect(rect?.height).toBe(80);
    // layerConfig mirrors the objects (the designer layers panel).
    expect(d.layerConfig).toHaveLength(3);
    // Stacked: each block's top is below the previous one.
    const tops = objects.map((o) => o.top as number);
    expect(tops[1]).toBeGreaterThan(tops[0]!);
    expect(tops[2]).toBeGreaterThan(tops[1]!);
  });

  it('honours per-block align + color and defaults', () => {
    const d = buildDesignFromSpec({
      blocks: [{ type: 'heading', text: 'X', align: 'left', color: '#00FF00' }],
    });
    const o = (d.canvasJSON as { objects: Array<Record<string, unknown>> }).objects[0]!;
    expect(o.textAlign).toBe('left');
    expect(o.fill).toBe('#00FF00');
  });

  it('is deterministic apart from the timestamp', () => {
    const a = buildDesignFromSpec({ blocks: [{ type: 'body', text: 'X' }] });
    const b = buildDesignFromSpec({ blocks: [{ type: 'body', text: 'X' }] });
    expect(a.canvasJSON).toEqual(b.canvasJSON);
    expect(a.layerConfig).toEqual(b.layerConfig);
  });
});
