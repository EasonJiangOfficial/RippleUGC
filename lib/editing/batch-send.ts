/**
 * lib/editing/batch-send.ts — SENDING N GROUPS OF CLIPS TO ONE EDITOR.
 *
 * The organiser (`./batch-groups`) decided which clips make which video. This
 * module is what happens when the creator presses send, and it is a plain async
 * function with INJECTED dependencies rather than something buried in a
 * component, because the one thing that matters most in this feature is
 * **what happens when part of the batch fails**. At N=10 a partial failure is
 * the NORMAL case: a 500 MB upload drops, the day cap runs out at six, the
 * hand-off 403s because the chosen editor was unassigned while the tray was
 * open. Every one of those is a rule, and a rule that can only be exercised
 * through six clicks in jsdom is a rule nobody writes the nasty tests for.
 *
 * ═══ NO NEW ROUTE. THREE THAT ALREADY EXIST, IN A LOOP. ═══════════════════
 *
 *   per group:  POST  /api/posts/draft                     -> { id }
 *               uploadEditAssetFile(id, file)  x N          (injected)
 *               PATCH /api/posts/{id} { footageAction: "HAND_OFF", ... }
 *
 * All three are already authorised and already refuse: `POST /api/posts/draft`
 * verifies campaign ownership, and the HAND_OFF branch of `PATCH` runs
 * `resolveSendClipsAccess` on the post's own org plus `isEditorAssignedToCreator`
 * on the named editor. The batch therefore adds NO new authorisation surface,
 * which is the point — a bulk door is exactly where a missing check becomes a
 * bulk problem.
 *
 * ═══ FOUR PROPERTIES ══════════════════════════════════════════════════════
 *
 * 1. SEQUENTIAL, NEVER `Promise.all`. Ten concurrent 500 MB uploads fight the
 *    document-wide part budget (`lib/upload/part-budget.ts`) that the shared
 *    uploader already uses to parallelise the PARTS of one file, so racing
 *    whole files makes every one of them slower and likelier to drop.
 *    Sequential is also what makes "group 3 of 8" a true statement.
 *
 * 2. THE DAY CAP IS DECIDED BEFORE ANYTHING IS CREATED. {@link planDayCap}, and
 *    read its docblock for the hole it closes.
 *
 * 3. EVERY GROUP CARRIES ITS OWN OUTCOME, MATCHED BY `ref` AND NEVER BY INDEX.
 *    A retry sends a different subset, so index matching would attach group 1's
 *    outcome to whichever group happens to be first in the retry.
 *
 * 4. A FAILURE NEVER ABORTS THE REST. Group 4's 403 must not cost the creator
 *    groups 5 through 10.
 *
 * ⚠️ NO CREDITS, ANYWHERE. V2's batch was credit-metered and most of its
 * machinery (a whole-batch quote, a `batchRunId` idempotency lease, 402s) existed
 * to avoid double-CHARGING. With no money, a replayed draft is a visible empty
 * planner row, not a debit — so the lease is deliberately not ported. See
 * {@link BatchSendGroup.postId} for the one replay case that IS handled.
 *
 * ⚠️ NO TAILWIND CLASS NAMES LIVE HERE — lib/ is outside the content globs.
 */

// ═══════════════════════════════════════════════════════════════════════════
// SHAPES
// ═══════════════════════════════════════════════════════════════════════════

/**
 * One video's worth of clips, ready to send.
 *
 * Deliberately NOT a `ClipGroup` + tray: the run has no business knowing about
 * ids, drop targets or the pile. The caller does the one-line join, and these
 * two modules stay independently testable.
 */
export interface BatchSendGroup {
  /** Stable per-group key. Survives retries; outcomes are matched on it. */
  readonly ref: string;
  /** THIS group's files, no other's, in the order the editor will see them. */
  readonly files: readonly File[];
  /**
   * ⛳ AN EARLIER ATTEMPT ALREADY MINTED THE DRAFT AND UPLOADED EVERY FILE, and
   * only the hand-off failed. Set ONLY by {@link retryGroups} from an outcome
   * this module produced, and it means "skip straight to the hand-off".
   *
   * ⚠️ THE WHOLE POINT OF CARRYING IT: a retry after "the hand-off 500ed" must
   * not re-upload 900 MB that is already in storage — and re-uploading onto the
   * same post would give the editor every clip twice.
   *
   * ponytail: a group whose UPLOAD failed part-way carries NOTHING forward, so
   * its retry mints a fresh draft and the half-filled one stays as an empty-ish
   * planner row the creator can delete. Resuming a partial upload needs the run
   * to know which files already landed, which means reading the post's asset
   * list back; add that if abandoned drafts are ever actually complained about.
   */
  readonly postId?: string;
}

/**
 * Why a group did not reach the editor.
 *
 * A CODE, never a prose string, because two consumers read it: the retry button
 * (is this worth trying again?) and the copy (what do I tell them?). Matching on
 * a message is how "Rate limited" becomes un-retryable the day someone rewords
 * it.
 */
export type BatchSendFailureCode =
  /** No room left under today's plan cap. Retry TOMORROW, not now. */
  | "DAY_CAP_REACHED"
  /** The creator pressed Stop. Not a failure; never auto-retried. */
  | "CANCELLED"
  /**
   * The server applied a RULE and said no — the file type, the size cap, the
   * plan gate, an editor who is not assigned to this creator.
   *
   * ⚠️ ITS OWN CODE BECAUSE IT IS NOT RETRYABLE. Re-running it re-fails
   * identically until the creator changes something, and a button guaranteed to
   * do nothing is worse than no button. The refusal carries the SERVER'S OWN
   * sentence, which is the only thing on screen that says what to change.
   */
  | "REFUSED"
  /** The transfer failed — network, a 5xx, a dropped connection. Retryable. */
  | "UPLOAD_FAILED"
  /** Minting the draft or handing it off failed for a non-rule reason. */
  | "SEND_FAILED";

/**
 * Codes worth offering "Retry the failures" for.
 *
 * `DAY_CAP_REACHED` is EXCLUDED and that is the whole point of the set: the cap
 * resets at midnight, so retrying now re-fails every one of them. `CANCELLED` is
 * excluded because the creator chose it — re-running it is not a retry, it is
 * ignoring them. `REFUSED` is excluded for the same reason as the cap: a rule
 * the server applied stays applied until the input changes.
 */
export const RETRYABLE_SEND_CODES: ReadonlySet<BatchSendFailureCode> =
  new Set<BatchSendFailureCode>(["UPLOAD_FAILED", "SEND_FAILED"]);

/** One group's final outcome. */
export type BatchOutcome =
  | { readonly ref: string; readonly ok: true; readonly postId: string }
  | {
      readonly ref: string;
      readonly ok: false;
      readonly code: BatchSendFailureCode;
      /** Human sentence for THIS group's row. Never parsed. */
      readonly message: string;
      /** Present only when the draft AND every upload landed. See `postId` above. */
      readonly postId?: string;
    };

/** Live progress, so the panel can render "group 3 of 8, 41%". */
export interface BatchSendProgress {
  readonly ref: string;
  /** 1-based, for copy. */
  readonly groupIndex: number;
  readonly groupCount: number;
  readonly phase: "creating" | "uploading" | "sending" | "done";
  /** 0-100 across THIS group's files while uploading; undefined otherwise. */
  readonly pct?: number;
}

export interface BatchSendDeps {
  /** `fetch`, injected so tests never touch the network. */
  readonly fetch: typeof fetch;
  /**
   * The shared editor-asset uploader (`lib/upload/edit-asset-upload`), injected
   * for the same reason — and because importing it here would drag XHR into a
   * pure module.
   */
  readonly uploadFile: (
    postId: string,
    file: File,
    onProgress: (pct: number) => void,
    signal: AbortSignal | undefined,
  ) => Promise<unknown>;
  /** True when the thrown error is the uploader's user-cancellation. */
  readonly isCancelled: (err: unknown) => boolean;
}

export interface BatchSendArgs {
  readonly groups: readonly BatchSendGroup[];
  /** The editor picked ONCE for the whole batch. Omitted = every assigned editor is told. */
  readonly editorUserId?: string | null;
  /** The UGC deal every minted draft lands under, if any. */
  readonly campaignId?: string | null;
  /**
   * Posts left under today's plan cap, from `GET /api/user/plan` → `posts`.
   * `null` means unlimited — see {@link planDayCap}.
   */
  readonly remaining?: number | null;
  /** Shown on the deferred rows. From the same payload's `posts.limit`. */
  readonly dayLimit?: number | null;
  readonly deps: BatchSendDeps;
  readonly onProgress?: (p: BatchSendProgress) => void;
  /** Reports each outcome as it is known, not only at the end. */
  readonly onOutcome?: (outcome: BatchOutcome) => void;
  readonly signal?: AbortSignal;
}

// ═══════════════════════════════════════════════════════════════════════════
// THE DAY CAP
// ═══════════════════════════════════════════════════════════════════════════

/**
 * How many of `groupCount` groups fit under today's remaining post cap.
 *
 * ⚠️ IT TRUNCATES; IT NEVER REFUSES THE BATCH. The tempting alternative — refuse
 * the whole run when the batch is bigger than the allowance — throws away nine
 * good videos because the tenth did not fit. The overflow comes back as
 * `DAY_CAP_REACHED` outcomes so the creator sees exactly which ones to re-send
 * tomorrow.
 *
 * ⚠️ IN ORDER, ALWAYS, AND DECIDED BEFORE THE FIRST DRAFT IS MINTED. Allocating
 * the first `remaining` groups rather than an arbitrary subset makes the result
 * predictable — a queue, not a lottery — and deciding it up front is what lets
 * the panel say "you can send 5 of 12 today" instead of the creator discovering
 * it at group 6.
 *
 * ⚠️ THE QUANTITY IS **GROUPS**, NOT VIDEOS, AND THAT IS DELIBERATE.
 * `countPostsCreatedToday` (`lib/plan.ts`) counts rows with `videoId != null`,
 * and a clips-only post carries `PostEditAsset` rows and NO `videoId` — so a
 * clips-only hand-off never enters that count, on main, today, for single sends
 * too. Metering the batch by groups means a bulk send cannot be driven through
 * that hole even though a bulk send is exactly what would industrialise it.
 * Widening `countPostsCreatedToday` itself would change the cap for existing
 * single-send users, which is a pricing decision and belongs to the owner.
 *
 * `remaining` is `null`/non-finite for an uncapped plan (`PLAN_LIMITS.ADMIN
 * .postsPerDay` is `Infinity`, which `JSON.stringify` emits as `null`) and is
 * floored at 0, so a negative — already over cap by another path — defers
 * everything rather than wrapping into a huge allowance.
 */
export function planDayCap(
  groupCount: number,
  remaining: number | null | undefined,
): number {
  const count = Math.max(0, Math.trunc(groupCount));
  if (remaining == null || !Number.isFinite(remaining)) return count;
  return Math.min(count, Math.max(0, Math.trunc(remaining)));
}

/** The sentence shown on a group the day cap deferred. */
export function dayCapMessage(limit: number | null | undefined): string {
  const cap =
    typeof limit === "number" && Number.isFinite(limit)
      ? ` (${limit} a day)`
      : "";
  return `You have hit today's post limit${cap}. This one was not sent. Try again tomorrow.`;
}

// ═══════════════════════════════════════════════════════════════════════════
// THE RUN
// ═══════════════════════════════════════════════════════════════════════════

/** Read `{ error }` off a response without letting a non-JSON body throw. */
async function errorMessage(res: Response, fallback: string): Promise<string> {
  try {
    const body = (await res.json()) as { error?: unknown };
    if (typeof body?.error === "string" && body.error.trim()) return body.error;
  } catch {
    /* non-JSON body — fall through */
  }
  return fallback;
}

/**
 * Did the server apply a RULE, or did the request merely fail?
 *
 * A 4xx is the server saying no on purpose and retrying re-fails identically.
 * 408 and 429 are the two exceptions: both are "not now", not "not ever", and
 * a rate limit is the one failure guaranteed to succeed on a retry.
 */
function isRuleRefusal(status: number): boolean {
  return status >= 400 && status < 500 && status !== 408 && status !== 429;
}

/** The status a refusal thrown by the shared uploader carries, if any. */
function refusalStatus(err: unknown): number | null {
  const status = (err as { status?: unknown } | null)?.status;
  return typeof status === "number" ? status : null;
}

/**
 * Send every group, in order, to one editor.
 *
 * Resolves with EVERY group accounted for — there is no path on which a group
 * passed in is absent from `outcomes`. That is asserted directly, because "the
 * batch reported 7 outcomes for 10 videos" is the shape of a bug that looks like
 * success.
 */
export async function runBatchSend(
  args: BatchSendArgs,
): Promise<readonly BatchOutcome[]> {
  const {
    groups,
    editorUserId,
    campaignId,
    remaining,
    dayLimit,
    deps,
    onProgress,
    onOutcome,
    signal,
  } = args;

  const outcomes: BatchOutcome[] = [];
  const emit = (o: BatchOutcome) => {
    outcomes.push(o);
    onOutcome?.(o);
  };

  // Decided BEFORE the first draft is minted — see planDayCap.
  const allowed = planDayCap(groups.length, remaining);
  const groupCount = groups.length;

  for (let i = 0; i < groupCount; i += 1) {
    const group = groups[i]!;
    const ref = group.ref;
    const progress = (
      phase: BatchSendProgress["phase"],
      pct?: number,
    ): void => {
      onProgress?.({ ref, groupIndex: i + 1, groupCount, phase, pct });
    };

    if (i >= allowed) {
      emit({
        ref,
        ok: false,
        code: "DAY_CAP_REACHED",
        message: dayCapMessage(dayLimit),
      });
      continue;
    }
    if (signal?.aborted) {
      emit({ ref, ok: false, code: "CANCELLED", message: "Stopped." });
      continue;
    }

    // ── 1. The post ──────────────────────────────────────────────────────
    // Skipped entirely when a previous attempt already got this far. See
    // BatchSendGroup.postId.
    let postId = group.postId ?? null;
    if (!postId) {
      progress("creating");
      try {
        const res = await deps.fetch("/api/posts/draft", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(campaignId ? { campaignId } : {}),
          signal,
        });
        if (!res.ok) {
          emit({
            ref,
            ok: false,
            code: isRuleRefusal(res.status) ? "REFUSED" : "SEND_FAILED",
            message: await errorMessage(res, "Could not start this video."),
          });
          continue;
        }
        const body = (await res.json().catch(() => null)) as {
          id?: string;
        } | null;
        if (!body?.id) {
          emit({
            ref,
            ok: false,
            code: "SEND_FAILED",
            message: "The video was started but the server did not name it.",
          });
          continue;
        }
        postId = body.id;
      } catch (err) {
        if (deps.isCancelled(err) || signal?.aborted) {
          emit({ ref, ok: false, code: "CANCELLED", message: "Stopped." });
          continue;
        }
        emit({
          ref,
          ok: false,
          code: "SEND_FAILED",
          message: "Lost the connection before this video was started.",
        });
        continue;
      }
    }

    // ── 2. The clips ─────────────────────────────────────────────────────
    // Sequential within the group too: the shared uploader already parallelises
    // the PARTS of one file against a document-wide budget.
    //
    // ⚠️ THIS GROUP'S FILES ONLY. The pool is what the organiser exists to
    // replace; uploading everything onto every post would make the grouping a
    // lie the editor cannot see.
    let uploadFailure: BatchOutcome | null = null;
    if (!group.postId) {
      const total = group.files.length;
      for (let f = 0; f < total; f += 1) {
        if (signal?.aborted) {
          uploadFailure = {
            ref,
            ok: false,
            code: "CANCELLED",
            message: "Stopped.",
          };
          break;
        }
        try {
          await deps.uploadFile(
            postId,
            group.files[f]!,
            (pct) => progress("uploading", Math.round(((f + pct / 100) / total) * 100)),
            signal,
          );
        } catch (err) {
          if (deps.isCancelled(err) || signal?.aborted) {
            uploadFailure = {
              ref,
              ok: false,
              code: "CANCELLED",
              message: "Stopped.",
            };
            break;
          }
          const status = refusalStatus(err);
          uploadFailure = {
            ref,
            ok: false,
            // A 413/415 is the cap or the allowlist, and re-sending the same
            // file gets the same answer.
            code:
              status !== null && isRuleRefusal(status)
                ? "REFUSED"
                : "UPLOAD_FAILED",
            message:
              err instanceof Error && err.message
                ? err.message
                : "That clip did not upload.",
          };
          break;
        }
      }
    }
    if (uploadFailure) {
      // No `postId` carried forward — see BatchSendGroup.postId for why a
      // part-uploaded post is not resumed.
      emit(uploadFailure);
      continue;
    }

    // ── 3. The hand-off ──────────────────────────────────────────────────
    progress("sending");
    try {
      const res = await deps.fetch(`/api/posts/${encodeURIComponent(postId)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          footageAction: "HAND_OFF",
          // Omitted keeps the server's older behaviour (every assigned editor
          // is told), so an unpicked batch still works.
          ...(editorUserId ? { handOffEditorUserId: editorUserId } : {}),
        }),
        signal,
      });
      if (!res.ok) {
        emit({
          ref,
          ok: false,
          code: isRuleRefusal(res.status) ? "REFUSED" : "SEND_FAILED",
          message: await errorMessage(res, "Could not send this one to your editor."),
          // ⛳ CARRIED FORWARD. The clips are up; a retry must not re-send them.
          postId,
        });
        continue;
      }
      emit({ ref, ok: true, postId });
      progress("done");
    } catch (err) {
      if (deps.isCancelled(err) || signal?.aborted) {
        emit({ ref, ok: false, code: "CANCELLED", message: "Stopped.", postId });
        continue;
      }
      emit({
        ref,
        ok: false,
        code: "SEND_FAILED",
        message:
          "Lost the connection before your editor was told. Retry is safe: it will not upload the clips again.",
        postId,
      });
    }
  }

  return outcomes;
}

// ═══════════════════════════════════════════════════════════════════════════
// RESULTS
// ═══════════════════════════════════════════════════════════════════════════

export interface BatchSummary {
  readonly total: number;
  readonly sent: number;
  readonly failed: number;
  /** How many of the failures a "Retry the failures" press would re-run. */
  readonly retryable: number;
  /** Deferred to tomorrow rather than failed. Called out separately in the copy. */
  readonly deferred: number;
}

export function summarizeBatch(
  outcomes: readonly BatchOutcome[],
): BatchSummary {
  let sent = 0;
  let failed = 0;
  let retryable = 0;
  let deferred = 0;
  for (const o of outcomes) {
    if (o.ok) {
      sent += 1;
      continue;
    }
    failed += 1;
    if (o.code === "DAY_CAP_REACHED") deferred += 1;
    if (RETRYABLE_SEND_CODES.has(o.code)) retryable += 1;
  }
  return { total: outcomes.length, sent, failed, retryable, deferred };
}

/**
 * The refs a retry should re-run — the failures, and ONLY the retryable ones.
 *
 * ⚠️ NEVER INCLUDES A SUCCESS. Re-running one would mint a SECOND post for the
 * same clips, which is the failure a retry button exists to avoid ("do not lose
 * the batch because group 4 failed" must not become "get group 3 twice").
 */
export function retryableRefs(
  outcomes: readonly BatchOutcome[],
): readonly string[] {
  return outcomes
    .filter((o) => !o.ok && RETRYABLE_SEND_CODES.has(o.code))
    .map((o) => o.ref);
}

/**
 * The groups a "Retry the failures" press should be given — the retryable
 * failures, each carrying forward any post whose clips already landed.
 */
export function retryGroups(
  groups: readonly BatchSendGroup[],
  outcomes: readonly BatchOutcome[],
): readonly BatchSendGroup[] {
  const byRef = new Map(groups.map((g) => [g.ref, g]));
  const out: BatchSendGroup[] = [];
  for (const o of outcomes) {
    if (o.ok || !RETRYABLE_SEND_CODES.has(o.code)) continue;
    const group = byRef.get(o.ref);
    if (!group) continue;
    out.push(o.postId ? { ...group, postId: o.postId } : group);
  }
  return out;
}

/** `3 of 8 sent to your editor` — the one line above the results list. */
export function batchSummaryLine(summary: BatchSummary): string {
  const head =
    summary.total === 0
      ? "Nothing to send."
      : summary.failed === 0
        ? `All ${summary.total} sent to your editor.`
        : summary.sent === 0
          ? `None sent: all ${summary.total} failed.`
          : `${summary.sent} of ${summary.total} sent to your editor, ${summary.failed} failed.`;

  if (summary.deferred === 0) return head;
  return `${head} ${summary.deferred} ${
    summary.deferred === 1 ? "is" : "are"
  } waiting for tomorrow's post limit.`;
}
