import type { Redis } from 'ioredis';

/** Shared HTTP-cache budget; queue workers retain their separate Redis policy. */
export const CACHE_REDIS_OPERATION_TIMEOUT_MS = 250;

/** An owned connection: no offline buffering or unfulfilled command replay. */
export function createBoundedRedisDuplicate(
  parent: Redis,
  connectionName: string,
  lazyConnect = false,
  timeoutMs = CACHE_REDIS_OPERATION_TIMEOUT_MS,
): Redis {
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1) throw new Error('A finite Redis operation timeout is required');
  const client = parent.duplicate({
    commandTimeout: timeoutMs,
    socketTimeout: timeoutMs,
    connectTimeout: timeoutMs,
    disconnectTimeout: 0,
    lazyConnect,
    enableOfflineQueue: false,
    maxRetriesPerRequest: 0,
    autoResendUnfulfilledCommands: false,
    connectionName,
  });
  const close = (): void => { client.disconnect(); };
  // Standalone invalidators also own their duplicate; parent shutdown cannot
  // leave one reconnecting. Closing a child releases the parent listener.
  parent.once('end', close);
  client.once('end', () => { parent.off('end', close); });
  if (parent.status === 'end') close();
  return client;
}
