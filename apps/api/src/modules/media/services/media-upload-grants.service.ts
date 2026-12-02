import { BadRequestException, ConflictException, ForbiddenException, HttpException, HttpStatus, Injectable, Logger, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { isUUID } from 'class-validator';
import { createHash, randomUUID } from 'node:crypto';
import { types as nativeTypes } from 'node:util';
import { DataSource, In, IsNull, LessThanOrEqual, QueryFailedError, type EntityManager } from 'typeorm';
import { MAX_DIRECT_UPLOAD_BYTES, MEDIA_ERROR_CODES, MEDIA_UPLOAD_GRANT_PROTOCOL, OrgRole, type MediaUploadGrantProgress, type MediaUploadGrantSnapshot, type ReserveMediaUploadGrantRequest } from '@vewport/shared-types';
import { controlledUploadMimeTypes } from '../util/controlled-upload-profile.util';
import type { EnvConfig } from '../../../config/app.config';
import { Organization } from '../../organizations/entities/organization.entity';
import { Membership } from '../../organizations/entities/membership.entity';
import { User } from '../../users/entities/user.entity';
import { MediaService, type ProtectedUploadAdoptionResult } from '../media.service';
import { MediaAsset } from '../entities/media-asset.entity';
import { MediaContent } from '../entities/media-content.entity';
import { MediaCleanupJob } from '../entities/media-cleanup-job.entity';
import { MediaUploadGrant } from '../entities/media-upload-grant.entity';
import { OWNED_TUS_PART_BYTES, transportChunkBytes, transportReservationBytes, type OwnedMultipartCompletion, type OwnedObjectDigest } from '../util/owned-tus-store.util';

export interface MediaUploadGrantPrincipal { orgId: string; userId: string }
export interface UploadTransportCreatePlan {
  orgId: string; userId: string; grantId: string; generation: 1; attemptId: string;
  key: string; expectedBytes: number; mimeType: string; reservedBytes: number;
}
export interface UploadTransportRecoveryPlan extends UploadTransportCreatePlan {
  multipartUploadId: string;
  metadataBytes: number;
}
export interface UploadChunkWritePlan extends UploadTransportRecoveryPlan {
  operationId: string; offset: number; bytes: number; sha256: string; previousETag: string | null;
}
export interface UploadChunkCheckpoint { operationId: string; offset: number }
export interface UploadCompletionPlan extends UploadTransportRecoveryPlan { operationId: string; lastETag: string }
export interface UploadCompletionCheckpoint extends OwnedObjectDigest { operationId: string }
export interface UploadGrantAdoptionPlan extends UploadCompletionPlan {
  receiptId: string; protectedKey: string; sha256: string; finishETag: string; finishVersionId: string | null;
}
export interface UploadGrantAdoptionCheckpoint { mediaId: string }
export interface UploadCancellationRetirementPlan extends UploadTransportRecoveryPlan {
  cancellationRequestedAt: string; stagingReceiptId: string; copyReceiptId: string | null;
  writeOperationId: string | null; finishOperationId: string | null;
  completed: (OwnedMultipartCompletion & { sha256: string }) | null;
}
interface GrantResult<T> { value: T; mutated: boolean }
type CancellationRetirementAdmission = { kind: 'existing'; grant: MediaUploadGrantSnapshot }
  | { kind: 'inspect-creation'; plan: UploadTransportRecoveryPlan }
  | { kind: 'retire'; plan: UploadCancellationRetirementPlan };

/** Stable preparation identity and pristine capacity holds. No storage adapter or upload URL. */
@Injectable()
export class MediaUploadGrantsService {
  private readonly logger = new Logger(MediaUploadGrantsService.name);
  constructor(private readonly source: DataSource, private readonly config: ConfigService<EnvConfig, true>, private readonly media: MediaService) {}

  private async transaction<T>(principal: MediaUploadGrantPrincipal, mutation: boolean, work: (manager: EntityManager, org: Organization) => Promise<GrantResult<T>>): Promise<T> {
    try {
      const result = await this.source.transaction(async manager => {
        const org = await manager.getRepository(Organization).findOne({ where: { id: principal.orgId }, lock: { mode: 'pessimistic_write', onLocked: 'nowait' } });
        if (!org || org.suspendedAt) throw new ForbiddenException('Workspace is unavailable for upload preparation');
        const member = await manager.getRepository(Membership).findOne({ where: { organizationId: org.id, userId: principal.userId, isActive: true }, lock: { mode: 'pessimistic_read', onLocked: 'nowait' } });
        const user = await manager.getRepository(User).findOne({ where: { id: principal.userId }, select: { id: true, disabledAt: true, deletedAt: true, emailVerified: true, mustSetPassword: true }, lock: { mode: 'pessimistic_read', onLocked: 'nowait' } });
        if (!member || !user || user.disabledAt || user.deletedAt || !user.emailVerified || user.mustSetPassword
          || (mutation && ![OrgRole.OWNER, OrgRole.ADMIN, OrgRole.EDITOR].includes(member.role))) throw new ForbiddenException('Current account and membership cannot prepare this upload');
        return work(manager, org);
      });
      if (result.mutated) this.logger.log('Upload grant metadata updated in workspace ' + principal.orgId);
      return result.value;
    } catch (error: unknown) {
      if (error instanceof HttpException) throw error;
      const driver: unknown = error instanceof QueryFailedError ? error.driverError : null;
      if (typeof driver === 'object' && driver !== null && 'code' in driver && driver.code === '55P03') throw new ConflictException('Upload preparation is busy; read or retry the same nonce');
      this.logger.error('Upload grant transaction failed', new Error('Upload grant transaction failed').stack);
      throw new ServiceUnavailableException('Upload preparation outcome is unavailable; recover by the same nonce before starting a new request');
    }
  }

  private async heldReceipt(manager: EntityManager, row: MediaUploadGrant): Promise<MediaCleanupJob | null> {
    const rows = await manager.getRepository(MediaCleanupJob).find({ where: { organizationId: row.organizationId, sourceKind: In(['upload-grant', 'upload-transport']), sourceId: row.id }, take: 2, lock: { mode: 'pessimistic_write', onLocked: 'nowait' } });
    if (rows.length > 1) throw new ServiceUnavailableException('Upload reservation ownership is ambiguous');
    return rows[0] ?? null;
  }

  private pristineHold(row: MediaUploadGrant, receipt: MediaCleanupJob | null): boolean {
    return receipt !== null && receipt.sourceKind === 'upload-grant' && receipt.chargedBytes === row.expectedBytes && Array.isArray(receipt.objectKeys) && receipt.objectKeys.length === 0
      && receipt.verifiedBytes === null && receipt.verifiedSha256 === null && receipt.inventoryBytes === 0 && receipt.expectedRevision === null
      && row.generation === 1 && row.stagingPrefix === 'uploads/' + row.organizationId + '/' + row.id + '/1/'
      && row.transportAttemptId === null && row.transportReservedBytes === null && row.multipartUploadId === null && row.transportStartedAt === null && row.transportCreatedAt === null;
  }

  private transportKeys(row: MediaUploadGrant): string[] {
    const key = row.stagingPrefix + 'source';
    return [key, key + '.info', key + '.part'];
  }

  private transportHold(row: MediaUploadGrant, receipt: MediaCleanupJob | null): boolean {
    return row.stagingCleanupReceiptId === null && row.stagingClosedAt === null
      && ['creating', 'prepared', 'uncertain'].includes(row.state) && row.generation === 1
      && row.stagingPrefix === 'uploads/' + row.organizationId + '/' + row.id + '/1/' && row.transportAttemptId !== null
      && row.transportReservedBytes !== null && Number.isSafeInteger(row.transportReservedBytes) && row.transportReservedBytes > row.expectedBytes
      && receipt !== null && receipt.sourceKind === 'upload-transport' && receipt.chargedBytes === row.transportReservedBytes
      && JSON.stringify(receipt.objectKeys) === JSON.stringify(this.transportKeys(row))
      && receipt.verifiedBytes === null && receipt.verifiedSha256 === null && receipt.inventoryBytes === 0 && receipt.expectedRevision === null;
  }

  /** No client storage capability exists; all admitted server writes positively finished before this permanent fence. */
  private closedStaging(row: MediaUploadGrant): boolean {
    return row.state === 'prepared' && row.generation === 1 && row.stagingPrefix === 'uploads/' + row.organizationId + '/' + row.id + '/1/'
      && row.stagingCleanupReceiptId !== null && row.stagingCleanupReceiptId !== row.adoptionReceiptId && row.stagingClosedAt !== null
      && row.transportAttemptId !== null && row.multipartUploadId !== null && row.transportCreatedAt !== null
      && row.transportReservedBytes !== null && Number.isSafeInteger(row.transportReservedBytes) && row.transportReservedBytes > row.expectedBytes
      && (row.cancellationRequestedAt !== null
        ? row.adoptedAt === null && row.adoptedContentId === null && row.stagingClosedAt >= row.cancellationRequestedAt
          && (row.writeOperationId === null || row.writeAcknowledgedAt !== null)
          && (row.finishOperationId === null || (row.finishAcknowledgedAt !== null && row.finishVerifiedAt !== null && row.finishSha256 !== null))
        : row.adoptedAt !== null && row.stagingClosedAt >= row.adoptedAt && row.adoptedContentId !== null
          && row.transportOffset === row.expectedBytes && row.writeAcknowledgedAt !== null && row.finishAcknowledgedAt !== null
          && row.finishVerifiedAt !== null && row.finishSha256 !== null);
  }

  private async closedStagingReceipt(manager: EntityManager, row: MediaUploadGrant): Promise<MediaCleanupJob | null> {
    if (!this.closedStaging(row)) throw new ServiceUnavailableException('Closed upload ownership is unavailable');
    const receipts = await manager.getRepository(MediaCleanupJob).find({ where: { id: row.stagingCleanupReceiptId!, organizationId: row.organizationId }, take: 2, lock: { mode: 'pessimistic_write', onLocked: 'nowait' } });
    const receipt = receipts[0] ?? null;
    const keys = this.transportKeys(row);
    if (receipts.length > 1 || (receipt && (receipt.sourceKind !== 'upload-copy' || receipt.sourceId !== row.transportAttemptId
      || receipt.chargedBytes !== row.transportReservedBytes || receipt.verifiedBytes !== null || receipt.verifiedSha256 !== null
      || receipt.inventoryBytes !== 0 || receipt.expectedRevision !== null || !Array.isArray(receipt.objectKeys)
      || new Set(receipt.objectKeys).size !== receipt.objectKeys.length || receipt.objectKeys.some(key => !keys.includes(key))))) {
      throw new ServiceUnavailableException('Closed upload cleanup ownership is unavailable');
    }
    return receipt;
  }

  /** Project durable checkpoints, never infer provider success or expose private storage identity. */
  private progress(row: MediaUploadGrant): MediaUploadGrantProgress {
    const unavailable = (): never => {
      const message = 'Upload progress provenance is unavailable; original ownership remains held';
      this.logger.error(message, new Error(message).stack); throw new ServiceUnavailableException(message);
    };
    if (!Number.isSafeInteger(row.expectedBytes) || row.expectedBytes < 1 || row.expectedBytes > MAX_DIRECT_UPLOAD_BYTES
      || !Number.isSafeInteger(row.transportOffset) || row.transportOffset < 0 || row.transportOffset > row.expectedBytes
      || [row.writeOperationId, row.finishOperationId].some(value => value !== null && !isUUID(value, '4'))
      || [row.writeStartedAt, row.writeAcknowledgedAt, row.finishStartedAt, row.finishAcknowledgedAt, row.finishVerifiedAt, row.adoptionStartedAt, row.adoptedAt, row.cancellationRequestedAt]
        .some(value => value !== null && (!nativeTypes.isDate(value) || !Number.isFinite(value.getTime())))) unavailable();
    const hasWrite = row.writeOperationId !== null, hasFinish = row.finishOperationId !== null;
    if (hasWrite !== (row.writeStartedAt !== null) || hasFinish !== (row.finishStartedAt !== null)
      || (row.writeAcknowledgedAt !== null && !hasWrite)
      || (hasFinish && (row.transportOffset !== row.expectedBytes || row.writeAcknowledgedAt === null))
      || (row.finishAcknowledgedAt !== null && !hasFinish)
      || (row.finishVerifiedAt !== null && row.finishAcknowledgedAt === null)
      || (row.adoptionStartedAt !== null && row.finishVerifiedAt === null)
      || (row.adoptedAt !== null && (row.adoptionStartedAt === null || row.adoptedContentId === null))
      || (!hasWrite && row.transportOffset !== 0)
      || (row.state !== 'prepared' && (row.transportOffset !== 0 || hasWrite || hasFinish || row.adoptionStartedAt !== null || row.adoptedAt !== null))) unavailable();
    let phase: MediaUploadGrantProgress['phase'];
    if (row.cancellationRequestedAt !== null) phase = 'cancellation-requested';
    else if (row.state === 'reserved' || row.state === 'cancelled' || row.state === 'expired') phase = row.state;
    else if (row.state === 'creating') phase = 'preparing';
    else if (row.state === 'uncertain') phase = 'preparation-unconfirmed';
    else if (row.adoptedAt !== null) phase = 'adopted';
    else if (row.adoptionStartedAt !== null) phase = 'adoption-unconfirmed';
    else if (row.finishVerifiedAt !== null) phase = 'verified';
    else if (row.finishAcknowledgedAt !== null) phase = 'completion-acknowledged';
    else if (hasFinish) phase = 'completion-unconfirmed';
    else if (hasWrite && row.writeAcknowledgedAt === null) phase = 'write-unconfirmed';
    else if (row.transportOffset === row.expectedBytes) phase = 'bytes-acknowledged';
    else phase = 'ready-for-chunks';
    return { phase, acceptedBytes: row.transportOffset, writeOperationId: row.writeOperationId, finishOperationId: row.finishOperationId };
  }

  private async snapshot(manager: EntityManager, row: MediaUploadGrant): Promise<MediaUploadGrantSnapshot> {
    const closed = row.stagingClosedAt !== null || row.stagingCleanupReceiptId !== null;
    const receipt = closed ? await this.closedStagingReceipt(manager, row) : await this.heldReceipt(manager, row);
    const valid = closed || (row.state === 'reserved' ? this.pristineHold(row, receipt)
      : ['cancelled', 'expired'].includes(row.state) ? receipt === null : this.transportHold(row, receipt));
    if (!valid) throw new ServiceUnavailableException('Upload reservation ownership is unavailable');
    const copy = row.cancellationRequestedAt !== null && row.adoptionReceiptId !== null
      ? closed ? await this.cancelledCopyReceipt(manager, row) : await this.grantCopyReceipt(manager, row) : null;
    const reservedBytes = (receipt?.chargedBytes ?? 0) + (copy?.chargedBytes ?? 0);
    const progress = this.progress(row);
    if (closed && row.cancellationRequestedAt !== null) progress.phase = receipt || copy ? 'cancellation-cleanup' : 'cancelled';
    return { id: row.id, clientNonce: row.clientNonce, protocol: MEDIA_UPLOAD_GRANT_PROTOCOL, generation: row.generation,
      state: row.state, filename: row.filename, mimeType: row.mimeType, expectedBytes: row.expectedBytes,
      reservedBytes, createdAt: row.createdAt.toISOString(), expiresAt: row.expiresAt.toISOString(),
      closedAt: row.closedAt?.toISOString() ?? null,
      canUpload: this.config.get('UPLOAD_HTTP_ENABLED', { infer: true }) === true && !closed && row.cancellationRequestedAt === null
        && !['cancelled', 'expired'].includes(row.state)
        && row.expectedBytes <= this.config.get('UPLOAD_HTTP_MAX_FILE_BYTES', { infer: true })
        && controlledUploadMimeTypes(this.config.get('UPLOAD_HTTP_VIDEO_ENABLED', { infer: true }) === true).includes(row.mimeType),
      progress, cancellationRequestedAt: row.cancellationRequestedAt?.toISOString() ?? null };
  }

  private async cancelledCopyReceipt(manager: EntityManager, row: MediaUploadGrant): Promise<MediaCleanupJob | null> {
    if (!this.closedStaging(row) || row.cancellationRequestedAt === null || row.adoptionReceiptId === null) throw new ServiceUnavailableException('Cancelled copy provenance is unavailable');
    const rows = await manager.getRepository(MediaCleanupJob).find({ where: { id: row.adoptionReceiptId, organizationId: row.organizationId }, take: 2, lock: { mode: 'pessimistic_write', onLocked: 'nowait' } });
    const receipt = rows[0] ?? null, key = 'protected/' + row.organizationId + '/' + row.adoptionReceiptId + '/source';
    if (rows.length > 1 || (receipt && (receipt.sourceKind !== 'upload-copy' || receipt.sourceId !== row.id
      || receipt.chargedBytes !== row.expectedBytes || receipt.verifiedBytes !== row.expectedBytes || receipt.verifiedSha256 !== row.finishSha256
      || receipt.inventoryBytes !== 0 || receipt.expectedRevision !== null || !Array.isArray(receipt.objectKeys)
      || receipt.objectKeys.length > 1 || receipt.objectKeys.some(value => value !== key)))) throw new ServiceUnavailableException('Cancelled copy cleanup ownership is unavailable');
    return receipt;
  }

  private assertNotCancelled(row: MediaUploadGrant): void {
    if (row.cancellationRequestedAt !== null) throw new ConflictException('Upload cancellation was requested; original ownership remains held until confirmed retirement');
  }

  private async closeUnused(manager: EntityManager, row: MediaUploadGrant, state: 'cancelled' | 'expired', now: Date): Promise<boolean> {
    if (['cancelled', 'expired'].includes(row.state)) return false;
    if (row.state !== 'reserved') throw new ConflictException('Upload transport ownership must retire before cancellation can release capacity');
    const receipt = await this.heldReceipt(manager, row);
    if (!this.pristineHold(row, receipt) || !receipt) throw new ConflictException('Upload ownership changed; its capacity must remain held');
    await manager.getRepository(MediaCleanupJob).delete({ id: receipt.id, organizationId: row.organizationId, sourceKind: 'upload-grant', sourceId: row.id });
    row.state = state; row.closedAt = now;
    await manager.getRepository(MediaUploadGrant).save(row);
    return true;
  }

  /** Atomic same-nonce preparation. Replay never renews expiry, creates another row or issues storage authority. */
  async reserve(principal: MediaUploadGrantPrincipal, input: ReserveMediaUploadGrantRequest): Promise<{ grant: MediaUploadGrantSnapshot; created: boolean }> {
    if (typeof input.clientNonce !== 'string' || !isUUID(input.clientNonce, '4')) throw new BadRequestException('Upload nonce must be a version4 UUID');
    const normalized = this.media.validateDirectUploadInput(input);
    const clientNonce = input.clientNonce.toLowerCase();
    const fingerprint = createHash('sha256').update(JSON.stringify([MEDIA_UPLOAD_GRANT_PROTOCOL, input.filename, normalized.mimeType, input.size])).digest('hex');
    return this.transaction<{ grant: MediaUploadGrantSnapshot; created: boolean }>(principal, true, async (manager, org) => {
      const repo = manager.getRepository(MediaUploadGrant);
      const previous = await repo.findOne({ where: { organizationId: org.id, createdByUserId: principal.userId, clientNonce }, lock: { mode: 'pessimistic_write', onLocked: 'nowait' } });
      const now = new Date();
      if (previous) {
        if (previous.requestFingerprint !== fingerprint) throw new ConflictException({ code: 'UPLOAD_GRANT_CONFLICT', message: 'This nonce already identifies different upload input' });
        const mutated = previous.state === 'reserved' && previous.expiresAt <= now ? await this.closeUnused(manager, previous, 'expired', now) : false;
        return { value: { grant: await this.snapshot(manager, previous), created: false }, mutated };
      }
      // The only implemented phase is pristine/no-I/O. Expiry may release that
      // phase only; a future transport phase must supply its own writer fence.
      const expired = await repo.find({ where: { organizationId: org.id, state: 'reserved', expiresAt: LessThanOrEqual(now) }, order: { expiresAt: 'ASC' }, take: this.config.get('UPLOAD_GRANT_MAX_ACTIVE', { infer: true }), lock: { mode: 'pessimistic_write', onLocked: 'nowait' } });
      for (const row of expired) await this.closeUnused(manager, row, 'expired', now);
      const active = await repo.count({ where: { organizationId: org.id, state: In(['reserved', 'creating', 'prepared', 'uncertain']), stagingClosedAt: IsNull() } });
      const retained = await repo.count({ where: { organizationId: org.id } });
      if (active >= this.config.get('UPLOAD_GRANT_MAX_ACTIVE', { infer: true }) || retained >= this.config.get('UPLOAD_GRANT_MAX_RETAINED', { infer: true })) {
        throw new HttpException({ code: 'UPLOAD_GRANT_CAPACITY', message: 'Upload preparation capacity reached; recover or cancel an existing request, or maintain retained history' }, HttpStatus.TOO_MANY_REQUESTS);
      }
      const usage = await this.media.getUsage(org.id, manager);
      if (input.size > usage.limitBytes - usage.usedBytes) throw new ForbiddenException({ code: MEDIA_ERROR_CODES.STORAGE_QUOTA_EXCEEDED, message: 'Workspace storage quota exceeded' });
      const id = randomUUID();
      const row = await repo.save(repo.create({ id, organizationId: org.id, createdByUserId: principal.userId, clientNonce,
        requestFingerprint: fingerprint, filename: input.filename, mimeType: normalized.mimeType, expectedBytes: input.size,
        generation: 1, stagingPrefix: 'uploads/' + org.id + '/' + id + '/1/', state: 'reserved', createdAt: now,
        expiresAt: new Date(now.getTime() + this.config.get('UPLOAD_GRANT_TTL_SECONDS', { infer: true }) * 1000), closedAt: null,
        transportAttemptId: null, transportReservedBytes: null, multipartUploadId: null, transportStartedAt: null, transportCreatedAt: null,
        transportOffset: 0, writeOperationId: null, writeOffset: null, writeBytes: null, writeSha256: null,
        writeStartedAt: null, writeAcknowledgedAt: null, writeETag: null,
        finishOperationId: null, finishStartedAt: null, finishAcknowledgedAt: null, finishETag: null,
        finishVersionId: null, finishSha256: null, finishVerifiedAt: null,
        adoptionReceiptId: null, adoptionStartedAt: null, adoptedContentId: null, adoptedAt: null,
        stagingCleanupReceiptId: null, stagingClosedAt: null, cancellationRequestedAt: null }));
      const jobs = manager.getRepository(MediaCleanupJob);
      await jobs.save(jobs.create({ organizationId: org.id, sourceKind: 'upload-grant', sourceId: row.id,
        objectKeys: [], chargedBytes: input.size, verifiedBytes: null, verifiedSha256: null, inventoryBytes: 0,
        expectedRevision: null, attempts: 0, nextAttemptAt: now, createdAt: now }));
      return { value: { grant: await this.snapshot(manager, row), created: true }, mutated: true };
    });
  }

  /** Internal producer admission. Commit a unique non-pristine attempt and full hold BEFORE provider I/O. */
  async beginTransport(principal: MediaUploadGrantPrincipal, id: string): Promise<{ kind: 'existing'; grant: MediaUploadGrantSnapshot } | { kind: 'create'; plan: UploadTransportCreatePlan }> {
    return this.transaction<{ kind: 'existing'; grant: MediaUploadGrantSnapshot } | { kind: 'create'; plan: UploadTransportCreatePlan }>(principal, true, async (manager, org) => {
      const repo = manager.getRepository(MediaUploadGrant);
      const row = await repo.findOne({ where: { id, organizationId: org.id, createdByUserId: principal.userId }, lock: { mode: 'pessimistic_write', onLocked: 'nowait' } });
      if (!row) throw new NotFoundException('Upload reservation not found for this account and workspace');
      if (row.cancellationRequestedAt !== null || ['prepared', 'cancelled', 'expired'].includes(row.state)) return { value: { kind: 'existing', grant: await this.snapshot(manager, row) }, mutated: false };
      if (row.state !== 'reserved') throw new ConflictException('Upload creation is already in progress or unconfirmed; read the original grant');
      const now = new Date();
      if (row.expiresAt <= now) {
        await this.closeUnused(manager, row, 'expired', now);
        return { value: { kind: 'existing', grant: await this.snapshot(manager, row) }, mutated: true };
      }
      const receipt = await this.heldReceipt(manager, row);
      if (!receipt || !this.pristineHold(row, receipt)) throw new ConflictException('Upload reservation ownership changed');
      const reservedBytes = transportReservationBytes(row.expectedBytes, this.config.get('UPLOAD_TRANSPORT_METADATA_BYTES', { infer: true }));
      const usage = await this.media.getUsage(org.id, manager);
      if (reservedBytes - row.expectedBytes > usage.limitBytes - usage.usedBytes) throw new ForbiddenException({ code: MEDIA_ERROR_CODES.STORAGE_QUOTA_EXCEEDED, message: 'Workspace storage quota cannot hold upload overlap and metadata' });
      row.state = 'creating'; row.transportAttemptId = randomUUID(); row.transportReservedBytes = reservedBytes; row.transportStartedAt = now;
      receipt.sourceKind = 'upload-transport'; receipt.objectKeys = this.transportKeys(row); receipt.chargedBytes = reservedBytes;
      await manager.getRepository(MediaCleanupJob).save(receipt); await repo.save(row);
      return { value: { kind: 'create', plan: { orgId: org.id, userId: principal.userId, grantId: row.id, generation: row.generation,
        attemptId: row.transportAttemptId, key: row.stagingPrefix + 'source', expectedBytes: row.expectedBytes, mimeType: row.mimeType, reservedBytes } }, mutated: true };
    });
  }

  private async transportRow(manager: EntityManager, principal: MediaUploadGrantPrincipal, plan: UploadTransportCreatePlan): Promise<MediaUploadGrant> {
    const row = await manager.getRepository(MediaUploadGrant).findOne({ where: { id: plan.grantId, organizationId: principal.orgId, createdByUserId: principal.userId }, lock: { mode: 'pessimistic_write', onLocked: 'nowait' } });
    if (!row || row.generation !== plan.generation || row.transportAttemptId !== plan.attemptId
      || row.stagingPrefix + 'source' !== plan.key || row.expectedBytes !== plan.expectedBytes || row.mimeType !== plan.mimeType
      || row.transportReservedBytes !== plan.reservedBytes || plan.orgId !== row.organizationId || plan.userId !== row.createdByUserId
      || !this.transportHold(row, await this.heldReceipt(manager, row))) throw new ConflictException('Upload transport generation or ownership changed');
    return row;
  }

  /** Attach positive provider creation identity before the tus metadata object can be written. */
  async recordMultipartCreated(principal: MediaUploadGrantPrincipal, plan: UploadTransportCreatePlan, uploadId: string): Promise<void> {
    await this.transaction(principal, true, async manager => {
      const row = await this.transportRow(manager, principal, plan);
      if (row.state !== 'creating' || (row.multipartUploadId !== null && row.multipartUploadId !== uploadId)) throw new ConflictException('Upload creation identity changed');
      row.multipartUploadId = uploadId;
      await manager.getRepository(MediaUploadGrant).save(row);
      return { value: undefined, mutated: true };
    });
  }

  /** Read-only provider recovery admission: retain the same generation, attempt and capacity. */
  async beginTransportRecovery(principal: MediaUploadGrantPrincipal, id: string): Promise<{ kind: 'existing'; grant: MediaUploadGrantSnapshot } | { kind: 'inspect'; plan: UploadTransportRecoveryPlan }> {
    return this.transaction<{ kind: 'existing'; grant: MediaUploadGrantSnapshot } | { kind: 'inspect'; plan: UploadTransportRecoveryPlan }>(principal, true, async (manager, org) => {
      const row = await manager.getRepository(MediaUploadGrant).findOne({ where: { id, organizationId: org.id, createdByUserId: principal.userId }, lock: { mode: 'pessimistic_write', onLocked: 'nowait' } });
      if (!row) throw new NotFoundException('Upload reservation not found for this account and workspace');
      if (row.cancellationRequestedAt !== null || ['reserved', 'prepared', 'cancelled', 'expired'].includes(row.state)) {
        const now = new Date();
        const mutated = row.state === 'reserved' && row.expiresAt <= now ? await this.closeUnused(manager, row, 'expired', now) : false;
        return { value: { kind: 'existing' as const, grant: await this.snapshot(manager, row) }, mutated };
      }
      if (!this.transportHold(row, await this.heldReceipt(manager, row)) || row.transportReservedBytes === null || !row.transportAttemptId
        || !row.multipartUploadId || row.multipartUploadId.length > 2048 || /\p{Cc}/u.test(row.multipartUploadId)) throw new ConflictException('Upload provider identity is unconfirmed; original ownership remains held');
      const metadataBytes = row.transportReservedBytes - row.expectedBytes - Math.min(row.expectedBytes, OWNED_TUS_PART_BYTES);
      if (transportReservationBytes(row.expectedBytes, metadataBytes) !== row.transportReservedBytes) throw new ConflictException('Upload metadata reservation changed');
      return { value: { kind: 'inspect' as const, plan: { orgId: row.organizationId, userId: row.createdByUserId,
        grantId: row.id, generation: row.generation, attemptId: row.transportAttemptId, key: row.stagingPrefix + 'source',
        expectedBytes: row.expectedBytes, mimeType: row.mimeType, reservedBytes: row.transportReservedBytes,
        multipartUploadId: row.multipartUploadId, metadataBytes } }, mutated: false };
    });
  }

  /** Commit only after positive provider inspection, with fresh creator/tenant authority. */
  async markTransportRecovered(principal: MediaUploadGrantPrincipal, plan: UploadTransportRecoveryPlan): Promise<MediaUploadGrantSnapshot> {
    return this.transaction(principal, true, async manager => {
      const row = await this.transportRow(manager, principal, plan);
      if (row.multipartUploadId !== plan.multipartUploadId || transportReservationBytes(row.expectedBytes, plan.metadataBytes) !== row.transportReservedBytes) throw new ConflictException('Upload recovery identity changed');
      if (row.state === 'prepared') return { value: await this.snapshot(manager, row), mutated: false };
      if (!['creating', 'uncertain'].includes(row.state)) throw new ConflictException('Upload recovery state changed');
      row.state = 'prepared'; row.transportCreatedAt = new Date();
      await manager.getRepository(MediaUploadGrant).save(row);
      return { value: await this.snapshot(manager, row), mutated: true };
    });
  }

  /** Positive creation AND metadata ACK, followed by a fresh authority/generation fence. */
  async markTransportPrepared(principal: MediaUploadGrantPrincipal, plan: UploadTransportCreatePlan): Promise<MediaUploadGrantSnapshot> {
    return this.transaction(principal, true, async manager => {
      const row = await this.transportRow(manager, principal, plan);
      if (row.state === 'prepared') return { value: await this.snapshot(manager, row), mutated: false };
      if (row.state !== 'creating' || !row.multipartUploadId) throw new ConflictException('Upload creation acknowledgement is unavailable');
      row.state = 'prepared'; row.transportCreatedAt = new Date();
      await manager.getRepository(MediaUploadGrant).save(row);
      return { value: await this.snapshot(manager, row), mutated: true };
    });
  }

  /** A committed, non-expiring writer fence. Ambiguous writes cannot be retried or replaced. */
  async beginChunkWrite(principal: MediaUploadGrantPrincipal, id: string, operationId: string, offset: number, bytes: number, sha256: string): Promise<{ kind: 'existing'; checkpoint: UploadChunkCheckpoint } | { kind: 'write'; plan: UploadChunkWritePlan }> {
    if (!isUUID(operationId, '4') || !Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(bytes)
      || bytes < 1 || bytes > OWNED_TUS_PART_BYTES || !/^[a-f0-9]{64}$/.test(sha256)) throw new BadRequestException('Upload chunk identity is invalid');
    const normalizedOperationId = operationId.toLowerCase();
    return this.transaction<{ kind: 'existing'; checkpoint: UploadChunkCheckpoint } | { kind: 'write'; plan: UploadChunkWritePlan }>(principal, true, async (manager, org) => {
      const repo = manager.getRepository(MediaUploadGrant);
      const row = await repo.findOne({ where: { id, organizationId: org.id, createdByUserId: principal.userId }, lock: { mode: 'pessimistic_write', onLocked: 'nowait' } });
      if (!row) throw new NotFoundException('Upload reservation not found for this account and workspace');
      this.assertNotCancelled(row);
      if (row.state !== 'prepared' || !row.multipartUploadId || !row.transportAttemptId || row.transportReservedBytes === null
        || !this.transportHold(row, await this.heldReceipt(manager, row))) throw new ConflictException('Upload chunk ownership is unavailable');
      if (row.writeOperationId === normalizedOperationId) {
        if (row.writeOffset !== offset || row.writeBytes !== bytes || row.writeSha256 !== sha256) throw new ConflictException('Upload chunk operation input changed');
        if (!row.writeAcknowledgedAt || !row.writeETag || row.transportOffset !== offset + bytes) throw new ConflictException('Upload chunk outcome is unconfirmed; original writer remains held');
        return { value: { kind: 'existing', checkpoint: { operationId: normalizedOperationId, offset: row.transportOffset } }, mutated: false };
      }
      if (row.writeOperationId !== null && row.writeAcknowledgedAt === null) throw new ConflictException('Upload chunk writer remains unresolved');
      if (row.finishOperationId !== null) throw new ConflictException('Upload completion owns this transport; new chunks are refused');
      if (row.expiresAt <= new Date()) throw new ConflictException('Upload grant expired; original ownership remains held');
      if (row.transportOffset !== offset || !Number.isSafeInteger(row.transportOffset)
        || offset >= row.expectedBytes || bytes !== transportChunkBytes(row.expectedBytes, offset)
        || (offset === 0 ? row.writeETag !== null : !row.writeETag)) throw new ConflictException('Upload chunk offset or length changed');
      const metadataBytes = row.transportReservedBytes - row.expectedBytes - Math.min(row.expectedBytes, OWNED_TUS_PART_BYTES);
      if (transportReservationBytes(row.expectedBytes, metadataBytes) !== row.transportReservedBytes) throw new ConflictException('Upload metadata reservation changed');
      const previousETag = row.writeETag;
      row.writeOperationId = normalizedOperationId; row.writeOffset = offset; row.writeBytes = bytes; row.writeSha256 = sha256;
      row.writeStartedAt = new Date(); row.writeAcknowledgedAt = null; row.writeETag = null;
      await repo.save(row);
      return { value: { kind: 'write', plan: { orgId: org.id, userId: principal.userId, grantId: row.id, generation: row.generation,
        attemptId: row.transportAttemptId, key: row.stagingPrefix + 'source', expectedBytes: row.expectedBytes, mimeType: row.mimeType,
        reservedBytes: row.transportReservedBytes, multipartUploadId: row.multipartUploadId, metadataBytes,
        operationId: normalizedOperationId, offset, bytes, sha256, previousETag } }, mutated: true };
    });
  }

  /** Positive provider ACK plus a fresh authority/operation fence advances the original offset. */
  async acknowledgeChunkWrite(principal: MediaUploadGrantPrincipal, plan: UploadChunkWritePlan, etag: string): Promise<UploadChunkCheckpoint> {
    if (typeof etag !== 'string' || etag.length < 1 || etag.length > 1024 || /\p{Cc}/u.test(etag)) throw new ConflictException('Upload chunk acknowledgement is unavailable');
    return this.transaction(principal, true, async manager => {
      const row = await this.transportRow(manager, principal, plan);
      if (row.state !== 'prepared' || row.multipartUploadId !== plan.multipartUploadId || row.writeOperationId !== plan.operationId
        || row.writeOffset !== plan.offset || row.writeBytes !== plan.bytes || row.writeSha256 !== plan.sha256) throw new ConflictException('Upload chunk writer identity changed');
      if (row.writeAcknowledgedAt !== null) {
        if (row.writeETag !== etag || row.transportOffset !== plan.offset + plan.bytes) throw new ConflictException('Upload chunk checkpoint changed');
        return { value: { operationId: plan.operationId, offset: row.transportOffset }, mutated: false };
      }
      if (row.transportOffset !== plan.offset || row.writeETag !== null) throw new ConflictException('Upload chunk offset changed');
      row.transportOffset = plan.offset + plan.bytes; row.writeETag = etag; row.writeAcknowledgedAt = new Date();
      await manager.getRepository(MediaUploadGrant).save(row);
      return { value: { operationId: plan.operationId, offset: row.transportOffset }, mutated: true };
    });
  }

  /** Commit completion intent only after the last writer was positively acknowledged. */
  async beginCompletion(principal: MediaUploadGrantPrincipal, id: string, operationId: string): Promise<{ kind: 'existing'; checkpoint: UploadCompletionCheckpoint } | { kind: 'complete'; plan: UploadCompletionPlan } | { kind: 'verify'; plan: UploadCompletionPlan; identity: OwnedMultipartCompletion }> {
    if (!isUUID(operationId, '4')) throw new BadRequestException('Upload completion operation must be a version4 UUID');
    const normalized = operationId.toLowerCase();
    return this.transaction<{ kind: 'existing'; checkpoint: UploadCompletionCheckpoint } | { kind: 'complete'; plan: UploadCompletionPlan } | { kind: 'verify'; plan: UploadCompletionPlan; identity: OwnedMultipartCompletion }>(principal, true, async (manager, org) => {
      const repo = manager.getRepository(MediaUploadGrant);
      const row = await repo.findOne({ where: { id, organizationId: org.id, createdByUserId: principal.userId }, lock: { mode: 'pessimistic_write', onLocked: 'nowait' } });
      if (!row) throw new NotFoundException('Upload reservation not found for this account and workspace');
      this.assertNotCancelled(row);
      if (row.state !== 'prepared' || !row.multipartUploadId || !row.transportAttemptId || row.transportReservedBytes === null
        || row.transportOffset !== row.expectedBytes || !row.writeOperationId || !row.writeAcknowledgedAt || !row.writeETag
        || !this.transportHold(row, await this.heldReceipt(manager, row))) throw new ConflictException('Upload completion requires acknowledged bytes and exact ownership');
      const metadataBytes = row.transportReservedBytes - row.expectedBytes - Math.min(row.expectedBytes, OWNED_TUS_PART_BYTES);
      if (transportReservationBytes(row.expectedBytes, metadataBytes) !== row.transportReservedBytes) throw new ConflictException('Upload completion reservation changed');
      const plan: UploadCompletionPlan = { orgId: org.id, userId: principal.userId, grantId: row.id, generation: row.generation,
        attemptId: row.transportAttemptId, key: row.stagingPrefix + 'source', expectedBytes: row.expectedBytes, mimeType: row.mimeType,
        reservedBytes: row.transportReservedBytes, multipartUploadId: row.multipartUploadId, metadataBytes,
        operationId: normalized, lastETag: row.writeETag };
      if (row.finishOperationId !== null) {
        if (row.finishOperationId !== normalized) throw new ConflictException('Original upload completion attempt must be retained');
        if (!row.finishAcknowledgedAt || !row.finishETag) throw new ConflictException('Upload completion is unconfirmed; no repeat completion is permitted');
        if (row.finishVerifiedAt && row.finishSha256) return { value: { kind: 'existing', checkpoint: { operationId: normalized, sha256: row.finishSha256, contentLength: row.expectedBytes } }, mutated: false };
        return { value: { kind: 'verify', plan, identity: { etag: row.finishETag, versionId: row.finishVersionId } }, mutated: false };
      }
      if (row.expiresAt <= new Date()) throw new ConflictException('Upload grant expired; completion ownership remains held');
      row.finishOperationId = normalized; row.finishStartedAt = new Date();
      await repo.save(row);
      return { value: { kind: 'complete', plan }, mutated: true };
    });
  }

  private async completionRow(manager: EntityManager, principal: MediaUploadGrantPrincipal, plan: UploadCompletionPlan): Promise<MediaUploadGrant> {
    const row = await this.transportRow(manager, principal, plan);
    if (row.state !== 'prepared' || row.multipartUploadId !== plan.multipartUploadId || row.finishOperationId !== plan.operationId
      || !row.finishStartedAt || row.transportOffset !== plan.expectedBytes || !row.writeAcknowledgedAt || row.writeETag !== plan.lastETag) throw new ConflictException('Upload completion identity changed');
    return row;
  }

  /** Durable positive SDK acknowledgement precedes any source verification read. */
  async acknowledgeCompletion(principal: MediaUploadGrantPrincipal, plan: UploadCompletionPlan, identity: OwnedMultipartCompletion): Promise<void> {
    if (typeof identity.etag !== 'string' || !identity.etag || identity.etag.length > 1024 || /\p{Cc}/u.test(identity.etag)
      || (identity.versionId !== null && (typeof identity.versionId !== 'string' || !identity.versionId || identity.versionId.length > 2048 || /\p{Cc}/u.test(identity.versionId)))) throw new ConflictException('Upload completion acknowledgement is invalid');
    await this.transaction(principal, true, async manager => {
      const row = await this.completionRow(manager, principal, plan);
      if (row.finishAcknowledgedAt !== null) {
        if (row.finishETag !== identity.etag || row.finishVersionId !== identity.versionId) throw new ConflictException('Upload completion acknowledgement changed');
        return { value: undefined, mutated: false };
      }
      row.finishAcknowledgedAt = new Date(); row.finishETag = identity.etag; row.finishVersionId = identity.versionId;
      await manager.getRepository(MediaUploadGrant).save(row);
      return { value: undefined, mutated: true };
    });
  }

  async checkpointCompletion(principal: MediaUploadGrantPrincipal, plan: UploadCompletionPlan, digest: OwnedObjectDigest, identity: OwnedMultipartCompletion): Promise<UploadCompletionCheckpoint> {
    if (!/^[a-f0-9]{64}$/.test(digest.sha256) || digest.contentLength !== plan.expectedBytes) throw new ConflictException('Upload completion digest is invalid');
    return this.transaction(principal, true, async manager => {
      const row = await this.completionRow(manager, principal, plan);
      if (!row.finishAcknowledgedAt || !row.finishETag || row.finishETag !== identity.etag || row.finishVersionId !== identity.versionId) throw new ConflictException('Upload completion acknowledgement changed before verification');
      if (row.finishVerifiedAt !== null && row.finishSha256 !== digest.sha256) throw new ConflictException('Upload verified bytes changed');
      const mutated = row.finishVerifiedAt === null;
      if (mutated) { row.finishSha256 = digest.sha256; row.finishVerifiedAt = new Date(); await manager.getRepository(MediaUploadGrant).save(row); }
      return { value: { operationId: plan.operationId, ...digest }, mutated };
    });
  }

  private async adoptedCheckpoint(manager: EntityManager, row: MediaUploadGrant): Promise<UploadGrantAdoptionCheckpoint> {
    const asset = await manager.getRepository(MediaAsset).findOne({ where: { id: row.id, organizationId: row.organizationId, uploadedByUserId: row.createdByUserId }, lock: { mode: 'pessimistic_read', onLocked: 'nowait' } });
    const blob = row.adoptedContentId ? await manager.getRepository(MediaContent).findOne({ where: { id: row.adoptedContentId, organizationId: row.organizationId }, lock: { mode: 'pessimistic_read', onLocked: 'nowait' } }) : null;
    if (!asset || !blob) throw new NotFoundException('Adopted media was removed; the original grant cannot recreate it');
    if (asset.contentId !== blob.id || asset.storageKey !== blob.storageKey || blob.sourceSha256 !== row.finishSha256
      || blob.fileSize !== row.expectedBytes || blob.mimeType !== row.mimeType || !blob.storageKey.startsWith('protected/' + row.organizationId + '/')) throw new ConflictException('Adopted media identity changed');
    return { mediaId: row.id };
  }

  private async grantCopyReceipt(manager: EntityManager, row: MediaUploadGrant): Promise<MediaCleanupJob> {
    const rows = await manager.getRepository(MediaCleanupJob).find({ where: { organizationId: row.organizationId, sourceId: row.id,
      sourceKind: In(['upload-adoption', 'upload-verified', 'upload-copy']) }, take: 2, lock: { mode: 'pessimistic_write', onLocked: 'nowait' } });
    const receipt = rows[0];
    if (rows.length !== 1 || !receipt || receipt.id !== row.adoptionReceiptId || receipt.chargedBytes !== row.expectedBytes
      || receipt.objectKeys.length !== 1 || receipt.objectKeys[0] !== 'protected/' + row.organizationId + '/' + row.adoptionReceiptId + '/source'
      || receipt.inventoryBytes !== 0 || receipt.expectedRevision !== null
      || (receipt.sourceKind === 'upload-adoption' ? receipt.verifiedSha256 !== null || receipt.verifiedBytes !== null
        : receipt.sourceKind !== 'upload-verified' || receipt.verifiedSha256 !== row.finishSha256 || receipt.verifiedBytes !== row.expectedBytes)) throw new ConflictException('Controlled protected-copy ownership is unavailable');
    return receipt;
  }

  /** Atomic overlap admission; the original full transport hold is never transferred or released here. */
  async beginAdoption(principal: MediaUploadGrantPrincipal, id: string): Promise<{ kind: 'existing'; checkpoint: UploadGrantAdoptionCheckpoint } | { kind: 'copy' | 'verify'; plan: UploadGrantAdoptionPlan }> {
    return this.transaction<{ kind: 'existing'; checkpoint: UploadGrantAdoptionCheckpoint } | { kind: 'copy' | 'verify'; plan: UploadGrantAdoptionPlan }>(principal, true, async (manager, org) => {
      const repo = manager.getRepository(MediaUploadGrant);
      const row = await repo.findOne({ where: { id, organizationId: org.id, createdByUserId: principal.userId }, lock: { mode: 'pessimistic_write', onLocked: 'nowait' } });
      if (!row) throw new NotFoundException('Upload reservation not found for this account and workspace');
      this.assertNotCancelled(row);
      if (row.stagingClosedAt !== null || row.stagingCleanupReceiptId !== null) {
        await this.closedStagingReceipt(manager, row);
        return { value: { kind: 'existing', checkpoint: await this.adoptedCheckpoint(manager, row) }, mutated: false };
      }
      if (row.state !== 'prepared' || !row.finishVerifiedAt || !row.finishSha256 || !row.finishOperationId || !row.finishETag
        || !row.transportAttemptId || !row.multipartUploadId || !row.writeETag || row.transportReservedBytes === null
        || row.transportOffset !== row.expectedBytes || !this.transportHold(row, await this.heldReceipt(manager, row))) throw new ConflictException('Upload adoption requires verified completion and exact ownership');
      if (row.adoptedAt !== null) return { value: { kind: 'existing', checkpoint: await this.adoptedCheckpoint(manager, row) }, mutated: false };
      let mutated = false;
      if (row.adoptionReceiptId === null) {
        const previousCopies = await manager.getRepository(MediaCleanupJob).find({ where: { organizationId: org.id, sourceId: row.id,
          sourceKind: In(['upload-adoption', 'upload-verified', 'upload-copy']) }, take: 1, lock: { mode: 'pessimistic_write', onLocked: 'nowait' } });
        if (previousCopies.length > 0) throw new ConflictException('Existing copy ownership must be reconciled before adoption');
        const usage = await this.media.getUsage(org.id, manager);
        if (row.expectedBytes > usage.limitBytes - usage.usedBytes) throw new ForbiddenException({ code: MEDIA_ERROR_CODES.STORAGE_QUOTA_EXCEEDED, message: 'Workspace cannot reserve protected-copy overlap' });
        row.adoptionReceiptId = randomUUID(); row.adoptionStartedAt = new Date();
        const jobs = manager.getRepository(MediaCleanupJob);
        await jobs.save(jobs.create({ id: row.adoptionReceiptId, organizationId: org.id, sourceId: row.id, sourceKind: 'upload-adoption',
          objectKeys: ['protected/' + org.id + '/' + row.adoptionReceiptId + '/source'], chargedBytes: row.expectedBytes,
          verifiedSha256: null, verifiedBytes: null, inventoryBytes: 0, expectedRevision: null, attempts: 0, nextAttemptAt: new Date() }));
        await repo.save(row); mutated = true;
      } else {
        const receipt = await this.grantCopyReceipt(manager, row);
        if (receipt.sourceKind !== 'upload-verified') throw new ConflictException('Protected copy outcome is unconfirmed; no second copy is permitted');
      }
      const metadataBytes = row.transportReservedBytes - row.expectedBytes - Math.min(row.expectedBytes, OWNED_TUS_PART_BYTES);
      if (transportReservationBytes(row.expectedBytes, metadataBytes) !== row.transportReservedBytes) throw new ConflictException('Upload adoption reservation changed');
      const plan: UploadGrantAdoptionPlan = { orgId: org.id, userId: row.createdByUserId, grantId: row.id, generation: row.generation,
        attemptId: row.transportAttemptId, key: row.stagingPrefix+'source', expectedBytes: row.expectedBytes, mimeType: row.mimeType,
        reservedBytes: row.transportReservedBytes, multipartUploadId: row.multipartUploadId, metadataBytes,
        operationId: row.finishOperationId, lastETag: row.writeETag, receiptId: row.adoptionReceiptId,
        protectedKey: 'protected/' + org.id + '/' + row.adoptionReceiptId + '/source', sha256: row.finishSha256,
        finishETag: row.finishETag, finishVersionId: row.finishVersionId };
      return { value: { kind: mutated ? 'copy' : 'verify', plan }, mutated };
    });
  }

  private async adoptionRow(manager: EntityManager, principal: MediaUploadGrantPrincipal, plan: UploadGrantAdoptionPlan): Promise<MediaUploadGrant> {
    const row = await this.completionRow(manager, principal, plan);
    if (!row.finishVerifiedAt || row.finishSha256 !== plan.sha256 || row.finishETag !== plan.finishETag || row.finishVersionId !== plan.finishVersionId
      || row.adoptionReceiptId !== plan.receiptId || !row.adoptionStartedAt
      || plan.protectedKey !== 'protected/' + row.organizationId + '/' + row.adoptionReceiptId + '/source') throw new ConflictException('Controlled adoption identity changed');
    return row;
  }

  async copyAdoption(plan: UploadGrantAdoptionPlan, signal?: AbortSignal): Promise<OwnedObjectDigest> {
    return this.media.copyControlledGrant(plan.orgId, plan.key, plan.protectedKey, plan.mimeType, plan.expectedBytes, plan.sha256, signal);
  }

  async verifyAdoption(plan: UploadGrantAdoptionPlan, signal?: AbortSignal): Promise<void> {
    await this.media.verifyControlledGrantCopy(plan.protectedKey, plan.mimeType, plan.expectedBytes, plan.sha256, signal);
  }

  async checkpointAdoption(principal: MediaUploadGrantPrincipal, plan: UploadGrantAdoptionPlan, copied: OwnedObjectDigest): Promise<void> {
    if (copied.contentLength !== plan.expectedBytes || copied.sha256 !== plan.sha256) throw new ConflictException('Protected destination does not match verified grant');
    await this.transaction(principal, true, async manager => {
      const row = await this.adoptionRow(manager, principal, plan);
      if (row.adoptedAt !== null) throw new ConflictException('Controlled media was already adopted');
      const receipt = await this.grantCopyReceipt(manager, row);
      if (receipt.sourceKind === 'upload-verified') return { value: undefined, mutated: false };
      receipt.sourceKind = 'upload-verified'; receipt.verifiedSha256 = copied.sha256; receipt.verifiedBytes = copied.contentLength;
      await manager.getRepository(MediaCleanupJob).save(receipt);
      return { value: undefined, mutated: true };
    });
  }

  async commitAdoption(principal: MediaUploadGrantPrincipal, plan: UploadGrantAdoptionPlan, signal?: AbortSignal): Promise<{ checkpoint: UploadGrantAdoptionCheckpoint; result: ProtectedUploadAdoptionResult | null }> {
    return this.transaction<{ checkpoint: UploadGrantAdoptionCheckpoint; result: ProtectedUploadAdoptionResult | null }>(principal, true, async manager => {
      const row = await this.adoptionRow(manager, principal, plan);
      this.assertNotCancelled(row);
      if (row.adoptedAt !== null) return { value: { checkpoint: await this.adoptedCheckpoint(manager, row), result: null }, mutated: false };
      const receipt = await this.grantCopyReceipt(manager, row);
      if (receipt.sourceKind !== 'upload-verified') throw new ConflictException('Protected copy was not durably verified');
      const result = await this.media.adoptControlledGrantEntry(manager, row, receipt, signal);
      const staging = await this.heldReceipt(manager, row);
      if (!staging || !this.transportHold(row, staging) || !row.transportAttemptId) throw new ConflictException('Upload staging ownership changed before adoption');
      row.adoptedAt = new Date(); row.adoptedContentId = result.blob.id;
      row.stagingClosedAt = row.adoptedAt; row.stagingCleanupReceiptId = staging.id;
      // A distinct attempt identity avoids the existing unused protected-copy
      // receipt's unique (kind, source) key. This full charge survives partial cleanup.
      staging.sourceKind = 'upload-copy'; staging.sourceId = row.transportAttemptId;
      staging.attempts = 0; staging.nextAttemptAt = row.stagingClosedAt;
      await manager.getRepository(MediaCleanupJob).save(staging);
      await manager.getRepository(MediaUploadGrant).save(row);
      return { value: { checkpoint: { mediaId: row.id }, result }, mutated: true };
    });
  }

  async publishAdoption(orgId: string, result: ProtectedUploadAdoptionResult): Promise<void> {
    await this.media.publishProtectedAdoption(orgId, result);
  }

  /** Only positive creation/write/finish/copy acknowledgements make a cancelled owner quiescent. */
  private async cancellationRetirementPlan(manager: EntityManager, row: MediaUploadGrant): Promise<UploadCancellationRetirementPlan | null> {
    const staging = await this.heldReceipt(manager, row);
    if (!this.transportHold(row, staging) || !staging || row.cancellationRequestedAt === null) throw new ConflictException('Cancellation ownership is unavailable; capacity retained');
    if (row.state !== 'prepared' || row.multipartUploadId === null || row.transportCreatedAt === null
      || row.transportAttemptId === null || row.transportReservedBytes === null || row.adoptedAt !== null || row.adoptedContentId !== null
      || (row.writeOperationId !== null && row.writeAcknowledgedAt === null)
      || (row.finishOperationId !== null && (row.finishAcknowledgedAt === null || row.finishVerifiedAt === null || row.finishETag === null || row.finishSha256 === null))) return null;
    if (row.adoptionReceiptId !== null && (await this.grantCopyReceipt(manager, row)).sourceKind !== 'upload-verified') return null;
    const metadataBytes = row.transportReservedBytes - row.expectedBytes - Math.min(row.expectedBytes, OWNED_TUS_PART_BYTES);
    if (transportReservationBytes(row.expectedBytes, metadataBytes) !== row.transportReservedBytes) throw new ConflictException('Cancelled upload reservation changed');
    return { orgId: row.organizationId, userId: row.createdByUserId, grantId: row.id, generation: row.generation,
      attemptId: row.transportAttemptId, key: row.stagingPrefix + 'source', expectedBytes: row.expectedBytes, mimeType: row.mimeType,
      reservedBytes: row.transportReservedBytes, multipartUploadId: row.multipartUploadId, metadataBytes,
      cancellationRequestedAt: row.cancellationRequestedAt.toISOString(), stagingReceiptId: staging.id, copyReceiptId: row.adoptionReceiptId,
      writeOperationId: row.writeOperationId, finishOperationId: row.finishOperationId,
      completed: row.finishOperationId !== null ? { etag: row.finishETag!, versionId: row.finishVersionId, sha256: row.finishSha256! } : null };
  }

  async beginCancellationRetirement(principal: MediaUploadGrantPrincipal, id: string): Promise<CancellationRetirementAdmission> {
    return this.transaction<CancellationRetirementAdmission>(principal, true, async (manager, org) => {
      const row = await manager.getRepository(MediaUploadGrant).findOne({ where: { id, organizationId: org.id, createdByUserId: principal.userId }, lock: { mode: 'pessimistic_write', onLocked: 'nowait' } });
      if (!row) throw new NotFoundException('Upload reservation not found for this account and workspace');
      if (row.cancellationRequestedAt === null || row.stagingClosedAt !== null) return { value: { kind: 'existing', grant: await this.snapshot(manager, row) }, mutated: false };
      // Creation has one final metadata PUT and no later provider mutations.
      // Reuse positive empty-creation readback only with the original ACKed MPU.
      // No part/completion/copy operation can have been admitted in these states.
      if (['creating', 'uncertain'].includes(row.state) && row.transportCreatedAt === null && row.multipartUploadId !== null
        && row.transportAttemptId !== null && row.transportReservedBytes !== null && row.transportOffset === 0
        && row.writeOperationId === null && row.finishOperationId === null && row.adoptionReceiptId === null
        && this.transportHold(row, await this.heldReceipt(manager, row))) {
        const metadataBytes = row.transportReservedBytes - row.expectedBytes - Math.min(row.expectedBytes, OWNED_TUS_PART_BYTES);
        if (transportReservationBytes(row.expectedBytes, metadataBytes) !== row.transportReservedBytes
          || !row.multipartUploadId || row.multipartUploadId.length > 2048 || /\p{Cc}/u.test(row.multipartUploadId)) throw new ConflictException('Cancelled creation identity changed');
        return { value: { kind: 'inspect-creation', plan: { orgId: org.id, userId: row.createdByUserId, grantId: row.id,
          generation: row.generation, attemptId: row.transportAttemptId, key: row.stagingPrefix + 'source',
          expectedBytes: row.expectedBytes, mimeType: row.mimeType, reservedBytes: row.transportReservedBytes,
          multipartUploadId: row.multipartUploadId, metadataBytes } }, mutated: false };
      }
      const plan = await this.cancellationRetirementPlan(manager, row);
      return { value: plan ? { kind: 'retire', plan } : { kind: 'existing', grant: await this.snapshot(manager, row) }, mutated: false };
    });
  }

  /** Called only after exact known-MPU closure proof. No object is deleted or charge released by this handoff. */
  async commitCancellationRetirement(principal: MediaUploadGrantPrincipal, plan: UploadCancellationRetirementPlan): Promise<MediaUploadGrantSnapshot> {
    return this.transaction(principal, true, async (manager, org) => {
      const repo = manager.getRepository(MediaUploadGrant), jobs = manager.getRepository(MediaCleanupJob);
      const row = await repo.findOne({ where: { id: plan.grantId, organizationId: org.id, createdByUserId: principal.userId }, lock: { mode: 'pessimistic_write', onLocked: 'nowait' } });
      if (!row || plan.orgId !== org.id || plan.userId !== principal.userId || row.cancellationRequestedAt?.toISOString() !== plan.cancellationRequestedAt
        || row.transportAttemptId !== plan.attemptId || row.stagingPrefix + 'source' !== plan.key
        || row.multipartUploadId !== plan.multipartUploadId || row.adoptionReceiptId !== plan.copyReceiptId) throw new ConflictException('Cancelled upload identity changed');
      if (row.stagingClosedAt !== null) return { value: await this.snapshot(manager, row), mutated: false };
      const current = await this.cancellationRetirementPlan(manager, row);
      if (!current || JSON.stringify(current) !== JSON.stringify(plan)) throw new ConflictException('Cancelled upload operation identity changed');
      const staging = await this.heldReceipt(manager, row);
      if (!staging || staging.id !== plan.stagingReceiptId) throw new ConflictException('Cancelled staging ownership changed');
      const closedAt = new Date();
      staging.sourceKind = 'upload-copy'; staging.sourceId = plan.attemptId; staging.attempts = 0; staging.nextAttemptAt = closedAt;
      await jobs.save(staging);
      if (row.adoptionReceiptId !== null) {
        const copy = await this.grantCopyReceipt(manager, row);
        if (copy.sourceKind !== 'upload-verified') throw new ConflictException('Cancelled copy remains unconfirmed');
        copy.sourceKind = 'upload-copy'; copy.attempts = 0; copy.nextAttemptAt = closedAt;
        await jobs.save(copy);
      }
      row.stagingClosedAt = closedAt; row.stagingCleanupReceiptId = staging.id;
      await repo.save(row);
      return { value: await this.snapshot(manager, row), mutated: true };
    });
  }

  /** Bookkeeping never converts a known positive prepared checkpoint back to uncertainty. */
  async noteUncertainTransport(principal: MediaUploadGrantPrincipal, plan: UploadTransportCreatePlan): Promise<void> {
    await this.transaction(principal, false, async manager => {
      const row = await this.transportRow(manager, principal, plan);
      if (row.state === 'prepared' || row.state === 'uncertain') return { value: undefined, mutated: false };
      if (row.state !== 'creating') throw new ConflictException('Upload creation state changed');
      row.state = 'uncertain'; await manager.getRepository(MediaUploadGrant).save(row);
      return { value: undefined, mutated: true };
    });
  }

  /** Fresh creator/tenant lookup. A missing nonce never manufactures a reservation. */
  async read(principal: MediaUploadGrantPrincipal, selector: { id: string } | { clientNonce: string }, requireMutation = false): Promise<MediaUploadGrantSnapshot> {
    return this.transaction(principal, requireMutation, async (manager, org) => {
      const row = await manager.getRepository(MediaUploadGrant).findOne({ where: { ...selector, organizationId: org.id, createdByUserId: principal.userId }, lock: { mode: 'pessimistic_write', onLocked: 'nowait' } });
      if (!row) throw new NotFoundException('Upload reservation not found for this account and workspace');
      const now = new Date();
      const mutated = row.state === 'reserved' && row.expiresAt <= now ? await this.closeUnused(manager, row, 'expired', now) : false;
      return { value: await this.snapshot(manager, row), mutated };
    });
  }

  /** Stop new operations durably; physical writers/bytes remain charged until a proved retirement. */
  async cancel(principal: MediaUploadGrantPrincipal, id: string): Promise<MediaUploadGrantSnapshot> {
    return this.transaction(principal, true, async (manager, org) => {
      const row = await manager.getRepository(MediaUploadGrant).findOne({ where: { id, organizationId: org.id, createdByUserId: principal.userId }, lock: { mode: 'pessimistic_write', onLocked: 'nowait' } });
      if (!row) throw new NotFoundException('Upload reservation not found for this account and workspace');
      const now = new Date();
      if (row.adoptedAt !== null) throw new ConflictException('Upload was already adopted; remove its library entry explicitly');
      if (row.cancellationRequestedAt !== null) return { value: await this.snapshot(manager, row), mutated: false };
      if (['creating', 'prepared', 'uncertain'].includes(row.state)) {
        if (!this.transportHold(row, await this.heldReceipt(manager, row))) throw new ConflictException('Upload cancellation ownership is unavailable; capacity retained');
        row.cancellationRequestedAt = now;
        await manager.getRepository(MediaUploadGrant).save(row);
        return { value: await this.snapshot(manager, row), mutated: true };
      }
      const mutated = await this.closeUnused(manager, row, row.expiresAt <= now ? 'expired' : 'cancelled', now);
      return { value: await this.snapshot(manager, row), mutated };
    });
  }
}
