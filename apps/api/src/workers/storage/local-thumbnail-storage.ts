import { Injectable, Logger } from '@nestjs/common';
import { promises as fs } from 'fs';
import { join, resolve } from 'path';
import type { ThumbnailEntityKind } from '../thumbnail.constants';
import { ThumbnailStorage } from './thumbnail-storage.interface';

/**
 * Writes thumbnails to `<repo>/apps/api/uploads/thumbnails/...`.
 *
 * The API statically serves the `uploads/` directory at `/uploads/*` (see
 * `main.ts`), so the returned URL is a relative `/uploads/thumbnails/...`
 * path that the web client can render directly as `<img src>`.
 *
 * Keying:
 *  - `design`     → `thumbnails/<id>.jpg`            (legacy flat key — kept
 *                    so DB `thumbnail_url`s already written stay valid).
 *  - `composition`→ `thumbnails/composition/<id>.jpg`
 *  - `videowall`  → `thumbnails/videowall/<id>.jpg`
 *
 * Namespacing the new kinds prevents a composition and a design that share a
 * UUID from clobbering each other's file.
 */
@Injectable()
export class LocalThumbnailStorage implements ThumbnailStorage {
  private readonly logger = new Logger(LocalThumbnailStorage.name);
  private readonly baseDir: string;
  private readonly ensured = new Set<string>();

  constructor() {
    // `process.cwd()` resolves to the API app root when started via `pnpm dev`.
    // The same directory is resolved for static-file serving in main.ts.
    this.baseDir = resolve(process.cwd(), 'uploads', 'thumbnails');
  }

  async put(
    entityId: string,
    bytes: Buffer,
    contentType: string,
    kind: ThumbnailEntityKind = 'design',
  ): Promise<string> {
    const subDir = this.subDirFor(kind);
    const dir = subDir.length > 0 ? join(this.baseDir, subDir) : this.baseDir;
    await this.ensureDir(dir);

    const ext = contentType === 'image/png' ? 'png' : 'jpg';
    const fileName = entityId + '.' + ext;
    const absPath = join(dir, fileName);
    await fs.writeFile(absPath, bytes);

    const url =
      subDir.length > 0
        ? '/uploads/thumbnails/' + subDir + '/' + fileName
        : '/uploads/thumbnails/' + fileName;
    this.logger.log(
      'Wrote ' +
        kind +
        ' thumbnail for ' +
        entityId +
        ' (' +
        String(bytes.length) +
        ' bytes) to ' +
        absPath,
    );
    return url;
  }

  async remove(
    entityId: string,
    kind: ThumbnailEntityKind = 'design',
  ): Promise<void> {
    const subDir = this.subDirFor(kind);
    const dir = subDir.length > 0 ? join(this.baseDir, subDir) : this.baseDir;
    const candidates = [entityId + '.jpg', entityId + '.png'];
    for (const name of candidates) {
      try {
        await fs.unlink(join(dir, name));
      } catch (error: unknown) {
        const code = (error as NodeJS.ErrnoException).code;
        if (code !== 'ENOENT') {
          const err = error instanceof Error ? error : new Error(String(error));
          this.logger.warn(
            'Failed to delete thumbnail ' + name + ': ' + err.message,
          );
        }
      }
    }
  }

  /**
   * Sub-directory (relative to the thumbnails base) for a kind. `design`
   * keeps the flat root for back-compat; the new kinds get a named folder.
   */
  private subDirFor(kind: ThumbnailEntityKind): string {
    return kind === 'design' ? '' : kind;
  }

  private async ensureDir(dir: string): Promise<void> {
    if (this.ensured.has(dir)) return;
    await fs.mkdir(dir, { recursive: true });
    this.ensured.add(dir);
  }
}
