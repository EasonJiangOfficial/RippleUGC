/**
 * Shared by POST /api/videos/import (validation) and the video-import worker
 * (download). Pure: no network, no database.
 */
export type VideoImportSource = { kind: "drive"; url: string } | { kind: "url"; url: string };

/** The whole job payload. Nothing else crosses Redis. */
export interface VideoImportJobData {
  userId: string;
  source: VideoImportSource;
}

export interface VideoImportResult {
  videoId: string;
}

const DRIVE_HOSTS = new Set(["drive.google.com", "docs.google.com"]);
const DRIVE_ID = /^[A-Za-z0-9_-]{10,200}$/;

/**
 * The file id of a Google Drive share link, or null. Same link shapes as
 * /api/videos/from-drive (`/file/d/<id>/`, `?id=<id>`), but the host MUST be
 * Drive's and the scheme https.
 */
export function driveFileId(raw: string): string | null {
  let url: URL;
  try { url = new URL(raw); } catch { return null; }
  if (url.protocol !== "https:" || !DRIVE_HOSTS.has(url.hostname.toLowerCase())) return null;
  const id = /\/file\/d\/([^/?#]+)/.exec(url.pathname)?.[1] ?? url.searchParams.get("id");
  return id && DRIVE_ID.test(id) ? id : null;
}

/** True for a drive.google.com / docs.google.com URL. */
export function isDriveHost(raw: string): boolean {
  try { return DRIVE_HOSTS.has(new URL(raw).hostname.toLowerCase()); } catch { return false; }
}

/**
 * The source to enqueue, or null when it is not importable. A Drive share
 * link sent as a plain file URL would download Drive's viewer HTML, so it is
 * treated as the Drive kind; a Drive URL with no file id is refused.
 */
export function normalizeImportSource(source: VideoImportSource): VideoImportSource | null {
  if (source.kind === "url" && !isDriveHost(source.url)) {
    try { return new URL(source.url).protocol === "https:" ? source : null; } catch { return null; }
  }
  return driveFileId(source.url) ? { kind: "drive", url: source.url } : null;
}

export function driveDownloadUrl(fileId: string): string {
  return `https://drive.google.com/uc?export=download&id=${encodeURIComponent(fileId)}`;
}

/** The user-facing failure messages. The status route shows only these. */
export const VIDEO_IMPORT_ERRORS = {
  notShared: "That Drive file is not shared as 'Anyone with the link'",
  notVideo: "That link is not a video",
  tooLarge: "Over 500 MB",
  timeout: "Download timed out",
  blocked: "That address is not allowed",
  overCap: "You have reached today's upload limit. Upgrade or try again tomorrow.",
  redirects: "That link redirects too many times",
  unreachable: "Could not download that link",
  noSuchHost: "That link's address doesn't exist.",
  failed: "The import failed. Try again.",
} as const;
