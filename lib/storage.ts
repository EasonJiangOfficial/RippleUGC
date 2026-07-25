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

/**
 * True when `raw` is usable as the `MEDIA_CDN_URL` origin prefix.
 *
 * INCIDENT THIS EXISTS FOR (2026-07-18 → 2026-07-25): the Inspiration-Scraper
 * Railway service had `MEDIA_CDN_URL` set to the literal 11-character string
 * `[SENSITIVE]` — a redaction placeholder pasted where the hostname belonged.
 * `getPublicUrl` only checked TRUTHINESS, so that placeholder passed and 1,018
 * `PublicCreatorVideo` rows were persisted with a `thumbnailUrl` of
 * `[SENSITIVE]/inspiration/example-videos/<key>.jpg`. Those strings throw in
 * `new URL()`, so every downstream guard treated them as "not directly
 * servable" and fell through to `/api/thumbnail`, which then failed — a blank
 * tile on essentially every inspiration card. Nothing logged; the corruption
 * was only found a WEEK later from a user screenshot.
 *
 * The rule: an absolute `http(s)` URL whose hostname contains a dot. That
 * rejects the placeholder (unparseable), a bare word like `mediacdn`
 * (unparseable — no scheme), an empty string (see `resolveMediaCdnOrigin`),
 * a non-web scheme (`ftp:`, `javascript:`, `s3:`), and a dotless host
 * (`https://localhost`, `https://media`) which no public media fetcher —
 * browser, Instagram, TikTok — can resolve anyway.
 *
 * A trailing slash is FINE and is stripped by `resolveMediaCdnOrigin`; a path
 * prefix (`https://media.rippleugc.com/assets`) is also fine.
 *
 * Exported so tests and the env-consumer guard test can assert against the one
 * definition instead of re-implementing it.
 */
export function isValidMediaCdnOrigin(raw: string | null | undefined): boolean {
  const trimmed = raw?.trim();
  if (!trimmed) return false;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return false;
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return false;
  const host = parsed.hostname;
  if (!host) return false;
  return host.includes(".");
}

/**
 * Distinct invalid values already reported, so a hot loop (a 50-video creator
 * sync calls `getPublicUrl` once per thumbnail) emits ONE line per process
 * rather than thousands. Env vars don't change mid-process, so this holds at
 * most one entry — but every fresh deploy/worker boot re-reports, which is
 * what makes the misconfiguration impossible to miss for a week.
 */
const reportedInvalidCdnOrigins = new Set<string>();

/**
 * The validated `MEDIA_CDN_URL` origin, or `null` to use the bucket URL.
 *
 * THROW vs. FALL BACK — deliberate, and the reasoning is load-bearing:
 *
 *  - A throw here is SWALLOWED where it matters most. `getPublicUrl` is called
 *    inside `mirrorThumbnailToStorage`'s own try/catch
 *    (lib/inspiration/thumbnail-mirror.ts) and inside `mirrorThumbnailBytes`'s.
 *    Both are best-effort by contract, so a throw would be caught, downgraded
 *    to `durable: false`, and the row would persist the EXPIRING platform URL
 *    instead — trading one silent corruption for a different one, with no more
 *    ops signal than before.
 *  - A throw would also 500 roughly a dozen request-path callers (dashboard,
 *    posts, campaigns, portfolio, review-link) that merely decorate a JSON
 *    response with a media URL. A bad CDN hostname would take the app DOWN
 *    rather than degrade it.
 *  - The fallback is not a guess: it is the SAME bare-bucket branch this
 *    function already takes in local dev, it is a genuinely valid absolute
 *    URL, and `isDurableThumbnailUrl` / `isDirectServableThumbnailUrl` already
 *    accept `*.amazonaws.com` — so a row written during a misconfiguration is
 *    correct-and-durable, not poison.
 *
 * Loudness is what actually closes the incident: `console.error` (not `warn`,
 * not silence) naming the variable, the bad value, and the fix. That is the
 * signal that was missing for a week.
 */
function resolveMediaCdnOrigin(): string | null {
  const raw = process.env.MEDIA_CDN_URL?.trim();
  // Unset / blank is a SUPPORTED configuration (local dev, pre-CloudFront) —
  // fall through to the bucket URL silently, exactly as before.
  if (!raw) return null;
  if (!isValidMediaCdnOrigin(raw)) {
    if (!reportedInvalidCdnOrigins.has(raw)) {
      reportedInvalidCdnOrigins.add(raw);
      console.error(
        `[storage] MEDIA_CDN_URL is MISCONFIGURED: ${JSON.stringify(raw)} is not an ` +
          `absolute http(s) URL with a dotted hostname. IGNORING it and emitting ` +
          `direct S3 bucket URLs instead. Every media URL produced by this process ` +
          `until the variable is fixed will point at the bucket, not the CDN. ` +
          `Set MEDIA_CDN_URL to e.g. "https://media.rippleugc.com" on this service.`,
      );
    }
    return null;
  }
  return raw.replace(/\/+$/, "");
}

export function getPublicUrl(path: string): string {
  // NEVER read process.env.MEDIA_CDN_URL directly here — see
  // `resolveMediaCdnOrigin`. A bare truthiness check on the raw value is the
  // exact line that corrupted 1,018 production rows.
  const cdn = resolveMediaCdnOrigin();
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
