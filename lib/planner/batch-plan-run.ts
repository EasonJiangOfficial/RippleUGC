/**
 * BATCH PLANNING — the client-side RUN.
 *
 * Splitting this out of `BatchPlanPanel` is deliberate and is about testability
 * of the one thing that matters most in this feature: **what happens when part
 * of the batch fails.** At N=20 a partial failure is the NORMAL case — a 500 MB
 * upload drops, the single-file Drive importer 429s halfway through a folder of
 * twenty (it is capped at 10/min, so this is guaranteed rather than unlucky),
 * the day cap runs out at seventeen. Every one of those is a rule, and a rule
 * that can only be exercised through six clicks in jsdom is a rule nobody
 * writes the nasty tests for.
 *
 * So the orchestration is a plain async function with INJECTED dependencies,
 * and the panel is the thing that renders what it reports.
 *
 * ═══ TWO PHASES, AND WHY THE SPLIT IS NOT ARBITRARY ═══════════════════════
 *
 *   PHASE 1 — SOURCE (per item, in the browser, one at a time)
 *     Turn each item into a `videoId`. An upload goes through the shared
 *     uploader; a Drive file goes through `POST /api/videos/from-drive`. This
 *     is where the slow, fallible, per-file work lives, which is exactly why it
 *     is NOT on the server: `POST /api/videos/from-drive-batch` downloads up to
 *     500 MB per file inside one serverless invocation, and at N=20 that is a
 *     function timeout with an unpredictable prefix of the batch committed.
 *
 *   PHASE 2 — PLAN (one request, `POST /api/posts/batch-plan`)
 *     Mint the rows. Fast, no I/O to third parties, per-item outcomes in the
 *     response body.
 *
 * ⚠️ AN ITEM THAT FAILED PHASE 1 IS NEVER SENT TO PHASE 2. It has no video, so
 * submitting it would silently plan an EMPTY row in place of the video the
 * creator chose — a batch that reports "20 planned" and contains 13 videos and
 * 7 blanks is worse than one that reports 7 failures.
 *
 * ⚠️ SEQUENTIAL, NOT `Promise.all`. Twenty concurrent 500 MB uploads saturate
 * the connection and make every one of them slower and more likely to drop; the
 * shared uploader already parallelises PARTS of a single file against a
 * document-wide budget (lib/upload/part-budget.ts), so racing whole files
 * fights it. Sequential also means "file 13 of 20" is a true statement.
 */
import {
  RETRYABLE_FAILURE_CODES,
  type BatchFailureCode,
  type BatchOutcome,
  type BatchSource,
} from "@/lib/planner/batch-plan";

// ═══════════════════════════════════════════════════════════════════════════
// SHAPES
// ═══════════════════════════════════════════════════════════════════════════

/**
 * The ONLY fields phase 1 reads — where the bytes are, and whether an earlier
 * attempt already turned them into a `Video`.
 *
 * Declared separately from {@link BatchRunItem} so `resolveItemSource` can be
 * shared with the batch POST run, whose item carries a per-video schedule and
 * no `premiumRail` (the rail is a property of that batch, not of one clip).
 * Widening the parameter to the plan flow's full item would have forced the
 * post flow to invent fields it has no meaning for.
 */
export interface BatchSourceItem {
  readonly source: BatchSource;
  readonly file?: File;
  readonly driveFileId?: string;
  readonly videoId?: string;
}

export interface BatchRunItem {
  /** Stable per-item key. Survives retries; the server echoes it back. */
  readonly ref: string;
  readonly source: BatchSource;
  /** Display name — the filename, shown on the item's row. */
  readonly filename: string;
  /** Present when `source === "upload"`. */
  readonly file?: File;
  /** Present when `source === "drive"` — the Drive file id from the scan. */
  readonly driveFileId?: string;
  readonly description: string;
  readonly scheduledAt: string;
  readonly premiumRail: boolean;
  /**
   * ⛳ THIS ROW'S OWN UGC DEAL. Absent means "follow the batch's" — the absence
   * IS the default, so a batch-level change moves every row that never chose
   * and cannot touch one that did.
   *
   * `null` is the creator's explicit "No UGC Deal", which is a CHOICE and is
   * NOT an absence — it is sent on the wire as a literal `null` so the route
   * can tell the two apart. See {@link resolveRowDeal}.
   */
  readonly campaignId?: string | null;
  /**
   * ⛳ SEND THIS CLIP TO THE EDITORS. Per item — a creator marks SOME of a
   * batch, not all of it. Unlike `premiumRail` this one SPENDS on commit, and
   * the whole batch's cost is refused up front by the route.
   */
  readonly autoEdit?: boolean;
  /**
   * Already resolved by an EARLIER attempt.
   *
   * ⚠️ THE WHOLE POINT OF CARRYING IT. A retry after "row 13 failed to insert"
   * must not re-upload 13's 400 MB file — it is already a `Video` row, and
   * re-uploading would both waste the transfer and orphan the first one.
   */
  readonly videoId?: string;
  /**
   * ⛳ THE ORGANISER'S MATERIAL — the files the creator filed under THIS video
   * (owner, 2026-08-12). Present only when auto-editing is ON, and it makes the
   * item a VIDEO GROUP rather than a file.
   *
   * ⚠️ AN ITEM WITH THESE SKIPS PHASE 1 ENTIRELY. The bytes went up during
   * staging, through the ingredient presign handshake, so there is nothing left
   * to upload and no `Video` row to mint — the editor's delivered cut is what
   * eventually lands on the row. Running phase 1 on one of these would fail it
   * on "the file is no longer available", because it never had a `File`.
   */
  readonly assetPaths?: readonly string[];
}

/** Live progress for one item, so the panel can render a row per file. */
export interface BatchRunProgress {
  readonly ref: string;
  readonly phase: "sourcing" | "planning" | "done";
  /** 0-100 for an upload in flight; undefined otherwise. */
  readonly pct?: number;
}

export interface BatchRunDeps {
  /** The shared uploader. Injected so tests never touch XHR. */
  readonly uploadVideo: (
    file: File,
    onProgress: (pct: number) => void,
    signal: AbortSignal | undefined,
  ) => Promise<{ videoId: string }>;
  /** `fetch`, injected for the same reason. */
  readonly fetch: typeof fetch;
  /** True when the thrown error is the uploader's user-cancellation. */
  readonly isCancelled: (err: unknown) => boolean;
}

export interface BatchRunArgs {
  readonly items: readonly BatchRunItem[];
  /**
   * ⛳ THE ID THAT MAKES A RETRY SAFE. Minted ONCE per run
   * ({@link newBatchRunId}) and passed UNCHANGED to every retry of it, so the
   * route can recognise `(userId, batchRunId, ref)` as a replay and return the
   * ORIGINAL planner row and edit request rather than minting a second row and
   * taking a second 4-credit `EDIT` debit.
   *
   * OPTIONAL only because `BatchPlanPanel` does not mint one yet (that panel is
   * owned by another lane at the time of writing). Without it the route falls
   * back to `(userId, ref)`, which is still stable across a retry — `ref` is
   * minted at staging time and every retry path preserves it — just weaker
   * against a ref collision between two of the same creator's batches. Wire it
   * up; it is two lines in the panel.
   */
  readonly batchRunId?: string;
  readonly campaignId?: string;
  /**
   * The ONE reference link the whole batch's edit requests carry. Sent only
   * when at least one item is marked; the route requires it then and ignores
   * it otherwise (`EditRequest.referenceVideoId` is NOT NULL — Q12.3).
   */
  readonly referenceVideoId?: string;
  /** The batch's ONE brief for the editors. Sent with the reference or not at all. */
  readonly notes?: string;
  readonly deps: BatchRunDeps;
  readonly onProgress?: (p: BatchRunProgress) => void;
  /** Reports each item's final outcome as it is known, not only at the end. */
  readonly onOutcome?: (outcome: BatchOutcome) => void;
  readonly signal?: AbortSignal;
}

/** The whole batch's result, plus what a retry would re-run. */
export interface BatchRunResult {
  readonly outcomes: readonly BatchOutcome[];
  /**
   * The subset of `items` a "Retry the failures" press should be given —
   * FULL items, with any `videoId` already resolved carried forward.
   */
  readonly retryItems: readonly BatchRunItem[];
}

// ═══════════════════════════════════════════════════════════════════════════
// PHASE 1 — SOURCE
// ═══════════════════════════════════════════════════════════════════════════

/**
 * Read `{ error }` off a response without letting a non-JSON body throw.
 *
 * Exported for `batch-post-run.ts`: showing the SERVER'S OWN sentence on the
 * failing row is the whole reporting contract, and a second reader that gets
 * the `.error` unwrapping subtly wrong would show "Couldn't schedule it" in
 * place of "@handle requires privacy + interaction settings".
 */
export async function errorMessage(res: Response, fallback: string): Promise<string> {
  try {
    const body = (await res.json()) as { error?: unknown };
    if (typeof body?.error === "string" && body.error.trim()) return body.error;
  } catch {
    /* non-JSON body — fall through */
  }
  return fallback;
}

/**
 * A Drive file id as the single-link importer wants it.
 *
 * `POST /api/videos/from-drive` takes a SHARE LINK and extracts the id from it
 * (`/file/d/<id>`), while `POST /api/videos/from-drive-folder` hands back bare
 * ids. This is the one line that joins the two, and it is a function so the
 * shape is asserted rather than assumed — the importer 400s on a link it cannot
 * parse, which would present as "every Drive file failed".
 */
export function driveShareLink(fileId: string): string {
  return `https://drive.google.com/file/d/${fileId}/view`;
}

/**
 * Resolve ONE item to a `videoId`.
 *
 * Returns the id, or a failure code + message. Never throws: a throw here would
 * take the remaining items with it, which is the failure mode this module
 * exists to prevent.
 *
 * ⚠️ EXPORTED FOR `lib/planner/batch-post-run.ts` (2026-08). Phase 1 is
 * IDENTICAL for both bulk flows — a finished video and a to-be-planned clip are
 * the same bytes, resolved through the same uploader and the same single-file
 * Drive importer. Only phase 2 differs (planner rows vs real scheduled posts),
 * so only phase 2 is written twice.
 */
export async function resolveItemSource(
  item: BatchSourceItem,
  deps: BatchRunDeps,
  onPct: (pct: number) => void,
  signal: AbortSignal | undefined,
): Promise<
  | { readonly ok: true; readonly videoId: string }
  | { readonly ok: false; readonly code: BatchFailureCode; readonly message: string }
> {
  // Already done by a previous attempt — see BatchRunItem.videoId.
  if (item.videoId) return { ok: true, videoId: item.videoId };

  if (item.source === "upload") {
    if (!item.file) {
      return {
        ok: false,
        code: "UPLOAD_FAILED",
        message: "The file is no longer available — re-pick it.",
      };
    }
    try {
      const { videoId } = await deps.uploadVideo(item.file, onPct, signal);
      return { ok: true, videoId };
    } catch (err) {
      if (deps.isCancelled(err)) {
        return { ok: false, code: "CANCELLED", message: "Stopped." };
      }
      return {
        ok: false,
        code: "UPLOAD_FAILED",
        message: err instanceof Error ? err.message : "Upload failed.",
      };
    }
  }

  // ── Drive ──────────────────────────────────────────────────────────────
  if (!item.driveFileId) {
    return {
      ok: false,
      code: "DRIVE_IMPORT_FAILED",
      message: "No Drive file id for this row — re-scan the folder.",
    };
  }
  try {
    const res = await deps.fetch("/api/videos/from-drive", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ driveUrl: driveShareLink(item.driveFileId) }),
      signal,
    });
    if (!res.ok) {
      // ⚠️ 429 GETS ITS OWN CODE, AND IT IS THE LIKELY FAILURE HERE, NOT AN
      // EDGE CASE. The single-file importer is capped at 10/min, so a folder of
      // twenty rate-limits by construction — and a rate limit is the ONE
      // failure guaranteed to succeed on retry. Folding it into
      // DRIVE_IMPORT_FAILED would still be retryable, but the creator would be
      // told "import failed" for a file that is perfectly fine.
      if (res.status === 429) {
        return {
          ok: false,
          code: "RATE_LIMITED",
          message: await errorMessage(
            res,
            "Drive is rate-limiting imports. Wait a minute, then retry the failures.",
          ),
        };
      }
      return {
        ok: false,
        code: "DRIVE_IMPORT_FAILED",
        message: await errorMessage(res, "Couldn't import this file from Drive."),
      };
    }
    const body = (await res.json()) as { videoId?: string };
    if (!body?.videoId) {
      return {
        ok: false,
        code: "DRIVE_IMPORT_FAILED",
        message: "Drive import returned no video.",
      };
    }
    return { ok: true, videoId: body.videoId };
  } catch (err) {
    if (deps.isCancelled(err) || (err as { name?: string })?.name === "AbortError") {
      return { ok: false, code: "CANCELLED", message: "Stopped." };
    }
    return {
      ok: false,
      code: "DRIVE_IMPORT_FAILED",
      message: "Network error importing from Drive.",
    };
  }
}

// ═══════════════════════════════════════════════════════════════════════════
// THE RUN
// ═══════════════════════════════════════════════════════════════════════════

/**
 * Source every item, then plan the ones that made it.
 *
 * Resolves with EVERY item accounted for — there is no path on which an item
 * submitted here is absent from `outcomes`. That is asserted directly, because
 * "the batch reported 17 outcomes for 20 files" is the shape of a bug that
 * looks like success.
 */
export async function runBatchPlan(args: BatchRunArgs): Promise<BatchRunResult> {
  const { items, batchRunId, campaignId, referenceVideoId, notes, deps, onProgress, onOutcome, signal } =
    args;

  const outcomes: BatchOutcome[] = [];
  const emit = (o: BatchOutcome) => {
    outcomes.push(o);
    onOutcome?.(o);
  };

  /** ref → the item, with its resolved videoId, for the plan call and retries. */
  const sourced = new Map<string, BatchRunItem>();

  // ── Phase 1 ────────────────────────────────────────────────────────────
  for (const item of items) {
    if (signal?.aborted) {
      emit({
        ref: item.ref,
        status: "failed",
        phase: "source",
        code: "CANCELLED",
        message: "Stopped.",
      });
      continue;
    }
    // ⛳ A VIDEO GROUP HAS NOTHING TO SOURCE. Its material is already in
    // storage — see `BatchRunItem.assetPaths`. Straight to phase 2.
    if (item.assetPaths && item.assetPaths.length > 0) {
      sourced.set(item.ref, item);
      continue;
    }
    onProgress?.({ ref: item.ref, phase: "sourcing", pct: 0 });
    const result = await resolveItemSource(
      item,
      deps,
      (pct) => onProgress?.({ ref: item.ref, phase: "sourcing", pct }),
      signal,
    );
    if (result.ok) {
      sourced.set(item.ref, { ...item, videoId: result.videoId });
    } else {
      emit({
        ref: item.ref,
        status: "failed",
        phase: "source",
        code: result.code,
        message: result.message,
      });
    }
  }

  // ── Phase 2 ────────────────────────────────────────────────────────────
  const toPlan = [...sourced.values()];
  if (toPlan.length > 0) {
    for (const item of toPlan) {
      onProgress?.({ ref: item.ref, phase: "planning" });
    }

    let planned: readonly BatchOutcome[] | null = null;
    let planError = "Couldn't create the planner rows.";
    /**
     * ⛳ DID THE REQUEST DEMONSTRABLY NOT COMMIT?
     *
     * `true` only when the SERVER ANSWERED with a refusal — the request reached
     * it, it applied a rule, and it created nothing. Every other way of failing
     * (a throw on the response path, a 2xx whose body was lost, `outcomes`
     * missing) leaves this `false`, because the route may well have committed
     * the rows and taken the edit debits before we lost it.
     *
     * That distinction is the whole fix: reporting an unknown commit as
     * `ROW_FAILED` is what let a retry mint a SECOND planner row and a SECOND
     * charged edit request for the same clip.
     */
    let refusedBeforeCommit = false;
    try {
      const res = await deps.fetch("/api/posts/batch-plan", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          // ⛳ Constant across every retry of this run — see `batchRunId` above.
          ...(batchRunId ? { batchRunId } : {}),
          ...(campaignId ? { campaignId } : {}),
          // Sent only when something is actually marked, so a plain batch's
          // payload is byte-for-byte what it was before this field existed.
          ...(referenceVideoId && toPlan.some((i) => i.autoEdit)
            ? { referenceVideoId }
            : {}),
          // The brief rides with the reference: both are meaningless without an
          // editor, and the route ignores them when nothing is marked.
          ...(notes?.trim() && toPlan.some((i) => i.autoEdit)
            ? { notes: notes.trim() }
            : {}),
          items: toPlan.map((i) => ({
            ref: i.ref,
            ...(i.videoId ? { videoId: i.videoId } : {}),
            description: i.description,
            scheduledAt: i.scheduledAt,
            // Sent only when this row overrode the batch's deal, so a batch
            // where nobody overrode anything is byte-for-byte the old payload.
            // ⚠️ `!== undefined`, NOT truthiness: an explicit "No UGC Deal" is
            // `null` and MUST reach the route as a literal null. A truthy guard
            // dropped it, the route's `?? campaignId` then handed the row the
            // batch's deal, and a brand deal there flips `postNeedsApproval`
            // onto its brand branch — away from the creator's own hold.
            ...(i.campaignId !== undefined ? { campaignId: i.campaignId } : {}),
            ...(i.premiumRail ? { premiumRail: true } : {}),
            ...(i.autoEdit ? { autoEdit: true } : {}),
            // The organiser's grouping. Absent on every auto-edit-OFF batch, so
            // that payload is byte-for-byte what it was before this field.
            ...(i.assetPaths?.length ? { assetPaths: [...i.assetPaths] } : {}),
          })),
        }),
        signal,
      });
      if (res.ok) {
        const body = (await res.json().catch(() => null)) as {
          outcomes?: BatchOutcome[];
        } | null;
        planned = body?.outcomes ?? null;
        if (planned === null) {
          // A 200 with no readable `outcomes`. The route answers 200 with the
          // per-item report even when every item failed, so this is a lost or
          // malformed BODY — the rows may exist. Not a refusal.
          planError =
            "The rows were submitted but the server didn't confirm them. Retry is safe — it won't create or charge a second copy.";
        }
      } else {
        // ⚠️ A REFUSED BATCH IS EVERY ITEM'S FAILURE, WITH THE SERVER'S OWN
        // SENTENCE. The 402 case is the premium quote being unaffordable, and
        // its message names the total and the shortfall — replacing it with
        // "couldn't plan" would delete the only actionable thing on screen.
        //
        // ⛳ AND IT PROVES NOTHING WAS CREATED. The route's whole-batch
        // refusals (402 premium, 403/402 editor gate, 400 validation, 404
        // campaign, 429) all return BEFORE the first insert, and its 500
        // catch-all means the request failed. So this — and only this — is a
        // pre-commit refusal, and it keeps the plain retryable `ROW_FAILED`.
        refusedBeforeCommit = true;
        planError = await errorMessage(res, planError);
      }
    } catch {
      // A throw: DNS, offline, an abort, or a connection dropped while the
      // route was committing. The rows may exist. Never `ROW_FAILED`.
      planError =
        "Lost the connection before these were confirmed. Retry is safe — it won't create or charge a second copy.";
    }

    if (planned === null) {
      for (const item of toPlan) {
        emit({
          ref: item.ref,
          status: "failed",
          phase: "plan",
          code: refusedBeforeCommit ? "ROW_FAILED" : "UNKNOWN_COMMIT",
          message: planError,
        });
      }
    } else {
      // ⚠️ MATCHED BY `ref`, NEVER BY INDEX. Only the SOURCED items were sent,
      // so the server's array is shorter than `items` whenever anything failed
      // upstream — and a retry sends a different subset again. Index matching
      // would attach outcome[0] to whichever item happens to be first.
      const byRef = new Map(planned.map((o) => [o.ref, o]));
      for (const item of toPlan) {
        const outcome = byRef.get(item.ref);
        emit(
          // ⛳ THE ROUTE COMMITTED THE BATCH BUT SAID NOTHING ABOUT THIS ITEM.
          // Its row may exist. `UNKNOWN_COMMIT`, never `ROW_FAILED`.
          outcome ?? {
            ref: item.ref,
            status: "failed",
            phase: "plan",
            code: "UNKNOWN_COMMIT",
            message:
              "The server didn't report on this one. Retry is safe — it won't create or charge a second copy.",
          },
        );
      }
    }
  }

  for (const item of items) onProgress?.({ ref: item.ref, phase: "done" });

  // ── What a retry re-runs ───────────────────────────────────────────────
  // Carries the resolved `videoId` forward, so a row whose INSERT failed is
  // retried without re-uploading its file.
  const byRefItem = new Map(items.map((i) => [i.ref, i]));
  const retryItems = outcomes
    .filter((o) => o.status === "failed" && RETRYABLE_FAILURE_CODES.has(o.code))
    .map((o) => sourced.get(o.ref) ?? byRefItem.get(o.ref))
    .filter((i): i is BatchRunItem => i !== undefined);

  return { outcomes, retryItems };
}
