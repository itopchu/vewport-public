import { describe,expect,it,vi } from 'vitest';
import type { AgentOperationCancellation, AgentOperationReservation } from '@vewport/shared-types';
import { VewportAgentClient } from './client';
import { operationSnapshotSchema } from './response-schemas';

const operation:AgentOperationReservation={id:'00000000-0000-4000-8000-000000000001',clientNonce:'00000000-0000-4000-8000-000000000002',
  state:'reserved',action:'import_media',requestFingerprint:'a'.repeat(64),createdAt:'2026-11-01T12:00:00.000Z',expiresAt:'2026-11-02T12:00:00.000Z',retainedUntil:'2026-11-08T12:00:00.000Z'};
const cancelled:AgentOperationCancellation={...operation,state:'cancelled',cancelledAt:'2026-11-01T12:01:00.000Z',stagingHeld:true,retryAfterSeconds:30};

describe('explicit operation cancellation and terminal recovery',()=>{
  it('accepts original identity and bounded staging readback, including cancellation after the action deadline',()=>{
    expect(operationSnapshotSchema.parse(cancelled)).toEqual(cancelled);
    expect(operationSnapshotSchema.parse({...cancelled,cancelledAt:'2026-11-03T12:00:00.000Z',stagingHeld:false,retryAfterSeconds:0})).toHaveProperty('state','cancelled');
  });
  it.each([
    {...cancelled,cancelledAt:'2026-11-01T11:59:59.000Z'},
    {...cancelled,cancelledAt:operation.retainedUntil},
    {...cancelled,stagingHeld:false,retryAfterSeconds:30},
    {...cancelled,action:'create_design'},
    {...cancelled,result:{kind:'media'}},
    {...cancelled,retryAfterSeconds:-1},
  ])('rejects inconsistent or extra cancellation fields: %j',value=>{
    expect(operationSnapshotSchema.safeParse(value).success).toBe(false);
  });
  it('sends one bodyless cancellation POST to the exact identity, without guessing scope or deleting library content',async()=>{
    const fetchImpl=vi.fn(async()=>Response.json({success:true,data:cancelled}));
    const client=new VewportAgentClient({baseUrl:'https://api.example.invalid/v1',apiKey:'synthetic-key',fetchImpl});
    expect(await client.cancelOperation(operation.id)).toEqual(cancelled);expect(fetchImpl).toHaveBeenCalledTimes(1);
    const [url,request]=fetchImpl.mock.calls[0] as unknown as [string,RequestInit];
    expect(url).toBe('https://api.example.invalid/v1/agent/operations/'+operation.id+'/cancel');expect(request.method).toBe('POST');expect(request.body).toBeUndefined();
  });
  it.each([{...cancelled,id:operation.clientNonce},operation])('refuses a different identity or nonterminal result: %j',async result=>{
    const fetchImpl=vi.fn(async()=>Response.json({success:true,data:result}));
    const client=new VewportAgentClient({baseUrl:'https://api.example.invalid/v1',apiKey:'synthetic-key',fetchImpl});
    await expect(client.cancelOperation(operation.id)).rejects.toMatchObject({status:502,recovery:{operationId:operation.id}});
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });
  it('lost cancellation reply is uncertain and readback-directed, with no HTTP retry',async()=>{
    const fetchImpl=vi.fn(async()=>{throw new Error('Synthetic lost reply');});
    const client=new VewportAgentClient({baseUrl:'https://api.example.invalid/v1',apiKey:'synthetic-key',fetchImpl});
    await expect(client.cancelOperation(operation.id)).rejects.toMatchObject({recovery:{operationId:operation.id}});expect(fetchImpl).toHaveBeenCalledTimes(1);
  });
  it('cancelled materialization fails locally before any media/design HTTP is sent',async()=>{
    const fetchImpl=vi.fn(),client=new VewportAgentClient({baseUrl:'https://api.example.invalid/v1',apiKey:'synthetic-key',fetchImpl});
    await expect(client.materializeMedia(cancelled,{url:'https://example.invalid/image.png'})).rejects.toMatchObject({status:409,recovery:{operationId:operation.id}});
    await expect(client.materializeDesign({...cancelled,action:'create_design',stagingHeld:false,retryAfterSeconds:0},{name:'Menu',blocks:[{type:'body',text:'Soup'}]})).rejects.toMatchObject({status:409});
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});
