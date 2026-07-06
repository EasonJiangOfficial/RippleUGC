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
  HeadObjectCommand,
  CopyObjectCommand,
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
 */
export async function createSignedUploadUrl(path: string, contentType?: string): Promise<string> {
  const client = getS3Client();
  const command = new PutObjectCommand({
    Bucket: getBucket(),
    Key: path,
    ...(contentType ? { ContentType: contentType } : {}),
  });
  return getSignedUrl(client, command, { expiresIn: 900 });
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
 *      Lets us lock the underlying S3 bucket to "no public access" (only
 *      CloudFront fetches via OAC).
 *
 *   2. Direct S3 public URL — fallback for local dev / before CloudFront
 *      is set up. Works for unaudited TikTok posts (forced SELF_ONLY) and
 *      for Instagram, but will fail TikTok audit reviews.
 *
 * Both branches accept paths with or without a leading slash.
 */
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

export function getPublicUrl(path: string): string {
  const cdn = process.env.MEDIA_CDN_URL?.trim().replace(/\/+$/, "");
  const cleanPath = path.replace(/^\/+/, "");
  // Percent-encode each path SEGMENT so an object key with spaces, `?`, `#`,
  // `&`, etc. produces a VALID URL. Drive imports key the object by filename
  // (e.g. "lowkey both??.mp4"), so without this the URL ends up as
  // ".../lowkey both??.mp4" — the raw space + `?` make it malformed and
  // Post for Me's media fetcher rejects it ("All media failed to process").
  // The S3 object key keeps the raw characters; only the URL is encoded, and
  // S3/CloudFront decode it back to the key. Slashes stay literal (segment
  // separators); encodeURIComponent handles the rest.
  const encodedPath = cleanPath.split("/").map(encodeURIComponent).join("/");
  if (cdn) {
    return `${cdn}/${encodedPath}`;
  }
  const bucket = getBucket();
  const region = process.env.AWS_REGION ?? "us-east-1";
  return `https://${bucket}.s3.${region}.amazonaws.com/${encodedPath}`;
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
