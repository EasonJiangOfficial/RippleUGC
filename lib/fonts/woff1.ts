/**
 * Minimal WOFF v1 → raw sfnt (TTF/OTF) reconstruction.
 *
 * Why this exists: resvg-js rasterizes text with Rust's fontdb/ttf-parser,
 * which parses ONLY raw sfnt binaries (TTF/OTF) — it silently ignores WOFF and
 * WOFF2 files, and our bundled @fontsource packages ship nothing else. WOFF v1
 * is simply the original sfnt with each table individually zlib-deflated, so
 * Node's built-in zlib can restore the exact original TTF with zero new
 * dependencies. (WOFF2 would need Brotli plus a glyf-table transform — not
 * worth a dependency.)
 *
 * Spec: https://www.w3.org/TR/WOFF/ (stable since 2012).
 */
import { inflateSync } from "node:zlib";

const WOFF1_SIGNATURE = 0x774f4646; // 'wOFF'
const WOFF1_HEADER_SIZE = 44;
const WOFF1_DIR_ENTRY_SIZE = 20;
const SFNT_HEADER_SIZE = 12;
const SFNT_DIR_ENTRY_SIZE = 16;

/** sfnt flavors ttf-parser accepts: TrueType, CFF ('OTTO'), Apple ('true'). */
const SFNT_FLAVORS: ReadonlySet<number> = new Set([
  0x00010000, 0x4f54544f, 0x74727565,
]);

export class Woff1ParseError extends Error {
  constructor(message: string) {
    super(`WOFF1 parse failed: ${message}`);
    this.name = "Woff1ParseError";
  }
}

function align4(n: number): number {
  return (n + 3) & ~3;
}

interface SfntTable {
  readonly tag: number;
  readonly origChecksum: number;
  readonly data: Buffer;
}

function readTable(src: Buffer, index: number): SfntTable {
  const at = WOFF1_HEADER_SIZE + index * WOFF1_DIR_ENTRY_SIZE;
  const tag = src.readUInt32BE(at);
  const offset = src.readUInt32BE(at + 4);
  const compLength = src.readUInt32BE(at + 8);
  const origLength = src.readUInt32BE(at + 12);
  const origChecksum = src.readUInt32BE(at + 16);
  if (offset + compLength > src.length) {
    throw new Woff1ParseError(`table ${index} overruns the file`);
  }
  if (compLength > origLength) {
    throw new Woff1ParseError(`table ${index} has compLength > origLength`);
  }
  const raw = src.subarray(offset, offset + compLength);
  let data: Buffer;
  if (compLength === origLength) {
    data = raw; // stored uncompressed per spec
  } else {
    try {
      data = inflateSync(raw);
    } catch (err) {
      throw new Woff1ParseError(
        `table ${index} zlib inflate failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }
  if (data.length !== origLength) {
    throw new Woff1ParseError(
      `table ${index} decompressed to ${data.length} bytes, expected ${origLength}`,
    );
  }
  return { tag, origChecksum, data };
}

/**
 * Reconstruct the original sfnt (TTF/OTF) bytes from a WOFF v1 container.
 * Throws Woff1ParseError on anything that is not a well-formed WOFF v1 —
 * including WOFF2 input ('wOF2' signature), which must never be fed to resvg.
 */
export function convertWoff1ToSfnt(woff: Uint8Array): Uint8Array {
  const src = Buffer.isBuffer(woff)
    ? woff
    : Buffer.from(woff.buffer, woff.byteOffset, woff.byteLength);
  if (src.length < WOFF1_HEADER_SIZE) {
    throw new Woff1ParseError(`file too small (${src.length} bytes)`);
  }
  if (src.readUInt32BE(0) !== WOFF1_SIGNATURE) {
    throw new Woff1ParseError("missing 'wOFF' signature (not a WOFF v1 file)");
  }
  const flavor = src.readUInt32BE(4);
  if (!SFNT_FLAVORS.has(flavor)) {
    throw new Woff1ParseError(`unsupported sfnt flavor 0x${flavor.toString(16)}`);
  }
  const numTables = src.readUInt16BE(12);
  if (numTables === 0) throw new Woff1ParseError("font has no tables");
  if (src.length < WOFF1_HEADER_SIZE + numTables * WOFF1_DIR_ENTRY_SIZE) {
    throw new Woff1ParseError("truncated table directory");
  }

  const tables = Array.from({ length: numTables }, (_, i) => readTable(src, i));

  // Binary-search fields required by the sfnt header.
  const entrySelector = Math.floor(Math.log2(numTables));
  const searchRange = 2 ** entrySelector * SFNT_DIR_ENTRY_SIZE;
  const rangeShift = numTables * SFNT_DIR_ENTRY_SIZE - searchRange;

  const totalSize =
    SFNT_HEADER_SIZE +
    numTables * SFNT_DIR_ENTRY_SIZE +
    tables.reduce((n, t) => n + align4(t.data.length), 0);
  const out = Buffer.alloc(totalSize); // zero-filled → 4-byte table padding
  out.writeUInt32BE(flavor, 0);
  out.writeUInt16BE(numTables, 4);
  out.writeUInt16BE(searchRange, 6);
  out.writeUInt16BE(entrySelector, 8);
  out.writeUInt16BE(rangeShift, 10);

  // WOFF v1 directories are already sorted by tag (spec §4), matching sfnt.
  let dataOffset = SFNT_HEADER_SIZE + numTables * SFNT_DIR_ENTRY_SIZE;
  tables.forEach((t, i) => {
    const dirAt = SFNT_HEADER_SIZE + i * SFNT_DIR_ENTRY_SIZE;
    out.writeUInt32BE(t.tag, dirAt);
    out.writeUInt32BE(t.origChecksum, dirAt + 4);
    out.writeUInt32BE(dataOffset, dirAt + 8);
    out.writeUInt32BE(t.data.length, dirAt + 12);
    out.set(t.data, dataOffset);
    dataOffset += align4(t.data.length);
  });
  return new Uint8Array(out.buffer, out.byteOffset, out.byteLength);
}

/** True when bytes start with an sfnt flavor resvg's ttf-parser can read. */
export function isSfntFont(bytes: Uint8Array): boolean {
  if (bytes.length < 4) return false;
  const flavor =
    ((bytes[0] << 24) | (bytes[1] << 16) | (bytes[2] << 8) | bytes[3]) >>> 0;
  return SFNT_FLAVORS.has(flavor);
}
