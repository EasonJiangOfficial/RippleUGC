/**
 * Part planning for S3 multipart video uploads.
 *
 * THIS MODULE IS SHARED BY THE SERVER AND THE BROWSER ON PURPOSE, and it is not
 * an accident of convenience. The create route signs each part URL with that
 * part's EXACT byte length baked into the signature (task #131, preserved for
 * multipart — see `createSignedPartUploadUrl`). The browser then slices the file
 * and PUTs those slices. If the two sides ever computed part boundaries
 * differently by a single byte, S3 would reject every part with
 * `SignatureDoesNotMatch` and the upload would fail 100% of the time. Deriving
 * both from ONE function makes that class of bug unrepresentable.
 *
 * No DOM and no Node APIs are referenced here, so it imports cleanly into a
 * route handler, a client component, and a `node`-env vitest file alike.
 *
 * The two S3 protocol constants are DEFINED here rather than imported from
 * `lib/storage` — deliberately, and the dependency must not be flipped back.
 * `lib/storage` imports `@aws-sdk/client-s3`; since this module is reached from
 * client components, importing it from there would drag the entire AWS SDK into
 * the browser bundle. `lib/storage` re-exports these instead.
 */

/** S3 requires every part except the last to be at least 5 MiB. */
export const S3_MIN_PART_SIZE = 5 * 1024 * 1024;

/** S3 allows at most 10,000 parts per multipart upload. */
export const S3_MAX_PARTS = 10_000;

/**
 * Files at or below this size keep using the existing single presigned PUT.
 *
 * 16 MiB, chosen from the two costs that actually trade off here:
 *
 *  - Multipart adds two extra serialized HTTPS round-trips to our own API
 *    (create, then complete) on top of the transfer itself. On the long-RTT
 *    paths this change exists to fix, that is roughly 0.3-1.0s of pure overhead
 *    before a single byte moves.
 *  - The speedup comes only from running parts CONCURRENTLY, and S3 requires
 *    every part but the last to be >= 5 MiB. So a file has to be big enough to
 *    split into several legal parts before concurrency buys anything.
 *
 * At 16 MiB a file is exactly one part at the target part size — i.e. multipart
 * would add both round-trips and buy exactly zero parallelism. Just above it,
 * the file splits into 2+ parts and the transfer starts to overlap. That makes
 * 16 MiB the first size where multipart can possibly be faster rather than
 * merely more complex. Typical phone-shot vertical video is well over this;
 * the 222 MB clip in the original bug report is ~14x it.
 */
export const MULTIPART_THRESHOLD_BYTES = 16 * 1024 * 1024;

/**
 * Target size for each part.
 *
 * 16 MiB balances two failure modes: small parts mean more round-trips and more
 * signed URLs (and a retry costs little), large parts mean fewer round-trips
 * but a failed part wastes more re-uploaded bytes. At 16 MiB the 500 MB cap
 * yields at most 32 parts, which is a small enough URL list to mint in one
 * response and a small enough retry unit to re-send without the user noticing.
 */
export const TARGET_PART_SIZE_BYTES = 16 * 1024 * 1024;

/**
 * How many part uploads run at once.
 *
 * 5, sitting just under the ~6-connections-per-origin ceiling browsers enforce
 * for HTTP/1.1. Going higher does not add throughput — the extra requests queue
 * in the browser rather than opening new sockets — while staying one under the
 * cap keeps a connection free so a retry can start immediately instead of
 * waiting behind a 16 MiB part. This is the entire speed fix: five concurrent
 * streams each get their own TCP congestion window, so an upload capped by the
 * bandwidth-delay product rather than by the user's line speed goes roughly 5x
 * faster.
 */
export const MAX_CONCURRENT_PARTS = 5;

/**
 * Total attempts per part before the whole upload fails.
 *
 * 3 = one try plus two retries. Part-level retry is worth having precisely
 * because the part is the retry unit: a transient reset 400 MB into a 500 MB
 * upload re-sends 16 MiB instead of starting over.
 */
export const MAX_PART_ATTEMPTS = 3;

/** True when `sizeBytes` is worth splitting into a concurrent multipart upload. */
export function shouldUseMultipart(sizeBytes: number): boolean {
  return Number.isFinite(sizeBytes) && sizeBytes > MULTIPART_THRESHOLD_BYTES;
}

/**
 * Pick the part size for a file.
 *
 * Normally the target, but doubled as many times as needed to keep the part
 * count within S3's hard limit of 10,000. With the current 500 MB cap the
 * target already yields <= 32 parts so the loop never runs; it is here so the
 * function stays correct if that cap is ever raised, instead of silently
 * minting an illegal plan.
 */
export function choosePartSize(sizeBytes: number): number {
  if (!Number.isFinite(sizeBytes) || sizeBytes <= 0) {
    throw new Error(`choosePartSize: sizeBytes must be positive (got ${sizeBytes})`);
  }
  let partSize = Math.max(TARGET_PART_SIZE_BYTES, S3_MIN_PART_SIZE);
  while (Math.ceil(sizeBytes / partSize) > S3_MAX_PARTS) {
    partSize *= 2;
  }
  return partSize;
}

/** One part's byte range within the file. `end` is exclusive, `Blob.slice` style. */
export type PartPlan = {
  /** 1-based, S3's convention. */
  partNumber: number;
  start: number;
  end: number;
  length: number;
};

/**
 * Split a file size into the exact parts both sides will use.
 *
 * The last part is whatever remains and may legally be smaller than the 5 MiB
 * minimum; every other part is exactly `partSize`.
 */
export function planParts(sizeBytes: number, partSize?: number): PartPlan[] {
  if (!Number.isInteger(sizeBytes) || sizeBytes <= 0) {
    throw new Error(`planParts: sizeBytes must be a positive integer (got ${sizeBytes})`);
  }
  const size = partSize ?? choosePartSize(sizeBytes);
  const parts: PartPlan[] = [];
  for (let start = 0, partNumber = 1; start < sizeBytes; start += size, partNumber++) {
    const end = Math.min(start + size, sizeBytes);
    parts.push({ partNumber, start, end, length: end - start });
  }
  return parts;
}

/**
 * Collapse per-part byte counters into one honest 0-100 number.
 *
 * "Honest" is the point: the code this replaces reported `loaded/total * 90`
 * (a bar that stops at 90% on a finished transfer) at one site and a hardcoded
 * 10 -> 40 -> 100 fake at two others. This is real bytes over real total bytes,
 * clamped so a browser that over-reports `loaded` on a retried part cannot push
 * the bar past 100.
 */
export function aggregateProgress(
  loadedByPart: ReadonlyMap<number, number> | Readonly<Record<number, number>>,
  totalBytes: number,
): number {
  if (!Number.isFinite(totalBytes) || totalBytes <= 0) return 0;
  const values =
    loadedByPart instanceof Map
      ? [...loadedByPart.values()]
      : Object.values(loadedByPart as Record<number, number>);
  let loaded = 0;
  for (const v of values) {
    if (Number.isFinite(v) && v > 0) loaded += v;
  }
  const pct = Math.round((loaded / totalBytes) * 100);
  return Math.max(0, Math.min(100, pct));
}
