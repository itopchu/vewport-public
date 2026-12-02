/** Canonical request shared by the API and local helper; never contains credentials. */
export interface AgentMediaImportRequest { url: string; name?: string }
export interface NormalizedAgentMediaImportRequest { url: string; name: string }
export const AGENT_MEDIA_INPUT_LIMITS = { urlLength: 2048, nameLength: 200 } as const;

export class AgentMediaInputError extends Error {
  constructor(message: string) { super(message); this.name = 'AgentMediaInputError'; }
}

export function parseAgentMediaImport(input: unknown): NormalizedAgentMediaImportRequest {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new AgentMediaInputError('Provide an image URL and optional name.');
  const record = input as Record<string, unknown>;
  if (Object.keys(record).some(key => key !== 'url' && key !== 'name')) throw new AgentMediaInputError('Unsupported media import fields.');
  if (typeof record.url !== 'string' || record.url.length > AGENT_MEDIA_INPUT_LIMITS.urlLength) throw new AgentMediaInputError('Provide a bounded HTTP(S) image URL.');
  let url: URL;
  try { url = new URL(record.url.trim()); } catch { throw new AgentMediaInputError('Provide a valid HTTP(S) image URL.'); }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw new AgentMediaInputError('Use an HTTP(S) URL without embedded credentials.');
  url.hash = '';
  if (url.href.length > AGENT_MEDIA_INPUT_LIMITS.urlLength) throw new AgentMediaInputError('Image URL exceeds the supported length.');
  if (record.name !== undefined && (typeof record.name !== 'string' || record.name.length > AGENT_MEDIA_INPUT_LIMITS.nameLength || !record.name.trim())) throw new AgentMediaInputError('Provide a nonblank media name within the supported length.');
  return { url: url.href, name: typeof record.name === 'string' ? record.name.trim() : 'Imported media' };
}

export function serializeAgentMediaRequest(input: unknown): string {
  return JSON.stringify({ format: 1, action: 'import_media', input: parseAgentMediaImport(input) });
}
