/**
 * The client-side multipart upload ENGINE, with no idea what it is uploading.
 *
 * This is the concurrency, per-part retry, honest progress, URL refresh and
 * real-cancel machinery that `lib/upload/video-upload.ts` originally carried
 * inline for videos. It was lifted out unchanged in behaviour when course
 * lessons needed the same thing: a lesson attachment is not a `Video`, has no
 * `Video` row, and must not touch a creator's daily video quota — but it wants
 * every one of these properties. Copying the loop would have been the single
 * most dangerous thing to duplicate in this feature, so there is exactly one
 * copy and callers supply a `MultipartSession` describing where the bytes go.
 *
 * WHAT A CALLER MUST GUARANTEE, and why:
 *
 *  - `partSize` is the size the SERVER used when it signed. The engine derives
 *    its byte ranges from `planParts(file.size, partSize)` — the same shared
 *    planner the signing route calls — rather than from ranges handed back over
 *    the wire. Both sides therefore compute boundaries from one function, and a
 *    one-byte disagreement (which would fail every part with
 *    `SignatureDoesNotMatch`) is unrepresentable rather than merely tested for.
 *  - `abort()` MUST reach an endpoint that calls S3's `AbortMultipartUpload`.
 *    Parts pushed to an incomplete upload are stored and BILLED indefinitely
 *    and never show up in an object listing, so a cancel path without it turns
 *    every abandoned upload into permanent invisible cost. The engine calls it
 *    on cancel AND on unrecoverable error.
 *
 * Cancellation surfaces as `UploadCancelledError`, which callers MUST treat as
 * a user action rather than a failure — a cancel that raises an error toast is
 * a bug.
 *
 * CONCURRENCY IS NOT THIS ENGINE'S TO SPEND ALONE. The number of parts moving
 * at once is rationed by the shared, document-wide `partBudget` rather than by
 * this loop, because several uploads can be in flight at once and they all
 * contend for the same ~6-per-origin socket pool. See
 * `lib/upload/part-budget.ts` for what went wrong when each upload took the
 * cap for itself.
 *
 * The network primitives are injectable (`UploadDeps`) purely so retry,
 * aggregation, ETag, refresh and abort behaviour can be unit-tested without a
 * browser or a live S3.
 */
import {
  MAX_CONCURRENT_PARTS,
  MAX_PART_ATTEMPTS,
  SIGN_BATCH_PARTS,
  aggregateProgress,
  planParts,
} from "@/lib/upload/part-plan";
import { PartBudget, partBudget, type PartSlot } from "@/lib/upload/part-budget";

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

/**
 * WHICH stage of an upload failed — the one fact a bare "Upload failed"
 * throws away. Owner report 2026-08-14: a lesson-attachment upload failed with
 * no status, no reason, and no next step, and the underlying cause (an
 * unrelated compile break) turned out to be undiagnosable from that message
 * alone. Every throw site in this module and in `lib/upload/lesson-upload.ts`
 * now tags its `UploadError` with one of these, so a caller can tell "you
 * don't have access" from "storage rejected the bytes" from "everything
 * uploaded but we couldn't finish" — three failures that used to render
 * identically.
 */
export type UploadFailurePhase =
  | "auth" // our own API refused the request (401/403) — an access problem, not a generic failure
  | "validation" // our own API rejected the request as invalid (400/413) — e.g. file too large/wrong type
  | "presign" // getting (or renewing) permission to write to storage failed
  | "storage" // the PUT of bytes to S3 itself failed, independent of our own API
  | "complete" // every byte was sent, but assembling/finalizing the object failed
  | "network" // our own API could not be reached at all — no response came back
  | "unknown"; // genuinely cannot tell more than this — never guess past it

/**
 * Thrown by the upload machinery once a failure is classified. `message` is
 * already the full, final sentence a caller should show verbatim — it names
 * the phase, the status (when one exists), and the server's OWN error text
 * rather than a generic label. Never carries a signed URL, credential, or
 * token: those are bearer secrets and must never reach a log line or the
 * screen.
 */
export class UploadError extends Error {
  readonly phase: UploadFailurePhase;
  readonly status?: number;
  constructor(message: string, phase: UploadFailurePhase, status?: number) {
    super(message);
    this.name = "UploadError";
    this.phase = phase;
    this.status = status;
  }
}

/**
 * Read a failed API response's own error body and wrap it as an
 * `UploadError` naming which phase failed and what status came back.
 *
 * 401/403 is ALWAYS reclassified to "auth" and 400/413 to "validation"
 * regardless of the `phase` passed in — an access refusal or a rejected
 * request reads the same at every call site (presign, create, sign, complete)
 * and deserves one consistent message, not N phase-flavoured ones. Every
 * other status keeps the caller's phase and is prefixed with `leadText` so
 * "the presign call failed" and "the complete call failed" stay
 * distinguishable even at the same HTTP status.
 */
export async function readApiError(
  res: Response,
  phase: Exclude<UploadFailurePhase, "auth" | "validation" | "network" | "unknown">,
  leadText: string,
): Promise<UploadError> {
  const data = (await res.json().catch(() => ({}))) as { error?: unknown };
  const serverMessage = typeof data.error === "string" ? data.error : "no reason given";
  if (res.status === 401 || res.status === 403) {
    return new UploadError(
      `Access refused (${res.status}): ${serverMessage}. Sign in again or check your role.`,
      "auth",
      res.status,
    );
  }
  if (res.status === 400 || res.status === 413) {
    // The server already names the real cause (and, for a size cap, the
    // actual limit) — passed through verbatim rather than wrapped, per the
    // honesty rule: don't add words the server didn't say.
    return new UploadError(serverMessage, "validation", res.status);
  }
  const retrySafe =
    phase === "complete"
      ? " Every byte reached storage; nothing was attached to the lesson, so it is safe to retry."
      : "";
  return new UploadError(
    `${leadText} (${res.status}): ${serverMessage}.${retrySafe}`,
    phase,
    res.status,
  );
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
  /**
   * The shared ceiling on simultaneous part PUTs, across EVERY upload running
   * in this document. Defaults to the module-level singleton — which is the
   * whole point, since the resource it rations (sockets to one origin) is
   * per-document. Injectable only so a test can watch an isolated budget.
   */
  budget: PartBudget;
};

export type UploadOptions = {
  /** Receives an honest 0-100 of bytes transferred. */
  onProgress?: (percent: number) => void;
  /**
   * Fires once, after the LAST BYTE is sent but BEFORE the upload is finished.
   *
   * Byte progress hits 100% the moment the final part leaves the browser, but
   * the upload is not done: `CompleteMultipartUpload` still has to assemble
   * every part server-side, which on a multi-GB file is not instant. Without
   * this signal a caller can only show "100%", so a working-but-slow finalize
   * and a dead one look identical — which is exactly how a 2 GB upload was
   * reported as "stuck at 100%".
   */
  onFinalizing?: () => void;
  signal?: AbortSignal;
};

/** One part's presigned PUT. The byte range is NOT carried — see the docblock. */
export type SignedPartUrl = { partNumber: number; url: string };

/** One finished part, as the complete endpoint needs it. */
export type UploadedPart = { partNumber: number; etag: string | null };

/**
 * Everything the engine needs to drive one already-created multipart upload.
 *
 * `signParts` is what makes an arbitrarily large upload work. Presigned part
 * URLs expire (1 hour), and a multi-gigabyte transfer on a normal connection
 * runs far longer than that, so signing every part at create time would hand
 * back a long list of URLs whose tail is dead before it is reached — a failure
 * that surfaces as a mid-transfer 403 looking like an auth bug. When
 * `signParts` is present the engine
 * mints URLs in batches as it advances, and RE-mints a part's URL after a
 * failed attempt — which is exactly what recovers an expired one. When it is
 * absent (small, bounded uploads like the 500 MB video cap) `signedParts` is
 * expected to already contain every part and the engine never asks for more.
 */
export type MultipartSession = {
  /** The part size the server signed with. */
  partSize: number;
  /** Part URLs already minted by the create call — all of them, or a first batch. */
  signedParts: readonly SignedPartUrl[];
  /** Mint `count` more URLs starting at `fromPartNumber`. Omit if create signed everything. */
  signParts?: (fromPartNumber: number, count: number) => Promise<readonly SignedPartUrl[]>;
  /** Assemble the object. Must reject on failure; the engine aborts and rethrows. */
  complete: (parts: readonly UploadedPart[], signal?: AbortSignal) => Promise<void>;
  /** Discard the upload server-side. Must never be given the caller's signal. */
  abort: () => Promise<void>;
};

/**
 * PUT a blob with upload progress, using XHR.
 *
 * `fetch` still cannot report request-body progress in any shipping browser, so
 * XHR is the only option here. `Content-Length` is deliberately never set by
 * hand — browsers forbid it and set it themselves from the blob, which is
 * exactly the value the presigned URL's signature binds.
 */
export const xhrPut: PutWithProgress = ({ url, body, contentType, onProgress, signal }) =>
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
        // This is STORAGE refusing the bytes, not our own API — S3 answers
        // XML, not JSON, so there is no server message to surface here. Named
        // honestly by category (expired link / CORS / blocked) rather than
        // guessing which one, per the no-invented-cause rule.
        reject(
          new UploadError(
            `Upload to storage failed (${xhr.status}). This can be an expired upload link, a storage/CORS problem, or the request being blocked - try again.`,
            "storage",
            xhr.status,
          ),
        );
      }
    });
    xhr.addEventListener("error", () => {
      cleanup();
      // No status at all reaches this event — a true network-level failure
      // (connection dropped, DNS, offline), distinct from the non-2xx case
      // above where storage at least answered.
      reject(
        new UploadError(
          "Upload to storage failed: the connection was lost before it finished. Check your network and try again.",
          "storage",
        ),
      );
    });
    xhr.addEventListener("abort", () => {
      cleanup();
      reject(new UploadCancelledError());
    });
    xhr.open("PUT", url);
    if (contentType) xhr.setRequestHeader("Content-Type", contentType);
    xhr.send(body);
  });

export function resolveDeps(deps?: Partial<UploadDeps>): UploadDeps {
  return {
    fetch: deps?.fetch ?? ((...args: Parameters<typeof fetch>) => fetch(...args)),
    put: deps?.put ?? xhrPut,
    budget: deps?.budget ?? partBudget,
  };
}

/**
 * Server sentences that name no failure and offer no next step. They are what
 * a route says when it caught something it did not expect, so passing them
 * through hands the creator a string that is true and useless.
 */
const OPAQUE_SERVER_ERROR =
  /^(internal server error|internal error|server error|unknown error|error)\.?$/i;

/**
 * The server's message when it says something, the caller's designed sentence
 * when it does not.
 *
 * ⚠️ AN UNCAUGHT 500 RENDERED AS A BARE "Internal server error" ON THE UPLOAD
 * SURFACES — no explanation, no next step, on screens the design contract says
 * must have designed error states. This is the one place every uploader reads
 * its errors, so the guard belongs here rather than in each of them.
 *
 * It does NOT invent a diagnosis. The caller's fallback says what the creator
 * was trying to do and what they can do about it; nothing here claims to know
 * why the server failed.
 */
export async function readError(res: Response, fallback: string): Promise<string> {
  const data = (await res.json().catch(() => ({}))) as { error?: unknown };
  const message = typeof data.error === "string" ? data.error.trim() : "";
  if (!message || OPAQUE_SERVER_ERROR.test(message)) return fallback;
  return message;
}

/**
 * The first part number of the aligned signing batch containing `partNumber`.
 *
 * Alignment (rather than "the next 50 from wherever I am") is what lets several
 * concurrent workers that all need unsigned parts collapse onto ONE signing
 * request instead of racing out N overlapping ones.
 */
function batchStartFor(partNumber: number): number {
  return partNumber - ((partNumber - 1) % SIGN_BATCH_PARTS);
}

/**
 * Run one multipart upload to completion.
 *
 * Resolves when the object is assembled; rejects with `UploadCancelledError` if
 * the caller's signal fired, or with the underlying error otherwise. In BOTH
 * failure cases the upload has been aborted server-side before the rejection
 * escapes.
 */
export async function runMultipartUpload(
  file: UploadableFile,
  session: MultipartSession,
  { onProgress, onFinalizing, signal }: UploadOptions,
  deps: UploadDeps,
): Promise<void> {
  /**
   * Abort is MANDATORY on both cancel and unrecoverable error — the parts
   * already uploaded are billed by S3 until the upload is aborted. Wrapped so
   * a failing abort can never mask the original error (or, now, ever reach
   * the caller as an error at all — see below).
   *
   * NEVER AWAITED AT ITS CALL SITES, ON PURPOSE (Codex review, 2026-08-14:
   * cancelling used to block on this). `session.abort()` is a real network
   * round trip, and every call site below is on the path that rejects the
   * user-facing promise — `await`ing it there meant a cancel (or a genuine
   * failure) did not resolve until cleanup finished, so an unresponsive
   * `/abort` endpoint made the CANCEL BUTTON feel hung, which is the exact
   * regression #1215 fixed. Cleanup is best-effort and must never be a
   * blocker: fired here, left to finish on its own, and its own internal
   * catch (and `lesson-upload.ts`'s `abortOrphanedUpload`) is what logs a
   * failure so a leak is still visible without ever surfacing to the user —
   * from their point of view the cancel already succeeded.
   */
  const abort = async () => {
    try {
      await session.abort();
    } catch {
      /* best-effort */
    }
  };

  // The upload already EXISTS by the time the engine is handed a session, so a
  // signal that fired during create must still be cleaned up — returning early
  // without aborting would strand a created upload holding no parts but a live
  // uploadId.
  if (signal?.aborted) {
    void abort();
    throw new UploadCancelledError();
  }

  // Derived from the SHARED planner using the server's own part size, never
  // from ranges sent over the wire. See the module docblock.
  const plan = planParts(file.size, session.partSize);

  const signedByPart = new Map<number, string>();
  for (const p of session.signedParts) signedByPart.set(p.partNumber, p.url);

  const inFlightBatches = new Map<number, Promise<void>>();

  /**
   * The URL for a part, minting a batch if we do not hold one.
   *
   * Deleting a part's URL after a failed attempt (below) and coming back here
   * is the entire expiry story: a part whose presigned URL aged out fails with
   * a 403, the retry drops the stale URL, and this signs a fresh one.
   */
  const signedUrlFor = async (partNumber: number): Promise<string> => {
    const cached = signedByPart.get(partNumber);
    if (cached) return cached;

    const sign = session.signParts;
    if (!sign) {
      throw new UploadError(
        `Could not upload part ${partNumber}: no signed URL for it and this session cannot mint more.`,
        "presign",
      );
    }

    const from = batchStartFor(partNumber);
    let job = inFlightBatches.get(from);
    if (!job) {
      const count = Math.min(SIGN_BATCH_PARTS, plan.length - from + 1);
      job = sign(from, count)
        .then((batch) => {
          for (const p of batch) signedByPart.set(p.partNumber, p.url);
        })
        .finally(() => {
          // Cleared either way so a transient signing failure can be retried by
          // the per-part retry loop rather than poisoning the batch forever.
          inFlightBatches.delete(from);
        });
      inFlightBatches.set(from, job);
    }
    await job;

    const url = signedByPart.get(partNumber);
    if (!url) {
      throw new UploadError(
        `Could not upload part ${partNumber}: the server's signing response did not include it.`,
        "presign",
      );
    }
    return url;
  };

  const loadedByPart = new Map<number, number>();
  const etagByPart = new Map<number, string | null>();
  const emit = () => onProgress?.(aggregateProgress(loadedByPart, file.size));

  // This upload's share of the process-wide part budget. Every PUT below runs
  // inside a slot won from it, so N concurrent uploads share one ceiling
  // instead of each claiming a full one — see `lib/upload/part-budget.ts`.
  const lane = deps.budget.openLane();

  let cursor = 0;
  const worker = async (): Promise<void> => {
    for (;;) {
      if (signal?.aborted) throw new UploadCancelledError();
      const index = cursor++;
      if (index >= plan.length) return;
      const part = plan[index];
      const body = file.slice(part.start, part.end);

      let lastError: unknown = null;
      for (let attempt = 1; attempt <= MAX_PART_ATTEMPTS; attempt++) {
        // Declared out here so `finally` can release it on EVERY exit from the
        // attempt — success, failure, retry, or cancel. A slot leaked once
        // would permanently shrink the budget for every later upload in the tab.
        let slot: PartSlot | null = null;
        try {
          // Signing hits OUR origin, not S3's, so it deliberately happens
          // BEFORE the slot is taken: a worker must not sit on a socket budget
          // it cannot use while waiting on our API. It also keeps concurrent
          // workers collapsing onto one aligned signing batch.
          const url = await signedUrlFor(part.partNumber);
          slot = await lane.acquire(signal);
          // `acquire` resolves null rather than rejecting when the signal fires
          // while queued: the waiter is already out of the queue holding
          // nothing, so the abort is not delayed and no slot is stranded.
          if (!slot) throw new UploadCancelledError();
          const result = await deps.put({
            url,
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
          loadedByPart.set(part.partNumber, part.length);
          etagByPart.set(part.partNumber, result.etag);
          emit();
          lastError = null;
          break;
        } catch (err) {
          if (isUploadCancelled(err)) throw err;
          lastError = err;
          // The URL may be why this failed (an expired presign answers 403), so
          // discard it and let the next attempt mint a fresh one. Only when the
          // session can re-sign — otherwise the create-time URL is all there is.
          if (session.signParts) signedByPart.delete(part.partNumber);
          // A retry re-sends this part from byte zero, so its counter has to go
          // back to zero too — otherwise the aggregate would count the failed
          // attempt's bytes and the bar would run ahead of reality.
          loadedByPart.set(part.partNumber, 0);
          emit();
        } finally {
          slot?.release();
        }
      }
      if (lastError) throw lastError;
    }
  };

  // Worker COUNT is still capped at the budget: a worker beyond that could
  // never hold a slot even alone, so it would only add a parked promise. The
  // real gate on how many of these actually transfer at once is `lane.acquire`,
  // which is why running four uploads no longer means 20 simultaneous PUTs.
  try {
    await Promise.all(
      Array.from({ length: Math.min(MAX_CONCURRENT_PARTS, plan.length) }, () => worker()),
    );
  } catch (err) {
    void abort();
    throw err;
  }

  if (signal?.aborted) {
    void abort();
    throw new UploadCancelledError();
  }

  // Every byte is sent; what remains is server-side assembly. Tell the caller
  // so it can stop showing a bar that has nothing left to fill.
  onFinalizing?.();

  // Ascending part order — S3 rejects an out-of-order part list, and these
  // finished in whatever order the concurrent workers happened to complete.
  const completedParts = [...etagByPart.entries()]
    .map(([partNumber, etag]) => ({ partNumber, etag }))
    .sort((a, b) => a.partNumber - b.partNumber);

  // The signal is passed so a cancel lands DURING finalization too. Without it
  // the check above was the last cancellation point, leaving a window where
  // clicking X still produced a finished object.
  try {
    await session.complete(completedParts, signal);
  } catch (err) {
    // Two cases arrive here and both need cleanup. A rejected request may be an
    // abort (the completion could ALREADY have been applied server-side before
    // the connection dropped), and a non-ok response means the object was not
    // assembled but the parts still bill. The complete route aborts on its own
    // failures, but a network error never reaches that path — abort from here
    // too. Abort is idempotent, so doing it twice is harmless.
    void abort();
    if (signal?.aborted || (err as { name?: string })?.name === "AbortError") {
      throw new UploadCancelledError();
    }
    throw err;
  }

  // Completion won the race against the cancel. The object now EXISTS, so the
  // cleanup verb is no longer `AbortMultipartUpload` — that returns
  // `NoSuchUpload` on a finished upload and frees nothing. The abort endpoint
  // handles this by falling back to deleting the object; calling it here is
  // what triggers that path. Skipping it would leave a full object billing
  // indefinitely with nothing pointing at it, and the bucket's
  // incomplete-upload lifecycle rule would never reap it.
  if (signal?.aborted) {
    void abort();
    throw new UploadCancelledError();
  }

  onProgress?.(100);
}
