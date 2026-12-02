import { createHash } from 'node:crypto';
import type { Readable } from 'node:stream';

/** Hash a bounded owned object without buffering it or leaving a body alive after abort/error. */
export async function boundedObjectDigest(body: Readable, expectedBytes: number, signal: AbortSignal): Promise<{ sha256: string; contentLength: number }> {
  const abortBody = (): void => { body.destroy(); };
  try {
    if (!Number.isSafeInteger(expectedBytes) || expectedBytes < 1) throw new Error('Object verification byte count is invalid');
    signal.addEventListener('abort', abortBody, { once: true });
    signal.throwIfAborted();
    const digest = createHash('sha256');
    let received = 0;
    for await (const chunk of body as AsyncIterable<unknown>) {
      signal.throwIfAborted();
      if (!(chunk instanceof Uint8Array)) throw new Error('Object verification stream returned invalid bytes');
      received += chunk.byteLength;
      if (received > expectedBytes) throw new Error('Object verification exceeds its reserved bytes');
      digest.update(chunk);
    }
    signal.throwIfAborted();
    if (received !== expectedBytes) throw new Error('Object verification stream was incomplete');
    return { sha256: digest.digest('hex'), contentLength: received };
  } finally {
    signal.removeEventListener('abort', abortBody);
    body.destroy();
  }
}
