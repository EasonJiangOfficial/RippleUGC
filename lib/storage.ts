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
  ListObjectsV2Command,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";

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
 */
function requireAwsCredentials(): { accessKeyId: string; secretAccessKey: string } {
  const accessKeyId = process.env.AWS_ACCESS_KEY_ID;
  const secretAccessKey = process.env.AWS_SECRET_ACCESS_KEY;
  if (typeof accessKeyId !== "string" || accessKeyId.trim().length === 0) {
    throw new Error(
      "AWS_ACCESS_KEY_ID env var is not configured (required for S3 access)",
    );
  }
  if (typeof secretAccessKey !== "string" || secretAccessKey.trim().length === 0) {
    throw new Error(
      "AWS_SECRET_ACCESS_KEY env var is not configured (required for S3 access)",
    );
  }
  return { accessKeyId, secretAccessKey };
}

function getS3Client(): S3Client {
  const credentials = requireAwsCredentials();
  return new S3Client({
    region: process.env.AWS_REGION ?? "us-east-1",
    credentials,
  });
}

function getBucket(): string {
  const bucket = process.env.S3_BUCKET_NAME?.trim();
  if (!bucket) throw new Error("S3_BUCKET_NAME env var is not configured");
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

/**
 * Generate a presigned GET URL so the worker can fetch the video.
 * Expires in 1 hour (3600 seconds).
 */
export async function createSignedDownloadUrl(
  path: string,
  expiresIn: number = 3600,
): Promise<string> {
  const client = getS3Client();
  const command = new GetObjectCommand({
    Bucket: getBucket(),
    Key: path,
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
      CopySource: `${bucket}/${srcPath}`,
      Key: destPath,
    }),
  );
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
 * BUCKET ACCESS, AS OF 2026-07-25 and RE-VERIFIED 2026-07-26 — stated plainly
 * because earlier versions of this comment claimed the opposite: the bucket
 * policy still carries an UNCONDITIONAL public-read grant to `Principal: "*"`,
 * and an anonymous HEAD on the bare-bucket host answers 200 (60/60 sampled
 * objects on 07-25; re-probed 07-26 with no credentials — 3/3 across the
 * `inspiration/` and `thumbs/` prefixes, still 200). Branch 2 therefore resolves in
 * production TODAY; it is NOT yet dev-only, and the bucket is NOT yet locked to
 * "no public access". Removing that grant so only the CloudFront OAC path can
 * read is PLANNED, and is gated on the persisted bare-bucket URLs being
 * migrated first — `scripts/rewrite-bare-s3-urls-to-cdn.ts` does that migration
 * and `scripts/lock-down-s3-public-read.ts` refuses to remove the grant while
 * any remain. Until it lands, treat "the bucket is private" as false.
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
export async function headObject(path: string): Promise<
  { contentLength: number | null; contentType: string | null } | null
> {
  const client = getS3Client();
  try {
    const res = await client.send(
      new HeadObjectCommand({ Bucket: getBucket(), Key: path }),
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
): Promise<void> {
  const fs = await import("node:fs");
  const stream = await import("node:stream");
  const { pipeline } = await import("node:stream/promises");
  const client = getS3Client();
  const response = await client.send(
    new GetObjectCommand({ Bucket: getBucket(), Key: path })
  );
  if (!response.Body) {
    throw new Error(`Failed to download from S3: empty body for ${path}`);
  }
  // Body is a Readable stream in Node runtimes
  const readable = response.Body as InstanceType<typeof stream.Readable>;
  await pipeline(readable, fs.createWriteStream(localPath));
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
