/**
 * Status transition validation for ScheduledPost.
 *
 * Centralizes the rules that govern which PostStatus → PostStatus moves are
 * allowed, so the API layer (Planner status picker, approve/reject routes)
 * and any future admin tools share one source of truth.
 *
 * Three roles can mutate post status:
 *   - "user"   — the human owner clicking through the Planner UI. Limited to
 *                content-creator-controllable moves (re-submit for approval,
 *                cancel, etc.).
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
 * The enum mirrors `PostStatus` in prisma/schema.prisma:319-328 exactly.
 * No DRAFT state exists — posts begin life as PENDING_APPROVAL or SCHEDULED.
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
 *   - REJECTED → SCHEDULED or PENDING_APPROVAL only. Lets a creator either
 *     fix the issue and re-queue, or push it back to the brand for another
 *     look.
 *   - PENDING_APPROVAL → SCHEDULED and PENDING_APPROVAL → REJECTED are NOT
 *     user-allowed via this matrix. They are the canonical approval /
 *     rejection actions and MUST go through `POST /api/posts/[id]/approve`
 *     and `POST /api/posts/[id]/reject` so the atomic compare-and-set claim,
 *     BullMQ publish-job enqueue, PostTarget status fan-out, and brand-side
 *     notification all run. A bare PATCH `status: SCHEDULED` from
 *     PENDING_APPROVAL would skip every one of those and leave the post in
 *     SCHEDULED with no publish job. The `WORKER_EXTRA_TRANSITIONS` entry
 *     below keeps the worker-driven auto-approve flow valid for the
 *     brand-auto-approve case.
 */
const USER_TRANSITIONS: Readonly<Record<PostStatus, readonly PostStatus[]>> = {
  // PENDING_APPROVAL → SCHEDULED / REJECTED intentionally excluded — those
  // are the canonical approval / rejection actions and own atomic claim +
  // publish-job + notification side effects via /approve and /reject. The
  // user-facing PATCH route only handles cancellation here.
  PENDING_APPROVAL: ["CANCELLED"],
  SCHEDULED: ["PENDING_APPROVAL", "CANCELLED"],
  PUBLISHING: [],
  PUBLISHED: [],
  PARTIALLY_PUBLISHED: [],
  FAILED: ["SCHEDULED", "CANCELLED"],
  CANCELLED: [],
  REJECTED: ["SCHEDULED", "PENDING_APPROVAL"],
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
 *   - PENDING_APPROVAL → SCHEDULED              auto-approve (e.g. brand auto-approve flag)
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
  PENDING_APPROVAL: ["SCHEDULED"],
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
    return "Cancelled posts are final — duplicate the post to start over";
  }
  if (actor === "user" && from === "PENDING_APPROVAL" && to === "SCHEDULED") {
    return "Use the Approve action to schedule a pending-approval post";
  }
  if (actor === "user" && from === "PENDING_APPROVAL" && to === "REJECTED") {
    return "Use the Reject action to reject a pending-approval post";
  }
  return `Cannot move post from ${from} to ${to}`;
}
