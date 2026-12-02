import 'reflect-metadata';
import { BadRequestException, Logger } from '@nestjs/common';
import {
  WEBHOOK_DELIVERY_HEADER,
  WEBHOOK_DELIVERY_MAX_ATTEMPTS,
  WEBHOOK_EVENT_HEADER,
  WEBHOOK_SIGNATURE_HEADER,
  WebhookDeliveryStatus,
  WebhookEventType,
} from '@vewport/shared-types';
import type { Job } from 'bullmq';
import { WebhookDelivery } from '../../modules/webhooks/entities/webhook-delivery.entity';
import { WebhookEndpoint } from '../../modules/webhooks/entities/webhook-endpoint.entity';
import { buildWebhookBody } from '../../modules/webhooks/webhook-delivery.service';
import { computeWebhookSignature } from '../../modules/webhooks/webhook-signature.util';
import { resolvePublicAddress } from '../../common/net/resolve-public-address.util';
import { WebhookDeliveryProcessor } from '../webhook-delivery.processor';
import type { WebhookDeliveryJobData } from '../webhook-delivery.constants';
import { WEBHOOK_DELIVERY_REQUEST_TIMEOUT_MS } from '../webhook-delivery.constants';

// The DNS-resolution SSRF guard hits the real resolver; stub it so the unit
// tests are offline-deterministic. It resolves (host is public) by default —
// individual tests override it to reject when exercising the block path.
jest.mock('../../common/net/resolve-public-address.util', () => ({
  resolvePublicAddress: jest.fn(async () => ({address:'93.184.216.34',family:4})),
}));
const mockAssertHostResolvesPublic = jest.mocked(resolvePublicAddress);

/**
 * Unit tests for {@link WebhookDeliveryProcessor} — the delivery worker.
 *
 * Focus areas:
 *  - retry / attempt accounting: `attempts` tracks `attemptsMade + 1`;
 *  - status transitions: pending → succeeded (2xx),
 *    pending → pending (retryable failure mid-budget),
 *    pending → failed (final attempt exhausted);
 *  - the worker throws on failure (so BullMQ retries) and resolves on
 *    success;
 *  - the outgoing request carries the signed body + the three headers;
 *  - the body the worker signs is byte-identical to the one the
 *    producer hashed.
 */

const ORG = 'org-1';
const SECRET = 'whsec_unitsecret0123456789';

function makeEndpoint(over: Partial<WebhookEndpoint> = {}): WebhookEndpoint {
  return {
    id: 'ep-1',
    organizationId: ORG,
    url: 'https://receiver.example.com/hook',
    secret: SECRET,
    enabled: true,
    eventTypes: [WebhookEventType.SCREEN_OFFLINE],
    description: null,
    createdAt: new Date('2026-05-21T09:00:00.000Z'),
    updatedAt: new Date('2026-05-21T09:00:00.000Z'),
    organization: undefined as never,
    ...over,
  };
}

function makeDelivery(over: Partial<WebhookDelivery> = {}): WebhookDelivery {
  return {
    id: 'del-1',
    endpointId: 'ep-1',
    eventType: WebhookEventType.SCREEN_OFFLINE,
    payloadHash: 'hash',
    eventData: { screenId: 's1' },
    status: WebhookDeliveryStatus.PENDING,
    responseStatus: null,
    attempts: 0,
    lastError: null,
    createdAt: new Date('2026-05-21T09:00:00.000Z'),
    deliveredAt: null,
    endpoint: undefined as never,
    ...over,
  };
}

/** A repo stub that records the last `update` call's patch. */
function makeDeliveryRepo(row: WebhookDelivery) {
  const updates: Array<Partial<WebhookDelivery>> = [];
  return {
    updates,
    findOne: jest.fn(async (): Promise<WebhookDelivery | null> => row),
    update: jest.fn(
      async (_where: unknown, patch: Partial<WebhookDelivery>): Promise<void> => {
        updates.push(patch);
        Object.assign(row, patch);
      },
    ),
  };
}

function makeEndpointRepo(ep: WebhookEndpoint | null) {
  return {
    findOne: jest.fn(async (): Promise<WebhookEndpoint | null> => ep),
  };
}

function makeJob(
  attemptsMade: number,
  data: WebhookDeliveryJobData = { deliveryId: 'del-1' },
): Job<WebhookDeliveryJobData> {
  return { data, attemptsMade } as Job<WebhookDeliveryJobData>;
}

describe('WebhookDeliveryProcessor', () => {
  const realFetch = global.fetch;

  beforeEach(() => {
    // Default: the DNS guard treats the host as public (resolves cleanly).
    mockAssertHostResolvesPublic.mockReset();
    mockAssertHostResolvesPublic.mockResolvedValue({address:'93.184.216.34',family:4});
  });

  afterEach(() => {
    global.fetch = realFetch;
    jest.restoreAllMocks();
  });

  it('marks the delivery succeeded on a 2xx and resolves', async () => {
    const delivery = makeDelivery();
    const delRepo = makeDeliveryRepo(delivery);
    const epRepo = makeEndpointRepo(makeEndpoint());
    global.fetch = jest.fn(
      async (): Promise<Response> => ({ status: 200 }) as Response,
    );

    const processor = new WebhookDeliveryProcessor(
      delRepo as never,
      epRepo as never,
    );

    await expect(processor.process(makeJob(0))).resolves.toBeUndefined();

    const patch = delRepo.updates.at(-1);
    expect(patch?.status).toBe(WebhookDeliveryStatus.SUCCEEDED);
    expect(patch?.attempts).toBe(1);
    expect(patch?.responseStatus).toBe(200);
    expect(patch?.lastError).toBeNull();
    expect(patch?.deliveredAt).toBeInstanceOf(Date);
  });

  it('counts attempts as attemptsMade + 1', async () => {
    const delivery = makeDelivery();
    const delRepo = makeDeliveryRepo(delivery);
    const epRepo = makeEndpointRepo(makeEndpoint());
    global.fetch = jest.fn(
      async (): Promise<Response> => ({ status: 204 }) as Response,
    );
    const processor = new WebhookDeliveryProcessor(
      delRepo as never,
      epRepo as never,
    );

    // BullMQ's attemptsMade is 2 on the third run → human attempt 3.
    await processor.process(makeJob(2));
    expect(delRepo.updates.at(-1)?.attempts).toBe(3);
  });

  it('keeps the row pending and throws on a retryable (non-final) failure', async () => {
    const delivery = makeDelivery();
    const delRepo = makeDeliveryRepo(delivery);
    const epRepo = makeEndpointRepo(makeEndpoint());
    global.fetch = jest.fn(
      async (): Promise<Response> => ({ status: 500 }) as Response,
    );
    const processor = new WebhookDeliveryProcessor(
      delRepo as never,
      epRepo as never,
    );

    // attemptsMade 0 → attempt 1 of 5: not the final attempt.
    await expect(processor.process(makeJob(0))).rejects.toThrow();

    const patch = delRepo.updates.at(-1);
    // Still pending — BullMQ will retry.
    expect(patch?.status).toBe(WebhookDeliveryStatus.PENDING);
    expect(patch?.attempts).toBe(1);
    expect(patch?.responseStatus).toBe(500);
    expect(patch?.lastError).toContain('500');
  });

  it('marks the row failed and throws on the final attempt', async () => {
    const delivery = makeDelivery();
    const delRepo = makeDeliveryRepo(delivery);
    const epRepo = makeEndpointRepo(makeEndpoint());
    global.fetch = jest.fn(
      async (): Promise<Response> => ({ status: 503 }) as Response,
    );
    const processor = new WebhookDeliveryProcessor(
      delRepo as never,
      epRepo as never,
    );

    // attemptsMade = MAX-1 → attempt MAX of MAX: the final attempt.
    await expect(
      processor.process(makeJob(WEBHOOK_DELIVERY_MAX_ATTEMPTS - 1)),
    ).rejects.toThrow();

    const patch = delRepo.updates.at(-1);
    expect(patch?.status).toBe(WebhookDeliveryStatus.FAILED);
    expect(patch?.attempts).toBe(WEBHOOK_DELIVERY_MAX_ATTEMPTS);
  });

  it('records a network error as a failure with null responseStatus', async () => {
    const delivery = makeDelivery();
    const delRepo = makeDeliveryRepo(delivery);
    const epRepo = makeEndpointRepo(makeEndpoint());
    global.fetch = jest.fn(async (): Promise<Response> => {
      throw new Error('ECONNREFUSED');
    });
    const processor = new WebhookDeliveryProcessor(
      delRepo as never,
      epRepo as never,
    );

    await expect(processor.process(makeJob(0))).rejects.toThrow();

    const patch = delRepo.updates.at(-1);
    expect(patch?.responseStatus).toBeNull();
    expect(patch?.lastError).toBe('Network request failed');
    expect(patch?.status).toBe(WebhookDeliveryStatus.PENDING);
  });

  it('signs the exact body and sends the three Vewport headers', async () => {
    const delivery = makeDelivery();
    const delRepo = makeDeliveryRepo(delivery);
    const endpoint = makeEndpoint();
    const epRepo = makeEndpointRepo(endpoint);

    let capturedUrl: string | undefined;
    let capturedInit: RequestInit | undefined;
    global.fetch = jest.fn(
      async (url: string | URL | Request, init?: RequestInit): Promise<Response> => {
        capturedUrl = String(url);
        capturedInit = init;
        return { status: 200 } as Response;
      },
    );

    const processor = new WebhookDeliveryProcessor(
      delRepo as never,
      epRepo as never,
    );
    await processor.process(makeJob(0));

    expect(capturedUrl).toBe(endpoint.url);
    expect(capturedInit?.method).toBe('POST');

    const headers = new Headers(capturedInit?.headers);
    const sentBody = capturedInit?.body as string;

    // The body the worker sends must be byte-identical to the body the
    // producer would have hashed — rebuilt deterministically from the row.
    const expectedBody = buildWebhookBody(
      delivery.id,
      ORG,
      delivery.eventType,
      delivery.createdAt.toISOString(),
      delivery.eventData,
    );
    expect(sentBody).toBe(expectedBody);

    // The signature must verify against the EXACT bytes sent.
    expect(headers.get(WEBHOOK_SIGNATURE_HEADER)).toBe(
      computeWebhookSignature(sentBody, SECRET),
    );
    expect(headers.get(WEBHOOK_EVENT_HEADER)).toBe(delivery.eventType);
    expect(headers.get(WEBHOOK_DELIVERY_HEADER)).toBe(delivery.id);
  });

  it('drops the job silently when the delivery row is gone', async () => {
    const delRepo = {
      findOne: jest.fn(async (): Promise<WebhookDelivery | null> => null),
      update: jest.fn(),
    };
    const epRepo = makeEndpointRepo(makeEndpoint());
    global.fetch = jest.fn();

    const processor = new WebhookDeliveryProcessor(
      delRepo as never,
      epRepo as never,
    );
    await expect(processor.process(makeJob(0))).resolves.toBeUndefined();
    expect(global.fetch).not.toHaveBeenCalled();
    expect(delRepo.update).not.toHaveBeenCalled();
  });

  it('drops the job silently when the endpoint is gone', async () => {
    const delivery = makeDelivery();
    const delRepo = makeDeliveryRepo(delivery);
    const epRepo = makeEndpointRepo(null);
    global.fetch = jest.fn();

    const processor = new WebhookDeliveryProcessor(
      delRepo as never,
      epRepo as never,
    );
    await expect(processor.process(makeJob(0))).resolves.toBeUndefined();
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it('drops a duplicate job for an already-succeeded delivery', async () => {
    const delivery = makeDelivery({ status: WebhookDeliveryStatus.SUCCEEDED });
    const delRepo = makeDeliveryRepo(delivery);
    const epRepo = makeEndpointRepo(makeEndpoint());
    global.fetch = jest.fn();

    const processor = new WebhookDeliveryProcessor(
      delRepo as never,
      epRepo as never,
    );
    await expect(processor.process(makeJob(0))).resolves.toBeUndefined();
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it('sends redirect:manual so a 30x cannot bounce to a private host', async () => {
    const delivery = makeDelivery();
    const delRepo = makeDeliveryRepo(delivery);
    const epRepo = makeEndpointRepo(makeEndpoint());
    let capturedInit: RequestInit | undefined;
    global.fetch = jest.fn(
      async (_url: string | URL | Request, init?: RequestInit): Promise<Response> => {
        capturedInit = init;
        return { status: 200 } as Response;
      },
    );
    const processor = new WebhookDeliveryProcessor(
      delRepo as never,
      epRepo as never,
    );
    await processor.process(makeJob(0));
    expect(capturedInit?.redirect).toBe('manual');
  });

  it('SSRF: never fetches a private/loopback target and records it as failed', async () => {
    const delivery = makeDelivery();
    const delRepo = makeDeliveryRepo(delivery);
    const epRepo = makeEndpointRepo(
      makeEndpoint({ url: 'http://169.254.169.254/latest/meta-data/' }),
    );
    global.fetch = jest.fn();
    const processor = new WebhookDeliveryProcessor(
      delRepo as never,
      epRepo as never,
    );

    await expect(processor.process(makeJob(0))).rejects.toThrow();
    expect(global.fetch).not.toHaveBeenCalled();

    const patch = delRepo.updates.at(-1);
    expect(patch?.responseStatus).toBeNull();
    expect(patch?.lastError).toContain('not a public');
  });

  it('SSRF DNS guard: blocks a public-looking host that resolves to a private/metadata IP (no fetch)', async () => {
    const delivery = makeDelivery();
    const delRepo = makeDeliveryRepo(delivery);
    // A host that passes the STATIC isPublicUrl check (looks like a normal DNS
    // name) but resolves to link-local metadata — the DNS-rebind case only the
    // resolution guard can catch.
    const epRepo = makeEndpointRepo(
      makeEndpoint({ url: 'https://rebind.attacker.example/hook' }),
    );
    mockAssertHostResolvesPublic.mockRejectedValueOnce(
      new BadRequestException(
        'Host resolves to a private or internal address and was rejected (SSRF guard). [169.254.169.254]',
      ),
    );
    global.fetch = jest.fn();
    const processor = new WebhookDeliveryProcessor(
      delRepo as never,
      epRepo as never,
    );

    // attempt 1 of 5 → the outcome is a blocked failure that still throws so
    // BullMQ retries, but NO request is ever issued to the private target.
    await expect(processor.process(makeJob(0))).rejects.toThrow();
    expect(mockAssertHostResolvesPublic).toHaveBeenCalledWith(
      'https://rebind.attacker.example/hook',
      expect.any(AbortSignal),
    );
    expect(global.fetch).not.toHaveBeenCalled();

    const patch = delRepo.updates.at(-1);
    expect(patch?.responseStatus).toBeNull();
    expect(patch?.lastError).toContain('private/internal');
    // Mid-budget → still pending (a blocked host stays blocked and is
    // eventually stamped failed on the final attempt).
    expect(patch?.status).toBe(WebhookDeliveryStatus.PENDING);
  });

  it('treats an opaque redirect as a non-2xx failure (no follow)', async () => {
    const delivery = makeDelivery();
    const delRepo = makeDeliveryRepo(delivery);
    const epRepo = makeEndpointRepo(makeEndpoint());
    global.fetch = jest.fn(
      async (): Promise<Response> =>
        ({ status: 0, type: 'opaqueredirect' }) as Response,
    );
    const processor = new WebhookDeliveryProcessor(
      delRepo as never,
      epRepo as never,
    );

    await expect(processor.process(makeJob(0))).rejects.toThrow();
    const patch = delRepo.updates.at(-1);
    expect(patch?.status).toBe(WebhookDeliveryStatus.PENDING);
    expect(patch?.lastError).toContain('redirect');
  });

  it.each([200,302,503])('cancels arbitrary receiver bodies after status-only HTTP %s handling',async status=>{
    const delivery=makeDelivery(),repo=makeDeliveryRepo(delivery),cancel=jest.fn();
    global.fetch=jest.fn(async()=>new Response(new ReadableStream({cancel}),{status,headers:status===302?{location:'http://127.0.0.1/private'}:{}}));
    const processor=new WebhookDeliveryProcessor(repo as never,makeEndpointRepo(makeEndpoint()) as never);
    if(status===200)await expect(processor.process(makeJob(0))).resolves.toBeUndefined();
    else await expect(processor.process(makeJob(0))).rejects.toThrow();
    expect(cancel).toHaveBeenCalledTimes(1);expect(global.fetch).toHaveBeenCalledTimes(1);expect(repo.updates.at(-1)?.responseStatus).toBe(status);
  });

  it('passes a dedicated dispatcher and the unchanged signed request to the URL hostname',async()=>{
    const delivery=makeDelivery(),repo=makeDeliveryRepo(delivery),endpoint=makeEndpoint();
    const request=jest.fn(async(_url:string|URL|Request,_init?:RequestInit)=>new Response(null,{status:204}));global.fetch=request;
    await new WebhookDeliveryProcessor(repo as never,makeEndpointRepo(endpoint) as never).process(makeJob(0));
    expect(request).toHaveBeenCalledTimes(1);const [url,init]=request.mock.calls[0];expect(url).toBe(endpoint.url);
    expect(init).toHaveProperty('dispatcher');expect(init?.redirect).toBe('manual');expect(init?.signal?.aborted).toBe(true);
  });

  it('includes slow DNS in the request deadline without sending a late payload',async()=>{
    jest.useFakeTimers();
    try{
      const delivery=makeDelivery(),repo=makeDeliveryRepo(delivery);global.fetch=jest.fn();
      mockAssertHostResolvesPublic.mockImplementationOnce(async(_url,signal)=>new Promise((_resolve,reject)=>{
        signal?.addEventListener('abort',()=>reject(new BadRequestException('DNS still pending')),{once:true});
      }));
      const outcome=new WebhookDeliveryProcessor(repo as never,makeEndpointRepo(makeEndpoint()) as never).process(makeJob(0)).then(()=>null,error=>error as unknown);
      await jest.advanceTimersByTimeAsync(WEBHOOK_DELIVERY_REQUEST_TIMEOUT_MS+1);expect(await outcome).toBeInstanceOf(Error);
      expect(repo.updates.at(-1)?.lastError).toContain('Request timed out');expect(global.fetch).not.toHaveBeenCalled();expect(jest.getTimerCount()).toBe(0);
    }finally{jest.useRealTimers();}
  });

  it('never persists or logs signed URL/native payload details from blocked or failed transfers',async()=>{
    const warning=jest.spyOn(Logger.prototype,'warn').mockImplementation(()=>undefined),failure=jest.spyOn(Logger.prototype,'error').mockImplementation(()=>undefined);
    const privateMarker='synthetic-private-query-body';
    for(const url of ['http://127.0.0.1/?token='+privateMarker,'https://receiver.example.com/hook?token='+privateMarker]){
      const delivery=makeDelivery(),repo=makeDeliveryRepo(delivery);global.fetch=jest.fn(async()=>{throw new Error('Native '+url+' '+privateMarker);});
      await expect(new WebhookDeliveryProcessor(repo as never,makeEndpointRepo(makeEndpoint({url})) as never).process(makeJob(0))).rejects.toThrow();
      expect(JSON.stringify({updates:repo.updates,warnings:warning.mock.calls,failures:failure.mock.calls})).not.toContain(privateMarker);
    }
  });
});
