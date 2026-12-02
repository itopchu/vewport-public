import 'reflect-metadata';
import { FindOperator, type DataSource, type EntityManager } from 'typeorm';
import type { ConfigService } from '@nestjs/config';
import { OrgRole } from '@vewport/shared-types';
import type { EnvConfig } from '../../../config/app.config';
import type { MediaStorage } from '../../../workers/storage/media-storage.interface';
import { MediaService } from '../media.service';
import { MediaUploadGrantsService } from '../services/media-upload-grants.service';
import { MediaUploadTransportService } from '../services/media-upload-transport.service';
import { MediaUploadGrant } from '../entities/media-upload-grant.entity';
import { MediaCleanupJob } from '../entities/media-cleanup-job.entity';
import { MediaContent } from '../entities/media-content.entity';
import { MediaProcessingDispatch } from '../entities/media-processing-dispatch.entity';
import { MediaAsset } from '../entities/media-asset.entity';
import { Organization } from '../../organizations/entities/organization.entity';
import { Membership } from '../../organizations/entities/membership.entity';
import { User } from '../../users/entities/user.entity';
import { transportReservationBytes } from '../util/owned-tus-store.util';

export const adoptionPrincipal = { orgId: '11111111-1111-4111-8111-111111111111', userId: '22222222-2222-4222-8222-222222222222' };
export const adoptionGrantId = '33333333-3333-4333-8333-333333333333';
interface Lookup { where: Record<string, unknown> }
function matches(row: object, where: Record<string, unknown>): boolean {
  return Object.entries(where).every(([key, value]) => {
    const actual: unknown = Reflect.get(row, key);
    if (value instanceof FindOperator) return value.type === 'isNull' ? actual === null : value.type === 'in' && Array.isArray(value.value) && value.value.includes(actual);
    return value === actual;
  });
}

/** Repository/transaction simulation only. Native HTTP fixtures reuse it without Jest mocks. */
export function grantAdoptionFixture(storage: Pick<MediaStorage, 'copyObjectVerified' | 'verifyObjectDigest' | 'headObject'>, bytes = 128, sha256 = 'a'.repeat(64), httpProfile?: { enabled: boolean; video: boolean }) {
  const { orgId, userId } = adoptionPrincipal, id = adoptionGrantId;
  let row: MediaUploadGrant = Object.assign(new MediaUploadGrant(), {
    id, organizationId: orgId, createdByUserId: userId, clientNonce: '44444444-4444-4444-8444-444444444444', filename: 'fixture.png', mimeType: 'image/png',
    expectedBytes: bytes, generation: 1 as const, stagingPrefix: 'uploads/'+orgId+'/'+id+'/1/', state: 'prepared' as const,
    createdAt: new Date(Date.now()-5000), expiresAt: new Date(Date.now()+60000), closedAt: null,
    transportAttemptId: '55555555-5555-4555-8555-555555555555', transportReservedBytes: transportReservationBytes(bytes, 16384),
    multipartUploadId: 'synthetic-multipart', transportStartedAt: new Date(Date.now()-4000), transportCreatedAt: new Date(Date.now()-3000),
    transportOffset: bytes, writeOperationId: '66666666-6666-4666-8666-666666666666', writeOffset: 0, writeBytes: bytes,
    writeSha256: sha256, writeStartedAt: new Date(Date.now()-2500), writeAcknowledgedAt: new Date(Date.now()-2000), writeETag: '"last-part"',
    finishOperationId: '77777777-7777-4777-8777-777777777777', finishStartedAt: new Date(Date.now()-1500),
    finishAcknowledgedAt: new Date(Date.now()-1000), finishETag: '"completed"', finishVersionId: null, finishSha256: sha256, finishVerifiedAt: new Date(Date.now()-500),
    adoptionReceiptId: null, adoptionStartedAt: null, adoptedContentId: null, adoptedAt: null,
    stagingCleanupReceiptId: null, stagingClosedAt: null, cancellationRequestedAt: null,
  });
  let jobs = new Map<string, MediaCleanupJob>();
  let assets = new Map<string, MediaAsset>(), blobs = new Map<string, MediaContent>();
  let dispatches = new Map<string, MediaProcessingDispatch>();
  const raw = Object.assign(new MediaCleanupJob(), { id: '88888888-8888-4888-8888-888888888888', organizationId: orgId, sourceId: id, sourceKind: 'upload-transport' as const,
    objectKeys: [row.stagingPrefix+'source', row.stagingPrefix+'source.info', row.stagingPrefix+'source.part'], chargedBytes: row.transportReservedBytes,
    verifiedSha256: null, verifiedBytes: null, inventoryBytes: 0, expectedRevision: null });
  jobs.set(raw.id, raw);
  const controls = { member: true, role: OrgRole.EDITOR, suspended: false, limitBytes: 10_000_000,
    failStage: '' as '' | 'admission' | 'checkpoint' | 'adopt', failInsert: false, failDispatch: false, failCancel: false, failRetirement: false, queueFailure: false };
  const events: string[] = [], queue: unknown[] = [];
  let transactionActive = false;
  const manager = { getRepository(entity: unknown): unknown {
    if (entity === MediaProcessingDispatch) return {
      findOne: async (query: Lookup) => [...dispatches.values()].find(value => matches(value, query.where)) ?? null,
      insert: async (value: MediaProcessingDispatch) => {
        if (controls.failDispatch) throw new Error('Synthetic delivery intent failure');
        if (dispatches.has(value.contentId)) throw new Error('Synthetic duplicate delivery intent');
        dispatches.set(value.contentId, value); events.push('dispatch-intent'); return { identifiers: [{ contentId: value.contentId }] };
      },
    };
    if (entity === Organization) return { findOne: async (query: Lookup) => query.where['id'] === orgId ? { id: orgId, suspendedAt: controls.suspended ? new Date() : null } : null };
    if (entity === Membership) return { findOne: async (query: Lookup) => controls.member && query.where['organizationId'] === orgId && query.where['userId'] === userId ? { role: controls.role } : null };
    if (entity === User) return { findOne: async () => ({ disabledAt: null, deletedAt: null, emailVerified: true, mustSetPassword: false }) };
    if (entity === MediaUploadGrant) return {
      findOne: async (query: Lookup) => matches(row, query.where) ? row : null,
      save: async (value: MediaUploadGrant) => { row = value; events.push('grant-save'); return value; },
    };
    if (entity === MediaCleanupJob) return {
      find: async (query: Lookup) => [...jobs.values()].filter(value => matches(value, query.where)),
      create: (value: Partial<MediaCleanupJob>) => Object.assign(new MediaCleanupJob(), value),
      save: async (value: MediaCleanupJob) => { jobs.set(value.id, value); events.push('journal-'+value.sourceKind); return value; },
      delete: async (criteria: Record<string, unknown>) => {
        const values = [...jobs.values()].filter(value => matches(value, criteria)); values.forEach(value => jobs.delete(value.id));
        events.push('journal-delete'); return { affected: values.length };
      },
    };
    if (entity === MediaContent) return {
      findOne: async (query: Lookup) => [...blobs.values()].find(value => matches(value, query.where)) ?? null,
      create: (value: Partial<MediaContent>) => Object.assign(new MediaContent(), value),
      save: async (value: MediaContent) => { blobs.set(value.id, value); events.push('blob-save'); return value; },
      update: async (criteria: Record<string, unknown>, update: Partial<MediaContent>) => {
        const values = [...blobs.values()].filter(value => matches(value, criteria)); values.forEach(value => Object.assign(value, update)); return { affected: values.length };
      },
    };
    if (entity === MediaAsset) return {
      findOne: async (query: Lookup) => [...assets.values()].find(value => matches(value, query.where)) ?? null,
      create: (value: Partial<MediaAsset>) => Object.assign(new MediaAsset(), value),
      insert: async (value: MediaAsset) => {
        if (controls.failInsert || assets.has(value.id)) throw new Error('Synthetic entry insert conflict');
        assets.set(value.id, value); events.push('entry-insert'); return { identifiers: [{ id: value.id }] };
      },
    };
    throw new Error('Unexpected adoption repository');
  } } as unknown as EntityManager;
  const source = { transaction: async (work: (manager: EntityManager) => Promise<unknown>) => {
    const before = structuredClone({ row, jobs: [...jobs], assets: [...assets], blobs: [...blobs], dispatches: [...dispatches] });
    transactionActive = true;
    try {
      const result = await work(manager);
      if (controls.failCancel && row.cancellationRequestedAt !== null) { controls.failCancel = false; throw new Error('Synthetic cancellation commit failure'); }
      if (controls.failRetirement && row.stagingClosedAt !== null) { controls.failRetirement = false; throw new Error('Synthetic retirement commit failure'); }
      const stage = row.adoptedAt ? 'adopt' : [...jobs.values()].some(value => value.sourceKind === 'upload-verified') ? 'checkpoint'
        : row.adoptionReceiptId ? 'admission' : '';
      if (stage && controls.failStage === stage) { controls.failStage = ''; throw new Error('Synthetic adoption commit failure'); }
      events.push('commit'); return result;
    } catch (error: unknown) {
      row = before.row; jobs = new Map(before.jobs); assets = new Map(before.assets); blobs = new Map(before.blobs); dispatches = new Map(before.dispatches); events.push('rollback'); throw error;
    } finally { transactionActive = false; }
  } } as unknown as DataSource;
  const config = { get: (key: string) => {
    if (key === 'UPLOAD_HTTP_ENABLED') return httpProfile?.enabled ?? false;
    if (key === 'UPLOAD_HTTP_VIDEO_ENABLED') return httpProfile?.video ?? false;
    if (key === 'UPLOAD_HTTP_MAX_FILE_BYTES') return 52_428_800;
    if (key === 'UPLOAD_TRANSPORT_LOCAL_CONCURRENCY') return 1;
    if (key === 'MEDIA_CLEANUP_IO_TIMEOUT_MS') return 1000;
    if (key === 'UPLOAD_TRANSPORT_TIMEOUT_MS') return 1000;
    if (key === 'UPLOAD_TRANSPORT_METADATA_BYTES') return 16384;
    if (key === 'STORAGE_BUCKET') return 'fixture-bucket';
    if (key === 'STORAGE_REGION') return 'us-east-1';
    if (key === 'STORAGE_DRIVER') return 'minio';
    if (key === 'STORAGE_FORCE_PATH_STYLE') return true;
    if (key === 'STORAGE_ENDPOINT') return 'http://unused.fixture.invalid';
    if (key === 'STORAGE_ACCESS_KEY' || key === 'STORAGE_SECRET_KEY') return 'synthetic-fixture';
    throw new Error('Unexpected adoption fixture configuration');
  } } as unknown as ConfigService<EnvConfig, true>;
  const queueAdapter = { add: async (_name: string, data: unknown) => { if (controls.queueFailure) throw new Error('Synthetic queue failure'); queue.push(data); } };
  // Only the protected adoption/storage paths are exercised, not a Nest bootstrap.
  const media = new MediaService({} as never, {} as never, queueAdapter as never, {} as never, storage as MediaStorage,
    {} as never, {} as never, {} as never, {} as never, {} as never, {} as never, config);
  const usedBytes = (): number => [...jobs.values()].reduce((sum, value) => sum+(value.chargedBytes ?? 0), 0) + [...blobs.values()].reduce((sum, value) => sum+value.fileSize, 0);
  // The real shared SQL accounting is unchanged and is not proved by this ledger fixture.
  media.getUsage = async () => ({ usedBytes: usedBytes(), limitBytes: controls.limitBytes, percentUsed: usedBytes()/controls.limitBytes*100 });
  const grants = new MediaUploadGrantsService(source, config, media), transport = new MediaUploadTransportService(config, grants);
  return { grants, transport, media, config, controls, events, queue, usedBytes, get row() { return row; }, get jobs() { return jobs; },
    get dispatches() { return dispatches; },
    get assets() { return assets; }, get blobs() { return blobs; }, get transactionActive() { return transactionActive; } };
}
