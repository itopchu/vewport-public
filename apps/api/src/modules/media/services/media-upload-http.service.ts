import { BadRequestException, ConflictException, HttpException, HttpStatus, Inject, Injectable, Logger, ServiceUnavailableException, type OnApplicationShutdown } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Request } from 'express';
import type { Redis } from 'ioredis';
import { randomUUID } from 'node:crypto';
import { MEDIA_UPLOAD_GRANT_PROTOCOL, MEDIA_UPLOAD_PART_BYTES, type MediaUploadCapabilities, type MediaUploadGrantSnapshot } from '@vewport/shared-types';
import { controlledUploadMimeTypes } from '../util/controlled-upload-profile.util';
import type { EnvConfig } from '../../../config/app.config';
import { REDIS_CLIENT } from '../../../redis/redis.constants';
import { createBoundedRedisDuplicate } from '../../../redis/bounded-redis.util';
import { MediaUploadGrantsService, type MediaUploadGrantPrincipal } from './media-upload-grants.service';
import { MediaUploadTransportService, type UploadTransportGuard } from './media-upload-transport.service';

// Charge attempts before body/provider I/O; do not refund uncertain outcomes.
// Leases limit HTTP sessions, never prove physical writers stopped or free SQL holds.
const ADMIT = `
local used = {}
for i=1,4 do
  local value = redis.call('GET',KEYS[i])
  used[i] = value and tonumber(value) or 0
  if not used[i] or used[i] < 0 or used[i] > 9007199254740991 then return -3 end
end
local clock = redis.call('TIME')
local now = tonumber(clock[1])*1000 + math.floor(tonumber(clock[2])/1000)
for i=5,6 do redis.call('ZREMRANGEBYSCORE',KEYS[i],'-inf',now) end
if redis.call('ZCARD',KEYS[5]) >= tonumber(ARGV[7]) or redis.call('ZCARD',KEYS[6]) >= tonumber(ARGV[8]) then return -2 end
local additions = {1,1,tonumber(ARGV[1]),tonumber(ARGV[1])}
for i=1,4 do if used[i]+additions[i] > tonumber(ARGV[i+2]) then return -1 end end
for i=1,4 do
  redis.call('INCRBY',KEYS[i],additions[i])
  if redis.call('PTTL',KEYS[i]) < 0 then redis.call('PEXPIRE',KEYS[i],ARGV[2]) end
end
for i=5,6 do
  redis.call('ZADD',KEYS[i],now+tonumber(ARGV[9]),ARGV[10])
  redis.call('PEXPIRE',KEYS[i],tonumber(ARGV[9])*2)
end
return 1`;
const ACTIVE = `
local clock=redis.call('TIME')
local now=tonumber(clock[1])*1000+math.floor(tonumber(clock[2])/1000)
for i=1,2 do local value=redis.call('ZSCORE',KEYS[i],ARGV[1]); if not value or tonumber(value)<=now then return 0 end end
return 1`;
const RELEASE = `for i=1,2 do redis.call('ZREM',KEYS[i],ARGV[1]) end; return 1`;

@Injectable()
export class MediaUploadHttpService implements OnApplicationShutdown {
  private readonly logger = new Logger(MediaUploadHttpService.name);
  private readonly redis: Redis;
  private inFlight = 0;
  private stopping = false;
  constructor(private readonly config: ConfigService<EnvConfig, true>, private readonly grants: MediaUploadGrantsService,
    private readonly transport: MediaUploadTransportService, @Inject(REDIS_CLIENT) redis: Redis) {
    this.redis = createBoundedRedisDuplicate(redis, 'vewport-upload-http');
    this.redis.on('error', () => { this.logger.error('Upload admission connection failed', new Error('Upload admission connection failed').stack); });
  }
  onApplicationShutdown(): void { this.stopping = true; this.redis.disconnect(); }

  capabilities(): MediaUploadCapabilities {
    const enabled = this.config.get('UPLOAD_HTTP_ENABLED', { infer: true });
    return { enabled, protocol: MEDIA_UPLOAD_GRANT_PROTOCOL,
      partBytes: MEDIA_UPLOAD_PART_BYTES, maxFileBytes: this.config.get('UPLOAD_HTTP_MAX_FILE_BYTES', { infer: true }),
      mimeTypes: controlledUploadMimeTypes(enabled && this.config.get('UPLOAD_HTTP_VIDEO_ENABLED', { infer: true }) === true) };
  }

  private async admitted(principal: MediaUploadGrantPrincipal, id: string, cost: (grant: MediaUploadGrantSnapshot) => number,
    work: (grant: MediaUploadGrantSnapshot, guard: UploadTransportGuard) => Promise<MediaUploadGrantSnapshot>, retiring = false): Promise<MediaUploadGrantSnapshot> {
    if (!this.capabilities().enabled || this.stopping) throw new ServiceUnavailableException('Controlled upload HTTP is unavailable');
    if (this.inFlight >= this.config.get('UPLOAD_HTTP_LOCAL_CONCURRENCY', { infer: true })) throw new HttpException('Upload HTTP capacity is busy; retain the original grant', HttpStatus.TOO_MANY_REQUESTS);
    this.inFlight++;
    const token = randomUUID(), controller = new AbortController();
    const base = 'upload-http:{admission}:', org = base + principal.orgId + ':', global = base + 'global:';
    const slots = [org + 'active', global + 'active'];
    let acquired = false, timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const grant = await this.grants.read(principal, { id }, true);
      const capabilities = this.capabilities();
      // Rollout switches stop new transfer work, not retirement of a prior grant.
      if (!retiring && (!capabilities.mimeTypes.includes(grant.mimeType)
        || grant.expectedBytes > capabilities.maxFileBytes)) throw new BadRequestException('This input is outside the controlled HTTP upload profile');
      const bytes = cost(grant);
      if (!Number.isSafeInteger(bytes) || bytes < 0) throw new BadRequestException('Upload traffic estimate is invalid');
      const lease = this.config.get('UPLOAD_HTTP_LEASE_MS', { infer: true });
      const admitted: unknown = await this.redis.eval(ADMIT, 6, org+'requests', global+'requests', org+'bytes', global+'bytes', ...slots,
        bytes, this.config.get('UPLOAD_HTTP_WINDOW_MS', { infer: true }), this.config.get('UPLOAD_HTTP_ORG_REQUESTS', { infer: true }),
        this.config.get('UPLOAD_HTTP_GLOBAL_REQUESTS', { infer: true }), this.config.get('UPLOAD_HTTP_ORG_BYTES', { infer: true }),
        this.config.get('UPLOAD_HTTP_GLOBAL_BYTES', { infer: true }), this.config.get('UPLOAD_HTTP_ORG_CONCURRENCY', { infer: true }),
        this.config.get('UPLOAD_HTTP_GLOBAL_CONCURRENCY', { infer: true }), lease, token);
      if (admitted === -1 || admitted === -2) throw new HttpException('Upload request, traffic or concurrent-session allowance reached; retain the original grant', HttpStatus.TOO_MANY_REQUESTS);
      if (admitted !== 1) throw new Error('Upload admission response is invalid');
      acquired = true; timer = setTimeout(() => controller.abort(), lease); timer.unref();
      const guard: UploadTransportGuard = { signal: controller.signal, assertActive: async () => {
        if (controller.signal.aborted || this.stopping || await this.redis.eval(ACTIVE, 2, ...slots, token) !== 1) throw new ServiceUnavailableException('Upload HTTP admission expired; original ownership remains held');
      } };
      this.logger.log('Controlled upload HTTP admitted in workspace ' + principal.orgId);
      return await work(grant, guard);
    } catch (error: unknown) {
      if (error instanceof HttpException) throw error;
      this.logger.error('Controlled upload HTTP failed; ownership retained', new Error('Controlled upload HTTP failed').stack);
      throw new ServiceUnavailableException('Upload HTTP outcome is unconfirmed; read the same grant before retrying');
    } finally {
      if (timer) clearTimeout(timer);
      controller.abort(); this.inFlight--;
      if (acquired) try { await this.redis.eval(RELEASE, 2, ...slots, token); }
      catch { this.logger.error('Upload session release unconfirmed; lease retained', new Error('Upload session release unconfirmed').stack); }
    }
  }

  async start(principal: MediaUploadGrantPrincipal, id: string, recover = false): Promise<MediaUploadGrantSnapshot> {
    return this.admitted(principal, id, () => this.config.get('UPLOAD_TRANSPORT_METADATA_BYTES', { infer: true }) * 6,
      async (_grant, guard) => recover ? this.transport.recoverForGrant(principal, id, guard) : this.transport.createForGrant(principal, id, guard));
  }
  async cancel(principal: MediaUploadGrantPrincipal, id: string): Promise<MediaUploadGrantSnapshot> {
    // New admissions must stop even when HTTP/provider capacity is exhausted.
    const cancelled = await this.grants.cancel(principal, id);
    if (!this.capabilities().enabled) return this.transport.cancelForGrant(principal, id);
    if (!cancelled.cancellationRequestedAt || cancelled.progress?.phase !== 'cancellation-requested') return cancelled;
    return this.admitted(principal, id, grant => grant.expectedBytes + this.config.get('UPLOAD_TRANSPORT_METADATA_BYTES', { infer: true }) * 6,
      async (_grant, guard) => { await guard.assertActive(); return this.transport.cancelForGrant(principal, id, guard); }, true);
  }
  async append(principal: MediaUploadGrantPrincipal, id: string, operationId: string, offset: number, request: Request): Promise<MediaUploadGrantSnapshot> {
    return this.admitted(principal, id, grant => {
      const bytes = Math.min(MEDIA_UPLOAD_PART_BYTES, grant.expectedBytes - offset);
      if (!Number.isSafeInteger(offset) || offset < 0 || offset % MEDIA_UPLOAD_PART_BYTES !== 0 || bytes < 1
        || grant.state !== 'prepared' || grant.cancellationRequestedAt || grant.closedAt || !grant.progress
        || grant.progress.phase === 'write-unconfirmed' || grant.progress.finishOperationId !== null
        || (grant.progress.acceptedBytes !== offset && !(grant.progress.writeOperationId === operationId && grant.progress.acceptedBytes === offset + bytes))) throw new ConflictException('Upload chunk position or operation is unavailable; read the same grant');
      if (request.headers['content-type'] !== 'application/octet-stream' || request.headers['transfer-encoding'] !== undefined
        || request.headers['content-encoding'] !== undefined || request.headers['content-length'] !== String(bytes)) throw new BadRequestException('Upload chunk requires its exact Content-Length and unencoded application/octet-stream');
      return bytes + this.config.get('UPLOAD_TRANSPORT_METADATA_BYTES', { infer: true }) * 4;
    }, async (grant, guard) => {
      const bytes = Math.min(MEDIA_UPLOAD_PART_BYTES, grant.expectedBytes - offset);
      const body = await this.readBody(request, bytes, guard.signal);
      await guard.assertActive();
      await this.transport.appendForGrant(principal, id, operationId, offset, body, guard);
      return this.grants.read(principal, { id });
    });
  }
  async complete(principal: MediaUploadGrantPrincipal, id: string, operationId: string): Promise<MediaUploadGrantSnapshot> {
    return this.admitted(principal, id, grant => grant.expectedBytes + this.config.get('UPLOAD_TRANSPORT_METADATA_BYTES', { infer: true }) * 6,
      async (_grant, guard) => { await this.transport.completeForGrant(principal, id, operationId, guard); return this.grants.read(principal, { id }); });
  }
  async adopt(principal: MediaUploadGrantPrincipal, id: string): Promise<MediaUploadGrantSnapshot> {
    return this.admitted(principal, id, grant => grant.expectedBytes * 4 + this.config.get('UPLOAD_TRANSPORT_METADATA_BYTES', { infer: true }) * 6,
      async (_grant, guard) => { await this.transport.adoptForGrant(principal, id, guard); return this.grants.read(principal, { id }); });
  }

  private readBody(request: Request, expected: number, signal: AbortSignal): Promise<Buffer> {
    return new Promise((resolve, reject) => {
      const chunks: Buffer[] = []; let received = 0, settled = false;
      const finish = (error?: Error): void => {
        if (settled) return; settled = true; clearTimeout(timer);
        request.off('data', data); request.off('end', end); request.off('error', failed); request.off('aborted', aborted); signal.removeEventListener('abort', aborted);
        if (error) { request.pause(); reject(error); if (!request.destroyed) request.destroy(); }
        else resolve(Buffer.concat(chunks, received));
      };
      const data = (chunk: unknown): void => {
        if (!Buffer.isBuffer(chunk)) { finish(new BadRequestException('Upload byte stream is invalid')); return; }
        received += chunk.length;
        if (received > expected) { finish(new BadRequestException('Upload byte stream exceeds its exact boundary')); return; }
        chunks.push(chunk);
      };
      const end = (): void => finish(received === expected ? undefined : new BadRequestException('Upload byte stream is incomplete'));
      const failed = (): void => finish(new BadRequestException('Upload byte stream failed'));
      const aborted = (): void => finish(new ServiceUnavailableException('Upload byte stream was interrupted; read the same grant'));
      const timer = setTimeout(aborted, this.config.get('UPLOAD_HTTP_BODY_TIMEOUT_MS', { infer: true })); timer.unref();
      request.on('data', data); request.once('end', end); request.once('error', failed); request.once('aborted', aborted); signal.addEventListener('abort', aborted, { once: true });
      if (signal.aborted || request.aborted || request.destroyed || request.readableEnded) aborted();
    });
  }
}
