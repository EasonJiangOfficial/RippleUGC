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
  UploadError,
  readApiError,
  readError,
  resolveDeps,
  runMultipartUpload,
  type MultipartSession,
  type SignedPartUrl,
  type UploadDeps,
  type UploadFailurePhase,
  type UploadOptions,
  type UploadableFile,
  type UploadedPart,
} from "@/lib/upload/multipart-upload";

/**
 * Wrap one call to OUR OWN upload API (presign / create / sign / complete),
 * turning every way it can fail into an `UploadError` with a distinct,
 * honest message — the fix for the owner's bare "Upload failed" report
 * (2026-08-14). Three outcomes:
 *
 *  - The request never left the browser (offline, DNS, connection dropped) →
 *    "network" phase. Only reclassified when it LOOKS like a genuine network
 *    failure (`TypeError`, which is what `fetch` throws for one) — anything
 *    else rethrows untouched rather than mislabelling a real bug as "network".
 *  - The signal fired mid-request → `UploadCancelledError`, never rendered as
 *    an error (see `isUploadCancelled` at the call sites).
 *  - The server answered but refused → `readApiError` classifies it by
 *    status (401/403 → auth, 400/413 → validation, else the given `phase`)
 *    and carries the SERVER'S OWN message, never a generic one.
 */
async function callApi(
  deps: UploadDeps,
  url: string,
  body: unknown,
  phase: Exclude<UploadFailurePhase, "auth" | "validation" | "network" | "unknown">,
  leadText: string,
  signal?: AbortSignal,
): Promise<Response> {
  let res: Response;
  try {
    res = await deps.fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...adminPlatformScopeHeader() },
      body: JSON.stringify(body),
      signal,
    });
  } catch (err) {
    if (signal?.aborted || (err as { name?: string })?.name === "AbortError") {
      throw new UploadCancelledError();
    }
    // `fetch` throws a TypeError specifically for network-level failures
    // (offline, DNS, CORS preflight, connection reset). Anything else is a
    // real bug, not a network drop, and must not be relabelled as one.
    if (err instanceof TypeError) {
      throw new UploadError(
        "Could not reach the server. Check your connection and try again.",
        "network",
      );
    }
    throw err;
  }
  if (!res.ok) throw await readApiError(res, phase, leadText);
  return res;
}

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
  const res = await callApi(
    deps,
    `/api/community/courses/lessons/${lessonId}/upload-url`,
    { contentType, ext: safeExt(file.name), sizeBytes: file.size },
    "presign",
    "Could not start the upload",
    signal,
  );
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

  // NO SIGNAL ON THIS CALL — deliberately, and this is a fix, not an
  // oversight (Codex review of the previous round's commit: "cancelling
  // during multipart creation can orphan a billable S3 upload").
  //
  // `create` is one request that either fails outright or SUCCEEDS AND
  // ALLOCATES A LIVE, BILLABLE UPLOAD ON S3 — there is no partial state in
  // between, and the upload id that names it exists ONLY in this response
  // body. Attaching `signal` here (as the previous round did, to make cancel
  // feel instant) meant that a cancel landing WHILE this fetch was in flight
  // discarded the response the moment it aborted — browsers never deliver an
  // aborted fetch's body. If the server had already finished
  // `CreateMultipartUpload` by then (entirely possible; it is a fast call but
  // not an instant one), its upload id was lost with nothing left anywhere
  // that could ever call `/abort` on it: invisible in a normal bucket
  // listing, billed by S3 indefinitely.
  //
  // The fix is the same shape as `405220e7` (this file's own history) fixed
  // the analogous complete-phase race: let the fast operation finish and
  // RE-CHECK `aborted` afterward, rather than fighting to interrupt it. The
  // check already exists — `runMultipartUpload`'s first line aborts on a
  // signal that fired before it started — so simply always reaching it with
  // a real upload id is the whole fix. This costs nothing perceptible: create
  // is a single small POST with no file bytes in it, not the multi-minute
  // transfer #1215's "instant cancel" was actually about (that guarantee is
  // untouched — the per-part PUTs and `complete` still carry `signal` and
  // still abort immediately).
  const createRes = await callApi(
    deps,
    `${base}/create`,
    { contentType, ext: safeExt(file.name), sizeBytes: file.size },
    "presign",
    "Could not start the upload",
  );
  const { path, uploadId, partSize, parts } = (await createRes.json()) as CreateResponse;

  const session: MultipartSession = {
    partSize,
    signedParts: parts,
    // Batched, just-in-time signing — the reason an arbitrarily long upload
    // does not die on an expired URL partway through. No `signal` here: the
    // engine's own `MultipartSession.signParts` type takes none (see its
    // docblock in multipart-upload.ts) — a mid-batch cancel is still caught
    // by the per-part loop's own signal check.
    signParts: async (fromPartNumber, count) => {
      const res = await callApi(
        deps,
        `${base}/sign`,
        { path, uploadId, contentType, sizeBytes: file.size, fromPartNumber, count },
        "presign",
        "Could not renew the upload link",
      );
      const body = (await res.json()) as { parts: SignedPartUrl[] };
      return body.parts;
    },
    // THE WORST-CASE PHASE: every byte already reached S3 by the time this
    // runs. A failure here is tagged "complete" specifically so the caller
    // can say so, rather than showing the same message a failure BEFORE any
    // bytes moved would get. The engine (`runMultipartUpload`) always calls
    // `abort()` when this rejects, which reclaims the now-orphaned object —
    // see `multipart/abort`'s "completed-upload race" handling — so the
    // retry-safe wording in `readApiError` is accurate, not aspirational.
    complete: async (completedParts: readonly UploadedPart[], signal?: AbortSignal) => {
      await callApi(
        deps,
        `${base}/complete`,
        { path, uploadId, parts: completedParts },
        "complete",
        "Every byte was sent, but finishing the upload failed",
        signal,
      );
    },
    // Sent WITHOUT the caller's signal, so cancelling the upload does not also
    // cancel its own cleanup request. Best-effort by design (the engine
    // swallows whatever this throws) — but a silent failure here is exactly
    // how a cancel leaves parts billing forever with nothing in the DB
    // pointing at them, so it is still logged for whoever has to find that.
    abort: async () => {
      let res: Response;
      try {
        res = await deps.fetch(`${base}/abort`, {
          method: "POST",
          headers: { "Content-Type": "application/json", ...adminPlatformScopeHeader() },
          body: JSON.stringify({ path, uploadId }),
        });
      } catch (err) {
        console.error(`[lesson-upload] abort request failed for lesson ${lessonId}:`, err);
        return;
      }
      if (!res.ok) {
        const message = await readError(res, "no reason given").catch(() => "no reason given");
        console.error(
          `[lesson-upload] abort refused for lesson ${lessonId} (${res.status}): ${message}`,
        );
      }
    },
  };

  await runMultipartUpload(file, session, options, deps);
  return { path };
}
