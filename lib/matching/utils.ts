/**
 * Perceptual hashing utilities for cross-platform video deduplication.
 *
 * Uses dHash (difference hash): compares adjacent pixel brightness in a
 * 9×8 grayscale image to produce a 64-bit fingerprint. Two images with
 * a Hamming distance ≤ MATCH_THRESHOLD are considered the same video.
 */
import sharp from "sharp";

/** Hamming distance threshold — at most 10 differing bits out of 64. */
export const MATCH_THRESHOLD = 10;

/**
 * Compute a dHash from a raw image buffer (any format sharp supports).
 *
 * 1. Resize to 9×8 (9 wide so we get 8 horizontal differences per row).
 * 2. Convert to single-channel greyscale.
 * 3. For each row, compare pixel[col] < pixel[col+1] → 1 bit.
 * 4. Pack into a 64-bit value returned as a 16-char hex string.
 */
export async function computeDHash(imageBuffer: Buffer): Promise<string> {
  const { data } = await sharp(imageBuffer)
    .resize(9, 8, { fit: "fill" })
    .greyscale()
    .raw()
    .toBuffer({ resolveWithObject: true });

  // data is 9×8 = 72 bytes, one byte per pixel (greyscale)
  let hash = BigInt(0);
  let bit = 0;

  for (let row = 0; row < 8; row++) {
    for (let col = 0; col < 8; col++) {
      const left = data[row * 9 + col];
      const right = data[row * 9 + col + 1];
      if (left < right) {
        hash |= BigInt(1) << BigInt(bit);
      }
      bit++;
    }
  }

  return hash.toString(16).padStart(16, "0");
}

/**
 * Compute the Hamming distance between two 16-char hex hash strings.
 * Returns the number of differing bits (0–64).
 */
export function hammingDistance(hashA: string, hashB: string): number {
  const a = BigInt(`0x${hashA}`);
  const b = BigInt(`0x${hashB}`);
  let xor = a ^ b;

  // Popcount on BigInt
  let count = 0;
  while (xor > BigInt(0)) {
    count += Number(xor & BigInt(1));
    xor >>= BigInt(1);
  }
  return count;
}

/**
 * A matcher's link write lost a race with a CONCURRENT pass for the same user:
 *   - P2002: UnifiedVideoLink.platformPostId is unique, so the other pass
 *     linked that post first;
 *   - P2003: the target group is gone (the other pass's multi-deal repair
 *     dissolved it, or the user unmatched it).
 * Each such write is atomic (a nested create is one transaction), so the loser
 * wrote nothing — the matcher skips that group instead of aborting the pass.
 */
export function isConcurrentLinkConflict(err: unknown): boolean {
  if (typeof err !== "object" || err === null) return false;
  const code = (err as { code?: unknown }).code;
  return code === "P2002" || code === "P2003";
}
