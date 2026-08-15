/**
 * The client-side uploader for COURSE LESSON attachments (video / PDF).
 *
 * The lesson counterpart of `lib/upload/video-upload.ts`, and like it, only the
 * destination-specific half: which endpoints to call and what the finished
 * upload is called. Concurrency, per-part retry, honest progress, URL refresh
 * and real cancellation all come from the one shared engine in
 * `lib/upload/multipart-upload.ts` — this file deliberately contains no upload
 * loop of its own.
 *
 * WHAT IS DIFFERENT FROM VIDEOS, and why it needs its own wrapper:
 *
 *  - It returns a storage `path`, not a `videoId`. A lesson attachment creates
 *    no `Video` row and consumes no per-plan daily video quota; the caller
 *    PATCHes the returned path onto the lesson afterwards.
 *  - It supplies `signParts`. Videos are capped at 500 MB (<= 32 parts), so
 *    their create route signs every part up front. Lessons are capped four
 *    orders of magnitude higher, where signing up front would return megabytes
 *    of JSON whose tail EXPIRES before the uploader reaches it. Here the engine
 *    mints URLs in batches as it advances.
 *
 * Small files still take the pre-existing single presigned PUT — now with real
 * byte progress and a working cancel, which that path never had.
 */
import { shouldUseMultipart, aggregateProgress } from "@/lib/upload/part-plan";
import { adminPlatformScopeHeader } from "@/lib/community/admin-platform-scope";
import {
  UploadCancelledError,
  readError,
  resolveDeps,
  runMultipartUpload,
  type MultipartSession,
  type SignedPartUrl,
  type UploadDeps,
  type UploadOptions,
  type UploadableFile,
  type UploadedPart,
} from "@/lib/upload/multipart-upload";

/** What the lesson upload routes accept as an extension: `[a-z0-9]{1,10}`. */
const SAFE_EXT = /^[a-z0-9]{1,10}$/;

/**
 * Best-effort extension for the object key.
 *
 * Returns undefined rather than something the routes' zod schema would reject —
 * a file named `lecture.part-1` would otherwise turn a working upload into a
 * confusing 400. The server falls back to deriving one from the content type.
 */
function safeExt(filename: string): string | undefined {
  const parts = filename.split(".");
  if (parts.length < 2) return undefined;
  const ext = parts[parts.length - 1].toLowerCase();
  return SAFE_EXT.test(ext) ? ext : undefined;
}

/** The type we DECLARE and then send — they must match: the single-PUT signature binds it. */
function resolveContentType(file: UploadableFile, kind: "video" | "pdf"): string {
  return file.type || (kind === "pdf" ? "application/pdf" : "video/mp4");
}

/**
 * Upload a lesson attachment and return its storage path.
 *
 * Routes to multipart or single PUT by size. Either way the returned `path` is
 * what the caller PATCHes onto the lesson as `videoPath` / `pdfPath`.
 */
export async function uploadLessonFile(
  lessonId: string,
  file: UploadableFile,
  kind: "video" | "pdf",
  options: UploadOptions = {},
  deps?: Partial<UploadDeps>,
): Promise<{ path: string }> {
  return shouldUseMultipart(file.size)
    ? uploadMultipart(lessonId, file, kind, options, resolveDeps(deps))
    : uploadSinglePut(lessonId, file, kind, options, resolveDeps(deps));
}

/** Small files: the pre-existing presigned PUT, now with real progress and cancel. */
async function uploadSinglePut(
  lessonId: string,
  file: UploadableFile,
  kind: "video" | "pdf",
  { onProgress, signal }: UploadOptions,
  deps: UploadDeps,
): Promise<{ path: string }> {
  if (signal?.aborted) throw new UploadCancelledError();

  const contentType = resolveContentType(file, kind);
  const res = await deps.fetch(`/api/community/courses/lessons/${lessonId}/upload-url`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...adminPlatformScopeHeader() },
    body: JSON.stringify({ contentType, ext: safeExt(file.name), sizeBytes: file.size }),
  });
  if (!res.ok) throw new Error(await readError(res, "Failed to get upload URL"));
  const { uploadUrl, path } = (await res.json()) as { uploadUrl: string; path: string };

  await deps.put({
    url: uploadUrl,
    body: file.slice(0, file.size),
    // MUST match the declared type exactly: the single-PUT signature binds
    // content-type as well as content-length (task #131).
    contentType,
    onProgress: (loaded) => onProgress?.(aggregateProgress({ 1: loaded }, file.size)),
    signal,
  });

  onProgress?.(100);
  return { path };
}

type CreateResponse = {
  path: string;
  uploadId: string;
  partSize: number;
  totalParts: number;
  parts: SignedPartUrl[];
};

/** Large files: concurrent multipart, batched signing, per-part retry, real abort. */
async function uploadMultipart(
  lessonId: string,
  file: UploadableFile,
  kind: "video" | "pdf",
  options: UploadOptions,
  deps: UploadDeps,
): Promise<{ path: string }> {
  if (options.signal?.aborted) throw new UploadCancelledError();

  const base = `/api/community/courses/lessons/${lessonId}/multipart`;
  const contentType = resolveContentType(file, kind);

  const createRes = await deps.fetch(`${base}/create`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...adminPlatformScopeHeader() },
    body: JSON.stringify({ contentType, ext: safeExt(file.name), sizeBytes: file.size }),
  });
  if (!createRes.ok) throw new Error(await readError(createRes, "Failed to start upload"));
  const { path, uploadId, partSize, parts } = (await createRes.json()) as CreateResponse;

  const session: MultipartSession = {
    partSize,
    signedParts: parts,
    // Batched, just-in-time signing — the reason an arbitrarily long upload
    // does not die on an expired URL partway through.
    signParts: async (fromPartNumber, count) => {
      const res = await deps.fetch(`${base}/sign`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...adminPlatformScopeHeader() },
        body: JSON.stringify({
          path,
          uploadId,
          contentType,
          sizeBytes: file.size,
          fromPartNumber,
          count,
        }),
      });
      if (!res.ok) throw new Error(await readError(res, "Failed to sign upload parts"));
      const body = (await res.json()) as { parts: SignedPartUrl[] };
      return body.parts;
    },
    complete: async (completedParts: readonly UploadedPart[], signal?: AbortSignal) => {
      const res = await deps.fetch(`${base}/complete`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...adminPlatformScopeHeader() },
        body: JSON.stringify({ path, uploadId, parts: completedParts }),
        signal,
      });
      if (!res.ok) throw new Error(await readError(res, "Failed to finish upload"));
    },
    // Sent WITHOUT the caller's signal, so cancelling the upload does not also
    // cancel its own cleanup request.
    abort: async () => {
      await deps.fetch(`${base}/abort`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...adminPlatformScopeHeader() },
        body: JSON.stringify({ path, uploadId }),
      });
    },
  };

  await runMultipartUpload(file, session, options, deps);
  return { path };
}
