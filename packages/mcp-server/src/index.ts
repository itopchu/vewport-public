#!/usr/bin/env node
/**
 * Vewport MCP server — exposes the Vewport Agent API as Model Context Protocol
 * tools so an MCP client (Claude Desktop, Claude Code, Cursor, …) can build
 * digital signage: list screens, import a generated image as media, build a
 * design from a high-level spec, and publish content to a screen.
 *
 * Config via env (set in your MCP client's server config):
 *   VEWPORT_API_URL   base URL incl. version, e.g. https://api.vewport.com/v1
 *   VEWPORT_API_KEY   a scoped Vewport API key (sc_live_…)
 *   VEWPORT_ORG_ID    optional confirmation of the key's own org id
 *
 * stdio transport — the customer runs this locally; Vewport hosts no inference.
 */
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { createHash } from 'node:crypto';
import { parseAgentMediaImport, parseRenderableDesignSpec, serializeAgentDesignRequest, serializeAgentMediaRequest,
  serializeAgentPublicationRequest, serializeAgentRestoreRequest } from '@vewport/shared-types';
import { VewportAgentClient, VewportApiError } from './client.js';
import { designSpecSchema, mediaImportSchema, mediaListQuerySchema, screenListQuerySchema, operationIdSchema, reserveOperationSchema } from './response-schemas.js';
import { OperationJournal, OperationJournalError } from './operation-journal.js';
import { preparePublicationSchema, prepareRestoreSchema, executeReviewedSchema, reviewDecisionQuerySchema } from './publication-schemas.js';

function requireEnv(name: string): string {
  const v = process.env[name];
  if (!v || v.trim().length === 0) {
    process.stderr.write(`[vewport-mcp] missing required env ${name}\n`);
    process.exit(1);
  }
  return v;
}

const client = new VewportAgentClient({
  baseUrl: requireEnv('VEWPORT_API_URL'),
  apiKey: requireEnv('VEWPORT_API_KEY'),
  orgId: process.env.VEWPORT_ORG_ID,
  requestTimeoutMs: process.env.VEWPORT_REQUEST_TIMEOUT_MS === undefined ? undefined : Number(process.env.VEWPORT_REQUEST_TIMEOUT_MS),
  maxResponseBytes: process.env.VEWPORT_MAX_RESPONSE_BYTES === undefined ? undefined : Number(process.env.VEWPORT_MAX_RESPONSE_BYTES),
  maxRequestBytes: process.env.VEWPORT_MAX_REQUEST_BYTES === undefined ? undefined : Number(process.env.VEWPORT_MAX_REQUEST_BYTES),
});

const operationJournal = new OperationJournal({
  namespace: client.operationJournalNamespace(),
  directory: process.env.VEWPORT_OPERATION_JOURNAL_DIR,
  maxEntries: process.env.VEWPORT_OPERATION_JOURNAL_MAX_ENTRIES === undefined ? undefined : Number(process.env.VEWPORT_OPERATION_JOURNAL_MAX_ENTRIES),
});

type ToolResult = {
  content: Array<{ type: 'text'; text: string }>;
  isError?: boolean;
  structuredContent?: Record<string, unknown>;
};

function ok(data: unknown): ToolResult {
  return { content: [{ type: 'text', text: JSON.stringify(data, null, 2) }] };
}

async function run(fn: () => Promise<unknown>): Promise<ToolResult> {
  try {
    return ok(await fn());
  } catch (e) {
    const msg =
      e instanceof VewportApiError
        ? `Vewport API error (${e.status}): ${e.message}`
        : `Error: ${e instanceof Error ? e.message : String(e)}`;
    const retryAfterSeconds = e instanceof VewportApiError ? e.retryAfterSeconds : undefined;
    return {
      content: [{ type: 'text', text: msg + (retryAfterSeconds === undefined ? '' : ` Retry after ${retryAfterSeconds} seconds.`) }],
      isError: true,
      structuredContent: { error: { message: msg, status: e instanceof VewportApiError ? e.status : undefined, retryAfterSeconds,
        ...(e instanceof VewportApiError && e.recovery ? { ...e.recovery, recoveryTool: e.recovery.operationId ? 'get_operation' : 'recover_operation' } : {}),
        ...(e instanceof OperationJournalError ? { code: e.code, clientNonce: e.clientNonce, recoveryTool: 'recover_operation' } : {}) } },
    };
  }
}

const server = new McpServer({ name: 'vewport', version: '0.7.0' });

server.tool(
  'reserve_operation',
  'Reserve metadata identity before future content/publication work. Supply a fresh UUID v4 nonce and normalized request SHA-256. This does not create content, approve or publish. The helper records the request before POST; repeating the same nonce performs read-only recovery and never a second POST. Unknown/expired recovery requires an explicit new request.',
  reserveOperationSchema.shape,
  { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  (input, extra) => run(() => operationJournal.reserve(input, client, extra.signal)),
);

server.tool(
  'get_operation',
  'Read original operation state and its receipt using the creating key. Completed publication or restore reports committed selection and current notification state; neither proves playback or that current content is unchanged. Missing/expired identities are never recreated.',
  { operationId: operationIdSchema },
  { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  ({ operationId }, extra) => run(() => client.readOperation(operationId, extra.signal)),
);

server.tool(
  'recover_operation',
  'Read-only lookup by the original client nonce after a lost acknowledgement or restart. Returns the original receipt and current publication or restore notification state when retained. Does not reserve, create, approve, publish or restore. If unknown/expired, stop; never blindly repeat a mutation.',
  { clientNonce: operationIdSchema },
  { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  ({ clientNonce }, extra) => run(() => client.recoverOperation(clientNonce, extra.signal)),
);

server.tool(
  'cancel_operation',
  'Explicitly cancel an unfinished operation with its original creating key and current action scope. This permanently stops later execution on that identity. Completed creations return conflict and keep their library content. In-flight import staging remains held until its retirement fence; stagingHeld=false is not proof of physical deletion. After a lost reply use get_operation; repeating this cancellation is safe, and the helper never retries HTTP writes automatically.',
  { operationId: operationIdSchema },
  { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
  ({ operationId }, extra) => run(() => client.cancelOperation(operationId, extra.signal)),
);

server.tool(
  'list_screens',
  'List one page of permitted screens. Returns {data,meta}; request successive page numbers through meta.totalPages. Keep the same filters. Read-only discovery does not publish.',
  screenListQuerySchema.shape,
  { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  (query, extra) => run(() => client.listScreens(query, extra.signal)),
);

server.tool(
  'list_media',
  'List one bounded page of permitted library assets. Returns {data,meta}; while meta.hasMore, pass meta.nextCursor as cursor and retain the same filters. Stop when hasMore is false.',
  mediaListQuerySchema.shape,
  { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  (query, extra) => run(() => client.listMedia(query, extra.signal)),
);

server.tool(
  'create_media_from_url',
  'Import a single-frame public PNG/JPEG/WebP image through a reserved operation. Requires intent=new with a fresh UUID v4 clientNonce, or intent=resume with the original nonce/request. The helper journals identity before content HTTP. Returns an original creation receipt with stored SHA-256/bytes, or a pending status; processing is not completion or playback. This creates a fresh library entry and never refreshes an existing URL/shared asset. SVG/PDF/animation are not connected. Use get_operation after uncertainty. This does not publish.',
  { ...mediaImportSchema.shape, clientNonce: operationIdSchema, intent: z.enum(['new', 'resume']) },
  ({ clientNonce, intent, ...input }, extra) => run(async () => {
    const normalized = parseAgentMediaImport(input);
    client.assertRequestSize(normalized);
    const requestFingerprint = createHash('sha256').update(serializeAgentMediaRequest(normalized)).digest('hex');
    const operation = await operationJournal.reserve({ clientNonce, action: 'import_media', requestFingerprint }, client, extra.signal, { resumeOnly: intent === 'resume' });
    if (operation.state === 'completed' || operation.state === 'cancelled' || (operation.state === 'processing' && operation.retryAfterSeconds > 0)) return operation;
    return client.materializeMedia(operation, normalized, extra.signal);
  }),
);

server.tool(
  'create_design',
  'Create a draft design through a reserved operation. Use intent=new and a fresh UUID v4 clientNonce only for an explicitly new design request. Use intent=resume with the original nonce/spec for retry/recovery. Resume never reserves a replacement, even when local records are missing; unknown/expired recovery stops. The helper computes the fingerprint and journals identity before content HTTP. Exact retry returns the original result and never recreates a deleted design. This does not publish. After an uncertain result, use get_operation.',
  { ...designSpecSchema.shape, clientNonce: operationIdSchema, intent: z.enum(['new', 'resume']) },
  ({ clientNonce, intent, ...spec }, extra) => run(async () => {
    const normalized = parseRenderableDesignSpec(spec);
    client.assertRequestSize(normalized);
    const requestFingerprint = createHash('sha256').update(serializeAgentDesignRequest(normalized)).digest('hex');
    const operation = await operationJournal.reserve({ clientNonce, action: 'create_design', requestFingerprint }, client, extra.signal, { resumeOnly: intent === 'resume' });
    if (operation.state === 'completed' || operation.state === 'cancelled') return operation;
    return client.materializeDesign(operation, normalized, extra.signal);
  }),
);

server.tool(
  'prepare_publication',
  'Prepare one exact immutable text draft for a permitted standalone screen. Use intent=new with a fresh UUID v4 nonce only for an explicitly new request; intent=resume uses the original nonce/draft/target and never reserves a replacement. Identity is journaled before HTTP. Returns bounded metadata and an authenticated human reviewUrl; the AI cannot approve it. This does not publish. A completed/cancelled resume returns its original operation instead of reopening expired review context.',
  { ...preparePublicationSchema.shape, clientNonce: operationIdSchema, intent: z.enum(['new', 'resume']) },
  { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  ({ clientNonce, intent, ...input }, extra) => run(async () => {
    const normalized = preparePublicationSchema.parse(input);
    client.assertRequestSize(normalized);
    const requestFingerprint = createHash('sha256').update(serializeAgentPublicationRequest(normalized)).digest('hex');
    const operation = await operationJournal.reserve({ clientNonce, action: 'publish', requestFingerprint }, client, extra.signal, { resumeOnly: intent === 'resume' });
    if (operation.state === 'completed' || operation.state === 'cancelled') return operation;
    return client.preparePublication(operation, normalized, extra.signal);
  }),
);

server.tool(
  'prepare_restore',
  'Prepare a separately reviewed restore of one original publication, deriving the previous selection from its retained private commit. Use intent=new with a fresh nonce for a new restore; intent=resume keeps the original nonce/source. It never approves, assigns or recreates deleted content. The human must open its separate reviewUrl. Later independent edits, including changes away and back, prevent restoration. Completed/cancelled resume returns only its original operation.',
  { ...prepareRestoreSchema.shape, clientNonce: operationIdSchema, intent: z.enum(['new', 'resume']) },
  { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  ({ clientNonce, intent, ...input }, extra) => run(async () => {
    const normalized = prepareRestoreSchema.parse(input);
    client.assertRequestSize(normalized);
    const requestFingerprint = createHash('sha256').update(serializeAgentRestoreRequest(normalized)).digest('hex');
    const operation = await operationJournal.reserve({ clientNonce, action: 'restore', requestFingerprint }, client, extra.signal, { resumeOnly: intent === 'resume' });
    if (operation.state === 'completed' || operation.state === 'cancelled') return operation;
    return client.prepareRestore(operation, normalized, extra.signal);
  }),
);

server.tool(
  'get_review_decision',
  'Read the current separate human decision for an unfinished publication or restore. Checks the original operation action before reading consent. Does not record approval, extend expiry or change content. An approved record may already have expired; execution always rechecks exact current authority and consent. Completed/cancelled identities use get_operation, without reopening old plan context.',
  reviewDecisionQuerySchema.shape,
  { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  ({ operationId, action }, extra) => run(() => client.getReviewDecision(operationId, action, extra.signal)),
);

server.tool(
  'execute_publication',
  'Commit this exact original publication operation and explicit human approvedDecisionId once, when enabled on the installation. This changes the screen base selection and queues a config signal; it does not prove playback. No new reservation, automatic HTTP retry or approval substitution occurs. After uncertainty use get_operation; an explicit retry must preserve this same operation/approval tuple. Independent edits or revoked/expired consent refuse new execution.',
  executeReviewedSchema.shape,
  { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
  ({ operationId, approvedDecisionId }, extra) => run(() => client.executePublication(operationId, approvedDecisionId, extra.signal)),
);

server.tool(
  'execute_restore',
  'Restore the separately reviewed previous selection using this original restore operation and its exact human approvedDecisionId. Later independent work is never overwritten. Requires the installation execution flag; missing content is not recreated. After uncertainty read get_operation; explicit retry retains the original tuple, never a newly fetched approval. Committed selection and notification are separate from actual playback.',
  executeReviewedSchema.shape,
  { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
  ({ operationId, approvedDecisionId }, extra) => run(() => client.executeRestore(operationId, approvedDecisionId, extra.signal)),
);

server.tool(
  'get_screen_now_playing',
  'Read permitted server selection and safe correlated player telemetry without takeover/capability URLs. evidence=player-report requires a non-null server-fresh correlated playhead; it still does not verify painted pixels. evidence=server-selection may contain a first-item fallback and is not device proof. Server-stamped reportedAt is display metadata; do not compare it against the client clock.',
  { screenId: operationIdSchema },
  { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  ({ screenId }, extra) => run(() => client.getScreenNowPlaying(screenId, extra.signal)),
);

server.tool(
  'publish_to_screen',
  'Legacy direct publication is disabled. This tool returns a review-required migration error without HTTP. Use prepare_publication, the authenticated human reviewUrl, get_review_decision and execute_publication with the exact recorded approval. No screen is changed by this legacy call.',
  {
    screenId: z.string().uuid(),
    designId: z.string().uuid().optional(),
    mediaId: z.string().uuid().optional(),
  },
  ({ screenId, designId, mediaId }, extra) =>
    run(() => client.publishToScreen(screenId, { designId, mediaId }, extra.signal)),
);

async function main(): Promise<void> {
  const transport = new StdioServerTransport();
  await server.connect(transport);
  process.stderr.write('[vewport-mcp] ready (stdio)\n');
}

main().catch((e) => {
  process.stderr.write(`[vewport-mcp] fatal: ${e instanceof Error ? e.message : String(e)}\n`);
  process.exit(1);
});
