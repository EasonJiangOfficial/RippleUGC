/**
 * BATCH POSTING — the client-side RUN.
 *
 * The sibling of `lib/planner/batch-plan-run.ts`, and it shares that module's
 * phase 1 verbatim (`resolveItemSource`). What differs is phase 2, and the
 * difference is the whole feature:
 *
 *   PLAN  → ONE request to `POST /api/posts/batch-plan`, which mints N
 *           targetless planner rows. Nothing publishes, nothing is charged.
 *   POST  → N requests to `POST /api/posts`, the REAL single-post route, one
 *           per finished video. Each one gets the batch's accounts, its
 *           per-platform compliance settings and its own instant on the
 *           spread schedule, so each one publishes — and each one costs
 *           exactly what a single post costs, because it IS a single post.
 *
 * ═══ WHY N REQUESTS AND NOT ONE ═══════════════════════════════════════════
 * A `POST /api/posts/batch-post` route would have to re-apply twelve gates
 * (`canCreatePost`, account still-connected, the org-root campaign guard, the
 * approval gate, the minimum-future buffer, TikTok privacy + branded-content,
 * YouTube title/category/COPPA, the VA-grid snap, the paused-campaign refusal)
 * and re-post the `PREMIUM_POST` debit atomically with each insert. That is a
 * second charging path and a second copy of every rule, which is precisely the
 * drift the shared scheduling layer was built to end. Calling the real route N
 * times makes "a batch charges what N single posts charge" true by
 * construction rather than by maintenance.
 *
 * The cost of that choice is honest and bounded: the route's rate limit is 30
 * posts/minute, so a 50-video batch can be told to wait. That surfaces as
 * `RATE_LIMITED` on the affected rows with a working retry — the same treatment
 * batch planning already gives Drive's 10/min importer.
 *
 * ⚠️ SEQUENTIAL, for the reason `batch-plan-run.ts` gives: the uploader already
 * parallelises PARTS of one file against a document-wide budget, so racing
 * whole files fights it, and "file 13 of 20" is only a true statement in order.
 */
import {
  RETRYABLE_FAILURE_CODES,
  resolveRowDeal,
  type BatchOutcome,
  type BatchSource,
} from "@/lib/planner/batch-plan";
import {
  errorMessage,
  resolveItemSource,
  type BatchRunDeps,
  type BatchRunProgress,
} from "@/lib/planner/batch-plan-run";
import { classifyPostRefusal, isCreditRefusal } from "@/lib/planner/batch-post";
import { notifyCreditsChanged } from "@/components/credits/credits-changed";

// ═══════════════════════════════════════════════════════════════════════════
// SHAPES
// ═══════════════════════════════════════════════════════════════════════════

export interface BatchPostRunItem {
  /** Stable per-item key. Survives retries. */
  readonly ref: string;
  readonly source: BatchSource;
  /** Display name — the filename, shown on the item's row. */
  readonly filename: string;
  /** Present when `source === "upload"`. */
  readonly file?: File;
  /** Present when `source === "drive"`. */
  readonly driveFileId?: string;
  /** This video's caption. Per item — captions are not shared across a batch. */
  readonly description: string;
  /** This video's own instant on the spread schedule. */
  readonly scheduledAt: string;
  /**
   * ⛳ THIS VIDEO'S OWN UGC DEAL, overriding the batch's. Absent means "follow
   * the batch" — the absence IS the default, so changing the batch's deal moves
   * every row that never chose and cannot clobber one that did.
   *
   * `null` is the creator's explicit "No UGC Deal": a CHOICE, and NOT the same
   * as absent. See {@link resolveRowDeal}, which is the only place the two are
   * told apart, and which explains why getting it wrong defeats the approval
   * hold rather than merely mislabelling a row.
   */
  readonly campaignId?: string | null;
  /**
   * The hashtags THIS video posts with.
   *
   * Per item because the deal can now differ per item and hashtags are a
   * property of the deal: with one shared string, a row moved to another deal
   * would silently carry the first deal's tags. Absent falls back to the
   * batch's `targets.hashtags`.
   */
  readonly hashtags?: string;
  /**
   * Already resolved by an EARLIER attempt. A retry after "row 13 was refused"
   * must not re-upload 13's 400 MB file — it is already a `Video` row.
   */
  readonly videoId?: string;
}

/**
 * Everything the batch shares — one target set for every video in it.
 *
 * ⚠️ SHARED, AND THAT IS THE PRODUCT DECISION. Per-video accounts would be N
 * platform screens, i.e. the one-at-a-time chore batching exists to remove. The
 * creator picks accounts and per-platform settings ONCE and they apply to every
 * item, which is also what makes the compliance gate answerable before the run
 * rather than N times during it.
 *
 * The field names are `POST /api/posts`'s own — this object is spread into that
 * route's body unchanged, so a schema change there is a type error here rather
 * than a silent 400 at item 1 of 20.
 */
export interface BatchPostTargets {
  readonly accountIds: readonly string[];
  readonly campaignId?: string;
  readonly hashtags?: string;
  readonly premiumRail: boolean;
  /**
   * ⛳ THE APPROVAL HOLD, FOR THE WHOLE BATCH. `POST /api/posts`'s own field
   * name, sent verbatim, so the hold every row gets is decided by exactly the
   * predicate the single-post path uses (`postNeedsApproval`,
   * lib/approval/gate.ts) — there is no batch copy of the rule.
   *
   * `false` is SENT, not omitted: this composer did ask, and the route only
   * leaves the column NULL for a caller that never offered the choice.
   * Omitted entirely on a brand-owned deal, where the brand's setting decides
   * and the flag is never read.
   */
  readonly creatorRequireApproval?: boolean;
  readonly tiktokSettings?: Record<string, unknown>;
  readonly youtubeSettings?: Record<string, unknown>;
  readonly instagramSettings?: Record<string, unknown>;
}

export interface BatchPostRunArgs {
  readonly items: readonly BatchPostRunItem[];
  /**
   * ⛳ THE ID THAT MAKES A RETRY SAFE. Minted ONCE per "Schedule these" press
   * ({@link newBatchRunId}) and passed UNCHANGED to every retry of that run.
   *
   * Sent with each item's `ref`, so `(userId, batchRunId, ref)` identifies the
   * logical operation on the server: a replay returns the ORIGINAL post instead
   * of creating and charging a second one. Regenerating it per attempt restores
   * the double-charge — that is the whole defect this closes.
   *
   * REQUIRED, not optional, so a new caller has to decide rather than silently
   * opt out of the protection.
   */
  readonly batchRunId: string;
  readonly targets: BatchPostTargets;
  readonly deps: BatchRunDeps;
  readonly onProgress?: (p: BatchRunProgress) => void;
  readonly onOutcome?: (outcome: BatchOutcome) => void;
  readonly signal?: AbortSignal;
}

export interface BatchPostRunResult {
  readonly outcomes: readonly BatchOutcome[];
  /** The subset a "Retry the failures" press should re-run, `videoId` carried. */
  readonly retryItems: readonly BatchPostRunItem[];
}

// ═══════════════════════════════════════════════════════════════════════════
// THE RUN
// ═══════════════════════════════════════════════════════════════════════════

/**
 * Upload every item, then schedule the ones that made it — one real post each.
 *
 * Resolves with EVERY submitted item accounted for. There is no path on which
 * an item is absent from `outcomes`; "the batch reported 17 outcomes for 20
 * files" is the shape of a bug that looks like success.
 */
export async function runBatchPost(
  args: BatchPostRunArgs,
): Promise<BatchPostRunResult> {
  const { items, targets, batchRunId, deps, onProgress, onOutcome, signal } = args;

  const outcomes: BatchOutcome[] = [];
  const emit = (o: BatchOutcome) => {
    outcomes.push(o);
    onOutcome?.(o);
  };

  /** ref → the item with its resolved videoId, for the retry set. */
  const sourced = new Map<string, BatchPostRunItem>();

  // ── Phase 1 — every file becomes a Video row, or fails alone ────────────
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

  // ── Phase 2 — one real scheduled post per sourced item ──────────────────
  //
  // ⚠️ AN ITEM THAT FAILED PHASE 1 IS NEVER SENT. It has no video, and
  // `POST /api/posts` requires one by schema — but more importantly, scheduling
  // a blank in place of the video the creator chose is worse than reporting the
  // failure.
  //
  // ⛳ THE CREDIT SHORT-CIRCUIT. A balance does not go UP mid-batch, so the
  // first 402 tells us every remaining premium item would also be refused.
  // Firing those requests anyway would burn the route's 30/min budget on
  // guaranteed failures and bury the one sentence that says what to do. The
  // creator is quoted the WHOLE batch's total before the button precisely so
  // this branch is unreachable in the normal case; it exists for the balance
  // that moved under them (another tab, an editor request) between the quote
  // and the run.
  let creditRefusal: string | null = null;

  for (const item of sourced.values()) {
    if (signal?.aborted) {
      emit({
        ref: item.ref,
        status: "failed",
        phase: "plan",
        code: "CANCELLED",
        message: "Stopped.",
      });
      continue;
    }

    if (creditRefusal !== null) {
      emit({
        ref: item.ref,
        status: "failed",
        phase: "plan",
        code: "REFUSED",
        message: creditRefusal,
      });
      continue;
    }

    onProgress?.({ ref: item.ref, phase: "planning" });

    const rowDeal = resolveRowDeal(item.campaignId, targets.campaignId);

    try {
      const res = await deps.fetch("/api/posts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          // ⛳ THE LOGICAL OPERATION ID. Constant across every retry of this
          // run, so the route can recognise a replay and return the original
          // post rather than scheduling and charging a second copy.
          batchRunId,
          batchItemRef: item.ref,
          videoId: item.videoId,
          description: item.description,
          scheduledAt: item.scheduledAt,
          accountIds: targets.accountIds,
          ...(targets.creatorRequireApproval !== undefined
            ? { creatorRequireApproval: targets.creatorRequireApproval }
            : {}),
          // The row's own deal wins over the batch's; same for its hashtags.
          // ⚠️ RESOLVED, NOT `??`-ed: a row that explicitly chose "No UGC Deal"
          // (`campaignId: null`) must send NO campaignId, which is how this
          // route stores `campaignId: null` and how `postNeedsApproval` is made
          // to take its CREATOR branch instead of the brand one.
          ...(rowDeal ? { campaignId: rowDeal } : {}),
          ...(item.hashtags ?? targets.hashtags
            ? { hashtags: item.hashtags ?? targets.hashtags }
            : {}),
          ...(targets.tiktokSettings
            ? { tiktokSettings: targets.tiktokSettings }
            : {}),
          ...(targets.youtubeSettings
            ? { youtubeSettings: targets.youtubeSettings }
            : {}),
          ...(targets.instagramSettings
            ? { instagramSettings: targets.instagramSettings }
            : {}),
        }),
        signal,
      });

      if (!res.ok) {
        // The SERVER'S OWN sentence, always. It is the only text on the row
        // that says which account is missing settings or how many credits
        // short the creator is.
        const message = await errorMessage(res, "Couldn't schedule this one.");
        if (isCreditRefusal(res.status)) creditRefusal = message;
        emit({
          ref: item.ref,
          status: "failed",
          phase: "plan",
          code: classifyPostRefusal(res.status),
          message,
        });
        continue;
      }

      const body = (await res.json().catch(() => null)) as {
        id?: string;
      } | null;
      if (!body?.id) {
        // ⚠️ A 2xx WITH NO ID MEANS THE POST WAS ALMOST CERTAINLY CREATED AND
        // CHARGED — we simply did not get to read which one. That is
        // `UNKNOWN_COMMIT`, not `REFUSED`: `REFUSED` claims the server applied
        // a rule and created nothing, which is the opposite of what happened.
        //
        // It IS retryable now, and only because the retry carries the same
        // `(batchRunId, ref)`: the route recognises the replay and hands back
        // the original post instead of scheduling a second copy. Before that
        // existed this had to be a dead end.
        emit({
          ref: item.ref,
          status: "failed",
          phase: "plan",
          code: "UNKNOWN_COMMIT",
          message:
            "Scheduled, but the server didn't confirm which post. Retry is safe: it won't schedule or charge a second copy.",
        });
        continue;
      }

      emit({ ref: item.ref, status: "planned", postId: body.id });
    } catch (err) {
      if (deps.isCancelled(err) || (err as { name?: string })?.name === "AbortError") {
        emit({
          ref: item.ref,
          status: "failed",
          phase: "plan",
          code: "CANCELLED",
          message: "Stopped.",
        });
        continue;
      }
      // ⛳ A THROW ON THE RESPONSE PATH. The request went out; we do NOT know
      // whether it committed. This used to be reported as `ROW_FAILED`, which
      // ASSERTS nothing was created — and the retry then minted a second
      // `ScheduledPost` with a second `PREMIUM_POST` debit, because the debit's
      // key is derived from the new row's id. That was the double charge.
      //
      // `UNKNOWN_COMMIT` says what is actually known. It stays retryable
      // because the retry sends the same `(batchRunId, ref)` and the route
      // answers a replay with the original post.
      emit({
        ref: item.ref,
        status: "failed",
        phase: "plan",
        code: "UNKNOWN_COMMIT",
        message:
          "Lost the connection before this one was confirmed. Retry is safe: it won't schedule or charge a second copy.",
      });
    }
  }

  // ── The credit readouts, ONCE for the whole run ────────────────────────
  // Each planned item posted its own `PREMIUM_POST` debit on a boosted deal, so
  // the balance moved N times — but a readout only needs telling that it moved.
  // Firing per item would spend N `GET /api/credits/balance` round trips to
  // paint N intermediate figures nobody asked for, on the exact rail whose
  // request budget this module already paces.
  //
  // `UNKNOWN_COMMIT` counts. It means the request went out and we never heard
  // back — the post was very probably created AND CHARGED (see the two emit
  // sites above), which is precisely the case where a rail left holding its old
  // number is telling the creator nothing was spent.
  if (
    outcomes.some(
      (o) => o.status === "planned" || (o.status === "failed" && o.code === "UNKNOWN_COMMIT"),
    )
  ) {
    notifyCreditsChanged();
  }

  for (const item of items) onProgress?.({ ref: item.ref, phase: "done" });

  // ── What a retry re-runs ───────────────────────────────────────────────
  // Carries the resolved `videoId` forward, so an item whose POST failed is
  // retried without re-uploading its file.
  const byRefItem = new Map(items.map((i) => [i.ref, i]));
  const retryItems = outcomes
    .filter((o) => o.status === "failed" && RETRYABLE_FAILURE_CODES.has(o.code))
    .map((o) => sourced.get(o.ref) ?? byRefItem.get(o.ref))
    .filter((i): i is BatchPostRunItem => i !== undefined);

  return { outcomes, retryItems };
}

// ═══════════════════════════════════════════════════════════════════════════
// THE POST-RUN REVIEW-LINK REFETCH — CLIENT-SIDE PACING (Codex finding)
// ═══════════════════════════════════════════════════════════════════════════

/**
 * `POST /api/posts/[id]/review-link`'s own budget
 * (`app/api/posts/[id]/review-link/route.ts`): 30 requests per 60s, per
 * creator. `BatchPostPanel`'s per-row review-link refetch (owner: *"for the
 * approval thing each public link should display with the files"*) used to
 * fire one request per planned row with no pacing at all — fine at up to 30
 * rows, silently 429ing every row past the 30th in a batch above that (a
 * batch holds up to `MAX_BATCH_ITEMS`, 50).
 *
 * Mirrored here rather than imported from the route: this is a client-side
 * pacing budget, not a shared constant, and it deliberately matches the
 * server's numbers so the two can never drift apart from being two different
 * values that happen to agree today.
 */
export const REVIEW_LINK_REFETCH_LIMIT = 30;
export const REVIEW_LINK_REFETCH_WINDOW_MS = 60_000;

export interface RunRatePacedOptions {
  /** Most calls allowed inside one `windowMs` slice. */
  readonly limit: number;
  readonly windowMs: number;
  /** Injectable so a test can assert on it without a real 60s wait. */
  readonly sleep?: (ms: number) => Promise<void>;
  /** Checked before each item AND before each wait; stops the run cold. */
  readonly signal?: AbortSignal;
}

const defaultSleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Run `worker` over `items` sequentially, never starting more than `limit`
 * calls inside any `windowMs` slice.
 *
 * NOT a generic queue or a dependency for anything speculative — this exists
 * for exactly one caller (`BatchPostPanel`'s review-link refetch) that must
 * respect a real server rate limit without raising it. Root-cause fix: pace
 * the client, don't widen the budget.
 *
 * One item's `worker` throwing does not stop the run — every existing call
 * site already wraps its own request in try/catch for "the row keeps its
 * honest not-yet state", so a throw here would only mean a caller forgot to;
 * this makes that the guarantee rather than a convention to remember.
 */
export async function runRatePaced<T>(
  items: readonly T[],
  worker: (item: T) => Promise<void>,
  opts: RunRatePacedOptions,
): Promise<void> {
  const sleep = opts.sleep ?? defaultSleep;
  let windowStart = Date.now();
  let sentInWindow = 0;

  for (const item of items) {
    if (opts.signal?.aborted) return;

    if (sentInWindow >= opts.limit) {
      const elapsed = Date.now() - windowStart;
      const remaining = opts.windowMs - elapsed;
      if (remaining > 0) await sleep(remaining);
      if (opts.signal?.aborted) return;
      windowStart = Date.now();
      sentInWindow = 0;
    }

    sentInWindow += 1;
    try {
      await worker(item);
    } catch {
      // Best-effort by contract — see the docblock. A caller that needs to
      // know about a failure reports it itself, inside `worker`.
    }
  }
}
