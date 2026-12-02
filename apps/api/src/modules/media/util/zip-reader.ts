import { inflateRawSync } from 'node:zlib';

/**
 * Minimal, dependency-free ZIP reader (ADR 183 widget-plugin bundles).
 *
 * We deliberately do NOT pull in a third-party unzip library: the trust
 * boundary for a plugin `.zip` should be as small as possible, and Node's
 * built-in `zlib.inflateRawSync` covers the only two methods a bundle needs
 * (stored + deflate). This walks the central directory (the authoritative
 * entry list) rather than scanning local headers, and enforces hard caps so a
 * crafted archive (zip bomb / huge entry count / path traversal) is rejected
 * rather than expanded.
 *
 * It is NOT a general-purpose unzipper — it supports the subset a self-contained
 * web bundle uses (no ZIP64, no encryption). Anything it cannot read throws a
 * {@link ZipReadError}, which the caller maps to a 400.
 */

export class ZipReadError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ZipReadError';
  }
}

export interface ZipEntry {
  /** Normalised POSIX-style path, relative to the archive root. */
  path: string;
  /** Decompressed bytes. */
  data: Buffer;
}

export interface ZipReadOptions {
  /** Max number of file entries. */
  maxEntries: number;
  /** Max total decompressed bytes across all entries. */
  maxTotalBytes: number;
}

const SIG_EOCD = 0x06054b50;
const SIG_CDH = 0x02014b50;
const SIG_LFH = 0x04034b50;
const METHOD_STORED = 0;
const METHOD_DEFLATE = 8;

/** First four bytes of any local-file-header — the magic every zip starts with. */
export function looksLikeZip(buffer: Buffer): boolean {
  return (
    Buffer.isBuffer(buffer) &&
    buffer.length >= 4 &&
    buffer.readUInt32LE(0) === SIG_LFH
  );
}

/**
 * Reject a path that would escape the extraction root (absolute, drive-letter,
 * or containing a `..` segment) or that is otherwise unsafe.
 */
function isUnsafePath(path: string): boolean {
  if (path.length === 0) return true;
  if (path.startsWith('/') || path.startsWith('\\')) return true;
  if (/^[a-zA-Z]:/.test(path)) return true;
  const segments = path.split('/');
  return segments.some((s) => s === '..');
}

/** Find the End Of Central Directory record by scanning backwards. */
function findEocdOffset(buf: Buffer): number {
  // EOCD is 22 bytes minimum; comment can push the signature back up to 0xffff.
  const minEnd = Math.max(0, buf.length - (22 + 0xffff));
  for (let i = buf.length - 22; i >= minEnd; i--) {
    if (buf.readUInt32LE(i) === SIG_EOCD) return i;
  }
  return -1;
}

/**
 * Parse a `.zip` buffer into its file entries, decompressing each. Directory
 * entries (paths ending in `/`) are skipped. Throws {@link ZipReadError} on any
 * malformed/oversize/unsafe archive.
 */
export function readZip(buffer: Buffer, options: ZipReadOptions): ZipEntry[] {
  if (!looksLikeZip(buffer)) {
    throw new ZipReadError('Not a ZIP archive (missing PK\\x03\\x04 signature)');
  }

  const eocd = findEocdOffset(buffer);
  if (eocd < 0) {
    throw new ZipReadError('ZIP end-of-central-directory record not found');
  }

  const totalEntries = buffer.readUInt16LE(eocd + 10);
  const cdOffset = buffer.readUInt32LE(eocd + 16);
  if (totalEntries > options.maxEntries) {
    throw new ZipReadError(
      'ZIP has too many entries (' + totalEntries + ' > ' + options.maxEntries + ')',
    );
  }

  const entries: ZipEntry[] = [];
  let cursor = cdOffset;
  let totalBytes = 0;

  for (let i = 0; i < totalEntries; i++) {
    if (cursor + 46 > buffer.length || buffer.readUInt32LE(cursor) !== SIG_CDH) {
      throw new ZipReadError('Corrupt ZIP central directory');
    }
    const method = buffer.readUInt16LE(cursor + 10);
    const compressedSize = buffer.readUInt32LE(cursor + 20);
    const uncompressedSize = buffer.readUInt32LE(cursor + 24);
    const nameLen = buffer.readUInt16LE(cursor + 28);
    const extraLen = buffer.readUInt16LE(cursor + 30);
    const commentLen = buffer.readUInt16LE(cursor + 32);
    const localOffset = buffer.readUInt32LE(cursor + 42);
    const rawName = buffer.toString('utf8', cursor + 46, cursor + 46 + nameLen);
    cursor += 46 + nameLen + extraLen + commentLen;

    const path = rawName.replace(/\\/g, '/');
    // Skip directory markers.
    if (path.endsWith('/')) continue;
    if (isUnsafePath(path)) {
      throw new ZipReadError('ZIP entry has an unsafe path: ' + rawName);
    }

    // Metadata can lie: use actual accepted bytes for the running budget.
    // The declared size is only an early rejection, never allocation authority.
    const remainingBytes = options.maxTotalBytes - totalBytes;
    if (uncompressedSize > remainingBytes) {
      throw new ZipReadError(
        'ZIP decompresses to more than the allowed ' +
          options.maxTotalBytes +
          ' bytes',
      );
    }

    // Read the local file header to locate the data (its name/extra lengths can
    // differ from the central directory's).
    if (
      localOffset + 30 > buffer.length ||
      buffer.readUInt32LE(localOffset) !== SIG_LFH
    ) {
      throw new ZipReadError('Corrupt ZIP local header for ' + rawName);
    }
    const lfhNameLen = buffer.readUInt16LE(localOffset + 26);
    const lfhExtraLen = buffer.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + lfhNameLen + lfhExtraLen;
    const dataEnd = dataStart + compressedSize;
    if (dataEnd > buffer.length) {
      throw new ZipReadError('ZIP entry data out of bounds for ' + rawName);
    }
    const compressed = buffer.subarray(dataStart, dataEnd);

    let data: Buffer;
    if (method === METHOD_STORED) {
      // Check before Buffer.from allocates a second copy of the stored entry.
      if (compressed.length > remainingBytes) {
        throw new ZipReadError('ZIP entry ' + rawName + ' exceeds the remaining byte budget');
      }
      data = Buffer.from(compressed);
    } else if (method === METHOD_DEFLATE) {
      try {
        // Node requires a positive maxOutputLength. A one-byte probe permits
        // a valid empty entry at an exhausted budget; any output is rejected
        // below, and a forged non-empty stream cannot expand without a bound.
        data = inflateRawSync(compressed, {
          maxOutputLength: Math.max(1, remainingBytes),
        });
      } catch (error: unknown) {
        const err = error instanceof Error ? error : new Error(String(error));
        throw new ZipReadError('Failed to inflate ' + rawName + ': ' + err.message);
      }
    } else {
      throw new ZipReadError(
        'ZIP entry ' + rawName + ' uses unsupported compression method ' + method,
      );
    }

    if (data.length > remainingBytes) {
      throw new ZipReadError('ZIP entry ' + rawName + ' exceeds the remaining byte budget');
    }
    if (data.length !== uncompressedSize) {
      throw new ZipReadError('ZIP entry ' + rawName + ' size does not match its metadata');
    }
    totalBytes += data.length;
    entries.push({ path, data });
  }

  return entries;
}
