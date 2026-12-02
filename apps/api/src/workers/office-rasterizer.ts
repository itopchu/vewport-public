import { execFile } from 'node:child_process';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import type { ConfigService } from '@nestjs/config';
import type { EnvConfig } from '../config/app.config';
import type { OfficeConvertSourceKind } from './office-convert.constants';

const execFileAsync = promisify(execFile);

/** A subprocess error that looks like a missing LibreOffice / poppler binary. */
export function isMissingOfficeBinary(err: Error): boolean {
  return /ENOENT|spawn .*soffice|spawn .*pdftoppm|not found|No such file/i.test(
    err.message,
  );
}

/**
 * P1b — turn an uploaded `.pptx` / `.pdf` into one PNG buffer per slide/page.
 *
 *   - `.pptx` → LibreOffice headless `--convert-to pdf` → poppler `pdftoppm`.
 *   - `.pdf`  → poppler `pdftoppm` directly.
 *
 * Runs ONLY in the dedicated `office-convert` compose service (LibreOffice +
 * poppler installed). In the api image the binaries are absent, the spawn
 * rejects with a missing-binary error, and the caller marks the source media
 * `failed` + logs once — the same dark posture as the screen recorder.
 *
 * Pure (no DB / no storage): a `Buffer` in, an ordered `Buffer[]` out, so it is
 * trivially substitutable in a unit test (the DB assembly is tested separately
 * against an injected page list).
 */
export class OfficeRasterizer {
  constructor(private readonly config: ConfigService<EnvConfig, true>) {}

  async rasterize(
    source: Buffer,
    kind: OfficeConvertSourceKind,
  ): Promise<Buffer[]> {
    const dpi = this.config.get('OFFICE_CONVERT_DPI', { infer: true });
    const sofficePath = this.config.get('OFFICE_SOFFICE_PATH', { infer: true });
    const pdftoppmPath = this.config.get('OFFICE_PDFTOPPM_PATH', {
      infer: true,
    });

    const workDir = await mkdtemp(join(tmpdir(), 'sc-office-'));
    try {
      let pdfPath: string;
      if (kind === 'pptx') {
        const pptxPath = join(workDir, 'deck.pptx');
        await writeFile(pptxPath, source);
        // LibreOffice REFUSES to start without a writable user profile: the
        // converter image runs as the unprivileged `app` user whose HOME is
        // `/nonexistent`, so the default profile path is uncreatable and
        // soffice exits 77 "User installation could not be completed" before
        // it ever opens the deck. Pin the profile inside this job's temp dir —
        // it is created on demand, torn down with `workDir` in the `finally`,
        // and being per-job it also avoids the profile lock two concurrent
        // conversions would contend on with a single shared profile.
        const profileUrl = pathToFileURL(join(workDir, 'lo-profile')).href;
        await execFileAsync(
          sofficePath,
          [
            `-env:UserInstallation=${profileUrl}`,
            '--headless',
            '--convert-to',
            'pdf',
            '--outdir',
            workDir,
            pptxPath,
          ],
          { timeout: 120_000 },
        );
        pdfPath = join(workDir, 'deck.pdf');
      } else {
        pdfPath = join(workDir, 'deck.pdf');
        await writeFile(pdfPath, source);
      }

      // pdftoppm emits page-1.png, page-2.png, … (1-based, zero-padded by the
      // page count). Render at the configured DPI.
      const prefix = join(workDir, 'page');
      await execFileAsync(
        pdftoppmPath,
        ['-png', '-r', String(dpi), pdfPath, prefix],
        { timeout: 120_000 },
      );

      const files = (await readdir(workDir))
        .filter((f) => f.startsWith('page') && f.endsWith('.png'))
        .sort(comparePageFiles);
      const pages: Buffer[] = [];
      for (const file of files) {
        pages.push(await readFile(join(workDir, file)));
      }
      return pages;
    } finally {
      await rm(workDir, { recursive: true, force: true }).catch(
        () => undefined,
      );
    }
  }
}

/** Sort `page-2.png` before `page-10.png` (numeric, not lexicographic). */
function comparePageFiles(a: string, b: string): number {
  const na = pageNumber(a);
  const nb = pageNumber(b);
  if (na !== nb) return na - nb;
  return a < b ? -1 : a > b ? 1 : 0;
}

function pageNumber(name: string): number {
  const m = name.match(/(\d+)/);
  return m ? Number(m[1]) : 0;
}

/**
 * Read a PNG's pixel dimensions from its IHDR chunk (bytes 16–24) without an
 * image library. PNG is a fixed-layout signature + IHDR; width/height are the
 * first two big-endian uint32s of the IHDR data. Returns null for a non-PNG.
 */
export function readPngDimensions(
  buffer: Buffer,
): { width: number; height: number } | null {
  // 8-byte signature + 4-byte length + 4-byte "IHDR" type → width at offset 16.
  if (buffer.length < 24) return null;
  const isPng =
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47;
  if (!isPng) return null;
  const width = buffer.readUInt32BE(16);
  const height = buffer.readUInt32BE(20);
  if (width <= 0 || height <= 0) return null;
  return { width, height };
}
