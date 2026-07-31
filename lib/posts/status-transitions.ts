/**
 * Status transition validation for ScheduledPost.
 *
 * Centralizes the rules that govern which PostStatus → PostStatus moves are
 * allowed, so the API layer (Planner status picker) and any future admin
 * tools share one source of truth.
 *
 * Three roles can mutate post status:
 *   - "user"   — the human owner clicking through the Planner UI. Limited to
 *                content-creator-controllable moves (cancel, retry, etc.).
 *   - "worker" — the BullMQ worker (`worker/index.ts`) which owns the
 *                PUBLISHING / PUBLISHED / PARTIALLY_PUBLISHED / FAILED moves.
 *                Worker code must NOT go through the API; this role exists so
 *                future server-side helpers (e.g. retry endpoints) can opt in
 *                to a broader matrix without re-implementing the rules.
 *   - "system" — UNSAFE ESCAPE HATCH for migrations / one-off scripts. Allows
 *                any transition (including reverting terminal states). MUST
 *                NOT be used from request-handling code under any
 *                circumstances. If you find yourself reaching for "system"
 *                in an API route, you almost certainly want "worker" or to
 *                widen the user matrix instead.
 *
 * The enum mirrors `PostStatus` in prisma/schema.prisma exactly. No DRAFT
 * state exists — posts begin life as SCHEDULED, OR at PENDING_APPROVAL when a
 * creator posts into a brand-managed campaign whose brand has force-enabled
 * approval (Auto Feedback). A held post sits at PENDING_APPROVAL until the
 * brand approves (→ SCHEDULED, then publishes) or rejects (→ REJECTED). The
 * worker NEVER publishes a PENDING_APPROVAL post (worker/index.ts skips it),
 * and the brand approve/reject path runs through dedicated endpoints with an
 * atomic compare-and-set + enqueue side effects.
 *
 * SECURITY — PENDING_APPROVAL is SYSTEM-OWNED, not user-settable (Codex F1/F2):
 *   - A creator may NOT move a post INTO PENDING_APPROVAL via a PATCH. Holding
 *     a post is decided EXCLUSIVELY by the post-create / reschedule routing
 *     (lib/approval/gate.postNeedsApproval). Letting a user set it directly
 *     would let a creator hold their own (or another's, via a crafted) post
 *     with no approval-required campaign behind it.
 *   - A creator may NOT release a held post (PENDING_APPROVAL → SCHEDULED).
 *     Only the brand, via /api/posts/[id]/approve → handleApprovalDecision
 *     (which runs the "worker" actor), releases a held post. A creator
 *     self-releasing would bypass brand approval entirely (IDOR).
 *   - A creator MAY still move a held post OUT to a non-publishing state:
 *     PENDING_APPROVAL → CANCELLED is allowed (drop the idea). They simply
 *     can't push it forward to publish.
 *   - If a creator re-schedules a post on an approval-required campaign, the
 *     create/reschedule route re-routes it back into PENDING_APPROVAL via the
 *     gate (it never lands at SCHEDULED/publish). That re-hold is the routing's
 *     job — NOT a user-matrix edge.
 */

export const POST_STATUSES = [
  "PENDING_APPROVAL",
  "SCHEDULED",
  "PUBLISHING",
  "PUBLISHED",
  "PARTIALLY_PUBLISHED",
  "FAILED",
  "CANCELLED",
  "REJECTED",
] as const;

export type PostStatus = (typeof POST_STATUSES)[number];

export type StatusActor = "user" | "worker" | "system";

/**
 * User-facing transitions — what a human owner can do from the Planner.
 *
 * Design notes for each blocked move:
 *   - PUBLISHING → anything  blocked. Worker owns this row while it's
 *     mid-publish; only the worker may move it to PUBLISHED /
 *     PARTIALLY_PUBLISHED / FAILED. Manual user edits during this window
 *     would race the publish job.
 *   - PUBLISHED → anything   blocked. Terminal success state. Going back to
 *     DRAFT-like states would orphan the live posts on IG/TikTok/YouTube
 *     and corrupt analytics.
 *   - PARTIALLY_PUBLISHED → anything (user) blocked. The retry-target API
 *     handles per-target recovery; flipping the parent post would break
 *     that flow.
 *   - CANCELLED → anything   blocked. Terminal. To re-use a cancelled idea
 *     the user creates a new post.
 *   - FAILED → only SCHEDULED (retry) or CANCELLED (give up). Going
 *     straight to PUBLISHED would skip the worker entirely.
 *   - REJECTED → NOTHING (2026-07-31). A denied post now leaves REJECTED ONLY
 *     through the explicit RESUBMIT (`PATCH { resubmitForReview: true }`),
 *     which always lands it at PENDING_APPROVAL. See the entry below.
 *   - PENDING_APPROVAL → CANCELLED ONLY. A held post is NOT locked for cancel
 *     (the creator may drop the idea), but the creator can NEVER release it to
 *     SCHEDULED (that would bypass brand approval — F2/IDOR). Only the brand's
 *     approve path (worker actor, below) moves a held post → SCHEDULED/REJECTED.
 *   - SCHEDULED → CANCELLED ONLY. A creator can NOT push a scheduled post INTO
 *     PENDING_APPROVAL (F1) — holding is the routing's job, never a user move.
 */
const USER_TRANSITIONS: Readonly<Record<PostStatus, readonly PostStatus[]>> = {
  // SECURITY (F2): a creator may drop a held post (→ CANCELLED) but may NEVER
  // release it (→ SCHEDULED). Releasing is brand-only, via the approve endpoint
  // (worker actor). A creator self-release would bypass brand approval (IDOR).
  PENDING_APPROVAL: ["CANCELLED"],
  // SECURITY (F1): no → PENDING_APPROVAL. A creator can NOT hold their own (or,
  // via a crafted PATCH, anyone's) post. Holding is decided solely by the
  // post-create / reschedule routing gate (lib/approval/gate.postNeedsApproval).
  SCHEDULED: ["CANCELLED"],
  PUBLISHING: [],
  PUBLISHED: [],
  PARTIALLY_PUBLISHED: [],
  FAILED: ["SCHEDULED", "CANCELLED"],
  CANCELLED: [],
  // ─── NOTHING. A denied post has exactly one way out, and this is not it. ──
  //
  // Owner 2026-07-31, verbatim: "if a reviewer denied it, it shouldnt be
  // allowed to be scheduled".
  //
  // This used to be `["SCHEDULED"]`, and the re-hold was EMERGENT rather than
  // enforced: the resubmit UI sent `{ status: "SCHEDULED",
  // creatorRequireApproval: true }` and relied on the SECOND field riding along
  // to make `postNeedsApproval` bounce the post back to PENDING_APPROVAL. Any
  // ordinary PATCH that sent only `{ status: "SCHEDULED" }` — a crafted
  // request, a planner status picker, a client that simply omitted the flag —
  // moved a denied post straight onto the schedule with nobody re-reviewing it.
  // The worker's `status === "REJECTED"` skip (worker/index.ts) could not help:
  // the row was not REJECTED any more.
  //
  // So the door is closed at the matrix. The ONLY exit is now
  // `PATCH { resubmitForReview: true }` (app/api/posts/[id]/route.ts), which
  // does not go through this matrix at all — exactly as the three other
  // re-hold triggers do not — and which:
  //   - refuses unless the VIDEO actually changed (lib/review-link/resubmit-gate);
  //   - lands the post at PENDING_APPROVAL unconditionally, brand-gated or not;
  //   - guarantees an exit from that hold (a brand's /approve, or
  //     `creatorRequireApproval: true` + the creator's own /self-approve).
  //
  // A creator who wants to abandon a denied post deletes it; CANCELLED was
  // never reachable from REJECTED and is deliberately not added here.
  REJECTED: [],
};

/**
 * Worker-allowed transitions (additive on top of USER_TRANSITIONS).
 *
 *   - SCHEDULED → PUBLISHING                    publish job picked up
 *   - PUBLISHING → PUBLISHED                    all targets succeeded
 *   - PUBLISHING → PARTIALLY_PUBLISHED          some targets succeeded
 *   - PUBLISHING → FAILED                       all targets failed / fatal error
 *   - PUBLISHING → CANCELLED                    job removed mid-publish (e.g. campaign delete)
 *   - PARTIALLY_PUBLISHED → PUBLISHED           retry-target succeeded for last failing target
 *   - PARTIALLY_PUBLISHED → FAILED              retry-target exhausted
 *
 * Note: no blanket "* → FAILED" — terminal states (PUBLISHED, CANCELLED,
 * REJECTED) must not flip to FAILED retroactively because their downstream
 * artefacts (live IG/TikTok posts, audit notifications) are already settled.
 * Crash-recovery paths in the worker target PUBLISHING / PARTIALLY_PUBLISHED
 * rows only.
 */
const WORKER_EXTRA_TRANSITIONS: Readonly<
  Record<PostStatus, readonly PostStatus[]>
> = {
  // The brand approve/reject path runs as the "worker" actor: APPROVED →
  // SCHEDULED, REJECTED → REJECTED. (Also covers legacy backfill re-homing a
  // stale row to SCHEDULED.)
  PENDING_APPROVAL: ["SCHEDULED", "REJECTED"],
  SCHEDULED: ["PUBLISHING", "FAILED"],
  PUBLISHING: ["PUBLISHED", "PARTIALLY_PUBLISHED", "FAILED", "CANCELLED"],
  PUBLISHED: [],
  PARTIALLY_PUBLISHED: ["PUBLISHED", "FAILED"],
  FAILED: ["SCHEDULED"], // mirrors worker re-enqueue path
  CANCELLED: [],
  REJECTED: [],
};

function unique(values: readonly PostStatus[]): readonly PostStatus[] {
  return Array.from(new Set(values));
}

const VALID_ACTORS = new Set<StatusActor>(["user", "worker", "system"]);

/**
 * Returns the full list of statuses an actor may move `from` into,
 * NOT including `from` itself (no-op transitions are handled separately
 * by callers — they should short-circuit before validation).
 *
 * Defensive: unknown `from` and unknown `actor` both yield an empty list
 * (never the full status set). This stops a runtime-injected actor from
 * silently getting worker privileges.
 */
export function validTransitionsFor(
  from: PostStatus,
  actor: StatusActor = "user",
): readonly PostStatus[] {
  if (!POST_STATUSES.includes(from)) return [];
  if (!VALID_ACTORS.has(actor)) return [];
  if (actor === "system") {
    return POST_STATUSES.filter((s) => s !== from);
  }
  const userMoves = USER_TRANSITIONS[from] ?? [];
  if (actor === "user") return unique(userMoves);
  // worker
  const workerMoves = WORKER_EXTRA_TRANSITIONS[from] ?? [];
  return unique([...userMoves, ...workerMoves]);
}

/**
 * Returns true iff `actor` may move a post `from → to`.
 *
 * Notes:
 *   - `from === to` is treated as INVALID at this layer. Callers that want
 *     idempotent updates should detect the no-op themselves and skip the
 *     write entirely — sending the same status twice is almost always a UI
 *     bug, not an intended action.
 *   - Unknown statuses (defensive — should be impossible if zod parsed) are
 *     rejected.
 */
export function isValidStatusTransition(
  from: PostStatus,
  to: PostStatus,
  actor: StatusActor = "user",
): boolean {
  if (!POST_STATUSES.includes(from)) return false;
  if (!POST_STATUSES.includes(to)) return false;
  if (from === to) return false;
  return validTransitionsFor(from, actor).includes(to);
}

/**
 * Friendly reason a transition was blocked. Returned to the client so the
 * Planner UI can surface "This post is publishing right now" rather than a
 * generic 409.
 */
export function explainBlockedTransition(
  from: PostStatus,
  to: PostStatus,
  actor: StatusActor = "user",
): string {
  if (from === to) {
    return `Post is already ${from}`;
  }
  if (actor === "user" && from === "PUBLISHING") {
    return "This post is currently being published and can't be edited";
  }
  if (actor === "user" && from === "PUBLISHED") {
    return "Published posts can't be reverted from the planner";
  }
  if (actor === "user" && from === "PARTIALLY_PUBLISHED") {
    return "Use the retry-target action to recover partially-published posts";
  }
  if (actor === "user" && from === "CANCELLED") {
    return "Cancelled posts are final. Duplicate the post to start over";
  }
  return `Cannot move post from ${from} to ${to}`;
}
