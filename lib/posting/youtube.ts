/**
 * YouTube Shorts publishing service using the YouTube Data API v3.
 *
 * Flow (resumable upload):
 *  1. POST metadata to /upload/youtube/v3/videos?uploadType=resumable&part=snippet,status
 *     → response Location header is the upload URL
 *  2. Stream video bytes from videoUrl (Supabase signed URL) and PUT to upload URL
 *  3. Response body contains the new video resource (id is the platformPostId)
 *
 * NOTE: This implementation targets Shorts only. Description always ends with #Shorts
 * and the upload assumes a vertical video ≤ 60s (validation upstream).
 *
 * Docs: https://developers.google.com/youtube/v3/docs/videos/insert
 */
import axios, { isAxiosError } from "axios";
import type { AxiosResponse } from "axios";
import type { Readable } from "stream";
import { isMediaCdnHost, normalizeStoredMediaUrl } from "@/lib/storage-url";

const YT_RESUMABLE_INIT_URL =
  "https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status";
const TITLE_MAX_LEN = 100;
const SHORTS_TAG = "#Shorts";
const MAX_RETRIES = 3;
const RETRY_BASE_DELAY_MS = 1_000;

interface PublishResult {
  platformPostId: string;
}

/** Per-post YouTube metadata the user selects in the planner. */
export interface YouTubePublishOptions {
  /** "public" | "unlisted" | "private" — YouTube Data API privacyStatus. */
  privacyStatus?: "public" | "unlisted" | "private";
  /** YouTube videoCategory id (e.g. "24" Entertainment). */
  categoryId?: string;
  /** COPPA self-declared made-for-kids flag. */
  selfDeclaredMadeForKids?: boolean;
}

const DEFAULT_PRIVACY_STATUS = "public" as const;
// YouTube category 24 = Entertainment. Picked as the default for UGC creator
// content; the user can change per-post in the planner. See
// lib/youtube/categories.ts for the full id-to-name map.
const DEFAULT_CATEGORY_ID = "24"; // Entertainment

/**
 * Publish a video to YouTube as a Short.
 *
 * @param accessToken decrypted Google OAuth access token
 * @param videoUrl    publicly readable URL to the video (e.g. Supabase signed URL)
 * @param title       video title (max 100 chars)
 * @param description video description; #Shorts will be appended if missing
 * @param options     per-post privacy / category / made-for-kids metadata
 */
export async function publishToYouTube(
  accessToken: string,
  videoUrl: string,
  title: string,
  description: string,
  options: YouTubePublishOptions = {},
): Promise<PublishResult> {
  const safeTitle = (title ?? "").trim().slice(0, TITLE_MAX_LEN) || "Untitled";
  const safeDescription = ensureShortsTag(description ?? "");

  // Host-swap a bare-bucket S3 URL onto the CDN so the byte stream below keeps
  // working after the bucket blocks anonymous reads. No-ops when MEDIA_CDN_URL
  // is unset. Done BEFORE the SSRF guard so the guard validates what we will
  // actually fetch.
  const sourceUrl = normalizeStoredMediaUrl(videoUrl) ?? videoUrl;

  // SSRF guard: only allow video URLs from storage we own. Strips any
  // user-influenced path before it reaches axios.get(stream).
  assertAllowedVideoHost(sourceUrl);

  // Log only origin + path — never the query string (signed URLs embed credentials).
  const safeVideoLocation = (() => {
    try {
      const u = new URL(sourceUrl);
      return u.origin + u.pathname;
    } catch {
      return "[invalid-url]";
    }
  })();
  console.log("[youtube] Publishing short:", {
    titleLength: safeTitle.length,
    descriptionLength: safeDescription.length,
    videoLocation: safeVideoLocation,
  });

  // Step 1: Initiate resumable upload (metadata) — retry on 5xx.
  const uploadUrl = await withRetry(() =>
    initResumableUpload(accessToken, safeTitle, safeDescription, options),
  );

  // Step 2: Stream the video bytes from the source URL into the upload URL.
  // `sourceUrl`, NOT `videoUrl` — this must be the exact URL the SSRF guard
  // above validated, and the CDN-normalised one that survives bucket lockdown.
  const result = await withRetry(() => streamVideoToUploadUrl(uploadUrl, sourceUrl));

  const videoId: string | undefined = result.data?.id;
  if (!videoId) {
    throw new Error(`YouTube upload completed but no video id returned: ${JSON.stringify(result.data)}`);
  }

  console.log("[youtube] Published:", { videoId });
  return { platformPostId: videoId };
}

/**
 * Reject any videoUrl whose host is not storage we own. Defense-in-depth
 * against a future bug or injection that lets a non-trusted URL reach the
 * stream call.
 *
 * ── BUG FIXED HERE (2026-07-25) ───────────────────────────────────────────
 * This guard previously allowed ONLY `<bucket>.s3.<region>.amazonaws.com`. But
 * the caller passes `getPublicUrl(storagePath)`, and in every environment where
 * publishing actually runs `MEDIA_CDN_URL` is set — so `getPublicUrl` emits
 * `https://media.rippleugc.com/…` and this guard threw
 * "blocked SSRF" on the app's OWN, correct URL. The path is dormant rather than
 * observed-broken only because production has 0 YOUTUBE_DIRECT connected
 * accounts (verified: 402 rows, all POST_FOR_ME or META_DIRECT); a reviewer
 * connecting a YouTube channel routes here (`resolveDirectProviderFor`) and
 * would have hit it immediately.
 *
 * Both hosts are accepted now. The bare-bucket host stays allowed so a
 * MEDIA_CDN_URL-less environment (local dev) is not broken by this guard —
 * though such a URL will stop being *fetchable* once the bucket blocks
 * anonymous reads, which is why the caller normalises it onto the CDN first.
 */
function assertAllowedVideoHost(videoUrl: string): void {
  let parsed: URL;
  try {
    parsed = new URL(videoUrl);
  } catch {
    throw new Error("YouTube publish: videoUrl is not a valid URL");
  }
  if (parsed.protocol !== "https:") {
    throw new Error(`YouTube publish: videoUrl must be https (got ${parsed.protocol})`);
  }
  const host = parsed.hostname.toLowerCase();
  // 1. The media CDN — what getPublicUrl emits whenever MEDIA_CDN_URL is set.
  if (isMediaCdnHost(host)) return;
  // 2. Bucket-style host: `<bucket>.s3.<region>.amazonaws.com`. Still pinned to
  //    OUR bucket name rather than any `*.amazonaws.com`, so the SSRF guard
  //    stays as tight as it was.
  const bucket = process.env.S3_BUCKET_NAME?.trim();
  const region = process.env.AWS_REGION ?? "us-east-1";
  if (bucket && host === `${bucket}.s3.${region}.amazonaws.com`.toLowerCase()) {
    return;
  }
  throw new Error(
    `YouTube publish: blocked SSRF — videoUrl host not allowed (${parsed.hostname})`,
  );
}

/**
 * Initiate a resumable upload session. Returns the upload URL from the Location header.
 */
async function initResumableUpload(
  accessToken: string,
  title: string,
  description: string,
  options: YouTubePublishOptions,
): Promise<string> {
  const body = {
    snippet: {
      title,
      description,
      categoryId: options.categoryId ?? DEFAULT_CATEGORY_ID,
      defaultLanguage: "en",
    },
    status: {
      privacyStatus: options.privacyStatus ?? DEFAULT_PRIVACY_STATUS,
      // COPPA: self-declared made-for-kids. The caller (worker) always
      // passes an explicit value sourced from the per-post PostTarget
      // field; the `?? false` fallback only covers legacy direct calls.
      selfDeclaredMadeForKids: options.selfDeclaredMadeForKids ?? false,
    },
  };

  const res = await axios.post(YT_RESUMABLE_INIT_URL, body, {
    headers: {
      Authorization: `Bearer ${accessToken}`,
      "Content-Type": "application/json; charset=UTF-8",
      "X-Upload-Content-Type": "video/*",
    },
    // Resumable init returns 200 with the Location header — don't follow it.
    maxRedirects: 0,
    validateStatus: (s) => s >= 200 && s < 300,
  });

  const uploadUrl = res.headers["location"] ?? res.headers["Location"];
  if (!uploadUrl || typeof uploadUrl !== "string") {
    throw new Error(
      `YouTube resumable init returned no Location header (status ${res.status})`,
    );
  }
  return uploadUrl;
}

/**
 * Stream the source video into the resumable upload URL.
 */
async function streamVideoToUploadUrl(
  uploadUrl: string,
  videoUrl: string,
): Promise<AxiosResponse<{ id?: string }>> {
  // Pull the video from storage as a stream so we don't buffer the entire file in memory.
  const sourceRes = await axios.get<Readable>(videoUrl, {
    responseType: "stream",
    timeout: 60_000,
  });

  const contentLengthHeader = sourceRes.headers["content-length"];
  const contentLength =
    typeof contentLengthHeader === "string" ? Number(contentLengthHeader) : undefined;

  const headers: Record<string, string> = {
    "Content-Type": "video/*",
  };
  if (contentLength && Number.isFinite(contentLength) && contentLength > 0) {
    headers["Content-Length"] = String(contentLength);
  }

  const uploadRes = await axios.put<{ id?: string }>(uploadUrl, sourceRes.data, {
    headers,
    // Allow large files: disable response size cap.
    maxBodyLength: Infinity,
    maxContentLength: Infinity,
    validateStatus: (s) => s >= 200 && s < 300,
  });

  return uploadRes;
}

/**
 * Ensure the description ends with #Shorts so YouTube classifies it as a Short.
 */
function ensureShortsTag(description: string): string {
  const trimmed = description.trim();
  if (/(^|\s)#Shorts(\s|$)/i.test(trimmed)) return trimmed;
  if (trimmed.length === 0) return SHORTS_TAG;
  return `${trimmed}\n\n${SHORTS_TAG}`;
}

/**
 * Run an async operation with exponential-backoff retries on transient (5xx) errors.
 */
async function withRetry<T>(op: () => Promise<T>): Promise<T> {
  let lastErr: unknown;
  for (let attempt = 0; attempt < MAX_RETRIES; attempt++) {
    try {
      return await op();
    } catch (err: unknown) {
      lastErr = err;
      const status = isAxiosError(err) ? err.response?.status : undefined;
      const retryable = status !== undefined && status >= 500 && status < 600;
      if (!retryable || attempt === MAX_RETRIES - 1) {
        throw err;
      }
      const delay = RETRY_BASE_DELAY_MS * Math.pow(2, attempt);
      console.warn(
        `[youtube] Transient error (HTTP ${status}), retrying in ${delay}ms (attempt ${attempt + 1}/${MAX_RETRIES})`,
      );
      await sleep(delay);
    }
  }
  throw lastErr;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
