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

/** S3 refuses any single part larger than 5 GiB. */
export const S3_MAX_PART_SIZE = 5 * 1024 * 1024 * 1024;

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
 * Target size for each part — the FLOOR of the scaling rule below, and the part
 * size for every file small enough that the part count is not the binding
 * constraint.
 *
 * 16 MiB balances two failure modes: small parts mean more round-trips and more
 * signed URLs (and a retry costs little), large parts mean fewer round-trips
 * but a failed part wastes more re-uploaded bytes. At 16 MiB the 500 MB video
 * cap yields at most 32 parts, which is a small enough URL list to mint in one
 * response and a small enough retry unit to re-send without the user noticing.
 */
export const TARGET_PART_SIZE_BYTES = 16 * 1024 * 1024;

/**
 * The part count `choosePartSize` aims for once a file is too big for the
 * 16 MiB target to stay under S3's limit.
 *
 * 2,000 rather than the 10,000 S3 actually allows, for three reasons:
 *
 *  - HEADROOM. A 5x margin means nothing about a real upload — a size declared
 *    slightly under the true file length, a future change to the rounding —
 *    can walk the plan into `EntityTooLarge` / `TooManyParts` territory. A
 *    planner that can only fail by being 5x wrong is a planner that does not
 *    fail.
 *  - RETRY UNIT. Part size is what a transient reset costs. Targeting 10,000
 *    parts would keep parts small, but targeting only 1,000 would double every
 *    part size and so double the bytes a single failed part re-sends. 2,000 is
 *    the middle that keeps the retry unit tens of MiB across the whole range
 *    this planner is expected to serve.
 *  - Round-trip overhead is irrelevant at these sizes: one PUT per 52 MiB is
 *    noise next to the transfer itself.
 */
export const PART_COUNT_TARGET = 2_000;

/**
 * Part sizes are rounded UP to a whole MiB.
 *
 * Purely so the number is a legible one on both sides of the wire and in logs.
 * Rounding UP is the load-bearing half: rounding down could push the part count
 * back above `PART_COUNT_TARGET`, which is the thing the rounding is supposed
 * to respect.
 */
export const PART_SIZE_GRANULARITY = 1024 * 1024;

/**
 * How many part URLs a signing request mints at once.
 *
 * The reason this constant exists at all: presigned URLs EXPIRE (1 hour for
 * parts — see `createSignedPartUploadUrl`), and a large upload runs far longer
 * than any expiry we would be willing to set. Signing every part up front is
 * therefore wrong twice over — the response would be megabytes of JSON, and the
 * tail of it would be dead on arrival. Instead the uploader asks for parts in
 * batches as it advances, so a URL is minted a few minutes before it is used no
 * matter how long the whole transfer takes.
 *
 * 50 parts is >= 800 MiB of transfer per signing round-trip at the 16 MiB
 * target, so the signing overhead is negligible, and the response stays a few
 * tens of KB.
 */
export const SIGN_BATCH_PARTS = 50;

/**
 * How many part uploads run at once — GLOBALLY, across every in-flight upload
 * in the document, NOT per upload.
 *
 * 5, sitting just under the ~6-connections-per-origin ceiling browsers enforce
 * for HTTP/1.1. Going higher does not add throughput — the extra requests queue
 * in the browser rather than opening new sockets — while staying one under the
 * cap keeps a connection free so a retry can start immediately instead of
 * waiting behind a 16 MiB part. That is the speed fix for ONE upload: five
 * concurrent streams each get their own TCP congestion window, so an upload
 * capped by the bandwidth-delay product rather than by the user's line speed
 * goes several times faster.
 *
 * THE SCOPE IS THE LOAD-BEARING HALF, and it used to be wrong. This number was
 * applied per upload, so four lesson videos dragged in together asked for 20
 * simultaneous PUTs against one origin. The browser ran ~6 and queued the rest
 * in issue order, which starved the later uploads to a literal 0% and pushed
 * every retry to the back of a 14-deep queue. `lib/upload/part-budget.ts` now
 * enforces this as a shared, max-min-fair budget across all uploads.
 *
 * It is therefore ALSO, and necessarily, the per-upload ceiling: an upload
 * spawns no more part workers than there are slots it could ever win, and one
 * upload running alone still holds all five. Two numbers would only be needed
 * if we wanted to cap a lone upload BELOW the global budget, and we do not.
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
 * Pick the part size for a file — the rule that lets one uploader serve both a
 * 20 MiB clip and a multi-gigabyte course recording. It is deliberately not
 * tuned to whatever the current upload cap happens to be — the cap is a cost
 * guard that moves, and this must stay correct on either side of it.
 *
 * A FIXED part size cannot do both. At a fixed 16 MiB, S3's 10,000-part ceiling
 * caps the whole file at ~160 GiB and a big upload burns thousands of
 * round-trips; at a fixed large part, a small file wastes bandwidth re-sending
 * an oversized part on any hiccup and loses all parallelism. So the part size
 * SCALES with the declared size:
 *
 *     partSize = max(TARGET, roundUpToMiB(ceil(size / PART_COUNT_TARGET)))
 *
 * At or below `PART_COUNT_TARGET x TARGET` (2,000 x 16 MiB = 31.25 GiB) the
 * target dominates and nothing changes — a 500 MB video still
 * plans exactly 32 x 16 MiB parts, byte-for-byte as before. Above it, the part
 * size grows so the part COUNT stays near `PART_COUNT_TARGET` instead of the
 * size growing unboundedly.
 *
 * Two clamps sit underneath, and both are invariants rather than tuning:
 *
 *  - Every part but the last must be >= `S3_MIN_PART_SIZE` (5 MiB). The target
 *    is already 16 MiB so this can only bind if someone lowers the target.
 *  - `Math.ceil(size / partSize)` must be <= `S3_MAX_PARTS`. The doubling loop
 *    is the backstop; with the formula above it cannot run for any size under
 *    ~10 TiB, but it is what makes the function TOTAL rather than correct-by-
 *    coincidence.
 *
 * Throws rather than returning an illegal plan if a file is so large that no
 * legal part size exists (> 10,000 x 5 GiB ~ 47.7 PiB). Unreachable through any
 * route — every caller caps the declared size long before here — but a planner
 * that silently returns a plan S3 will reject is worse than one that says so.
 */
export function choosePartSize(sizeBytes: number): number {
  if (!Number.isFinite(sizeBytes) || sizeBytes <= 0) {
    throw new Error(`choosePartSize: sizeBytes must be positive (got ${sizeBytes})`);
  }
  const evenSplit = Math.ceil(sizeBytes / PART_COUNT_TARGET);
  const rounded = Math.ceil(evenSplit / PART_SIZE_GRANULARITY) * PART_SIZE_GRANULARITY;
  // Clamped DOWN to S3's maximum part size before anything else. Skipping this
  // rejected sizes that are perfectly legal: at 10 TiB the even split wants
  // 5.12 GiB parts, which S3 refuses — but 2,048 parts of 5 GiB is a fine plan.
  let partSize = Math.min(
    Math.max(TARGET_PART_SIZE_BYTES, S3_MIN_PART_SIZE, rounded),
    S3_MAX_PART_SIZE,
  );
  while (Math.ceil(sizeBytes / partSize) > S3_MAX_PARTS) {
    if (partSize >= S3_MAX_PART_SIZE) {
      throw new Error(
        `choosePartSize: ${sizeBytes} bytes cannot be split into <= ${S3_MAX_PARTS} parts ` +
          `of <= ${S3_MAX_PART_SIZE} bytes`,
      );
    }
    partSize = Math.min(partSize * 2, S3_MAX_PART_SIZE);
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
