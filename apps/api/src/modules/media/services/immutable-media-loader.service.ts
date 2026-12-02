import { BadRequestException, ConflictException, Inject, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHash } from 'node:crypto';
import sharp from 'sharp';
import type { NormalizedAgentMediaImportRequest } from '@vewport/shared-types';
import type { EnvConfig } from '../../../config/app.config';
import { readCappedBytes, safeFetch } from '../../../common/net/safe-fetch';
import { MEDIA_STORAGE } from '../../../workers/storage/media-storage.token';
import type { MediaStorage } from '../../../workers/storage/media-storage.interface';

/** Closed raster path: canonical bytes are finalized before storage; no asynchronous derived-file worker. */
@Injectable()
export class ImmutableMediaLoaderService {
  private readonly logger = new Logger(ImmutableMediaLoaderService.name);
  constructor(private readonly config: ConfigService<EnvConfig, true>, @Inject(MEDIA_STORAGE) private readonly storage: MediaStorage) {}

  private remaining(deadline: Date, limit: number): number {
    const remaining = Math.min(limit, deadline.getTime() - Date.now());
    if (remaining <= 0) throw new ConflictException({ code: 'AGENT_MEDIA_ATTEMPT_EXPIRED', message: 'Media attempt expired; recover the operation before retrying.' });
    return remaining;
  }

  private validateContainer(buffer: Buffer): 'png' | 'jpeg' | 'webp' {
    let format: 'png' | 'jpeg' | 'webp';
    if (buffer.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) format = 'png';
    else if (buffer.length >= 3 && buffer[0] === 255 && buffer[1] === 216 && buffer[2] === 255) return 'jpeg';
    else if (buffer.length >= 12 && buffer.toString('ascii', 0, 4) === 'RIFF' && buffer.toString('ascii', 8, 12) === 'WEBP') format = 'webp';
    else throw new BadRequestException({ code: 'AGENT_MEDIA_FORMAT_UNSUPPORTED', message: 'Use a single-frame PNG, JPEG or WebP image. PDF, SVG and animation import are not connected yet.' });
    // Reject animation before decoding, including APNG when a decoder reports
    // only its first frame. Chunk work is bounded by the downloaded byte cap.
    let offset = format === 'png' ? 8 : 12;
    while (offset < buffer.length) {
      if (offset + 8 > buffer.length) throw new BadRequestException('Invalid image container');
      const length = format === 'png' ? buffer.readUInt32BE(offset) : buffer.readUInt32LE(offset + 4);
      const type = buffer.toString('ascii', offset + (format === 'png' ? 4 : 0), offset + (format === 'png' ? 8 : 4));
      if (type === 'acTL' || type === 'ANIM' || type === 'ANMF') throw new BadRequestException({ code: 'AGENT_MEDIA_FORMAT_UNSUPPORTED', message: 'Animated image imports are not connected yet.' });
      const next = offset + 8 + length + (format === 'png' ? 4 : length % 2);
      if (next > buffer.length || next <= offset) throw new BadRequestException('Invalid image container');
      offset = next;
    }
    return format;
  }

  async load(input: NormalizedAgentMediaImportRequest, storedByteBudget: number, deadline: Date) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.remaining(deadline, this.config.get('AGENT_MEDIA_DOWNLOAD_TIMEOUT_MS', { infer: true })));
    let buffer: Buffer;
    try {
      const response = await safeFetch(input.url, { signal: controller.signal, headers: { 'User-Agent': 'VewportBot/1.0 (+https://vewport.com)' } });
      if (!response.ok) throw new BadRequestException('Image source did not return a successful response');
      const maxBytes = this.config.get('AGENT_MEDIA_MAX_DOWNLOAD_BYTES', { infer: true });
      const declared = response.headers.get('content-length');
      if (declared !== null && (!Number.isSafeInteger(Number(declared)) || Number(declared) < 0 || Number(declared) > maxBytes)) throw new BadRequestException('Image download exceeds its byte budget');
      buffer = await readCappedBytes(response, maxBytes);
    } catch (error: unknown) {
      // Native network errors may retain a signed URL in input/cause/stack.
      // Return/log an independent generic stack, never the source URL or body.
      const failure = new BadRequestException('Image download failed or exceeded its deadline/byte budget');
      this.logger.error('Bounded image download refused', failure.stack);
      throw failure;
    } finally { clearTimeout(timer); controller.abort(); }

    try {
      const format = this.validateContainer(buffer);
      const maxPixels = this.config.get('AGENT_MEDIA_MAX_PIXELS', { infer: true });
      const image = sharp(buffer, { failOn: 'warning', limitInputPixels: maxPixels, sequentialRead: true, animated: false });
      const metadata = await image.metadata();
      const maxDimension = this.config.get('AGENT_MEDIA_MAX_DIMENSION', { infer: true });
      if (metadata.format !== format || !metadata.width || !metadata.height || !Number.isSafeInteger(metadata.width * metadata.height)
        || metadata.width > maxDimension || metadata.height > maxDimension || metadata.width * metadata.height > maxPixels || (metadata.pages ?? 1) !== 1) throw new BadRequestException('Image dimensions or frames exceed the import budget');
      const seconds = Math.min(this.config.get('AGENT_MEDIA_PROCESS_TIMEOUT_SECONDS', { infer: true }), Math.floor(this.remaining(deadline, Number.MAX_SAFE_INTEGER) / 1000));
      if (seconds < 1) throw new ConflictException('Media attempt expired before decoding');
      // Full decoding rejects truncated data. Rotation honors orientation; the
      // canonical PNG contains no source EXIF/text metadata or remote references.
      const output = await image.rotate().png({ compressionLevel: 6 }).timeout({ seconds }).toBuffer({ resolveWithObject: true });
      if (output.data.length > storedByteBudget || output.data.length > this.config.get('AGENT_MEDIA_MAX_STORED_BYTES', { infer: true })) throw new BadRequestException('Canonical image exceeds its reserved storage budget');
      this.remaining(deadline, Number.MAX_SAFE_INTEGER);
      return { buffer: output.data, sha256: createHash('sha256').update(output.data).digest('hex'), width: output.info.width, height: output.info.height };
    } catch (error: unknown) {
      if (error instanceof BadRequestException || error instanceof ConflictException) throw error;
      const failure = new BadRequestException('Image is invalid or exceeds the decode budget');
      this.logger.error('Raster normalization refused', failure.stack);
      throw failure;
    }
  }

  async store(key: string, bytes: Buffer, deadline: Date): Promise<void> {
    try {
      const signal = AbortSignal.timeout(this.remaining(deadline, this.config.get('AGENT_MEDIA_PUT_TIMEOUT_MS', { infer: true })));
      signal.throwIfAborted();
      await this.storage.putObject(key, bytes, 'image/png', bytes.length, signal);
    } catch (error: unknown) {
      const failure = new ConflictException({ code: 'AGENT_MEDIA_STORE_UNCERTAIN', message: 'Image storage outcome is uncertain. Recover the same operation; staged bytes remain owned and charged.' });
      this.logger.error('Immutable image PUT did not confirm completion', failure.stack);
      throw failure;
    }
  }
}
