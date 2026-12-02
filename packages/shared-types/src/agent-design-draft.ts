import type { DesignData } from './design';
import type { RenderableDesignSpec } from './design-spec';

/** Private immutable draft body; never part of a small operation receipt or a log. */
export interface AgentDesignDraftBody {
  format: 1;
  sourceDesignId: string;
  spec: RenderableDesignSpec;
  canvas: DesignData;
  animation: Record<string, unknown> | null;
}

export interface AgentDesignDraftSnapshot {
  operationId: string;
  sourceDesignId: string;
  sha256: string;
  storedBytes: number;
  expiresAt: string;
  body: AgentDesignDraftBody;
}

export class AgentDesignDraftError extends Error {
  constructor() { super('The generated draft contains unsupported or excessive JSON structure.'); this.name = 'AgentDesignDraftError'; }
}

/** Stable across JSONB key ordering. No getters/toJSON/code is invoked. */
export function serializeAgentDesignDraft(body: AgentDesignDraftBody): string {
  const ancestors = new Set<object>(); let nodes = 0;
  const visit = (value: unknown, depth: number): string => {
    if (++nodes > 100_000 || depth > 32) throw new AgentDesignDraftError();
    if (value === null || typeof value === 'boolean' || typeof value === 'string') return JSON.stringify(value);
    if (typeof value === 'number') { if (!Number.isFinite(value)) throw new AgentDesignDraftError(); return JSON.stringify(value); }
    if (!value || typeof value !== 'object' || ancestors.has(value) || Object.getOwnPropertySymbols(value).length) throw new AgentDesignDraftError();
    const prototype: unknown = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== Array.prototype && prototype !== null) throw new AgentDesignDraftError();
    ancestors.add(value);
    try {
      const descriptors = Object.getOwnPropertyDescriptors(value);
      if (Array.isArray(value)) {
        const parts: string[] = [];
        for (let index = 0; index < value.length; index++) {
          const descriptor = descriptors[String(index)];
          if (!descriptor || descriptor.get || descriptor.set) throw new AgentDesignDraftError();
          const child: unknown = descriptor.value; parts.push(visit(child, depth + 1));
        }
        return '[' + parts.join(',') + ']';
      }
      const parts: string[] = [];
      for (const key of Object.keys(value).sort()) {
        const descriptor = descriptors[key];
        if (!descriptor || descriptor.get || descriptor.set) throw new AgentDesignDraftError();
        const child: unknown = descriptor.value;
        if (child !== undefined) parts.push(JSON.stringify(key) + ':' + visit(child, depth + 1));
      }
      return '{' + parts.join(',') + '}';
    } finally { ancestors.delete(value); }
  };
  return visit(body, 0);
}
