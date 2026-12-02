import { describe,expect,it,vi } from 'vitest';
import { AgentMediaInputError, parseAgentMediaImport, serializeAgentMediaRequest, type AgentOperationReservation } from '@vewport/shared-types';
import { VewportAgentClient } from './client';
import { operationSnapshotSchema } from './response-schemas';

const operation:AgentOperationReservation={id:'00000000-0000-4000-8000-000000000001',clientNonce:'00000000-0000-4000-8000-000000000002',
  state:'reserved',action:'import_media',requestFingerprint:'a'.repeat(64),createdAt:'2026-11-01T12:00:00.000Z',expiresAt:'2026-11-02T12:00:00.000Z',retainedUntil:'2026-11-08T12:00:00.000Z'};
const completed={...operation,state:'completed' as const,completedAt:'2026-11-01T12:01:00.000Z',
  result:{kind:'media' as const,media:{id:operation.id,name:'Poster',mediaType:'image',width:100,height:50},sha256:'b'.repeat(64),sizeBytes:500}};
const input={url:'https://example.invalid/poster.png?signature=private',name:'Poster'};

describe('shared media request and original-result contract',()=>{
  it('normalizes equivalent URLs/names without changing signed query parameters',()=>{
    const first=serializeAgentMediaRequest({url:'https://EXAMPLE.invalid:443/poster.png?signature=private#first',name:' Poster '});
    expect(first).toBe(serializeAgentMediaRequest({...input,url:input.url+'#second'}));
    expect(parseAgentMediaImport({url:input.url})).toEqual({url:input.url,name:'Imported media'});
    expect(first).not.toBe(serializeAgentMediaRequest({...input,url:input.url.replace('private','changed')}));
  });
  it.each([null,[],{}, {...input,extra:true},{url:'file:///private'}, {url:'https://user:password@example.invalid/image'},
    {...input,name:'  '},{...input,name:'x'.repeat(201)},{...input,url:'https://example.invalid/'+ 'x'.repeat(2048)}])('rejects unsafe/unknown/unbounded input: %j',value=>{
    expect(()=>parseAgentMediaImport(value)).toThrow(AgentMediaInputError);
  });
  it('accepts a bounded pending state without treating it as a completion receipt',()=>{
    expect(operationSnapshotSchema.parse({...operation,state:'processing',phase:'storing',retryAfterSeconds:30})).toHaveProperty('state','processing');
    expect(operationSnapshotSchema.safeParse({...completed,result:{...completed.result,sha256:'invalid'}}).success).toBe(false);
    expect(operationSnapshotSchema.safeParse({...completed,result:{...completed.result,media:{...completed.result.media,width:null}}}).success).toBe(false);
  });
  it('posts only normalized media content to the fixed operation and checks its original identity',async()=>{
    const fetchImpl=vi.fn(async()=>Response.json({success:true,data:completed}));
    const client=new VewportAgentClient({baseUrl:'https://api.example.invalid/v1',apiKey:'synthetic-key',fetchImpl});
    expect(await client.materializeMedia(operation,{...input,name:' Poster '})).toEqual(completed);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const args=fetchImpl.mock.calls[0] as unknown as [string,RequestInit];
    expect(args[0]).toBe('https://api.example.invalid/v1/agent/operations/'+operation.id+'/media');
    expect(JSON.parse(String(args[1].body))).toEqual(input);
  });
  it('refuses a mismatched result identity/timestamp instead of accepting another creation',async()=>{
    const fetchImpl=vi.fn(async()=>Response.json({success:true,data:{...completed,createdAt:'2026-11-01T11:59:00.000Z'}}));
    const client=new VewportAgentClient({baseUrl:'https://api.example.invalid/v1',apiKey:'synthetic-key',fetchImpl});
    await expect(client.materializeMedia(operation,input)).rejects.toMatchObject({status:502,recovery:{operationId:operation.id,clientNonce:operation.clientNonce}});
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });
  it('a pending/failed response gives readback identity without automatically retrying',async()=>{
    const fetchImpl=vi.fn(async()=>Response.json({success:false,error:{message:'Storage outcome uncertain'}},{status:409}));
    const client=new VewportAgentClient({baseUrl:'https://api.example.invalid/v1',apiKey:'synthetic-key',fetchImpl});
    await expect(client.materializeMedia(operation,input)).rejects.toMatchObject({status:409,recovery:{operationId:operation.id}});
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });
});
