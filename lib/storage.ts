/**
 * AWS S3 Storage helpers.
 *
 * All video and file storage uses S3. Supabase is used only for the database.
 * S3 URLs are directly accessible by Instagram/TikTok bots — no proxy needed.
 *
 * Required env vars:
 *  - AWS_REGION (e.g. "us-east-1")
 *  - AWS_ACCESS_KEY_ID
 *  - AWS_SECRET_ACCESS_KEY
 *  - S3_BUCKET_NAME (e.g. "ripple-videos")
 */
import {
  S3Client,
  PutObjectCommand,
  GetObjectCommand,
  DeleteObjectCommand,
  DeleteObjectsCommand,
  HeadObjectCommand,
  CopyObjectCommand,
  // Union of both sides: V2 added ListObjectsV2Command (editor-ingredient
  // storage accounting); main added the multipart family (#1215/#1225, the
  // 5 GB lesson-video upload). Neither supersedes the other.
  ListObjectsV2Command,
  CreateMultipartUploadCommand,
  UploadPartCommand,
  CompleteMultipartUploadCommand,
  AbortMultipartUploadCommand,
  ListPartsCommand,
  type ListPartsCommandOutput,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { StorageNotConfiguredError } from "@/lib/storage-errors";

/**
 * ⚠️ RE-EXPORTED, NOT DECLARED HERE. The class lives in a LEAF module because
 * ~130 test files `vi.mock("@/lib/storage")`, and `lib/api/json-boundary.ts`
 * has to be able to recognise the error inside those tests too. Read
 * `lib/storage-errors.ts` for the full argument. This re-export keeps the
 * barrel complete for everything that legitimately imports from here.
 */
export {
  StorageNotConfiguredError,
  isStorageNotConfiguredError,
  STORAGE_NOT_CONFIGURED_CODE,
  STORAGE_NOT_CONFIGURED_MESSAGE,
} from "@/lib/storage-errors";

/**
 * Validate the AWS credential env vars before constructing the S3 client.
 *
 * Without this, missing/empty values are passed straight through to the AWS
 * SDK and surface inside `@smithy/signature-v4` as the cryptic error
 * `"Resolved credential object is not valid"` (see
 * `node_modules/@smithy/signature-v4/dist-cjs/index.js`'s
 * `validateResolvedCredentials`). That message offers no hint that AWS env
 * vars are misconfigured — operators have repeatedly mistaken it for an
 * upstream auth bug (e.g. Claude Code SDK auth), so we fail fast here with
 * a self-describing message instead.
 *
 * ⚠️ IT NOW THROWS A TYPED ERROR (2026-08-08). The message was already
 * self-describing to whoever read the STACK; it was not self-describing to the
 * user, because `withJsonErrorBoundary` mapped every unrecognised throw to
 * `{"error":"Internal server error"}` with a 500. The owner hit exactly that
 * trying to upload edit-request material on a machine with no AWS keys. The
 * type is what lets the boundary answer 503 + a sentence a human can act on
 * instead. The message text is UNCHANGED so the existing regression suite
 * (`lib/__tests__/storage-aws-credentials.test.ts`) still means what it meant.
 */
function requireAwsCredentials(): { accessKeyId: string; secretAccessKey: string } {
  const accessKeyId = process.env.AWS_ACCESS_KEY_ID;
  const secretAccessKey = process.env.AWS_SECRET_ACCESS_KEY;
  if (typeof accessKeyId !== "string" || accessKeyId.trim().length === 0) {
    throw new StorageNotConfiguredError("AWS_ACCESS_KEY_ID");
  }
  if (typeof secretAccessKey !== "string" || secretAccessKey.trim().length === 0) {
    throw new StorageNotConfiguredError("AWS_SECRET_ACCESS_KEY");
  }
  return { accessKeyId, secretAccessKey };
}

/**
 * ═══ THE S3 CLIENT CONFIG — EXPORTED SO IT CAN BE ASSERTED ════════════════
 *
 * ⚠️ THE PRODUCTION SHAPE IS `{ region, credentials }` AND NOTHING ELSE, AND
 * THAT IS A GUARDED PROPERTY (`lib/__tests__/storage-endpoint-override.test.ts`).
 * This file signs URLs for real customer media; an endpoint that leaked in from
 * a stray env var would silently send presigned PUTs somewhere else.
 *
 * ── Why an override exists at all (owner, 2026-08-08) ────────────────────
 * *"also make sure upload works right now im getting a internal server error"*.
 * The proximate cause was missing credentials, but the reason nobody had ever
 * exercised an upload locally is that this function hard-coded real AWS: no
 * `endpoint`, so no S3-compatible server (MinIO, LocalStack, R2) could be
 * pointed at it, so the only way to test an upload was to upload to production
 * storage. `S3_ENDPOINT` fixes that and is INERT when unset.
 *
 * ── forcePathStyle rides WITH the endpoint, never alone ──────────────────
 * Virtual-hosted addressing (`bucket.host/key`) requires DNS per bucket, which
 * a container on localhost does not have; every S3-compatible local server
 * wants path style (`host/bucket/key`). It therefore DEFAULTS ON with a custom
 * endpoint and is never set without one — a path-style request to real AWS
 * still works today but is on AWS's deprecation list, so we do not emit one.
 * `S3_FORCE_PATH_STYLE=false` opts back out for an endpoint that wants
 * virtual-hosted addressing (some R2/Wasabi setups).
 */
export function buildS3ClientConfig(): {
  region: string;
  credentials: { accessKeyId: string; secretAccessKey: string };
  endpoint?: string;
  forcePathStyle?: boolean;
} {
  const credentials = requireAwsCredentials();
  const base = {
    region: process.env.AWS_REGION ?? "us-east-1",
    credentials,
  };
  const endpoint = process.env.S3_ENDPOINT?.trim();
  // UNSET ⇒ byte-identical to the pre-2026-08-08 object. No key is even
  // present, so nothing downstream can observe that the option exists.
  if (!endpoint) return base;
  return {
    ...base,
    endpoint,
    forcePathStyle: process.env.S3_FORCE_PATH_STYLE?.trim() !== "false",
  };
}

function getS3Client(): S3Client {
  return new S3Client(buildS3ClientConfig());
}

function getBucket(): string {
  const bucket = process.env.S3_BUCKET_NAME?.trim();
  if (!bucket) throw new StorageNotConfiguredError("S3_BUCKET_NAME");
  return bucket;
}

/**
 * Generate a presigned PUT URL so the browser can upload directly to S3.
 * The URL expires in 15 minutes (900 seconds).
 *
 * `contentLength` (optional) BINDS THE BODY SIZE INTO THE SIGNATURE.
 *
 * Without it, a presigned PUT constrains the key and the content type and
 * nothing else: a caller that declared a 1-byte upload to obtain the URL can
 * PUT two gigabytes with it, and S3 stores and bills for them (cross-model
 * review B5, 2026-07-30 — the org-resources 100 MB / 500 MB caps were validated
 * server-side and then never entered the signed operation, so they constrained
 * only clients that chose to be honest). SigV4 presigning lists the headers it
 * covers in `X-Amz-SignedHeaders`; S3 recomputes the signature from the headers
 * the request actually carried, so a body of any other length is rejected with
 * SignatureDoesNotMatch before it is stored. Browsers set `Content-Length`
 * themselves for a Blob/File body, so an honest upload of the declared size is
 * unaffected and needs no client change.
 *
 * This is an EXACT length, not a range. A range (`content-length-range`) is
 * only expressible through a presigned POST policy, which would mean adding
 * `@aws-sdk/s3-presigned-post` and rewriting every browser uploader behind this
 * function from a bare PUT to a multipart POST. An exact bound is enough here
 * because the client already knows the exact size — declaring it is how it got
 * the URL.
 *
 * OMITTING the argument is byte-identical to the previous behaviour, which is
 * why all six existing call sites (videos/presign, portfolio/upload-url,
 * admin/portfolio-builder, sapient/upload-url, courses lesson upload-url,
 * help/screenshot) are untouched.
 */
export async function createSignedUploadUrl(
  path: string,
  contentType?: string,
  contentLength?: number,
): Promise<string> {
  if (contentLength !== undefined) {
    if (!Number.isInteger(contentLength) || contentLength <= 0) {
      throw new Error(
        `createSignedUploadUrl: contentLength must be a positive integer (got ${contentLength})`,
      );
    }
  }
  const client = getS3Client();
  const command = new PutObjectCommand({
    Bucket: getBucket(),
    Key: path,
    ...(contentType ? { ContentType: contentType } : {}),
    ...(contentLength !== undefined ? { ContentLength: contentLength } : {}),
  });
  return getSignedUrl(client, command, {
    expiresIn: 900,
    // These have to be named EXPLICITLY. Measured offline while fixing B5: a
    // presigned PUT from this SDK signs `host` and nothing else by default —
    // `X-Amz-SignedHeaders=host`. So passing `ContentType` above has never
    // constrained anything either, contrary to what several comments in this
    // codebase claimed; it only set the metadata S3 records if the client
    // happens to send that type. (Content type is still enforced for org
    // resources, but at CONFIRM time, off the object's real `ContentType` —
    // see `createFileResourceFromUpload`.)
    //
    // Both are opt-in with `contentLength` so the other five call sites keep
    // their exact current signature shape. The org-resources uploader sends
    // precisely the size and type it declared to get this URL
    // (components/org/OrgResourcesPage.tsx), so binding them costs it nothing.
    ...(contentLength !== undefined
      ? {
          signableHeaders: new Set(
            contentType ? ["content-length", "content-type"] : ["content-length"],
          ),
        }
      : {}),
  });
}

/* ─── S3 multipart upload ──────────────────────────────────────────────────
 *
 * Why multipart exists here: `createSignedUploadUrl` mints ONE presigned PUT
 * and the browser sends the whole file on a single TCP stream. A single stream
 * to `us-east-1` is capped by the bandwidth-delay product, not by the user's
 * line speed — commonly 2-5 MB/s from outside North America regardless of how
 * fat the pipe is. A 222 MB upload therefore takes minutes on a connection that
 * could do it in seconds. Splitting the file into parts and sending several
 * concurrently multiplies the achievable throughput by roughly the concurrency,
 * because each stream gets its own congestion window.
 *
 * SECURITY (task #131 property, preserved): the single-PUT path binds the
 * declared body length INTO the signature so a client cannot declare 1 byte and
 * PUT 500 MB. Every presigned PART URL below does the same via
 * `signableHeaders`, so the per-part length is enforced by S3 itself. Without
 * that, multipart would be a wide-open bypass of the very cap #131 closed —
 * a client could ask for 32 part URLs and push arbitrary bytes through each.
 *
 * COST: parts uploaded against an incomplete multipart upload are STORED AND
 * BILLED indefinitely until the upload is completed or aborted. Every caller
 * must abort on cancel and on unrecoverable error — see
 * `abortMultipartUpload`. (A bucket lifecycle rule is the belt-and-braces
 * backstop for aborts that never arrive; see the note on that function.)
 */

// Re-exported from the client-safe planner so server code has one import for
// storage concerns. They are DEFINED in `lib/upload/part-plan` because that
// module is reached from client components and must never pull in the AWS SDK.
export { S3_MIN_PART_SIZE, S3_MAX_PARTS } from "@/lib/upload/part-plan";
import { S3_MAX_PARTS } from "@/lib/upload/part-plan";

/**
 * Begin a multipart upload and return its `uploadId`.
 *
 * `contentType` is recorded ONCE here, on the multipart upload itself — S3
 * ignores `Content-Type` on individual part uploads and stamps the assembled
 * object with the type given at create time. That is why the part URLs below
 * bind only `content-length`: binding a per-part content type would constrain
 * a header that does not affect the stored object.
 */
export async function createMultipartUpload(
  path: string,
  contentType?: string,
): Promise<string> {
  const client = getS3Client();
  const res = await client.send(
    new CreateMultipartUploadCommand({
      Bucket: getBucket(),
      Key: path,
      ...(contentType ? { ContentType: contentType } : {}),
    }),
  );
  if (!res.UploadId) {
    throw new Error("S3 CreateMultipartUpload returned no UploadId");
  }
  return res.UploadId;
}

/**
 * Presign a single `UploadPart` PUT, binding that part's EXACT byte length into
 * the signature.
 *
 * `partNumber` is 1-based (S3's convention). `partLength` must be the exact
 * number of bytes the browser will send for this part; S3 recomputes the
 * signature from the request's real `Content-Length` and rejects any mismatch
 * with `SignatureDoesNotMatch` before storing a byte.
 *
 * Default expiry is 1 hour rather than the single-PUT's 15 minutes: a 500 MB
 * upload on a slow connection can legitimately outlive 900 seconds, and a part
 * URL that expires mid-upload strands the whole multipart upload.
 */
export async function createSignedPartUploadUrl(
  path: string,
  uploadId: string,
  partNumber: number,
  partLength: number,
  expiresIn: number = 3600,
): Promise<string> {
  if (!Number.isInteger(partNumber) || partNumber < 1 || partNumber > S3_MAX_PARTS) {
    throw new Error(
      `createSignedPartUploadUrl: partNumber must be an integer in 1..${S3_MAX_PARTS} (got ${partNumber})`,
    );
  }
  if (!Number.isInteger(partLength) || partLength <= 0) {
    throw new Error(
      `createSignedPartUploadUrl: partLength must be a positive integer (got ${partLength})`,
    );
  }
  const client = getS3Client();
  const command = new UploadPartCommand({
    Bucket: getBucket(),
    Key: path,
    UploadId: uploadId,
    PartNumber: partNumber,
    ContentLength: partLength,
  });
  return getSignedUrl(client, command, {
    expiresIn,
    // Task #131, per part. See the block comment above — omitting this would
    // make the multipart route a bypass of the 500 MB cap.
    signableHeaders: new Set(["content-length"]),
  });
}

/** One finished part, as S3 needs it to assemble the object. */
export type CompletedPart = { partNumber: number; etag: string };

/**
 * Ask S3 which parts it actually holds for an in-progress multipart upload.
 *
 * This is the AUTHORITATIVE source of part ETags and exists so the complete
 * route never has to trust (or even require) the browser's ETag list. A
 * cross-origin `fetch`/XHR can only read `ETag` off a part response if the
 * bucket's CORS config lists it in `ExposeHeaders`; if it does not, the browser
 * silently returns `null` and a client-ETag-only design breaks with no useful
 * error. Listing server-side removes that dependency entirely.
 *
 * Handles S3's pagination (1000 parts per page) so it is correct for any legal
 * part count.
 */
export async function listMultipartParts(
  path: string,
  uploadId: string,
): Promise<CompletedPart[]> {
  const client = getS3Client();
  const bucket = getBucket();
  const parts: CompletedPart[] = [];
  let marker: number | undefined = undefined;
  for (;;) {
    // Explicitly annotated: `marker` is derived from this response and feeds
    // back into the next request, which TypeScript reads as a circular
    // initializer (TS7022) without a declared type here.
    const res: ListPartsCommandOutput = await client.send(
      new ListPartsCommand({
        Bucket: bucket,
        Key: path,
        UploadId: uploadId,
        ...(marker !== undefined ? { PartNumberMarker: String(marker) } : {}),
      }),
    );
    for (const p of res.Parts ?? []) {
      if (typeof p.PartNumber === "number" && typeof p.ETag === "string") {
        parts.push({ partNumber: p.PartNumber, etag: p.ETag });
      }
    }
    if (!res.IsTruncated) break;
    const next: string | undefined = res.NextPartNumberMarker;
    const parsed: number = Number(next);
    if (!Number.isFinite(parsed)) break;
    marker = parsed;
  }
  // S3 rejects `CompleteMultipartUpload` unless parts are in ascending order.
  return parts.sort((a, b) => a.partNumber - b.partNumber);
}

/**
 * Assemble the uploaded parts into the final object.
 *
 * Parts are sorted by part number here rather than trusting caller order — S3
 * returns `InvalidPartOrder` for an out-of-order list, and the client uploads
 * parts CONCURRENTLY so its natural completion order is not part order.
 */
export async function completeMultipartUpload(
  path: string,
  uploadId: string,
  parts: CompletedPart[],
): Promise<void> {
  if (parts.length === 0) {
    throw new Error("completeMultipartUpload: no parts to complete");
  }
  const client = getS3Client();
  await client.send(
    new CompleteMultipartUploadCommand({
      Bucket: getBucket(),
      Key: path,
      UploadId: uploadId,
      MultipartUpload: {
        Parts: [...parts]
          .sort((a, b) => a.partNumber - b.partNumber)
          .map((p) => ({ PartNumber: p.partNumber, ETag: p.etag })),
      },
    }),
  );
}

/**
 * Discard an in-progress multipart upload and free its parts.
 *
 * MANDATORY on cancel and on unrecoverable error. S3 keeps and BILLS the parts
 * of an abandoned multipart upload forever otherwise — they are invisible in
 * the object listing, so the charge accrues silently.
 *
 * OWNER ACTION (cannot be done from code, listed in the report): add an
 * `AbortIncompleteMultipartUpload` lifecycle rule to the bucket as a backstop
 * for aborts that never arrive at all — a closed laptop lid, a crashed tab, a
 * lost network. Code can only abort when code still runs.
 */
/**
 * True when S3 says a multipart upload no longer exists — it either already
 * completed (the race every abort path has to survive) or was already aborted.
 *
 * Matched on `name`/`Code` rather than the message: the AWS SDK v3 surfaces
 * this as a `NoSuchUpload` service exception, and the human-readable message is
 * not part of the contract. `$metadata.httpStatusCode === 404` is the
 * belt-and-braces arm for a transport that loses the code.
 *
 * Lives here, next to the abort verb, because EVERY abort route needs it and a
 * second private copy would be free to drift. Getting this predicate wrong in
 * one place means either a spurious 500 on a benign double-cancel, or — far
 * worse — a completed object that is never cleaned up and bills forever.
 */
export function isNoSuchUploadError(err: unknown): boolean {
  const e = err as {
    name?: string;
    Code?: string;
    $metadata?: { httpStatusCode?: number };
  } | null;
  return (
    e?.name === "NoSuchUpload" ||
    e?.Code === "NoSuchUpload" ||
    e?.$metadata?.httpStatusCode === 404
  );
}

export async function abortMultipartUpload(
  path: string,
  uploadId: string,
): Promise<void> {
  const client = getS3Client();
  await client.send(
    new AbortMultipartUploadCommand({
      Bucket: getBucket(),
      Key: path,
      UploadId: uploadId,
    }),
  );
}

/**
 * Build a `Content-Disposition: attachment` value that survives a hostile
 * filename. The name comes from user upload, so it reaches an HTTP header
 * (and an S3 signature) unfiltered otherwise: a quote, a backslash or a CR/LF
 * would break or split the header. ASCII-folded `filename=` for old clients,
 * RFC 5987 `filename*=` for everything else.
 */
function attachmentDisposition(filename: string): string {
  const ascii =
    filename.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_").trim() ||
    "download";
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(filename)}`;
}

/**
 * Generate a presigned GET URL so the worker can fetch the video.
 * Expires in 1 hour (3600 seconds).
 *
 * ⚠️ INLINE BY DEFAULT, AND THAT DEFAULT IS LOAD-BEARING. Almost every caller
 * needs the browser to RENDER what it gets — an `<img>` avatar or campaign
 * logo, a `<video>` the player streams, a lesson playback URL, a PDF a leader
 * previews in a tab, a logo pasted into an email, plus the worker and the
 * transcription API which just read the bytes. Sending `attachment` to any of
 * those breaks them.
 *
 * Pass `attachmentFilename` on the paths that must SAVE the file instead. The
 * header is the only thing that can do it: `<a download>` is ignored on a
 * cross-origin href, and every one of these URLs is cross-origin S3.
 */
export async function createSignedDownloadUrl(
  path: string,
  expiresIn: number = 3600,
  attachmentFilename?: string | null,
): Promise<string> {
  const client = getS3Client();
  const command = new GetObjectCommand({
    Bucket: getBucket(),
    Key: path,
    ...(attachmentFilename
      ? { ResponseContentDisposition: attachmentDisposition(attachmentFilename) }
      : {}),
  });
  return getSignedUrl(client, command, { expiresIn });
}

/**
 * Delete a file from S3.
 */
export async function deleteStorageObject(path: string): Promise<void> {
  const client = getS3Client();
  await client.send(
    new DeleteObjectCommand({ Bucket: getBucket(), Key: path })
  );
}

/** Suffix of the cached Instagram-compatible encode of a video object. */
export const INSTAGRAM_COMPAT_SUFFIX = ".compat.mp4";

/**
 * The Instagram-compat cache key for a video key.
 *
 * DERIVED, not stored — exactly like `lessonRenditionPath` in
 * lib/community/lesson-transcode.ts, and for the same reason: every path that
 * destroys a video object has to be able to NAME the derived encode that sits
 * beside it, without having read a column that may not exist yet.
 *
 * Lives HERE rather than in lib/posting/transcode-for-instagram.ts (where it
 * used to be a private function) so the delete paths can import it without
 * pulling that module's ffmpeg/child_process surface into a Next.js route
 * bundle. A second copy of the ".compat.mp4" literal is what leaked objects in
 * the first place, so there is exactly one.
 *
 * ⚠️ The stem rule is `lastIndexOf(".")` and MUST NOT be "improved". Every
 * compat object already in the production bucket was named by this exact rule;
 * changing it re-points the cache at a key that does not exist and orphans
 * every object it can no longer name.
 */
export function instagramCompatPath(originalPath: string): string {
  const dot = originalPath.lastIndexOf(".");
  const stem = dot > 0 ? originalPath.slice(0, dot) : originalPath;
  return `${stem}${INSTAGRAM_COMPAT_SUFFIX}`;
}

/**
 * Delete a video object AND the derived encodes cached beside it.
 *
 * Publishing to Instagram caches a compatible copy at
 * `instagramCompatPath(storagePath)`; nothing else in the codebase ever
 * references that key, so a caller that deletes only `storagePath` orphans it
 * in the bucket forever.
 *
 * Semantics deliberately match a bare `deleteStorageObject`: the ORIGINAL's
 * failure throws (callers order storage-before-DB precisely so they can abort
 * on it), while the sibling is best-effort. MOST videos are never published to
 * Instagram and therefore have NO sibling, so an absent one is the normal case
 * — and S3 `DeleteObject` is a no-op 204 for a missing key, so it is not even
 * an error.
 */
export async function deleteVideoObject(path: string): Promise<void> {
  await deleteStorageObject(path);
  await deleteStorageObject(instagramCompatPath(path)).catch((e) =>
    console.warn(
      `[storage] Could not delete the Instagram-compat sibling of ${path}:`,
      e instanceof Error ? e.message : e,
    ),
  );
}

/** A key S3 refused to delete, so the caller can log it as a known orphan. */
export type StorageDeleteError = {
  path: string;
  code: string | null;
  message: string | null;
};

/** S3 `DeleteObjects` accepts at most 1000 keys per request. */
const DELETE_OBJECTS_BATCH_SIZE = 1000;

/**
 * Delete many objects using S3's batch `DeleteObjects` API.
 *
 * Why this exists: deleting an org-resources folder subtree could mean hundreds
 * of keys. Fanning that out as N `deleteStorageObject` calls built N separate
 * `S3Client`s and fired N concurrent requests, and every failure was swallowed
 * — so a partial failure became permanent, unreported orphan storage. This
 * batches by 1000 on ONE client and RETURNS the per-key failures instead of
 * hiding them, so the caller can log what leaked.
 *
 * Never throws for individual key failures (S3 reports those in the response
 * body); it does throw if the request itself fails, which the caller should
 * treat as "all keys in that batch may be orphaned".
 */
export async function deleteStorageObjects(
  paths: string[],
  signal?: AbortSignal,
): Promise<{ deleted: number; errors: StorageDeleteError[] }> {
  const unique = [
    ...new Set(paths.filter((p): p is string => typeof p === "string" && p.length > 0)),
  ];
  if (unique.length === 0) return { deleted: 0, errors: [] };

  const client = getS3Client();
  const bucket = getBucket();
  let deleted = 0;
  const errors: StorageDeleteError[] = [];

  for (let i = 0; i < unique.length; i += DELETE_OBJECTS_BATCH_SIZE) {
    const chunk = unique.slice(i, i + DELETE_OBJECTS_BATCH_SIZE);
    const res = await client.send(
      new DeleteObjectsCommand({
        Bucket: bucket,
        Delete: { Objects: chunk.map((Key) => ({ Key })), Quiet: true },
      }),
      ...(signal ? [{ abortSignal: signal }] : []),
    );
    for (const err of res.Errors ?? []) {
      errors.push({
        path: err.Key ?? "(unknown)",
        code: err.Code ?? null,
        message: err.Message ?? null,
      });
    }
    deleted += chunk.length - (res.Errors?.length ?? 0);
  }

  return { deleted, errors };
}

/**
 * Copy an object within the bucket. Used to add a missing file extension to an
 * existing key so platform media fetchers see a recognizable video suffix.
 */
export async function copyStorageObject(
  srcPath: string,
  destPath: string,
): Promise<void> {
  const client = getS3Client();
  const bucket = getBucket();
  await client.send(
    new CopyObjectCommand({
      Bucket: bucket,
      CopySource: copySourceFor(bucket, srcPath),
      Key: destPath,
    }),
  );
}

/**
 * `x-amz-copy-source` is `bucket/key`, and S3 requires it URL-ENCODED; the AWS
 * SDK v3 sends it exactly as given. Unencoded, a key with a space or a
 * non-ASCII character (a Drive-imported filename such as `Clíp 1.mp4`) fails
 * the copy every time. Each key segment is percent-encoded and the `/`
 * separators are kept, so a plain key is unchanged. `Key` and `Bucket` are
 * encoded by the SDK itself and must not be.
 */
export function copySourceFor(bucket: string, srcPath: string): string {
  return `${bucket}/${srcPath.split("/").map(encodeURIComponent).join("/")}`;
}

/** Copy to a suffixed key when needed; returns the path that exists in S3. */
export async function ensureVideoStoragePathInBucket(
  path: string,
  mimeType: string | null | undefined,
): Promise<string> {
  const nextPath = ensureVideoStoragePath(path, mimeType);
  if (nextPath === path) return path;
  await copyStorageObject(path, nextPath);
  return nextPath;
}

/**
 * Upload a buffer directly to S3 (server-side upload).
 * Used for Google Drive imports where the server downloads and re-uploads.
 */
export async function uploadBuffer(
  path: string,
  buffer: Buffer,
  contentType: string
): Promise<void> {
  const client = getS3Client();
  await client.send(
    new PutObjectCommand({
      Bucket: getBucket(),
      Key: path,
      Body: buffer,
      ContentType: contentType,
    })
  );
}

/**
 * Get a public URL for a file in S3.
 *
 * Preference order:
 *   1. `MEDIA_CDN_URL` — a CloudFront distribution fronted by a custom
 *      subdomain (e.g. `https://media.rippleugc.com`). Required for TikTok
 *      Content Posting API — the URL prefix must be on a TikTok-verified
 *      domain or the publish call errors with `url_ownership_unverified`
 *      once the app passes audit. Using a subdomain of an already-verified
 *      Domain property (rippleugc.com) means TikTok auto-trusts it; no
 *      extra dashboard config needed beyond the existing Domain entry.
 *      CloudFront reaches the bucket through an Origin Access Control grant,
 *      so this branch will keep working after the bucket stops allowing
 *      anonymous reads — which is why it is the one to prefer.
 *
 *   2. Direct S3 public URL — used when `MEDIA_CDN_URL` is unset or unusable.
 *      Works for unaudited TikTok posts (forced SELF_ONLY) and for Instagram,
 *      but will fail TikTok audit reviews.
 *
 * BUCKET ACCESS, AS OF 2026-08-14 — this paragraph used to claim the
 * opposite of what is now true, so read the correction, not just the
 * conclusion: the bucket policy carries ONLY an `AllowCloudFrontServicePrincipal`
 * statement (verified directly against AWS: `get-bucket-policy-status` returns
 * `"IsPublic": false`), and an anonymous GET on a real object key now 403s.
 * The unconditional `Principal: "*"` grant this paragraph used to describe is
 * GONE — branch 2 (the bare-bucket URL) therefore does NOT resolve
 * anonymously in production any more; only the CDN (branch 1) does.
 *
 * ⚠️ NOT THE SAME AS "LOCKED DOWN", THOUGH — one thing above is still true and
 * still matters: all four S3 PublicAccessBlock settings are still `false`, so
 * nothing at the account level stops a public policy from being re-added
 * later. Removing the grant closed the immediate hole; it did not remove the
 * ABILITY to reopen it. Treat "the bucket can never become public again" as
 * false, even though "the bucket is public today" is also false.
 *
 * The full history and the live verification live on `getPublicUrl` itself in
 * `lib/storage-url.ts` — this paragraph is kept in sync with that one; if they
 * ever disagree, `lib/storage-url.ts` is the one with the actual
 * implementation and the more recent verification.
 *
 * Both branches accept paths with or without a leading slash.
 *
 * The IMPLEMENTATION now lives in `lib/storage-url.ts` — a dependency-free
 * module — so the Edge runtime (`app/api/videos/serve/route.ts`) and
 * client-imported helpers (`lib/inspiration/thumbnail-proxy.ts`) can share the
 * exact same URL shaping without pulling the AWS SDK in behind it. Re-exported
 * here so the ~30 existing `@/lib/storage` call sites are unchanged.
 */
export {
  getPublicUrl,
  getMediaCdnOrigin,
  isValidMediaCdnOrigin,
  normalizeStoredMediaUrl,
  isBareBucketUrl,
  isDurableStorageHost,
  isMediaCdnHost,
  isS3StorageHost,
  MEDIA_CDN_HOST,
} from "./storage-url";

const VIDEO_EXT_BY_MIME: Record<string, string> = {
  "video/mp4": ".mp4",
  "video/quicktime": ".mov",
  "video/webm": ".webm",
  "video/x-msvideo": ".avi",
};

export function extensionForVideoMime(
  mimeType: string | null | undefined,
): string {
  const mime = (mimeType ?? "").toLowerCase().trim();
  if (mime && VIDEO_EXT_BY_MIME[mime]) return VIDEO_EXT_BY_MIME[mime];
  if (mime.startsWith("video/")) return ".mp4";
  return ".mp4";
}

export function storagePathHasFileExtension(path: string): boolean {
  const basename = path.split("/").pop() ?? "";
  return /\.[^./]+$/.test(basename);
}

/** Append a video extension when the storage key lacks one (Drive filenames often don't). */
export function ensureVideoStoragePath(
  path: string,
  mimeType: string | null | undefined,
): string {
  if (storagePathHasFileExtension(path)) return path;
  return `${path}${extensionForVideoMime(mimeType)}`;
}

/**
 * Check whether an S3 object exists. Used to detect cached transcoded
 * versions without re-downloading. Returns false on 404, throws on other
 * errors.
 */
export async function objectExists(path: string): Promise<boolean> {
  const client = getS3Client();
  try {
    await client.send(
      new HeadObjectCommand({ Bucket: getBucket(), Key: path })
    );
    return true;
  } catch (err: unknown) {
    if (
      typeof err === "object" &&
      err !== null &&
      "$metadata" in err &&
      typeof (err as { $metadata?: { httpStatusCode?: number } }).$metadata
        ?.httpStatusCode === "number" &&
      (err as { $metadata: { httpStatusCode: number } }).$metadata
        .httpStatusCode === 404
    ) {
      return false;
    }
    throw err;
  }
}

/**
 * Fetch S3 object metadata (HEAD only — no body bytes). Returns `null` on
 * 404; throws on any other error.
 *
 * Used by callers that need the object's `ContentLength` BEFORE
 * downloading it — e.g. the skill-output cache enforces a 200 MB cap on
 * its tarball, and without a HEAD preflight a tampered/oversized object
 * would fill `/tmp` before the post-download size check ran.
 */
export async function headObject(path: string, signal?: AbortSignal): Promise<
  { contentLength: number | null; contentType: string | null } | null
> {
  const client = getS3Client();
  try {
    const res = await client.send(
      new HeadObjectCommand({ Bucket: getBucket(), Key: path }),
      ...(signal ? [{ abortSignal: signal }] : []),
    );
    return {
      contentLength:
        typeof res.ContentLength === "number" ? res.ContentLength : null,
      contentType: res.ContentType ?? null,
    };
  } catch (err: unknown) {
    if (
      typeof err === "object" &&
      err !== null &&
      "$metadata" in err &&
      typeof (err as { $metadata?: { httpStatusCode?: number } }).$metadata
        ?.httpStatusCode === "number" &&
      (err as { $metadata: { httpStatusCode: number } }).$metadata
        .httpStatusCode === 404
    ) {
      return null;
    }
    throw err;
  }
}

/** One object as returned by `listStorageObjects`. */
export type StorageObjectSummary = {
  key: string;
  sizeBytes: number | null;
  lastModified: Date | null;
};

/**
 * List objects under a key prefix, newest-agnostic, capped at `maxKeys`.
 *
 * Added for the abandoned-ingredient sweep
 * (`lib/editor/ingredient-storage.ts`): finding bytes that no DB row
 * references requires enumerating the bucket, which nothing here could do.
 *
 * DELIBERATELY BOUNDED AND NON-PAGINATING. `maxKeys` is capped at S3's
 * per-request maximum of 1000 and the continuation token is dropped on the
 * floor, so one call can never turn into an unbounded scan of a bucket that
 * holds every video in the product. A sweep that needs more than one pass gets
 * the rest on its next scheduled run — a cron sweep is allowed to be eventually
 * complete; a cron sweep that walks a million keys in one transaction is not.
 */
export async function listStorageObjects(
  prefix: string,
  maxKeys = 1000,
): Promise<StorageObjectSummary[]> {
  const client = getS3Client();
  const res = await client.send(
    new ListObjectsV2Command({
      Bucket: getBucket(),
      Prefix: prefix,
      MaxKeys: Math.max(1, Math.min(1000, Math.floor(maxKeys))),
    }),
  );
  return (res.Contents ?? [])
    .filter((o): o is typeof o & { Key: string } => typeof o.Key === "string")
    .map((o) => ({
      key: o.Key,
      sizeBytes: typeof o.Size === "number" ? o.Size : null,
      lastModified: o.LastModified instanceof Date ? o.LastModified : null,
    }));
}

/**
 * Download an S3 object to a local file. Used by the transcoder to read the
 * source video onto the worker's local disk so ffmpeg/ffprobe can operate on
 * it. The caller is responsible for cleaning up the file when done.
 */
export async function downloadToLocalFile(
  path: string,
  localPath: string,
  // Bounds the WHOLE download, body included. The S3 client has no request
  // timeout of its own, so without one a socket that stalls mid-body hangs the
  // caller forever (the filmstrip and cover-render jobs pass one).
  signal?: AbortSignal,
): Promise<void> {
  const fs = await import("node:fs");
  const stream = await import("node:stream");
  const { pipeline } = await import("node:stream/promises");
  const client = getS3Client();
  const response = await client.send(
    new GetObjectCommand({ Bucket: getBucket(), Key: path }),
    ...(signal ? [{ abortSignal: signal }] : []),
  );
  if (!response.Body) {
    throw new Error(`Failed to download from S3: empty body for ${path}`);
  }
  // Body is a Readable stream in Node runtimes
  const readable = response.Body as InstanceType<typeof stream.Readable>;
  await pipeline(readable, fs.createWriteStream(localPath), signal ? { signal } : {});
}

/**
 * Upload a local file to S3. Used by the transcoder to write the remuxed/
 * re-encoded MP4 back to a cached `.compat.mp4` key.
 */
export async function uploadLocalFile(
  path: string,
  localPath: string,
  contentType: string,
): Promise<void> {
  const fs = await import("node:fs");
  const client = getS3Client();
  const buffer = await fs.promises.readFile(localPath);
  await client.send(
    new PutObjectCommand({
      Bucket: getBucket(),
      Key: path,
      Body: buffer,
      ContentType: contentType,
    })
  );
}

/**
 * Upload a local file with BOUNDED memory: one PUT up to 16 MiB, otherwise a
 * multipart upload that reads one 16 MiB part at a time. Used by the
 * video-import worker, where a file can be 500 MB.
 *
 * Not a single streamed PUT on purpose: measured against the QA MinIO, a
 * `createReadStream` body grew process buffers by ~173 MB for a 300 MB file.
 * A failed multipart upload is aborted (abandoned parts are billed).
 */
export const BOUNDED_UPLOAD_PART_BYTES = 16 * 1024 * 1024;

export async function uploadLocalFileInParts(
  path: string,
  localPath: string,
  contentType: string,
): Promise<void> {
  const fs = await import("node:fs");
  const handle = await fs.promises.open(localPath, "r");
  try {
    const { size } = await handle.stat();
    const readAt = async (position: number, length: number) => {
      const buffer = Buffer.allocUnsafe(length);
      const { bytesRead } = await handle.read(buffer, 0, length, position);
      if (bytesRead !== length) throw new Error("uploadLocalFileInParts: short read");
      return buffer;
    };
    const client = getS3Client();
    if (size <= BOUNDED_UPLOAD_PART_BYTES) {
      await client.send(new PutObjectCommand({ Bucket: getBucket(), Key: path, Body: await readAt(0, size), ContentType: contentType }));
      return;
    }
    const uploadId = await createMultipartUpload(path, contentType);
    try {
      const parts: CompletedPart[] = [];
      for (let position = 0, partNumber = 1; position < size; position += BOUNDED_UPLOAD_PART_BYTES, partNumber++) {
        const body = await readAt(position, Math.min(BOUNDED_UPLOAD_PART_BYTES, size - position));
        const res = await client.send(new UploadPartCommand({ Bucket: getBucket(), Key: path, UploadId: uploadId, PartNumber: partNumber, Body: body }));
        if (!res.ETag) throw new Error("S3 UploadPart returned no ETag");
        parts.push({ partNumber, etag: res.ETag });
      }
      await completeMultipartUpload(path, uploadId, parts);
    } catch (error) {
      await abortMultipartUpload(path, uploadId).catch(() => {});
      throw error;
    }
  } finally {
    await handle.close();
  }
}

/**
 * Download a file from S3 as a Buffer.
 * Used for streaming video content to the client.
 */
export async function downloadFile(path: string): Promise<Blob> {
  const client = getS3Client();
  const response = await client.send(
    new GetObjectCommand({ Bucket: getBucket(), Key: path })
  );

  if (!response.Body) {
    throw new Error(`Failed to download from S3: empty body for ${path}`);
  }

  const bytes = await response.Body.transformToByteArray();
  return new Blob([Buffer.from(bytes)]);
}
