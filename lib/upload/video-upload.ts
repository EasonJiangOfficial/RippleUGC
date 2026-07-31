/**
 * The single client-side video uploader.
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
 *     file and sending `MAX_CONCURRENT_PARTS` slices at once gives each stream
 *     its own congestion window and multiplies throughput accordingly. Small
 *     files stay on the existing single presigned PUT; see
 *     `MULTIPART_THRESHOLD_BYTES` for why the cutover sits where it does.
 *
 *  2. REAL CANCELLATION via `AbortSignal`. Aborting kills every in-flight part
 *     XHR immediately and then tells S3 to discard the multipart upload.
 *
 *  3. HONEST PROGRESS: real bytes over real total bytes, aggregated across
 *     concurrently-uploading parts.
 *
 * Cancellation is reported as `UploadCancelledError`, which callers MUST treat
 * as a user action rather than a failure — a cancel that raises an error toast
 * is a bug.
 *
 * The network primitives are injectable (`UploadDeps`) purely so the retry,
 * aggregation, ETag and abort behaviour can be unit-tested without a browser or
 * a live S3.
 */
import {
  MAX_CONCURRENT_PARTS,
  MAX_PART_ATTEMPTS,
  aggregateProgress,
  shouldUseMultipart,
} from "@/lib/upload/part-plan";

/** Thrown when the user cancels. NOT an error condition — never toast it. */
export class UploadCancelledError extends Error {
  readonly cancelled = true;
  constructor(message = "Upload cancelled") {
    super(message);
    this.name = "UploadCancelledError";
  }
}

export function isUploadCancelled(err: unknown): boolean {
  return err instanceof UploadCancelledError || (err as { cancelled?: boolean })?.cancelled === true;
}

/** The subset of `File` this module needs — keeps unit tests free of the DOM. */
export type UploadableFile = {
  name: string;
  type: string;
  size: number;
  slice: (start: number, end: number) => Blob;
};

export type PutResult = { status: number; etag: string | null };

export type PutWithProgress = (args: {
  url: string;
  body: Blob;
  contentType?: string;
  /** Called with the CUMULATIVE bytes sent so far for this request. */
  onProgress?: (loadedBytes: number) => void;
  signal?: AbortSignal;
}) => Promise<PutResult>;

export type UploadDeps = {
  fetch: typeof fetch;
  put: PutWithProgress;
};

export type UploadOptions = {
  /** Receives an honest 0-100 of bytes transferred. */
  onProgress?: (percent: number) => void;
  signal?: AbortSignal;
};

/**
 * PUT a blob with upload progress, using XHR.
 *
 * `fetch` still cannot report request-body progress in any shipping browser, so
 * XHR is the only option here. `Content-Length` is deliberately never set by
 * hand — browsers forbid it and set it themselves from the blob, which is
 * exactly the value the presigned URL's signature binds.
 */
const xhrPut: PutWithProgress = ({ url, body, contentType, onProgress, signal }) =>
  new Promise<PutResult>((resolve, reject) => {
    if (signal?.aborted) {
      reject(new UploadCancelledError());
      return;
    }
    const xhr = new XMLHttpRequest();
    const onAbort = () => xhr.abort();
    signal?.addEventListener("abort", onAbort);
    const cleanup = () => signal?.removeEventListener("abort", onAbort);

    xhr.upload.addEventListener("progress", (e) => {
      if (e.lengthComputable) onProgress?.(e.loaded);
    });
    xhr.addEventListener("load", () => {
      cleanup();
      if (xhr.status >= 200 && xhr.status < 300) {
        // May be null cross-origin unless the bucket CORS config exposes ETag;
        // the complete route falls back to S3's own ListParts in that case.
        resolve({ status: xhr.status, etag: xhr.getResponseHeader("ETag") });
      } else {
        reject(new Error(`Upload failed (${xhr.status})`));
      }
    });
    xhr.addEventListener("error", () => {
      cleanup();
      reject(new Error("Upload failed"));
    });
    xhr.addEventListener("abort", () => {
      cleanup();
      reject(new UploadCancelledError());
    });
    xhr.open("PUT", url);
    if (contentType) xhr.setRequestHeader("Content-Type", contentType);
    xhr.send(body);
  });

function resolveDeps(deps?: Partial<UploadDeps>): UploadDeps {
  return {
    fetch: deps?.fetch ?? ((...args: Parameters<typeof fetch>) => fetch(...args)),
    put: deps?.put ?? xhrPut,
  };
}

async function readError(res: Response, fallback: string): Promise<string> {
  const data = (await res.json().catch(() => ({}))) as { error?: unknown };
  return typeof data.error === "string" ? data.error : fallback;
}

/**
 * Upload a video and return its `videoId`.
 *
 * Routes to multipart or single PUT by size. Either way the returned id is a
 * `Video` row the caller can attach to a post.
 */
export async function uploadVideoFile(
  file: UploadableFile,
  options: UploadOptions = {},
  deps?: Partial<UploadDeps>,
): Promise<{ videoId: string }> {
  return shouldUseMultipart(file.size)
    ? uploadMultipart(file, options, resolveDeps(deps))
    : uploadSinglePut(file, options, resolveDeps(deps));
}

/** Small files: the pre-existing presign + one PUT, now with real progress. */
async function uploadSinglePut(
  file: UploadableFile,
  { onProgress, signal }: UploadOptions,
  deps: UploadDeps,
): Promise<{ videoId: string }> {
  if (signal?.aborted) throw new UploadCancelledError();

  const res = await deps.fetch("/api/videos/presign", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ filename: file.name, contentType: file.type, sizeBytes: file.size }),
  });
  if (!res.ok) throw new Error(await readError(res, "Failed to get upload URL"));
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
  { onProgress, signal }: UploadOptions,
  deps: UploadDeps,
): Promise<{ videoId: string }> {
  if (signal?.aborted) throw new UploadCancelledError();

  const createRes = await deps.fetch("/api/videos/multipart/create", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ filename: file.name, contentType: file.type, sizeBytes: file.size }),
  });
  if (!createRes.ok) throw new Error(await readError(createRes, "Failed to start upload"));
  const { videoId, uploadId, parts } = (await createRes.json()) as CreateResponse;

  /** Abort is MANDATORY on both cancel and unrecoverable error — the parts
   *  already uploaded are billed by S3 until the upload is aborted. Wrapped so
   *  a failing abort can never mask the original error, and sent WITHOUT the
   *  caller's signal so cancelling the upload does not also cancel its own
   *  cleanup request. */
  const abort = async () => {
    try {
      await deps.fetch("/api/videos/multipart/abort", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ videoId, uploadId }),
      });
    } catch {
      /* best-effort */
    }
  };

  const loadedByPart = new Map<number, number>();
  const etagByPart = new Map<number, string | null>();
  const emit = () => onProgress?.(aggregateProgress(loadedByPart, file.size));

  let cursor = 0;
  const worker = async (): Promise<void> => {
    for (;;) {
      if (signal?.aborted) throw new UploadCancelledError();
      const index = cursor++;
      if (index >= parts.length) return;
      const part = parts[index];
      const body = file.slice(part.start, part.end);
      const length = part.end - part.start;

      let lastError: unknown = null;
      for (let attempt = 1; attempt <= MAX_PART_ATTEMPTS; attempt++) {
        try {
          const result = await deps.put({
            url: part.url,
            body,
            // Not set for parts: S3 stamps the assembled object with the type
            // given at CreateMultipartUpload, and the part signature binds only
            // content-length.
            onProgress: (loaded) => {
              loadedByPart.set(part.partNumber, loaded);
              emit();
            },
            signal,
          });
          loadedByPart.set(part.partNumber, length);
          etagByPart.set(part.partNumber, result.etag);
          emit();
          lastError = null;
          break;
        } catch (err) {
          if (isUploadCancelled(err)) throw err;
          lastError = err;
          // A retry re-sends this part from byte zero, so its counter has to go
          // back to zero too — otherwise the aggregate would count the failed
          // attempt's bytes and the bar would run ahead of reality.
          loadedByPart.set(part.partNumber, 0);
          emit();
        }
      }
      if (lastError) throw lastError;
    }
  };

  try {
    await Promise.all(
      Array.from({ length: Math.min(MAX_CONCURRENT_PARTS, parts.length) }, () => worker()),
    );
  } catch (err) {
    await abort();
    throw err;
  }

  if (signal?.aborted) {
    await abort();
    throw new UploadCancelledError();
  }

  // Ascending part order — S3 rejects an out-of-order part list, and these
  // finished in whatever order the concurrent workers happened to complete.
  const completedParts = [...etagByPart.entries()]
    .map(([partNumber, etag]) => ({ partNumber, etag }))
    .sort((a, b) => a.partNumber - b.partNumber);

  // The signal is passed so a cancel lands DURING finalization too. Without it
  // the check above was the last cancellation point, leaving a window where
  // clicking X still produced a finished object.
  let completeRes: Response;
  try {
    completeRes = await deps.fetch("/api/videos/multipart/complete", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ videoId, uploadId, parts: completedParts }),
      signal,
    });
  } catch (err) {
    // `fetch` rejects with an AbortError when the signal fires. That is a
    // cancel, not a failure — but the completion may ALREADY have been applied
    // server-side before the connection dropped, so clean up regardless.
    await abort();
    if (signal?.aborted || (err as { name?: string })?.name === "AbortError") {
      throw new UploadCancelledError();
    }
    throw err;
  }
  if (!completeRes.ok) {
    // The route aborts server-side on its own failures, but a network error or
    // a non-JSON response never reaches that path — abort from here too. Abort
    // is idempotent, so doing it twice is harmless.
    await abort();
    throw new Error(await readError(completeRes, "Failed to finish upload"));
  }

  // Completion won the race against the cancel. The object now EXISTS, so the
  // cleanup verb is no longer `AbortMultipartUpload` — that returns
  // `NoSuchUpload` on a finished upload and frees nothing. The abort route
  // handles this by falling back to deleting the object; calling it here is
  // what triggers that path. Skipping it would leave a full object billing
  // indefinitely with its Video row deleted and nothing pointing at it, and
  // the bucket's incomplete-upload lifecycle rule would never reap it.
  if (signal?.aborted) {
    await abort();
    throw new UploadCancelledError();
  }

  onProgress?.(100);
  return { videoId };
}
