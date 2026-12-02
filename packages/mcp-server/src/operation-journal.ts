import { constants } from 'node:fs';
import { mkdir, open, opendir, realpath, type FileHandle } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { AgentOperationReservation, AgentOperationSnapshot, ReserveAgentOperationRequest } from '@vewport/shared-types';
import { z } from 'zod';
import { operationReservationSchema, operationSnapshotSchema, reserveOperationSchema } from './response-schemas.js';
import { VewportApiError } from './client.js';

const MAX_ENTRY_BYTES = 8192;
const requestEntrySchema = reserveOperationSchema.extend({ format: z.literal(1), state: z.literal('reservation-pending') }).strict();

interface ReservationTransport {
  reserveOperation(input: ReserveAgentOperationRequest, signal?: AbortSignal): Promise<AgentOperationSnapshot>;
  recoverOperation(nonce: string, signal?: AbortSignal): Promise<AgentOperationSnapshot>;
}

export class OperationJournalError extends Error {
  constructor(public readonly code: string, message: string, public readonly clientNonce?: string) { super(message); this.name = 'OperationJournalError'; }
}

/** Immutable request claim + immutable acknowledgement; no stale process lock can block recovery. */
export class OperationJournal {
  private readonly directory: string;
  private readonly namespace: string;
  private readonly maxEntries: number;

  constructor(options: { directory?: string; namespace: string; maxEntries?: number }) {
    if (!/^[a-f0-9]{64}$/.test(options.namespace)) throw new OperationJournalError('JOURNAL_CONFIGURATION', 'Invalid journal namespace');
    this.namespace = options.namespace;
    this.directory = options.directory ?? join(homedir(), '.vewport', 'mcp-operations');
    this.maxEntries = options.maxEntries ?? 1000;
    if (!Number.isSafeInteger(this.maxEntries) || this.maxEntries < 1 || this.maxEntries > 100_000) throw new OperationJournalError('JOURNAL_CONFIGURATION', 'Journal entry threshold must be an integer from 1 to 100000');
  }

  private async root(): Promise<string> {
    await mkdir(this.directory, { recursive: true, mode: 0o700 });
    const base = await realpath(this.directory);
    const root = join(base, this.namespace);
    await mkdir(root, { recursive: true, mode: 0o700 });
    if (await realpath(root) !== root) throw new OperationJournalError('JOURNAL_PATH', 'Journal namespace must not redirect to another directory');
    return root;
  }

  private async readJson(file: string): Promise<unknown> {
    const handle = await open(file, constants.O_RDONLY);
    try {
      const stat = await handle.stat();
      if (!stat.isFile() || stat.size > MAX_ENTRY_BYTES) throw new OperationJournalError('JOURNAL_INVALID', 'Journal entry is invalid or exceeds its byte limit');
      const bytes = Buffer.alloc(MAX_ENTRY_BYTES + 1);
      const { bytesRead } = await handle.read(bytes, 0, bytes.length, 0);
      if (bytesRead > MAX_ENTRY_BYTES) throw new OperationJournalError('JOURNAL_INVALID', 'Journal entry exceeds its byte limit');
      return JSON.parse(bytes.subarray(0, bytesRead).toString('utf8')) as unknown;
    } finally { await handle.close(); }
  }

  /** O_EXCL decides the only caller allowed to dispatch a reservation POST. Sync precedes HTTP. */
  private async writeOnce(file: string, value: unknown): Promise<boolean> {
    let handle: FileHandle;
    try { handle = await open(file, 'wx', 0o600); }
    catch (error: unknown) { if (this.isCode(error, 'EEXIST')) return false; throw error; }
    try {
      const bytes = Buffer.from(JSON.stringify(value) + '\n', 'utf8');
      if (bytes.length > MAX_ENTRY_BYTES) throw new OperationJournalError('JOURNAL_INVALID', 'Journal entry exceeds its byte limit');
      await handle.writeFile(bytes); await handle.sync(); return true;
    } finally { await handle.close(); }
  }

  private isCode(error: unknown, code: string): boolean {
    return error instanceof Error && 'code' in error && error.code === code;
  }

  private async checkCapacity(root: string): Promise<void> {
    const entries = await opendir(root); let count = 0;
    for await (const entry of entries) {
      if (entry.name.endsWith('.request.json') && ++count >= this.maxEntries) throw new OperationJournalError('JOURNAL_CAPACITY', 'Local journal threshold reached. Inspect and preserve recovery records before starting another request.');
    }
  }

  private sameRequest(a: ReserveAgentOperationRequest, b: ReserveAgentOperationRequest): boolean {
    return a.clientNonce === b.clientNonce && a.action === b.action && a.requestFingerprint === b.requestFingerprint;
  }

  async reserve(input: ReserveAgentOperationRequest, transport: ReservationTransport, signal?: AbortSignal, options: { resumeOnly?: boolean } = {}): Promise<AgentOperationSnapshot> {
    const request = reserveOperationSchema.parse(input);
    try {
      const root = await this.root();
      const requestPath = join(root, request.clientNonce + '.request.json');
      let existing: unknown;
      try { existing = await this.readJson(requestPath); }
      catch (error: unknown) { if (!this.isCode(error, 'ENOENT')) throw error; }
      let claimed = false;
      if (existing === undefined) {
        await this.checkCapacity(root);
        claimed = await this.writeOnce(requestPath, { ...request, format: 1, state: 'reservation-pending' });
      }
      if (!claimed) {
        const previous = requestEntrySchema.parse(existing ?? await this.readJson(requestPath));
        if (!this.sameRequest(previous, request)) throw new OperationJournalError('JOURNAL_CONFLICT', 'The local nonce already identifies a different action/request', request.clientNonce);
      }
      // An existing claim means POST may have reached the server. Recovery is always GET.
      const result = claimed && !options.resumeOnly ? await transport.reserveOperation(request, signal) : await transport.recoverOperation(request.clientNonce, signal);
      if (!this.sameRequest(result, request)) throw new OperationJournalError('JOURNAL_CONFLICT', 'Server operation does not match the recorded request', request.clientNonce);
      const parsed = operationSnapshotSchema.parse(result);
      // Acknowledgement records immutable identity only; never persist result names/content locally.
      const identity: AgentOperationReservation = { id: parsed.id, clientNonce: parsed.clientNonce, action: parsed.action,
        requestFingerprint: parsed.requestFingerprint, createdAt: parsed.createdAt, expiresAt: parsed.expiresAt,
        retainedUntil: parsed.retainedUntil, state: 'reserved' };
      const ackPath = join(root, request.clientNonce + '.reserved.json');
      if (!await this.writeOnce(ackPath, identity)) {
        const previous = operationReservationSchema.parse(await this.readJson(ackPath));
        // Refuse a server that reused an expired/pruned nonce for a new identity.
        if (previous.id !== parsed.id || previous.createdAt !== parsed.createdAt || previous.expiresAt !== parsed.expiresAt || previous.retainedUntil !== parsed.retainedUntil || !this.sameRequest(previous, parsed)) {
          throw new OperationJournalError('JOURNAL_CONFLICT', 'Server identity changed for a recorded request; do not execute it', request.clientNonce);
        }
      }
      return parsed;
    } catch (error: unknown) {
      if (error instanceof OperationJournalError) throw error;
      // Preserve typed transport failures while never exposing raw filesystem paths/content.
      if (error instanceof VewportApiError) throw new VewportApiError(error.status, error.message + ' Recover using the original client nonce before a new request.', error.retryAfterSeconds, { clientNonce: request.clientNonce });
      throw new OperationJournalError('JOURNAL_UNAVAILABLE', 'Operation journal unavailable or invalid. No new reservation is dispatched on resume; use recover_operation with this nonce.', request.clientNonce);
    }
  }
}
