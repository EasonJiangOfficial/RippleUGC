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
  overCap: "You have reached today's upload limit",
  redirects: "That link redirects too many times",
  unreachable: "Could not download that link",
  failed: "The import failed. Try again.",
} as const;
