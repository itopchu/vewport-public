import 'reflect-metadata';
import { execFile } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import type { ConfigService } from '@nestjs/config';
import type { EnvConfig } from '../../config/app.config';
import { OfficeRasterizer } from '../office-rasterizer';

jest.mock('node:child_process');

/**
 * P1b — the LibreOffice/poppler invocation itself. The sibling
 * `office-convert.service.spec.ts` covers the DB-side deck assembly and
 * deliberately treats rasterization as out of scope; that gap is exactly how a
 * broken `soffice` command line shipped to production, so the argv is asserted
 * here with the binaries stubbed.
 */

type ExecCallback = (err: Error | null, stdout: string, stderr: string) => void;
type ExecFileMock = jest.Mock<void, [string, string[], unknown, ExecCallback]>;

const mockedExecFile = execFile as unknown as ExecFileMock;

/** A minimal valid 24-byte PNG (signature + IHDR) sized w×h. */
function pngOf(width: number, height: number): Buffer {
  const buf = Buffer.alloc(24);
  buf.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  buf.writeUInt32BE(13, 8);
  buf.write('IHDR', 12, 'ascii');
  buf.writeUInt32BE(width, 16);
  buf.writeUInt32BE(height, 20);
  return buf;
}

function fakeConfig(): ConfigService<EnvConfig, true> {
  const values: Record<string, unknown> = {
    OFFICE_CONVERT_DPI: 150,
    OFFICE_SOFFICE_PATH: '/usr/bin/soffice',
    OFFICE_PDFTOPPM_PATH: '/usr/bin/pdftoppm',
  };
  return {
    get: (key: string): unknown => values[key],
  } as unknown as ConfigService<EnvConfig, true>;
}

/** Calls recorded for the given binary, in invocation order. */
function callsTo(binary: string): string[][] {
  return mockedExecFile.mock.calls
    .filter((call) => call[0].includes(binary))
    .map((call) => call[1]);
}

beforeEach(() => {
  mockedExecFile.mockReset();
  // Stub both binaries as successful. `pdftoppm` additionally emits one PNG per
  // page at the prefix it was handed, so the ordering/collection logic is real.
  mockedExecFile.mockImplementation((file, args, _options, callback) => {
    if (file.includes('pdftoppm')) {
      const prefix = args[args.length - 1];
      writeFileSync(`${prefix}-1.png`, pngOf(1240, 698));
      writeFileSync(`${prefix}-2.png`, pngOf(1240, 698));
    }
    callback(null, '', '');
  });
});

describe('OfficeRasterizer', () => {
  describe('pptx', () => {
    it('pins a per-job LibreOffice profile so soffice can start without a writable HOME', async () => {
      const pages = await new OfficeRasterizer(fakeConfig()).rasterize(
        Buffer.from('fake deck'),
        'pptx',
      );

      const [sofficeArgs] = callsTo('soffice');
      expect(sofficeArgs).toBeDefined();

      // The regression guard. Without this flag the container's HOME
      // (`/nonexistent`) makes soffice exit 77 "User installation could not be
      // completed" before it ever reads the deck.
      const profileArg = sofficeArgs.find((a) =>
        a.startsWith('-env:UserInstallation='),
      );
      expect(profileArg).toBeDefined();

      // The profile must live inside this job's own temp dir, so it is torn
      // down with the job and two concurrent conversions cannot contend on one
      // profile lock.
      const outdir = sofficeArgs[sofficeArgs.indexOf('--outdir') + 1];
      const profileUrl = (profileArg as string).slice(
        '-env:UserInstallation='.length,
      );
      expect(profileUrl.startsWith('file://')).toBe(true);
      expect(decodeURIComponent(profileUrl)).toContain(
        outdir.split('\\').join('/'),
      );

      // `-env:` options are only honoured ahead of the command verbs.
      expect(sofficeArgs.indexOf(profileArg as string)).toBeLessThan(
        sofficeArgs.indexOf('--headless'),
      );
      expect(sofficeArgs).toContain('--convert-to');

      // …and the rest of the chain still runs: one buffer per rendered page.
      expect(callsTo('pdftoppm')).toHaveLength(1);
      expect(pages).toHaveLength(2);
    });
  });

  describe('pdf', () => {
    it('rasterizes directly with poppler and never starts LibreOffice', async () => {
      const pages = await new OfficeRasterizer(fakeConfig()).rasterize(
        Buffer.from('%PDF-1.4 fake'),
        'pdf',
      );

      expect(callsTo('soffice')).toHaveLength(0);

      const [ppmArgs] = callsTo('pdftoppm');
      expect(ppmArgs).toContain('-png');
      expect(ppmArgs).toContain('150');
      expect(pages).toHaveLength(2);
    });
  });
});
