import type { Redis } from 'ioredis';

/** Confirm local socket disposal; this is never an acknowledgement of a command. */
export async function closeRedisConnection(client: Pick<Redis, 'status' | 'once' | 'removeListener' | 'disconnect'>, timeoutMs: number): Promise<void> {
  if (client.status === 'end') return;
  let timer: NodeJS.Timeout | undefined, onEnd: (() => void) | undefined;
  try {
    await new Promise<void>((resolve, reject) => {
      onEnd = resolve; client.once('end', onEnd);
      timer = setTimeout(() => reject(new Error('Redis local connection closure was not confirmed')), timeoutMs); timer.unref();
      client.disconnect();
      if (client.status === 'end') resolve();
    });
  } finally {
    if (timer) clearTimeout(timer);
    if (onEnd) client.removeListener('end', onEnd);
  }
}
