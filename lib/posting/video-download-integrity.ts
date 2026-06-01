/**
 * Integrity checks for a freshly-downloaded video buffer, run BEFORE it is
 * persisted to storage. These are cheap, structural checks that catch the two
 * most common causes of a later "moov atom not found" / "Invalid data found"
 * failure at publish time:
 *
 *   1. A truncated/interrupted transfer (got fewer bytes than advertised).
 *   2. An HTML/JSON error body returned by the source (e.g. Google Drive's
 *      `alt=media` endpoint) and saved with a `video/*` mime type.
 *
 * This is the ingress half of a two-layer defense: structural checks here at
 * download time, plus an authoritative ffprobe decode gate at publish time
 * (see `assertDecodableVideo` in transcode-for-instagram.ts). We intentionally
 * do NOT do deep codec validation here — that's ffprobe's job — to avoid
 * false-rejecting unusual-but-valid containers at ingress.
 */

export interface VideoDownloadIntegrityOptions {
  /**
   * Bytes the source said it would send (HTTP Content-Length, or the
   * provider's reported file size). Used to detect truncation. Pass null when
   * unknown — the truncation check is then skipped.
   */
  expectedBytes?: number | null;
  /** Human-readable name for error messages (e.g. the filename). */
  filename?: string;
}

/**
 * Throws an Error with an actionable message if the downloaded buffer is empty,
 * truncated relative to `expectedBytes`, or looks like an HTML/JSON error page
 * rather than a video. The caller decides how to surface the message (HTTP 400,
 * activity log, skip-and-continue, etc.).
 */
export function assertCompleteVideoDownload(
  buffer: Buffer,
  opts: VideoDownloadIntegrityOptions = {},
): void {
  const name = opts.filename ? `"${opts.filename}"` : "the file";

  if (buffer.length === 0) {
    throw new Error(
      `Downloaded ${name} is empty (0 bytes) — the source may be missing or inaccessible.`,
    );
  }

  const expected = opts.expectedBytes ?? null;
  if (expected != null && Number.isFinite(expected) && expected > 0 && buffer.length < expected) {
    throw new Error(
      `Download of ${name} was truncated: received ${buffer.length} of ${expected} bytes (interrupted transfer). Re-import it.`,
    );
  }

  // A real video container starts with binary box/EBML bytes (e.g. 0x00.. for
  // MP4/MOV `ftyp`, 0x1A45DFA3 for WebM), never with '<' or '{'. An error page
  // saved as video/mp4 is the classic cause of a downstream "moov atom" error.
  const head = buffer.subarray(0, 64).toString("utf8").trimStart().toLowerCase();
  if (head.startsWith("<") || head.startsWith("{")) {
    throw new Error(
      `Downloaded ${name} is not a video (the source returned an HTML/JSON error page). Make sure the file is shared and is a real video.`,
    );
  }
}
