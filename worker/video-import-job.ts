/**
 * The video-import job: download a Drive or file URL, check that it really is
 * a video, store it, and create the Video row. Pure logic with injected IO, so
 * it is unit-tested without Redis (worker/video-import.ts only registers it).
 */
import { UnrecoverableError } from "bullmq";
import { Prisma } from "@prisma/client";
import type { prisma as appPrisma } from "@/lib/prisma";
import { safeFetch, SafeFetchError, type SafeFetchResult } from "@/lib/net/safe-fetch";
import { MAX_VIDEO_SIZE_BYTES } from "@/lib/videos/upload-limits";
import {
  driveDownloadUrl, driveFileId, VIDEO_IMPORT_ERRORS as E,
  type VideoImportJobData, type VideoImportResult,
} from "@/lib/videos/import-source";

/** `retryable` is false for anything a second attempt cannot fix. */
export class VideoImportError extends Error {
  constructor(message: string, readonly retryable = false) {
    super(message);
    this.name = "VideoImportError";
  }
}

/**
 * BullMQ retries a plain Error and stops at UnrecoverableError. The message
 * becomes failedReason, which the status route shows, so it is always one of
 * the user-facing messages; an unexpected error is logged and made generic.
 */
export function toJobError(error: unknown, jobId?: string): Error {
  if (error instanceof VideoImportError) return error.retryable ? new Error(error.message) : new UnrecoverableError(error.message);
  console.error(`[video-import] job=${jobId} unexpected failure:`, error instanceof Error ? error.message : String(error));
  return new Error(E.failed);
}

export interface FetchOptions { file: string; maxRedirects: number }

export interface VideoImportDeps {
  /** Streams the body to `options.file`. */
  fetch: (url: string, options: FetchOptions) => Promise<SafeFetchResult>;
  /** A Video row with this id, or null. */
  findVideo: (id: string) => Promise<{ userId: string } | null>;
  canUpload: (userId: string) => Promise<{ allowed: true } | { allowed: false; reason: string }>;
  /** Streams the local file to storage. */
  upload: (path: string, localPath: string, contentType: string) => Promise<void>;
  deleteObject: (path: string) => Promise<void>;
  /**
   * Creates the Video row AND counts the upload in one transaction. Resolves
   * without error when the row already exists (a concurrent or stalled run
   * created it), so the count goes up exactly once per Video.
   */
  createVideoAndCount: (data: { id: string; userId: string; filename: string; storagePath: string; sizeBytes: bigint; mimeType: string }) => Promise<void>;
  /** A fresh temp file path. The job deletes every one it takes. */
  tempFile: () => string;
  removeFile: (path: string) => Promise<void>;
}

type VideoRow = Parameters<VideoImportDeps["createVideoAndCount"]>[0];

/**
 * The real createVideoAndCount: the Video row and the upload count commit
 * together. A unique-id violation means another run of the same job already
 * committed both, so it is success, not a second count.
 */
export function createVideoAndCountWith(
  db: Pick<typeof appPrisma, "$transaction">,
  count: (userId: string, tx: Prisma.TransactionClient) => Promise<void>,
) {
  return async (data: VideoRow): Promise<void> => {
    try {
      await db.$transaction(async tx => {
        await tx.video.create({ data });
        await count(data.userId, tx);
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") return;
      throw error;
    }
  };
}

export const defaultFetch = (url: string, { file, maxRedirects }: FetchOptions) => safeFetch(url, {
  file, maxBytes: MAX_VIDEO_SIZE_BYTES, connectTimeoutMs: 15_000, totalTimeoutMs: 10 * 60_000, maxRedirects,
});

/** Drive: uc → drive.usercontent → (private) accounts.google.com sign-in takes up to 4 hops. */
export const DRIVE_MAX_REDIRECTS = 5;
export const URL_MAX_REDIRECTS = 3;

const EXT: Record<string, string> = { "video/mp4": ".mp4", "video/quicktime": ".mov", "video/webm": ".webm", "video/x-msvideo": ".avi" };
// ftyp brands that are pictures or audio, not video.
const NOT_VIDEO_BRANDS = new Set(["heic", "heix", "hevc", "hevx", "mif1", "msf1", "avif", "avis", "M4A ", "M4B ", "M4P ", "crx "]);

// Classic QuickTime files can open with one of these atoms instead of ftyp.
const QUICKTIME_ATOMS = new Set(["moov", "mdat", "wide", "free", "skip"]);

/** Reads an EBML variable-length integer at `at`: [value, byteLength] or null. */
function vint(buf: Buffer, at: number): [number, number] | null {
  if (at >= buf.length) return null;
  const first = buf[at];
  let length = 1;
  while (length <= 8 && !(first & (0x80 >> (length - 1)))) length++;
  if (length > 8 || at + length > buf.length) return null;
  let value = first & (0xff >> length);
  for (let i = 1; i < length; i++) value = value * 256 + buf[at + i];
  return [value, length];
}

/** The EBML header's DocType string, or null. */
function ebmlDocType(head: Buffer): string | null {
  const headerSize = vint(head, 4);
  if (!headerSize) return null;
  let at = 4 + headerSize[1];
  const end = Math.min(head.length, at + headerSize[0]);
  while (at + 2 < end) {
    const id = head.readUInt16BE(at);
    const size = vint(head, at + 2);
    if (!size) return null;
    const body = at + 2 + size[1];
    if (id === 0x4282) return head.toString("latin1", body, Math.min(body + size[0], head.length));
    at = body + size[0];
  }
  return null;
}

/** The real MIME from the first bytes, or null when it is not a supported video. */
export function sniffVideoMime(head: Buffer): string | null {
  if (head.length >= 12 && head.toString("latin1", 4, 8) === "ftyp") {
    const brand = head.toString("latin1", 8, 12);
    if (NOT_VIDEO_BRANDS.has(brand)) return null;
    return brand === "qt  " ? "video/quicktime" : "video/mp4";
  }
  if (head.length >= 8 && QUICKTIME_ATOMS.has(head.toString("latin1", 4, 8))) return "video/quicktime";
  if (head.length >= 4 && head.readUInt32BE(0) === 0x1a45dfa3) {
    // EBML: only the WebM doctype is a format the app accepts.
    return ebmlDocType(head) === "webm" ? "video/webm" : null;
  }
  if (head.length >= 12 && head.toString("latin1", 0, 4) === "RIFF" && head.toString("latin1", 8, 11) === "AVI") return "video/x-msvideo";
  return null;
}

const looksLikeText = (body: Buffer) => /^\s*[<{]/.test(body.subarray(0, 64).toString("utf8"));
const decode = (s: string) => s.replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#39;|&#x27;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">");
const attrs = (tag: string) => Object.fromEntries([...tag.matchAll(/([\w-]+)\s*=\s*"([^"]*)"/g)].map(m => [m[1].toLowerCase(), decode(m[2])]));
const isGoogleHost = (host: string) => host === "google.com" || host.endsWith(".google.com");

/**
 * Google's "can't scan this file for viruses" page. Large files answer with it
 * instead of the bytes. The real download is its form (action + hidden
 * inputs), or, on the older page, the same URL with `&confirm=<token>`.
 */
export function driveConfirmUrl(html: string, pageUrl: string): string | null {
  for (const form of html.matchAll(/<form\b([^>]*)>([\s\S]*?)<\/form>/gi)) {
    const formAttrs = attrs(form[1]);
    if (formAttrs.id !== "download-form" && !/download/.test(formAttrs.action ?? "")) continue;
    let action: URL;
    try { action = new URL(formAttrs.action ?? "", pageUrl); } catch { continue; }
    if (action.protocol !== "https:" || !isGoogleHost(action.hostname)) continue;
    for (const input of form[2].matchAll(/<input\b[^>]*>/gi)) {
      const a = attrs(input[0]);
      if (a.type === "hidden" && a.name) action.searchParams.set(a.name, a.value ?? "");
    }
    return action.href;
  }
  const token = /[?&;]confirm=([0-9A-Za-z_-]+)/.exec(html)?.[1];
  if (!token) return null;
  const url = new URL(pageUrl);
  url.searchParams.set("confirm", token);
  return url.href;
}

/** The Drive page's own file name, when it shows one. */
const driveName = (html: string) => {
  const name = /class="uc-name-size"[^>]*>\s*<a[^>]*>([^<]+)<\/a>/i.exec(html)?.[1];
  return name ? decode(name) : null;
};

/** A safe display name from Content-Disposition, or null. */
export function dispositionFilename(header: string | string[] | undefined): string | null {
  const value = Array.isArray(header) ? header[0] : header;
  if (!value) return null;
  let name: string | null = null;
  const star = /filename\*\s*=\s*([^;]+)/i.exec(value)?.[1]?.trim();
  if (star) {
    try { name = decodeURIComponent(star.replace(/^[\w-]*'[^']*'/, "").replace(/^"|"$/g, "")); } catch { name = null; }
  }
  if (!name) name = /filename\s*=\s*"([^"]*)"/i.exec(value)?.[1] ?? /filename\s*=\s*([^;"]+)/i.exec(value)?.[1]?.trim() ?? null;
  return cleanName(name);
}

function cleanName(name: string | null): string | null {
  // eslint-disable-next-line no-control-regex
  const base = (name ?? "").split(/[\\/]/).pop()!.replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, 200);
  return base || null;
}

async function get(url: string, deps: VideoImportDeps, options: FetchOptions): Promise<SafeFetchResult> {
  try {
    return await deps.fetch(url, options);
  } catch (error) {
    if (!(error instanceof SafeFetchError)) throw error;
    switch (error.code) {
      case "blocked": throw new VideoImportError(E.blocked);
      case "not_found": throw new VideoImportError(E.noSuchHost);
      case "too_large": throw new VideoImportError(E.tooLarge);
      case "too_many_redirects": throw new VideoImportError(E.redirects);
      // A timeout or a dropped connection is the network: retry.
      case "timeout": throw new VideoImportError(E.timeout, true);
      default: throw new VideoImportError(E.unreachable, true);
    }
  }
}

function checkStatus(res: SafeFetchResult, drive: boolean) {
  if (res.status >= 200 && res.status < 300) return;
  if (res.status >= 500 || res.status === 429) throw new VideoImportError(E.unreachable, true);
  throw new VideoImportError(drive ? E.notShared : E.unreachable);
}

const VIDEO_ID = /^[a-z0-9]{20,40}$/;

/**
 * The job. Returns { videoId }; throws VideoImportError with a user-facing
 * message. The videoId IS the importId (the job id), so every attempt of one
 * job writes the same storage key and the same row: a retry after a partial
 * success, or a stalled job run twice, never makes a second Video.
 */
export async function runVideoImport(data: VideoImportJobData, jobId: string, deps: VideoImportDeps): Promise<VideoImportResult> {
  const { userId, source } = data;
  if (!VIDEO_ID.test(jobId)) throw new VideoImportError(E.failed);
  const videoId = jobId;
  const existing = await deps.findVideo(videoId);
  if (existing) {
    if (existing.userId !== userId) throw new VideoImportError(E.failed);
    return { videoId };
  }

  const cap = await deps.canUpload(userId);
  if (!cap.allowed) throw new VideoImportError(E.overCap);

  const files: string[] = [];
  const temp = () => { const file = deps.tempFile(); files.push(file); return file; };
  try {
    let res: SafeFetchResult;
    let file = temp();
    let pageName: string | null = null;
    if (source.kind === "drive") {
      // Re-checked here: the URL crossed Redis since the route validated it.
      const fileId = driveFileId(source.url);
      if (!fileId) throw new VideoImportError(E.notShared);
      res = await get(driveDownloadUrl(fileId), deps, { file, maxRedirects: DRIVE_MAX_REDIRECTS });
      // A private file bounces to the Google sign-in page.
      if (new URL(res.url).hostname === "accounts.google.com") throw new VideoImportError(E.notShared);
      checkStatus(res, true);
      if (looksLikeText(res.head)) {
        const html = res.head.toString("utf8");
        const confirm = driveConfirmUrl(html, res.url);
        if (!confirm) throw new VideoImportError(E.notShared);
        pageName = driveName(html);
        file = temp();
        res = await get(confirm, deps, { file, maxRedirects: DRIVE_MAX_REDIRECTS }); // followed once, never again
        if (new URL(res.url).hostname === "accounts.google.com") throw new VideoImportError(E.notShared);
        checkStatus(res, true);
      }
    } else {
      res = await get(source.url, deps, { file, maxRedirects: URL_MAX_REDIRECTS });
      checkStatus(res, false);
    }

    if (res.size === 0) throw new VideoImportError(E.notVideo);
    const mimeType = sniffVideoMime(res.head);
    if (!mimeType) throw new VideoImportError(E.notVideo);
    const declared = Number(res.headers["content-length"]);
    if (Number.isFinite(declared) && declared > 0 && res.size < declared) throw new VideoImportError(E.unreachable, true);

    const storagePath = `${userId}/${videoId}${EXT[mimeType]}`;
    const filename = dispositionFilename(res.headers["content-disposition"]) ?? cleanName(pageName) ?? "imported-video.mp4";
    await deps.upload(storagePath, file, mimeType);
    try {
      await deps.createVideoAndCount({ id: videoId, userId, filename, storagePath, sizeBytes: BigInt(res.size), mimeType });
    } catch (error) {
      // Best effort: no row points at the object, so it would be an orphan.
      await deps.deleteObject(storagePath).catch(cleanup => {
        console.error(`[video-import] orphan cleanup failed for ${storagePath}:`, cleanup instanceof Error ? cleanup.message : String(cleanup));
      });
      throw error;
    }
    return { videoId };
  } finally {
    await Promise.all(files.map(f => deps.removeFile(f).catch(() => {})));
  }
}
