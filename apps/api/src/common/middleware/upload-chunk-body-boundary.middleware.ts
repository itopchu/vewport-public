import type { RequestHandler } from 'express';
import { MEDIA_UPLOAD_PART_BYTES } from '@vewport/shared-types';

/** Before JSON/raw parsers: only the authenticated controller may consume accepted byte bodies. */
export function uploadChunkBodyBoundary(prefix: string): RequestHandler {
  const normalized = prefix.replace(/^\/+|\/+$/g, '').toLowerCase();
  const base = '/' + (normalized ? normalized + '/' : '') + 'media/upload-grants/';
  return (request, response, next): void => {
    const pathname = request.path.toLowerCase();
    if (pathname === base.slice(0, -1) || pathname.startsWith(base)) {
      if (request.method !== 'PATCH' && (request.headers['content-encoding'] !== undefined || request.headers['transfer-encoding'] !== undefined
        || (request.headers['content-length'] !== undefined && (!/^\d+$/.test(String(request.headers['content-length'])) || Number(request.headers['content-length']) > 2048)))) {
        response.setHeader('Connection', 'close');
        response.status(400).json({ success: false, error: { code: 'INVALID_UPLOAD_BODY', message: 'Upload control metadata exceeds its boundary' } });
        return;
      }
    }
    if (request.method !== 'PATCH' || !pathname.startsWith(base) || !/\/chunks\/[^/]+\/[^/]+\/?$/i.test(request.path)) { next(); return; }
    const length = request.headers['content-length'];
    if (request.headers['content-type'] !== 'application/octet-stream' || request.headers['content-encoding'] !== undefined
      || request.headers['transfer-encoding'] !== undefined || typeof length !== 'string' || !/^[1-9]\d*$/.test(length)
      || !Number.isSafeInteger(Number(length)) || Number(length) > MEDIA_UPLOAD_PART_BYTES) {
      response.setHeader('Connection', 'close');
      response.status(400).json({ success: false, error: { code: 'INVALID_UPLOAD_BODY', message: 'Upload chunks require an exact bounded unencoded byte body' } });
      return;
    }
    next();
  };
}
