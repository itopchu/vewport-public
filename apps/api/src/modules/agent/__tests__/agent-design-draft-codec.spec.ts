import { randomUUID } from 'node:crypto';
import { AgentDesignDraftError, parseRenderableDesignSpec, serializeAgentDesignDraft } from '@vewport/shared-types';
import type { AgentDesignDraftBody } from '@vewport/shared-types';
import { buildDesignFromSpec } from '../../designs/design-builder';

function body(): AgentDesignDraftBody {
  const spec = parseRenderableDesignSpec({ name: 'Private draft', blocks: [{ type: 'body', text: 'Soup\nSandwich' }] });
  return { format: 1, sourceDesignId: randomUUID(), spec, canvas: buildDesignFromSpec(spec), animation: null };
}

describe('Immutable AI design draft encoding', () => {
  it('is stable after JSONB-style property reordering at every depth', () => {
    const original = body();
    const reorder = (value: unknown): unknown => {
      if (Array.isArray(value)) return value.map((child: unknown) => reorder(child));
      if (!value || typeof value !== 'object') return value;
      return Object.fromEntries(Object.entries(value).reverse().map(([key, child]: [string, unknown]) => [key, reorder(child)]));
    };
    expect(serializeAgentDesignDraft(reorder(original) as AgentDesignDraftBody)).toBe(serializeAgentDesignDraft(original));
  });

  it('keeps unicode, explicit newlines, nulls and array order without invoking getters', () => {
    const original = body(); original.canvas.canvasJSON = { text: '€ “Private”\n\u2028', list: [3, 1, null], optional: undefined };
    const encoded = serializeAgentDesignDraft(original);
    const parsed: unknown = JSON.parse(encoded);
    expect(parsed).toMatchObject({ canvas: { canvasJSON: { text: '€ “Private”\n\u2028', list: [3, 1, null] } } });
    expect(encoded).not.toContain('optional');
    const getter = jest.fn(() => 'must not run');
    Object.defineProperty(original.canvas.canvasJSON, 'privateGetter', { enumerable: true, get: getter });
    expect(() => serializeAgentDesignDraft(original)).toThrow(AgentDesignDraftError); expect(getter).not.toHaveBeenCalled();
  });

  it.each([Number.NaN, Infinity, 1n, new Date(), () => 'private', Symbol('private')])('rejects a non-JSON value without echoing it', invalid => {
    const original = body(); original.canvas.canvasJSON = { invalid };
    expect(() => serializeAgentDesignDraft(original)).toThrow('The generated draft contains unsupported or excessive JSON structure.');
  });

  it('rejects cycles, sparse arrays and excessive depth/nodes with a bounded traversal', () => {
    const original = body(); const cycle: Record<string, unknown> = {}; cycle.child = cycle;
    for (const invalid of [cycle, new Array(2), Array.from({ length: 100001 }, () => 0)]) {
      original.canvas.canvasJSON = { invalid }; expect(() => serializeAgentDesignDraft(original)).toThrow(AgentDesignDraftError);
    }
    let nested: Record<string, unknown> = {};
    for (let depth = 0; depth < 40; depth++) nested = { child: nested };
    original.canvas.canvasJSON = nested; expect(() => serializeAgentDesignDraft(original)).toThrow(AgentDesignDraftError);
  });
});
