import { deflateRawSync } from 'node:zlib';
import type { WidgetPluginManifest } from '@vewport/shared-types';

/**
 * Build a minimal ZIP (STORED, method 0) from a list of entries so tests do not
 * depend on an external archiver. Local file header + central directory + EOCD,
 * which is exactly what {@link readZip} walks.
 */
export function makeZip(
  files: Array<{ path: string; data: Buffer; deflate?: boolean; declaredSize?: number }>,
): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;

  for (const f of files) {
    const nameBuf = Buffer.from(f.path, 'utf8');
    const method = f.deflate ? 8 : 0;
    const stored = f.deflate ? deflateRawSync(f.data) : f.data;

    const lfh = Buffer.alloc(30);
    lfh.writeUInt32LE(0x04034b50, 0);
    lfh.writeUInt16LE(method, 8);
    lfh.writeUInt32LE(0, 14); // crc32 (unused by reader)
    lfh.writeUInt32LE(stored.length, 18);
    lfh.writeUInt32LE(f.declaredSize ?? f.data.length, 22);
    lfh.writeUInt16LE(nameBuf.length, 26);
    lfh.writeUInt16LE(0, 28);
    const localRecord = Buffer.concat([lfh, nameBuf, stored]);

    const cdh = Buffer.alloc(46);
    cdh.writeUInt32LE(0x02014b50, 0);
    cdh.writeUInt16LE(method, 10);
    cdh.writeUInt32LE(0, 16);
    cdh.writeUInt32LE(stored.length, 20);
    cdh.writeUInt32LE(f.declaredSize ?? f.data.length, 24);
    cdh.writeUInt16LE(nameBuf.length, 28);
    cdh.writeUInt32LE(offset, 42);
    centrals.push(Buffer.concat([cdh, nameBuf]));

    locals.push(localRecord);
    offset += localRecord.length;
  }

  const centralDir = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(centralDir.length, 12);
  eocd.writeUInt32LE(offset, 16);

  return Buffer.concat([...locals, centralDir, eocd]);
}

export const goodManifest: WidgetPluginManifest = {
  apiVersion: 1,
  id: 'my.widget',
  name: 'My Widget',
  version: '1.0.0',
  entry: 'index.html',
  size: { w: 400, h: 300 },
  mode: 'sandboxed',
  configSchema: [{ key: 'title', label: 'Title', type: 'text', required: true }],
  dataNeeds: ['weather'],
};

