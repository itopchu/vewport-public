import { BadRequestException, HttpException, Injectable, Logger, ServiceUnavailableException } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { ConfigService } from '@nestjs/config';
import type { MediaUploadGrantSnapshot } from '@vewport/shared-types';
import type { EnvConfig } from '../../../config/app.config';
import { s3PathStyle } from '../../../common/util/s3-path-style.util';
import { createOwnedTusStore, OWNED_TUS_PART_BYTES, type OwnedTusCreateStore, type OwnedMultipartCompletion } from '../util/owned-tus-store.util';
import { MediaUploadGrantsService, type MediaUploadGrantPrincipal, type UploadTransportCreatePlan, type UploadTransportRecoveryPlan, type UploadChunkCheckpoint, type UploadCompletionCheckpoint, type UploadGrantAdoptionCheckpoint } from './media-upload-grants.service';

export interface UploadTransportGuard { signal: AbortSignal; assertActive(): Promise<void> }

/** Internal producer only. Public PATCH/start routes remain disabled until the writer/adoption lifecycle is joined. */
@Injectable()
export class MediaUploadTransportService {
  private readonly logger = new Logger(MediaUploadTransportService.name);
  private inFlight = 0;
  constructor(private readonly config: ConfigService<EnvConfig, true>, private readonly grants: MediaUploadGrantsService) {}

  private openStore(signal: AbortSignal, onCreated: (id: string) => Promise<void>, metadataBytes: number): OwnedTusCreateStore {
    const timeout = this.config.get('UPLOAD_TRANSPORT_TIMEOUT_MS', { infer: true });
    return createOwnedTusStore({
      bucket: this.config.get('STORAGE_BUCKET', { infer: true }),
      endpoint: this.config.get('STORAGE_ENDPOINT', { infer: true }) || undefined,
      region: this.config.get('STORAGE_REGION', { infer: true }),
      forcePathStyle: s3PathStyle(this.config.get('STORAGE_FORCE_PATH_STYLE', { infer: true }), this.config.get('STORAGE_DRIVER', { infer: true })),
      credentials: { accessKeyId: this.config.get('STORAGE_ACCESS_KEY', { infer: true }), secretAccessKey: this.config.get('STORAGE_SECRET_KEY', { infer: true }) },
      requestChecksumCalculation: 'WHEN_REQUIRED', responseChecksumValidation: 'WHEN_REQUIRED',
      requestHandler: { connectionTimeout: timeout, requestTimeout: timeout, throwOnRequestTimeout: true },
    }, signal, onCreated, metadataBytes);
  }

  /** Latch cancellation before checking local I/O capacity; busy or uncertain writers cannot evade the fence. */
  async cancelForGrant(principal: MediaUploadGrantPrincipal, id: string, guard?: UploadTransportGuard): Promise<MediaUploadGrantSnapshot> {
    const cancelled = await this.grants.cancel(principal, id);
    if (cancelled.cancellationRequestedAt === null || cancelled.cancellationRequestedAt === undefined
      || cancelled.progress?.phase !== 'cancellation-requested'
      || this.inFlight >= this.config.get('UPLOAD_TRANSPORT_LOCAL_CONCURRENCY', { infer: true })) return cancelled;
    this.inFlight++;
    const controller = new AbortController();
    let store: OwnedTusCreateStore | undefined, timer: ReturnType<typeof setTimeout> | undefined;
    try {
      let admission = await this.grants.beginCancellationRetirement(principal, id);
      if (admission.kind === 'existing') return admission.grant;
      store = this.openStore(guard ? AbortSignal.any([controller.signal, guard.signal]) : controller.signal, async () => { throw new Error('Cancellation cannot create multipart uploads'); },
        Math.min(admission.plan.metadataBytes, this.config.get('UPLOAD_TRANSPORT_METADATA_BYTES', { infer: true })));
      timer = setTimeout(() => controller.abort(), this.config.get('UPLOAD_TRANSPORT_TIMEOUT_MS', { infer: true })); timer.unref();
      if (admission.kind === 'inspect-creation') {
        const original = admission.plan;
        await guard?.assertActive();
        await store.inspectEmpty(original.key, original.expectedBytes, original.mimeType, original.multipartUploadId);
        if (controller.signal.aborted) throw new Error('Cancelled creation inspection deadline reached');
        await this.grants.markTransportRecovered(principal, original);
        admission = await this.grants.beginCancellationRetirement(principal, id);
        if (admission.kind === 'existing') return admission.grant;
        if (admission.kind !== 'retire') throw new Error('Cancelled creation readback did not produce a durable positive checkpoint');
      }
      const plan = admission.plan;
      await guard?.assertActive();
      await store.retireQuiescent(plan.key, plan.expectedBytes, plan.mimeType, plan.multipartUploadId, plan.completed);
      if (controller.signal.aborted) throw new Error('Upload retirement deadline reached');
      return await this.grants.commitCancellationRetirement(principal, plan);
    } catch (error: unknown) {
      if (error instanceof HttpException) throw error;
      this.logger.error('Cancelled upload retirement is unconfirmed; original ownership retained', new Error('Cancelled upload retirement is unconfirmed').stack);
      throw new ServiceUnavailableException('Cancellation is recorded; retirement is unconfirmed and capacity remains held. Read or cancel the same grant to recover');
    } finally {
      if (timer) clearTimeout(timer);
      controller.abort(); store?.close(); this.inFlight--;
    }
  }

  /** Create one owned provider multipart identity; uncertainty never calls create a second time. */
  async createForGrant(principal: MediaUploadGrantPrincipal, id: string, guard?: UploadTransportGuard): Promise<MediaUploadGrantSnapshot> {
    if (this.inFlight >= this.config.get('UPLOAD_TRANSPORT_LOCAL_CONCURRENCY', { infer: true })) throw new ServiceUnavailableException('Upload transport is busy; keep the original grant');
    this.inFlight++;
    const controller = new AbortController();
    let store: OwnedTusCreateStore | undefined, plan: UploadTransportCreatePlan | undefined, timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const timeout = this.config.get('UPLOAD_TRANSPORT_TIMEOUT_MS', { infer: true });
      try {
        store = this.openStore(guard ? AbortSignal.any([controller.signal, guard.signal]) : controller.signal, async uploadId => {
          if (!plan) throw new Error('Upload creation intent is unavailable');
          await this.grants.recordMultipartCreated(principal, plan, uploadId);
          await guard?.assertActive();
        }, this.config.get('UPLOAD_TRANSPORT_METADATA_BYTES', { infer: true }));
      } catch (error: unknown) {
        this.logger.error('Upload transport adapter is unavailable', new Error('Upload transport adapter is unavailable').stack);
        throw new ServiceUnavailableException('Upload transport is unavailable; no creation was admitted');
      }
      const admission = await this.grants.beginTransport(principal, id);
      if (admission.kind === 'existing') return admission.grant;
      plan = admission.plan;
      timer = setTimeout(() => controller.abort(), timeout); timer.unref();
      try {
        await guard?.assertActive();
      await store.create(plan.key, plan.expectedBytes, plan.mimeType);
        if (controller.signal.aborted) throw new Error('Upload storage deadline reached');
        return await this.grants.markTransportPrepared(principal, plan);
      } catch (error: unknown) {
        try { await this.grants.noteUncertainTransport(principal, plan); }
        catch { this.logger.error('Upload uncertainty checkpoint is unavailable; original creating hold retained', new Error('Upload uncertainty checkpoint is unavailable').stack); }
        this.logger.error('Upload creation outcome is unconfirmed', new Error('Upload creation outcome is unconfirmed').stack);
        throw new ServiceUnavailableException('Upload creation is unconfirmed; read the same grant before further work');
      }
    } catch (error: unknown) {
      if (error instanceof HttpException) throw error;
      this.logger.error('Upload transport preparation failed', new Error('Upload transport preparation failed').stack);
      throw new ServiceUnavailableException('Upload transport preparation is unavailable; read the original grant');
    } finally {
      if (timer) clearTimeout(timer);
      controller.abort(); store?.close(); this.inFlight--;
    }
  }

  /** Recover only acknowledged empty creation; bytes, completion and capacity release remain disabled. */
  async recoverForGrant(principal: MediaUploadGrantPrincipal, id: string, guard?: UploadTransportGuard): Promise<MediaUploadGrantSnapshot> {
    if (this.inFlight >= this.config.get('UPLOAD_TRANSPORT_LOCAL_CONCURRENCY', { infer: true })) throw new ServiceUnavailableException('Upload transport is busy; keep the original grant');
    this.inFlight++;
    const controller = new AbortController();
    let store: OwnedTusCreateStore | undefined, plan: UploadTransportRecoveryPlan | undefined, timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const admission = await this.grants.beginTransportRecovery(principal, id);
      if (admission.kind === 'existing') return admission.grant;
      plan = admission.plan;
      store = this.openStore(guard ? AbortSignal.any([controller.signal, guard.signal]) : controller.signal, async () => { throw new Error('Recovery cannot create a multipart upload'); },
        Math.min(plan.metadataBytes, this.config.get('UPLOAD_TRANSPORT_METADATA_BYTES', { infer: true })));
      timer = setTimeout(() => controller.abort(), this.config.get('UPLOAD_TRANSPORT_TIMEOUT_MS', { infer: true })); timer.unref();
      try {
        await guard?.assertActive();
      await store.inspectEmpty(plan.key, plan.expectedBytes, plan.mimeType, plan.multipartUploadId);
        if (controller.signal.aborted) throw new Error('Upload inspection deadline reached');
        return await this.grants.markTransportRecovered(principal, plan);
      } catch (error: unknown) {
        try { await this.grants.noteUncertainTransport(principal, plan); }
        catch { this.logger.error('Upload recovery checkpoint is unavailable; ownership retained', new Error('Upload recovery checkpoint is unavailable').stack); }
        if (error instanceof HttpException) throw error;
        this.logger.error('Upload creation recovery is unconfirmed', new Error('Upload creation recovery is unconfirmed').stack);
        throw new ServiceUnavailableException('Upload creation recovery is unconfirmed; keep the original grant and capacity hold');
      }
    } catch (error: unknown) {
      if (error instanceof HttpException) throw error;
      this.logger.error('Upload recovery preparation failed', new Error('Upload recovery preparation failed').stack);
      throw new ServiceUnavailableException('Upload recovery is unavailable; original ownership remains held');
    } finally {
      if (timer) clearTimeout(timer);
      controller.abort(); store?.close(); this.inFlight--;
    }
  }

  /** Internal bounded chunks only; no HTTP body route, completion or adoption is exposed. */
  async appendForGrant(principal: MediaUploadGrantPrincipal, id: string, operationId: string, offset: number, body: Buffer, guard?: UploadTransportGuard): Promise<UploadChunkCheckpoint> {
    if (this.inFlight >= this.config.get('UPLOAD_TRANSPORT_LOCAL_CONCURRENCY', { infer: true })) throw new ServiceUnavailableException('Upload transport is busy; keep the original grant');
    this.inFlight++;
    const controller = new AbortController();
    let store: OwnedTusCreateStore | undefined, timer: ReturnType<typeof setTimeout> | undefined;
    try {
      if (!Buffer.isBuffer(body) || body.length < 1 || body.length > OWNED_TUS_PART_BYTES) throw new BadRequestException('Upload chunk body exceeds its fixed boundary');
      // Snapshot before hashing/admission: callers cannot change bytes after the durable identity is committed.
      const ownedBody = Buffer.from(body);
      const admission = await this.grants.beginChunkWrite(principal, id, operationId, offset, ownedBody.length, createHash('sha256').update(ownedBody).digest('hex'));
      if (admission.kind === 'existing') return admission.checkpoint;
      const plan = admission.plan;
      store = this.openStore(guard ? AbortSignal.any([controller.signal, guard.signal]) : controller.signal, async () => { throw new Error('Chunk writes cannot create multipart uploads'); },
        Math.min(plan.metadataBytes, this.config.get('UPLOAD_TRANSPORT_METADATA_BYTES', { infer: true })));
      timer = setTimeout(() => controller.abort(), this.config.get('UPLOAD_TRANSPORT_TIMEOUT_MS', { infer: true })); timer.unref();
      await guard?.assertActive();
      const etag = await store.appendChunk(plan.key, plan.expectedBytes, plan.mimeType, plan.multipartUploadId, plan.offset, plan.previousETag, ownedBody);
      if (controller.signal.aborted) throw new Error('Upload chunk storage deadline reached');
      return await this.grants.acknowledgeChunkWrite(principal, plan, etag);
    } catch (error: unknown) {
      if (error instanceof HttpException) throw error;
      this.logger.error('Upload chunk outcome is unconfirmed; writer ownership retained', new Error('Upload chunk outcome is unconfirmed').stack);
      throw new ServiceUnavailableException('Upload chunk is unconfirmed; keep the original grant and writer ownership');
    } finally {
      if (timer) clearTimeout(timer);
      controller.abort(); store?.close(); this.inFlight--;
    }
  }

  /** Complete once; retries after a durable ACK can only read/verify that acknowledged object. */
  async completeForGrant(principal: MediaUploadGrantPrincipal, id: string, operationId: string, guard?: UploadTransportGuard): Promise<UploadCompletionCheckpoint> {
    if (this.inFlight >= this.config.get('UPLOAD_TRANSPORT_LOCAL_CONCURRENCY', { infer: true })) throw new ServiceUnavailableException('Upload transport is busy; keep the original grant');
    this.inFlight++;
    const controller = new AbortController();
    let store: OwnedTusCreateStore | undefined, timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const admission = await this.grants.beginCompletion(principal, id, operationId);
      if (admission.kind === 'existing') return admission.checkpoint;
      const plan = admission.plan;
      store = this.openStore(guard ? AbortSignal.any([controller.signal, guard.signal]) : controller.signal, async () => { throw new Error('Completion cannot create multipart uploads'); },
        Math.min(plan.metadataBytes, this.config.get('UPLOAD_TRANSPORT_METADATA_BYTES', { infer: true })));
      timer = setTimeout(() => controller.abort(), this.config.get('UPLOAD_TRANSPORT_TIMEOUT_MS', { infer: true })); timer.unref();
      let identity: OwnedMultipartCompletion | undefined = admission.kind === 'verify' ? admission.identity : undefined;
      await guard?.assertActive();
      const digest = admission.kind === 'complete'
        ? await store.complete(plan.key, plan.expectedBytes, plan.mimeType, plan.multipartUploadId, plan.lastETag,
          async completed => { await this.grants.acknowledgeCompletion(principal, plan, completed); identity = completed; })
        : await store.verifyCompleted(plan.key, plan.expectedBytes, plan.mimeType, admission.identity);
      if (controller.signal.aborted || !identity) throw new Error('Upload completion verification acknowledgement is unavailable');
      return await this.grants.checkpointCompletion(principal, plan, digest, identity);
    } catch (error: unknown) {
      if (error instanceof HttpException) throw error;
      this.logger.error('Upload completion remains unconfirmed; original ownership retained', new Error('Upload completion remains unconfirmed').stack);
      throw new ServiceUnavailableException('Upload completion is unconfirmed; retain the original grant and capacity hold');
    } finally {
      if (timer) clearTimeout(timer);
      controller.abort(); store?.close(); this.inFlight--;
    }
  }

  /** Internal library bridge; capacity transfer and stable media identity commit together. */
  async adoptForGrant(principal: MediaUploadGrantPrincipal, id: string, guard?: UploadTransportGuard): Promise<UploadGrantAdoptionCheckpoint> {
    if (this.inFlight >= this.config.get('UPLOAD_TRANSPORT_LOCAL_CONCURRENCY', { infer: true })) throw new ServiceUnavailableException('Upload transport is busy; keep the original grant');
    this.inFlight++;
    try {
      const admission = await this.grants.beginAdoption(principal, id);
      if (admission.kind === 'existing') return admission.checkpoint;
      const plan = admission.plan;
      await guard?.assertActive();
      if (admission.kind === 'copy') await this.grants.checkpointAdoption(principal, plan, await this.grants.copyAdoption(plan, guard?.signal));
      else await this.grants.verifyAdoption(plan, guard?.signal);
      await guard?.assertActive();
      const adopted = await this.grants.commitAdoption(principal, plan, guard?.signal);
      if (adopted.result) await this.grants.publishAdoption(plan.orgId, adopted.result);
      return adopted.checkpoint;
    } catch (error: unknown) {
      if (error instanceof HttpException) throw error;
      this.logger.error('Controlled upload adoption failed; original ownership retained', new Error('Controlled upload adoption failed').stack);
      throw new ServiceUnavailableException('Controlled upload adoption is unconfirmed; keep the original grant and copy ownership');
    } finally { this.inFlight--; }
  }
}
