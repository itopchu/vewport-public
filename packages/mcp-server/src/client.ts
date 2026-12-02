/**
 * VewportAgentClient — a thin, typed wrapper over the Vewport Agent API
 * (`/v1/agent/*`). Pure `fetch`, no MCP coupling, so the request mapping is
 * unit-testable on its own. The MCP server (index.ts) binds these methods to
 * tools.
 */
import type {
  AgentMediaListQuery,
  AgentMediaPage,
  AgentMediaSummary,
  AgentRef,
  AgentScreenListQuery,
  AgentScreenPage,
  AgentScreenSummary,
  AgentOperationSnapshot,
  ReserveAgentOperationRequest,
  AgentPublicationPlanSnapshot,
  AgentRestorePlanSnapshot,
  AgentPublicationDecisionState,
  AgentScreenObservation,
  PrepareAgentPublicationRequest,
  PrepareAgentRestoreRequest,
} from '@vewport/shared-types';
import { AGENT_OPERATION_REQUIRED, AGENT_PUBLICATION_REVIEW_REQUIRED, AgentMediaInputError, DesignSpecValidationError, parseAgentMediaImport, parseRenderableDesignSpec, type AgentMediaImportRequest, type RenderableDesignSpecBlock, type RenderableDesignSpec } from '@vewport/shared-types';
import { createHash } from 'node:crypto';
import { serializeAgentPublicationRequest, serializeAgentRestoreRequest } from '@vewport/shared-types';
import { preparePublicationSchema, prepareRestoreSchema, executeReviewedSchema, reviewDecisionQuerySchema,
  publicationPlanResponseSchema, restorePlanResponseSchema, reviewDecisionResponseSchema, screenNowPlayingResponseSchema } from './publication-schemas.js';
import {
  errorResponseSchema,
  mediaImportSchema,
  publishContentSchema,
  resourceIdSchema,
  mediaListQuerySchema,
  mediaPageResponseSchema,
  refResponseSchema,
  screenListQuerySchema,
  screenPageResponseSchema,
  operationIdSchema,
  reserveOperationSchema,
  operationReservationResponseSchema,
} from './response-schemas.js';

export type { AgentMediaSummary as AgentMedia, AgentScreenSummary as AgentScreen, AgentRef } from '@vewport/shared-types';
export type DesignBlock = RenderableDesignSpecBlock;
export type DesignSpecInput = RenderableDesignSpec;

const DEFAULT_REQUEST_TIMEOUT_MS = 15_000;
const DEFAULT_MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
const DEFAULT_MAX_REQUEST_BYTES = 1024 * 1024;
const SERVER_FAILURE_MESSAGE = 'Vewport API request failed. A write may already have completed; inspect the current state before retrying.';

export interface VewportAgentClientOptions {
  /** Base URL including the version prefix, e.g. `https://api.vewport.com/v1`. */
  baseUrl: string;
  /** A scoped Vewport API key (`sc_live_…`). */
  apiKey: string;
  /** Optional org confirmation — must match the key's own organization. */
  orgId?: string;
  /** Injectable for tests (defaults to global fetch). */
  fetchImpl?: typeof fetch;
  /** Deadline includes reading the response body. Writes are never retried. */
  requestTimeoutMs?: number;
  /** Maximum decoded response bytes, including error bodies. */
  maxResponseBytes?: number;
  /** Maximum UTF-8 JSON request bytes, checked before HTTP dispatch. */
  maxRequestBytes?: number;
}

export class VewportApiError extends Error {
  constructor(
    public readonly status: number,
    message: string,
    public readonly retryAfterSeconds?: number,
    public readonly recovery?: { operationId: string; clientNonce?: string } | { operationId?: string; clientNonce: string },
  ) {
    super(message);
    this.name = 'VewportApiError';
  }
}

export class VewportAgentClient {
  private readonly baseUrl: string;
  private readonly apiKey: string;
  private readonly orgId?: string;
  private readonly fetchImpl: typeof fetch;
  private readonly requestTimeoutMs: number;
  private readonly maxResponseBytes: number;
  private readonly maxRequestBytes: number;

  constructor(opts: VewportAgentClientOptions) {
    let url: URL;
    try { url = new URL(opts.baseUrl); }
    catch { throw new Error('Vewport API URL must be a valid absolute URL'); }
    const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
    if ((url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback)) ||
        url.username || url.password || url.search || url.hash) {
      throw new Error('Vewport API URL must use HTTPS (HTTP allowed on loopback) without credentials, query or fragment');
    }
    this.baseUrl = url.toString().replace(/\/+$/, '');
    this.apiKey = opts.apiKey;
    this.orgId = opts.orgId;
    this.fetchImpl = opts.fetchImpl ?? fetch;
    this.requestTimeoutMs = opts.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
    this.maxResponseBytes = opts.maxResponseBytes ?? DEFAULT_MAX_RESPONSE_BYTES;
    this.maxRequestBytes = opts.maxRequestBytes ?? DEFAULT_MAX_REQUEST_BYTES;
    if (!Number.isSafeInteger(this.requestTimeoutMs) || this.requestTimeoutMs < 1 || this.requestTimeoutMs > 2_147_483_647) {
      throw new Error('requestTimeoutMs must be a positive timer-safe integer');
    }
    if (!Number.isSafeInteger(this.maxResponseBytes) || this.maxResponseBytes < 1) {
      throw new Error('maxResponseBytes must be a positive safe integer');
    }
    if (!Number.isSafeInteger(this.maxRequestBytes) || this.maxRequestBytes < 1) throw new Error('maxRequestBytes must be a positive safe integer');
  }

  /** One-way local namespace; raw credentials are never written to the journal. */
  operationJournalNamespace(): string {
    return createHash('sha256').update(JSON.stringify([this.baseUrl, this.orgId ?? '', this.apiKey])).digest('hex');
  }

  async reserveOperation(input: ReserveAgentOperationRequest, signal?: AbortSignal): Promise<AgentOperationSnapshot> {
    const body = reserveOperationSchema.parse(input);
    const result = await this.request('POST', '/agent/operations', value => operationReservationResponseSchema.parse(value), body, signal);
    if (result.clientNonce !== body.clientNonce || result.action !== body.action || result.requestFingerprint !== body.requestFingerprint) {
      throw new VewportApiError(502, 'Reservation identity does not match the requested action; recover by the original nonce.');
    }
    return result;
  }

  async readOperation(id: string, signal?: AbortSignal): Promise<AgentOperationSnapshot> {
    const operationId = operationIdSchema.parse(id);
    const result = await this.request('GET', '/agent/operations/' + operationId, value => operationReservationResponseSchema.parse(value), undefined, signal);
    if (result.id !== operationId) throw new VewportApiError(502, 'Operation response identity mismatch');
    return result;
  }

  async recoverOperation(clientNonce: string, signal?: AbortSignal): Promise<AgentOperationSnapshot> {
    const nonce = operationIdSchema.parse(clientNonce);
    const result = await this.request('GET', '/agent/operations/by-nonce/' + nonce, value => operationReservationResponseSchema.parse(value), undefined, signal);
    if (result.clientNonce !== nonce) throw new VewportApiError(502, 'Operation recovery nonce mismatch');
    return result;
  }

  async cancelOperation(id: string, signal?: AbortSignal): Promise<AgentOperationSnapshot> {
    const operationId = operationIdSchema.parse(id);
    try {
      const result = await this.request('POST', '/agent/operations/' + operationId + '/cancel', value => operationReservationResponseSchema.parse(value), undefined, signal);
      if (result.id !== operationId || result.state !== 'cancelled') throw new VewportApiError(502, 'Cancellation response does not match this operation');
      return result;
    } catch (error: unknown) {
      if (error instanceof VewportApiError) throw new VewportApiError(error.status, error.message + ' Read get_operation to recover the outcome before another mutation.', error.retryAfterSeconds, { operationId });
      throw error;
    }
  }

  assertRequestSize(body: unknown): void {
    if (Buffer.byteLength(JSON.stringify(body), 'utf8') > this.maxRequestBytes) {
      throw new VewportApiError(413, 'Vewport API request exceeds the configured UTF-8 JSON byte limit; no HTTP request was sent');
    }
  }

  async materializeDesign(operation: AgentOperationSnapshot, input: DesignSpecInput, signal?: AbortSignal): Promise<AgentOperationSnapshot> {
    const id = operationIdSchema.parse(operation.id);
    if (operation.state === 'cancelled') throw new VewportApiError(409, 'Operation was cancelled; no content request was sent', undefined, { operationId: id, clientNonce: operation.clientNonce });
    const body = parseRenderableDesignSpec(input);
    try {
      const result = await this.request('POST', '/agent/operations/' + id + '/design', value => operationReservationResponseSchema.parse(value), body, signal);
      if (result.id !== id || result.clientNonce !== operation.clientNonce || result.action !== 'create_design' || result.requestFingerprint !== operation.requestFingerprint || result.state !== 'completed') {
        throw new VewportApiError(502, 'Design creation result does not match the reserved operation');
      }
      return result;
    } catch (error: unknown) {
      if (error instanceof VewportApiError) throw new VewportApiError(error.status, error.message + ' Read get_operation before another mutation.', error.retryAfterSeconds, { operationId: id, clientNonce: operation.clientNonce });
      throw error;
    }
  }

  async materializeMedia(operation: AgentOperationSnapshot, input: AgentMediaImportRequest, signal?: AbortSignal): Promise<AgentOperationSnapshot> {
    const id = operationIdSchema.parse(operation.id);
    if (operation.state === 'cancelled') throw new VewportApiError(409, 'Operation was cancelled; no content request was sent', undefined, { operationId: id, clientNonce: operation.clientNonce });
    try {
      const body = parseAgentMediaImport(input);
      if (operation.action !== 'import_media') throw new VewportApiError(409, 'Operation is not a media import');
      const result = await this.request('POST', '/agent/operations/' + id + '/media', value => operationReservationResponseSchema.parse(value), body, signal);
      if (result.id !== id || result.clientNonce !== operation.clientNonce || result.action !== 'import_media'
        || result.requestFingerprint !== operation.requestFingerprint || result.createdAt !== operation.createdAt || result.expiresAt !== operation.expiresAt
        || result.retainedUntil !== operation.retainedUntil || !['completed', 'processing'].includes(result.state)) throw new VewportApiError(502, 'Media import result does not match the reserved operation');
      return result;
    } catch (error: unknown) {
      if (error instanceof AgentMediaInputError) throw new VewportApiError(400, error.message);
      if (error instanceof VewportApiError) throw new VewportApiError(error.status, error.message + ' Read get_operation before another mutation.', error.retryAfterSeconds, { operationId: id, clientNonce: operation.clientNonce });
      throw error;
    }
  }

  async preparePublication(operation: AgentOperationSnapshot, input: PrepareAgentPublicationRequest, signal?: AbortSignal): Promise<AgentPublicationPlanSnapshot> {
    const body = preparePublicationSchema.parse(input);
    const id = this.reviewReservation(operation, 'publish', serializeAgentPublicationRequest(body));
    return this.reviewMutation(id, operation.clientNonce, async () => {
      const plan = await this.request('POST', '/agent/publication-plans/' + id, value => publicationPlanResponseSchema.parse(value), body, signal);
      if (plan.id !== id || plan.draft.operationId !== body.draftOperationId || plan.context.target.id !== body.screenId
        || Date.parse(plan.createdAt) < Date.parse(operation.createdAt) || Date.parse(plan.expiresAt) > Date.parse(operation.expiresAt))
        throw new VewportApiError(502, 'Prepared publication does not match its original reservation, draft or target.');
      return plan;
    });
  }

  async prepareRestore(operation: AgentOperationSnapshot, input: PrepareAgentRestoreRequest, signal?: AbortSignal): Promise<AgentRestorePlanSnapshot> {
    const body = prepareRestoreSchema.parse(input);
    const id = this.reviewReservation(operation, 'restore', serializeAgentRestoreRequest(body));
    return this.reviewMutation(id, operation.clientNonce, async () => {
      const plan = await this.request('POST', '/agent/restore-plans/' + id, value => restorePlanResponseSchema.parse(value), body, signal);
      if (plan.id !== id || plan.publicationOperationId !== body.publicationOperationId
        || Date.parse(plan.createdAt) < Date.parse(operation.createdAt) || Date.parse(plan.expiresAt) > Date.parse(operation.expiresAt))
        throw new VewportApiError(502, 'Prepared restore does not match its original reservation or source publication.');
      return plan;
    });
  }

  async getReviewDecision(operationId: string, action: 'publish' | 'restore', signal?: AbortSignal): Promise<AgentPublicationDecisionState> {
    const input = reviewDecisionQuerySchema.parse({ operationId, action });
    const operation = await this.readOperation(input.operationId, signal);
    if (operation.action !== input.action || operation.state !== 'reserved') throw new VewportApiError(409,
      'This identity is not an unfinished ' + input.action + ' review. Use get_operation for its original completed or cancelled state.', undefined, { operationId: input.operationId });
    const route = input.action === 'publish' ? 'publication-plans' : 'restore-plans';
    const result = await this.request('GET', '/agent/' + route + '/' + input.operationId + '/decision', value => reviewDecisionResponseSchema.parse(value), undefined, signal);
    if (result.planId !== input.operationId) throw new VewportApiError(502, 'Review decision identity does not match the requested operation.');
    return result;
  }

  executePublication(operationId: string, approvedDecisionId: string, signal?: AbortSignal): Promise<AgentOperationSnapshot> {
    return this.executeReviewed('publish', operationId, approvedDecisionId, signal);
  }

  executeRestore(operationId: string, approvedDecisionId: string, signal?: AbortSignal): Promise<AgentOperationSnapshot> {
    return this.executeReviewed('restore', operationId, approvedDecisionId, signal);
  }

  async getScreenNowPlaying(screenId: string, signal?: AbortSignal): Promise<AgentScreenObservation> {
    const id = operationIdSchema.parse(screenId);
    const current = await this.request('GET', '/screens/' + id + '/now-playing', value => screenNowPlayingResponseSchema.parse(value), undefined, signal);
    return { ...current, screenId: id, evidence: current.playhead === null ? 'server-selection' : 'player-report' };
  }

  private reviewReservation(operation: AgentOperationSnapshot, action: 'publish' | 'restore', serializedRequest: string): string {
    const id = operationIdSchema.parse(operation.id);
    const fingerprint = createHash('sha256').update(serializedRequest).digest('hex');
    if (operation.action !== action || operation.state !== 'reserved' || operation.requestFingerprint !== fingerprint)
      throw new VewportApiError(409, 'An unchanged reserved ' + action + ' operation is required. Recover its original state before another request.', undefined, { operationId: id, clientNonce: operation.clientNonce });
    return id;
  }

  private async executeReviewed(action: 'publish' | 'restore', operationId: string, approvedDecisionId: string, signal?: AbortSignal): Promise<AgentOperationSnapshot> {
    const input = executeReviewedSchema.parse({ operationId, approvedDecisionId });
    const route = action === 'publish' ? 'publication-plans' : 'restore-plans';
    return this.reviewMutation(input.operationId, undefined, async () => {
      // One explicit POST only. Never fetch/substitute another approval and
      // never recreate a reservation to recover an uncertain committed outcome.
      const result = await this.request('POST', '/agent/' + route + '/' + input.operationId + '/execute', value => operationReservationResponseSchema.parse(value), { approvedDecisionId: input.approvedDecisionId }, signal);
      const committed = result.state === 'completed' && result.action === action
        ? result.result.kind === 'publication' ? result.result.publication : result.result.kind === 'restore' ? result.result.restore : null : null;
      if (result.id !== input.operationId || !committed || committed.approvedDecisionId !== input.approvedDecisionId)
        throw new VewportApiError(502, 'Execution receipt does not match this original operation and exact approval.');
      return result;
    });
  }

  private async reviewMutation<T>(operationId: string, clientNonce: string | undefined, work: () => Promise<T>): Promise<T> {
    try { return await work(); }
    catch (error: unknown) {
      if (error instanceof VewportApiError) throw new VewportApiError(error.status,
        error.message + ' Use get_operation to recover this original identity. Retry only its original request and approval; never substitute a new publication.',
        error.retryAfterSeconds, { operationId, ...(clientNonce ? { clientNonce } : {}) });
      throw error;
    }
  }

  private async request<T>(
    method: 'GET' | 'POST',
    path: string,
    parse: (value: unknown) => T,
    body?: unknown,
    signal?: AbortSignal,
  ): Promise<T> {
    const serializedBody = body === undefined ? undefined : JSON.stringify(body);
    if (serializedBody !== undefined && Buffer.byteLength(serializedBody, 'utf8') > this.maxRequestBytes) {
      throw new VewportApiError(413, 'Vewport API request exceeds the configured UTF-8 JSON byte limit; no HTTP request was sent');
    }
    const headers: Record<string, string> = { 'X-API-Key': this.apiKey };
    if (this.orgId) headers['X-Org-Id'] = this.orgId;
    if (body !== undefined) headers['Content-Type'] = 'application/json';

    const controller = new AbortController();
    let timeout: ReturnType<typeof setTimeout> | undefined;
    let cancelRequest: (() => void) | undefined;
    const deadline = new Promise<never>((_resolve, reject) => {
      timeout = setTimeout(() => {
        reject(new VewportApiError(408,
          'Vewport API request timed out; a write may already have completed. Inspect the current state before retrying.'));
        controller.abort();
      }, this.requestTimeoutMs);
      if (signal) {
        cancelRequest = () => {
          reject(new VewportApiError(499,
            'Vewport API request cancelled; a write may already have completed. Inspect the current state before retrying.'));
          controller.abort();
        };
        signal.addEventListener('abort', cancelRequest, { once: true });
      }
    });
    const perform = async (): Promise<T> => {
      const res = await this.fetchImpl(this.baseUrl + path, {
        method, headers, signal: controller.signal, redirect: 'manual',
        body: serializedBody,
      });
      const text = await this.readBody(res, controller.signal);
      let parsed: unknown;
      try {
        parsed = JSON.parse(text);
      } catch {
        throw new VewportApiError(res.ok ? 502 : res.status,
          res.ok ? 'Invalid Vewport API response: expected JSON'
            : res.status >= 500 ? SERVER_FAILURE_MESSAGE : 'HTTP ' + String(res.status),
          this.retryAfterSeconds(res.headers.get('retry-after')));
      }
      if (!res.ok) {
        const error = errorResponseSchema.safeParse(parsed);
        // A proxy/older API may attach content or credentials to a server error.
        // Keep uncertainty/retry metadata without copying that message to the AI.
        const message = res.status >= 500
          ? SERVER_FAILURE_MESSAGE
          : error.success ? error.data.error.message : 'HTTP ' + String(res.status);
        throw new VewportApiError(res.status, message,
          this.retryAfterSeconds(res.headers.get('retry-after')));
      }
      try {
        return parse(parsed);
      } catch {
        throw new VewportApiError(502, 'Invalid Vewport API response: missing or invalid data/pagination. Update the API and MCP server together.');
      }
    };
    try {
      if (signal?.aborted) {
        throw new VewportApiError(499, 'Vewport API request cancelled before sending');
      }
      return await Promise.race([perform(), deadline]);
    } catch (error: unknown) {
      if (error instanceof VewportApiError) throw error;
      throw new VewportApiError(0, 'Could not complete the Vewport API request. A write may already have completed; inspect the current state before retrying.');
    } finally {
      if (timeout !== undefined) clearTimeout(timeout);
      if (signal && cancelRequest) signal.removeEventListener('abort', cancelRequest);
    }
  }

  private retryAfterSeconds(value: string | null): number | undefined {
    if (value === null) return undefined;
    const seconds = /^\d+$/.test(value) ? Number(value) : Math.ceil((Date.parse(value) - Date.now()) / 1000);
    return Number.isFinite(seconds) && seconds >= 0 ? seconds : undefined;
  }

  private async readBody(res: Response, signal: AbortSignal): Promise<string> {
    if (!res.body) return '';
    const reader = res.body.getReader();
    const cancelOnAbort = (): void => {
      void reader.cancel().catch(() => {
        process.stderr.write('[vewport-mcp] Failed to cancel the response stream\n');
      });
    };
    signal.addEventListener('abort', cancelOnAbort, { once: true });
    // Cancellation may arrive between fetch resolving and reader registration.
    if (signal.aborted) cancelOnAbort();
    const chunks: Uint8Array[] = [];
    let total = 0;
    try {
      const declaredSize = Number(res.headers.get('content-length'));
      const encoding = res.headers.get('content-encoding')?.trim().toLowerCase();
      // Fetch decodes compression; Content-Length still describes wire bytes.
      if ((!encoding || encoding === 'identity') && declaredSize > this.maxResponseBytes) {
        await reader.cancel();
        throw new VewportApiError(502, 'Vewport API response exceeds the configured byte limit');
      }
      for (;;) {
        signal.throwIfAborted();
        const chunk = await reader.read();
        signal.throwIfAborted();
        if (chunk.done) break;
        total += chunk.value.byteLength;
        if (total > this.maxResponseBytes) {
          await reader.cancel();
          throw new VewportApiError(502, 'Vewport API response exceeds the configured byte limit');
        }
        chunks.push(chunk.value);
      }
      return Buffer.concat(chunks, total).toString('utf8');
    } finally {
      signal.removeEventListener('abort', cancelOnAbort);
      reader.releaseLock();
    }
  }

  private queryPath(path: string, query: Record<string, string | number | undefined>): string {
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(query)) {
      if (value !== undefined) params.set(key, String(value));
    }
    const suffix = params.toString();
    return path + (suffix ? '?' + suffix : '');
  }

  async listScreens(query: AgentScreenListQuery = {}, signal?: AbortSignal): Promise<AgentScreenPage> {
    const params = screenListQuerySchema.parse(query);
    return this.request('GET', this.queryPath('/agent/screens', params), (value) => screenPageResponseSchema.parse(value), undefined, signal);
  }

  async listMedia(query: AgentMediaListQuery = {}, signal?: AbortSignal): Promise<AgentMediaPage> {
    const params = mediaListQuerySchema.parse(query);
    return this.request('GET', this.queryPath('/agent/media', params), (value) => mediaPageResponseSchema.parse(value), undefined, signal);
  }

  async createMediaFromUrl(url: string, name?: string, signal?: AbortSignal): Promise<AgentMediaSummary> {
    mediaImportSchema.parse({ url, name });
    void signal;
    throw new VewportApiError(409, AGENT_OPERATION_REQUIRED + ': legacy URL import is disabled because it can update shared media. Reserved immutable import is under implementation. No HTTP request was sent.');
  }

  createDesign(spec: DesignSpecInput, signal?: AbortSignal): Promise<AgentRef> {
    try {
      const input = parseRenderableDesignSpec(spec);
      return this.request('POST', '/agent/designs', (value) => refResponseSchema.parse(value), input, signal);
    } catch (error: unknown) {
      if (error instanceof DesignSpecValidationError) return Promise.reject(new VewportApiError(400, error.message));
      return Promise.reject(error);
    }
  }

  async publishToScreen(
    screenId: string,
    content: { designId?: string; mediaId?: string },
    signal?: AbortSignal,
  ): Promise<AgentScreenSummary> {
    resourceIdSchema.parse(screenId);
    publishContentSchema.parse(content);
    void signal;
    throw new VewportApiError(409, AGENT_PUBLICATION_REVIEW_REQUIRED + ': direct publication is disabled. Use prepare_publication, the authenticated human review URL, get_review_decision and execute_publication with the exact recorded approval. No HTTP request was sent.');
  }
}
