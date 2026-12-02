import 'reflect-metadata';
import { EventEmitter } from 'node:events';
import { createServer, type Socket } from 'node:net';
import { randomUUID } from 'node:crypto';
import { Logger } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import { Queue } from 'bullmq';
import Redis from 'ioredis';
import type { DataSource, EntityManager, QueryRunner } from 'typeorm';
import type { EnvConfig } from '../../../config/app.config';
import { type MediaJobData, mediaProcessJobId } from '../../../workers/media.constants';
import { MediaProcessingDispatchService } from '../services/media-processing-dispatch.service';
import { MediaProcessingDispatch } from '../entities/media-processing-dispatch.entity';
import { MediaContent } from '../entities/media-content.entity';
import { MediaAsset } from '../entities/media-asset.entity';
import { Organization } from '../../organizations/entities/organization.entity';
import { DurableMediaProcessingDispatch1726300000000 } from '../../../migrations/1726300000000-DurableMediaProcessingDispatch';

const orgId = '11111111-1111-4111-8111-111111111111', contentId = '22222222-2222-4222-8222-222222222222', mediaId = '33333333-3333-4333-8333-333333333333';
class OwnedRedis extends EventEmitter {
  status = 'ready';
  disconnect = jest.fn(() => { this.status = 'end'; this.emit('end'); });
}
class TestDispatch extends MediaProcessingDispatchService {
  fixtureQueue!: Queue<MediaJobData>;
  protected openQueue(): Queue<MediaJobData> { return this.fixtureQueue; }
}

function fixture() {
  let row: MediaProcessingDispatch | null = Object.assign(new MediaProcessingDispatch(), { contentId, organizationId: orgId, state: 'pending', attempts: 0, attemptToken: null, lastReason: null, nextAttemptAt: new Date(0) });
  const blob = Object.assign(new MediaContent(), { id: contentId, organizationId: orgId, status: 'processing', sourceSha256: 'a'.repeat(64), storageKey: 'protected/'+orgId+'/owned/source', mimeType: 'image/png', isImmutable: false });
  const controls = { suspended: false, entry: true, org: true, skipLock: false, failCommit: 0, transaction: 0, publishing: false, enqueueFailure: false, stalledLookup: false };
  let activeTransaction = false, releaseLookup: ((value: undefined) => void) | undefined;
  const jobs = new Map<string, { name: string; data: MediaJobData; state: string }>(), clients: OwnedRedis[] = [];
  const values: Record<string, unknown> = { BACKGROUND_SCHEDULERS_ENABLED: false, MEDIA_DISPATCH_INTERVAL_MS: 1000, MEDIA_DISPATCH_BATCH_SIZE: 2, MEDIA_DISPATCH_IO_TIMEOUT_MS: 100, MEDIA_DISPATCH_MAX_ATTEMPTS: 3, MEDIA_DISPATCH_RETRY_BASE_MS: 1000, MEDIA_DISPATCH_RETRY_MAX_MS: 60000 };
  const config = { get: (key: string) => values[key] } as unknown as ConfigService<EnvConfig, true>;
  const scoped = (where: Record<string, unknown>): boolean => where.organizationId === orgId && (where.contentId === contentId || where.id === contentId);
  const repo = {
    find: async () => row && row.nextAttemptAt.getTime() <= Date.now() ? [{ ...row }] : [],
    findOne: async ({ where }: { where: Record<string, unknown> }) => { expect(Object.hasOwn(where,'organizationId')).toBe(true); return !controls.skipLock && scoped(where) && row ? structuredClone(row) : null; },
    save: async (value: MediaProcessingDispatch) => { row = structuredClone(value); return value; },
    delete: async (where: Record<string, unknown>) => { expect(scoped(where)).toBe(true); row = null; return { affected: 1 }; },
  };
  const manager = { getRepository(target: unknown): unknown {
    if (target === MediaProcessingDispatch) return repo;
    if (target === MediaContent) return { findOne: async ({ where }: { where: Record<string, unknown> }) => scoped(where) ? blob : null };
    if (target === Organization) return { findOne: async ({ where }: { where: { id: string } }) => controls.org && where.id === orgId ? { id: orgId, suspendedAt: controls.suspended ? new Date() : null } : null };
    if (target === MediaAsset) return { findOne: async ({ where }: { where: Record<string, unknown> }) => controls.entry && scoped(where) ? { id: mediaId } : null };
    throw new Error('Unexpected processing fixture repository');
  } } as unknown as EntityManager;
  const source = { getRepository: () => repo, transaction: async (work: (manager: EntityManager) => Promise<unknown>) => {
    const before = structuredClone(row); controls.transaction++; activeTransaction = true;
    try { const result = await work(manager); if (controls.failCommit === controls.transaction) throw new Error('Owned commit failure'); return result; }
    catch (error: unknown) { row = before; throw error; } finally { activeTransaction = false; }
  } } as unknown as DataSource;
  const parent = new EventEmitter() as EventEmitter & { status: string; duplicate: jest.Mock };
  parent.status = 'ready'; parent.duplicate = jest.fn(() => { const client = new OwnedRedis(); clients.push(client); return client; });
  const queue = new EventEmitter() as EventEmitter & { getJob: jest.Mock; add: jest.Mock; close: jest.Mock };
  queue.getJob = jest.fn(async (id: string) => {
    expect(activeTransaction).toBe(false); expect(row?.attemptToken).toBeTruthy(); controls.publishing = true;
    if (controls.stalledLookup) return new Promise<undefined>(resolve => { releaseLookup = resolve; });
    const existing = jobs.get(id); return existing ? { name: existing.name, data: existing.data, getState: async () => existing.state } : undefined;
  });
  queue.add = jest.fn(async (name: string, data: MediaJobData, options: { jobId: string }) => {
    expect(activeTransaction).toBe(false); expect(row?.attempts).toBeGreaterThan(0); expect(row?.attemptToken).toBeTruthy();
    if (controls.enqueueFailure) throw new Error('owned_private_queue_diagnostic');
    if (!jobs.has(options.jobId)) jobs.set(options.jobId, { name, data, state: 'waiting' }); return { id: options.jobId };
  });
  queue.close = jest.fn(async () => undefined);
  const makeService = () => { const service = new TestDispatch(source, config, { opts: {}, defaultJobOptions: {} } as Queue<MediaJobData>, parent as unknown as Redis); service.fixtureQueue = queue as unknown as Queue<MediaJobData>; return service; };
  return { makeService, service: makeService(), source, config, values, controls, jobs, clients, parent, queue, blob, get row() { return row; },
    due() { if (row) row.nextAttemptAt = new Date(0); }, replaceToken() { if (row) row.attemptToken = randomUUID(); }, release() { releaseLookup?.(undefined); } };
}

beforeEach(() => { jest.spyOn(Logger.prototype,'log').mockImplementation(() => undefined); jest.spyOn(Logger.prototype,'error').mockImplementation(() => undefined); });
afterEach(() => jest.restoreAllMocks());

describe('durable protected-media processing dispatch', () => {
  it('commits the exact attempt before Redis, uses the canonical job identity and retains ownership after ACK', async () => {
    const f = fixture(); expect(await f.service.sweep()).toBe(1);
    expect(f.jobs.size).toBe(1); expect(f.jobs.has(mediaProcessJobId(contentId))).toBe(true);
    expect(f.row).toMatchObject({ state:'awaiting-worker',attempts:1,attemptToken:null,lastReason:null });
    expect(f.clients).toHaveLength(1); expect(f.clients[0]?.status).toBe('end'); expect(f.parent.listenerCount('end')).toBe(0);
  });
  it('survives Redis failure and a new service instance without re-adopting the file', async () => {
    const f=fixture(); f.controls.enqueueFailure=true; await f.service.sweep();
    expect(f.row).toMatchObject({state:'pending',attempts:1,lastReason:'queue-unavailable'}); expect(f.jobs.size).toBe(0);
    f.controls.enqueueFailure=false; f.due(); await f.makeService().sweep(); expect(f.jobs.size).toBe(1); expect(f.row?.state).toBe('awaiting-worker');
    expect(JSON.stringify((Logger.prototype.error as jest.Mock).mock.calls)).not.toContain('owned_private_queue_diagnostic');
  });
  it('recovers a lost SQL settlement after positive enqueue without creating a second job', async () => {
    const f=fixture(); f.controls.failCommit=2; await f.service.sweep(); expect(f.jobs.size).toBe(1); expect(f.row?.attemptToken).toBeTruthy();
    f.controls.failCommit=0; f.due(); await f.makeService().sweep(); expect(f.jobs.size).toBe(1); expect(f.queue.add).toHaveBeenCalledTimes(1); expect(f.row?.state).toBe('awaiting-worker');
  });
  it('does no Redis work after an uncommitted claim or a competing row lock', async () => {
    const f=fixture(); f.controls.failCommit=1; await f.service.sweep(); expect(f.queue.getJob).not.toHaveBeenCalled(); expect(f.row?.attempts).toBe(0);
    f.controls.failCommit=0; f.controls.skipLock=true; await f.service.sweep(); expect(f.queue.getJob).not.toHaveBeenCalled();
  });
  it('keeps active jobs without duplicate enqueue or spending another dispatch attempt', async () => {
    const f=fixture(); await f.service.sweep(); for(let i=0;i<5;i++){f.due(); await f.makeService().sweep();}
    expect(f.queue.add).toHaveBeenCalledTimes(1); expect(f.row?.attempts).toBe(1);
  });
  it('redelivers a job lost from Redis using the same blob job identity', async () => {
    const f=fixture(); await f.service.sweep(); f.jobs.clear(); f.due(); await f.makeService().sweep();
    expect(f.jobs.size).toBe(1); expect(f.row?.attempts).toBe(2);
  });
  it.each(['ready','failed'] as const)('retires only the SQL delivery record after confirmed blob %s', async status => {
    const f=fixture(); await f.service.sweep(); f.blob.status=status; f.due(); await f.service.sweep(); expect(f.row).toBeNull(); expect(f.blob.storageKey).toContain('protected/'); expect(f.queue.add).toHaveBeenCalledTimes(1);
  });
  it('stops autonomous retry after its finite budget while late worker completion still retires the record', async () => {
    const f=fixture(); f.controls.enqueueFailure=true; for(let i=0;i<6;i++){f.due(); await f.service.sweep();}
    expect(f.row).toMatchObject({state:'blocked',attempts:3,attemptToken:null}); expect(f.queue.add).toHaveBeenCalledTimes(3);
    f.blob.status='ready'; f.due(); await f.service.sweep(); expect(f.row).toBeNull();
  });
  it.each(['failed','completed','conflict'])('retains a blocked record for an existing %s job without rewriting it', async mode => {
    const f=fixture(); await f.service.sweep(); const job=f.jobs.get(mediaProcessJobId(contentId)); if(!job)throw new Error('Missing fixture job');
    if(mode==='conflict')job.data.organizationId='foreign';else job.state=mode;
    f.due(); await f.service.sweep(); expect(f.row?.state).toBe('blocked'); expect(f.queue.add).toHaveBeenCalledTimes(1);
  });
  it('does no Redis work for suspended, missing or invalid content authority', async () => {
    const f=fixture(); f.controls.suspended=true; await f.service.sweep(); expect(f.row?.attempts).toBe(0); expect(f.queue.getJob).not.toHaveBeenCalled();
    f.controls.suspended=false; f.controls.org=false; f.due(); await f.service.sweep(); expect(f.row?.state).toBe('blocked'); expect(f.queue.getJob).not.toHaveBeenCalled();
  });
  it('retires unreferenced delivery without touching its protected content', async () => {
    const f=fixture(); f.controls.entry=false; await f.service.sweep(); expect(f.row).toBeNull(); expect(f.blob.status).toBe('processing'); expect(f.queue.getJob).not.toHaveBeenCalled();
  });
  it('fences a late acknowledgement from a replaced attempt', async () => {
    const f=fixture(); f.controls.stalledLookup=true; const work=f.service.sweep();
    while(!f.controls.publishing)await new Promise(resolve=>setImmediate(resolve)); f.replaceToken(); const token=f.row?.attemptToken; f.release(); await work;
    expect(f.row?.attemptToken).toBe(token); expect(f.row?.state).toBe('pending');
  });
  it('closes timed-out lookup and never enqueues when its late result arrives', async () => {
    const f=fixture(); f.controls.stalledLookup=true; await f.service.sweep(); expect(f.row?.lastReason).toBe('queue-unavailable');
    f.release(); await new Promise(resolve=>setImmediate(resolve)); expect(f.queue.add).not.toHaveBeenCalled(); expect(f.clients[0]?.status).toBe('end');
  });
  it('uses SQL coordination during Redis outage; shutdown prevents new cycles', async () => {
    const f=fixture(); f.service.onModuleInit(); expect(await f.service.sweep()).toBe(1); f.service.onApplicationShutdown(); f.due(); expect(await f.service.sweep()).toBe(0);
  });
  it('stops creating local producers when disposal cannot be confirmed', async () => {
    const f=fixture(), stuck=new OwnedRedis(); stuck.disconnect=jest.fn(); f.parent.duplicate.mockReturnValue(stuck);
    await f.service.sweep(); expect(f.row?.lastReason).toBe('queue-unavailable'); expect(f.jobs.size).toBe(1);
    f.due(); expect(await f.service.sweep()).toBe(0); expect(f.parent.duplicate).toHaveBeenCalledTimes(1);
    stuck.status='end'; stuck.emit('end'); await f.service.onApplicationShutdown();
  });
  it('bounds a real TCP blackhole and disposes only its owned Redis duplicate', async () => {
    const sockets=new Set<Socket>(), server=createServer(socket=>{sockets.add(socket);socket.on('close',()=>sockets.delete(socket));});
    await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve)); const address=server.address(); if(!address||typeof address==='string')throw new Error('No fixture port');
    const parent=new Redis({host:'127.0.0.1',port:address.port,lazyConnect:true}), f=fixture();
    try { const duplicate=jest.spyOn(parent,'duplicate'),close=jest.spyOn(parent,'disconnect'),service=new MediaProcessingDispatchService(f.source,f.config,{} as Queue<MediaJobData>,parent),start=Date.now();
      await service.sweep(); expect(Date.now()-start).toBeLessThan(1000); expect(close).not.toHaveBeenCalled(); expect(f.row?.lastReason).toBe('queue-unavailable');
      expect(duplicate).toHaveBeenCalledWith(expect.objectContaining({maxRetriesPerRequest:0,enableOfflineQueue:false,commandTimeout:100,autoResendUnfulfilledCommands:false}));
      const owned=duplicate.mock.results[0]?.value as Redis; expect(owned.status).toBe('end'); service.onApplicationShutdown();
    } finally { parent.disconnect(); for(const socket of sockets)socket.destroy(); await new Promise<void>(resolve=>server.close(()=>resolve())); }
  });
  it('refuses schema rollback while an unresolved dispatch exists', async () => {
    const drop=jest.fn(),runner={isTransactionActive:true,query:jest.fn(async(sql:string)=>sql.startsWith('SELECT')?[{present:true}]:[]),dropTable:drop} as unknown as QueryRunner;
    await expect(new DurableMediaProcessingDispatch1726300000000().down(runner)).rejects.toThrow('preserved'); expect(drop).not.toHaveBeenCalled();
  });
});
