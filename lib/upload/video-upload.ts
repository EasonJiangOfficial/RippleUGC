/**
 * The single client-side VIDEO uploader.
 *
 * Replaces five hand-rolled upload blocks that had drifted badly apart: two did
 * honest XHR byte progress, one scaled that progress by `* 90` so the bar
 * stopped at 90% on a finished transfer, and two used a plain `fetch` with a
 * FAKE 10 -> 40 -> 100 progress animation (`fetch` exposes no upload progress
 * at all, which is why XHR is used throughout here and not for nostalgia).
 * None of them could be cancelled.
 *
 * What this adds:
 *
 *  1. PARALLEL MULTIPART for large files. One PUT over a long-RTT path is
 *     limited by the bandwidth-delay product, not the user's line speed —
 *     commonly a few MB/s no matter how fast the connection is. Splitting the
 *     file and sending several slices at once gives each stream its own
 *     congestion window and multiplies throughput accordingly. How many run at
 *     once is decided by the document-wide `partBudget`, not per upload —
 *     see `lib/upload/part-budget.ts`. Small
 *     files stay on the existing single presigned PUT; see
 *     `MULTIPART_THRESHOLD_BYTES` for why the cutover sits where it does.
 *
 *  2. REAL CANCELLATION via `AbortSignal`. Aborting kills every in-flight part
 *     XHR immediately and then tells S3 to discard the multipart upload.
 *
 *  3. HONEST PROGRESS: real bytes over real total bytes, aggregated across
 *     concurrently-uploading parts.
 *
 * The loop that does (1)-(3) now lives in `lib/upload/multipart-upload.ts`,
 * because course lessons needed exactly the same behaviour against a different
 * destination. THIS file is only the video-specific half: which endpoints to
 * call, and the fact that the thing being created is a `Video` row.
 *
 * Videos are capped at `MAX_VIDEO_SIZE_BYTES` (500 MB), which is at most 32
 * parts at the target part size — small enough that the create route signs
 * every part up front and the session needs no `signParts`. Lessons, capped
 * four orders of magnitude higher, do not have that luxury; see
 * `lib/upload/lesson-upload.ts`.
 *
 * Cancellation is reported as `UploadCancelledError`, which callers MUST treat
 * as a user action rather than a failure — a cancel that raises an error toast
 * is a bug.
 */
import { shouldUseMultipart, aggregateProgress } from "@/lib/upload/part-plan";
import {
  UploadCancelledError,
  readError,
  resolveDeps,
  runMultipartUpload,
  type MultipartSession,
  type UploadDeps,
  type UploadOptions,
  type UploadableFile,
  type UploadedPart,
} from "@/lib/upload/multipart-upload";

export {
  UploadCancelledError,
  isUploadCancelled,
  type PutResult,
  type PutWithProgress,
  type UploadDeps,
  type UploadOptions,
  type UploadableFile,
} from "@/lib/upload/multipart-upload";

/**
 * Which mount point of the video uploader to call.
 *
 * `/api/videos` is the creator's. An assigned EDITOR delivering a cut CANNOT
 * reach it — middleware.ts confines an editor session to /editor + /api/editor
 * — so the editor side passes `/api/editor/videos`, which serves the identical
 * handlers behind `requireEditor()`. Same wire shape either way, so the engine
 * below neither knows nor cares which one it is talking to.
 */
export const VIDEO_UPLOAD_BASE = "/api/videos";
export const EDITOR_VIDEO_UPLOAD_BASE = "/api/editor/videos";

export type VideoUploadOptions = UploadOptions & {
  /** Defaults to `VIDEO_UPLOAD_BASE`. */
  endpointBase?: string;
};

/**
 * Upload a video and return its `videoId`.
 *
 * Routes to multipart or single PUT by size. Either way the returned id is a
 * `Video` row the caller can attach to a post.
 */
export async function uploadVideoFile(
  file: UploadableFile,
  options: VideoUploadOptions = {},
  deps?: Partial<UploadDeps>,
): Promise<{ videoId: string }> {
  const base = options.endpointBase ?? VIDEO_UPLOAD_BASE;
  return shouldUseMultipart(file.size)
    ? uploadMultipart(file, base, options, resolveDeps(deps))
    : uploadSinglePut(file, base, options, resolveDeps(deps));
}

/** Small files: the pre-existing presign + one PUT, now with real progress. */
async function uploadSinglePut(
  file: UploadableFile,
  base: string,
  { onProgress, signal }: UploadOptions,
  deps: UploadDeps,
): Promise<{ videoId: string }> {
  if (signal?.aborted) throw new UploadCancelledError();

  const res = await deps.fetch(`${base}/presign`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ filename: file.name, contentType: file.type, sizeBytes: file.size }),
  });
  if (!res.ok) throw new Error(
      await readError(
        res,
        "Ripple could not start this upload. Try again in a moment. If it keeps failing, take the file out and pick it again.",
      ),
    );
  const { videoId, uploadUrl } = (await res.json()) as { videoId: string; uploadUrl: string };

  await deps.put({
    url: uploadUrl,
    body: file.slice(0, file.size),
    // MUST match the declared type exactly: the single-PUT signature binds
    // content-type as well as content-length (task #131).
    contentType: file.type,
    onProgress: (loaded) => onProgress?.(aggregateProgress({ 1: loaded }, file.size)),
    signal,
  });

  onProgress?.(100);
  return { videoId };
}

type CreateResponse = {
  videoId: string;
  uploadId: string;
  partSize: number;
  parts: { partNumber: number; start: number; end: number; url: string }[];
};

/** Large files: concurrent multipart, with per-part retry and a real abort. */
async function uploadMultipart(
  file: UploadableFile,
  base: string,
  options: UploadOptions,
  deps: UploadDeps,
): Promise<{ videoId: string }> {
  if (options.signal?.aborted) throw new UploadCancelledError();

  const createRes = await deps.fetch(`${base}/multipart/create`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ filename: file.name, contentType: file.type, sizeBytes: file.size }),
  });
  if (!createRes.ok) throw new Error(await readError(createRes, "Failed to start upload"));
  const { videoId, uploadId, partSize, parts } = (await createRes.json()) as CreateResponse;

  const session: MultipartSession = {
    partSize,
    signedParts: parts.map((p) => ({ partNumber: p.partNumber, url: p.url })),
    // No `signParts`: the 500 MB cap means create already signed every part.
    complete: async (completedParts: readonly UploadedPart[], signal?: AbortSignal) => {
      const res = await deps.fetch(`${base}/multipart/complete`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ videoId, uploadId, parts: completedParts }),
        signal,
      });
      if (!res.ok) throw new Error(await readError(res, "Failed to finish upload"));
    },
    // Sent WITHOUT the caller's signal, so cancelling the upload does not also
    // cancel its own cleanup request.
    abort: async () => {
      await deps.fetch(`${base}/multipart/abort`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ videoId, uploadId }),
      });
    },
  };

  await runMultipartUpload(file, session, options, deps);
  return { videoId };
}
