/**
 * lib/editor/pool.ts — the ULTRA shared editor POOL core contracts (Inc 6b,
 * ultra-workflow-v2.md §1 / §5.x).
 *
 * The ADDITIVE Ultra layer on top of the per-creator EditorAssignment flow —
 * non-Ultra editing is untouched. Four pure-ish mutations, each an ATOMIC
 * compare-and-set (the same style as app/api/editor/videos/[id] + VaWarmupTask):
 *
 *   mintEditTask               RAW-arrival hook → one AVAILABLE task per Ultra
 *                              script row, idempotent on `scheduledPostId`.
 *   acceptEditTask             Uber-ACCEPT: AVAILABLE + null → CLAIMED (409 on a
 *                              lost race). Also enters the linked post into
 *                              EDITING/IN_PROGRESS (Ultra has no FILMING→HAND_OFF
 *                              click) so the START stamps light up analytics.
 *   submitEditTask             CLAIMED + mine → SUBMITTED; drives the post to
 *                              FEEDBACK/DONE (reuses planEditorTransition FINISH)
 *                              so it reaches the VA approval queue.
 *   reopenEditTaskForRevision  VA NEEDS_CHANGES → re-open the task carrying the
 *                              revisionNote + bumped editRevisionCount.
 *
 * MONEY-FREE: only workflow state + accountability stamps are ever written.
 * lib-only: safe to import from both Next.js routes and the worker.
 */
import { randomInt } from "crypto";
import { createId } from "@paralleldrive/cuid2";
import { prisma } from "@/lib/prisma";

export { submitEditTask } from "@/lib/editor/pool-submit";

export const EDIT_TASK_STATUS = {
  AVAILABLE: "AVAILABLE",
  CLAIMED: "CLAIMED",
  SUBMITTED: "SUBMITTED",
  DONE: "DONE",
} as const;

export type EditTaskStatus =
  (typeof EDIT_TASK_STATUS)[keyof typeof EDIT_TASK_STATUS];

export const EDITING = "EDITING";
export const NOT_STARTED = "NOT_STARTED";
export const IN_PROGRESS = "IN_PROGRESS";

export type PoolResult =
  | { ok: true }
  | { ok: false; status: 403 | 404 | 409; message: string };

/**
 * Display code for a pool row: `RUGC-<first 6 chars of postId>` (Inc-8
 * canonical). The code is DERIVED from the ScheduledPost id — NOT stored — so
 * every existing prod row stays valid. For Ultra script rows the first 6 chars
 * are a genuinely-unique code minted by `mintUltraScriptPostId` at row-creation
 * time (see below); the Drive READY importer matches the file to its row via
 * `id startsWith code` (lib/drive/ready-import.ts), so a unique 6-char prefix is
 * exactly what keeps two same-day rows from colliding onto one code.
 */
export function rugcCode(scheduledPostId: string): string {
  return `RUGC-${scheduledPostId.slice(0, 6).toUpperCase()}`;
}

/**
 * The 6-char RUGC code alphabet: lowercase alphanumeric with the visually
 * ambiguous glyphs removed (`0 1 i l o`), so a code read off the editor queue
 * (`RUGC-XXXXXX`, uppercased) can never be mistyped into a Drive filename. 31
 * symbols → 31^6 ≈ 8.9e8 codes. Lowercase because cuids are lowercase and the
 * importer lowercases the parsed code before `id startsWith` (ready-import.ts).
 */
export const RUGC_CODE_ALPHABET = "23456789abcdefghjkmnpqrstuvwxyz";
export const RUGC_CODE_LENGTH = 6;
/** Give up after this many prefix collisions rather than mint a colliding code. */
export const RUGC_ID_MINT_MAX_ATTEMPTS = 8;

/**
 * A fresh random 6-char RUGC code from the unambiguous alphabet, drawn with a
 * CSPRNG (`crypto.randomInt` — unbiased modulo). Pure; the DB-collision retry
 * lives in `mintUltraScriptPostId`.
 */
export function generateRugcCode(): string {
  let code = "";
  for (let i = 0; i < RUGC_CODE_LENGTH; i += 1) {
    code += RUGC_CODE_ALPHABET[randomInt(RUGC_CODE_ALPHABET.length)];
  }
  return code;
}

/**
 * Mint a ScheduledPost id whose FIRST 6 chars are a genuinely-unique RUGC code.
 *
 * The Drive READY importer resolves a file to its script row purely by
 * `id startsWith <parsed code>` (lib/drive/ready-import.ts `codeCandidateQueryArgs`),
 * so the id prefix IS the code. The legacy id was a bare `cuid()` whose first 6
 * chars are a ~46s time bucket → any two rows minted in the same drop shared a
 * prefix → the importer saw >1 candidate and fail-closed-HELD every READY file
 * forever (the CRITICAL bug). This makes the prefix a random code and RETRIES on
 * the (rare) DB prefix collision so distinct rows never share one, then appends a
 * `cuid2` tail so the full id stays globally unique regardless of the code draw.
 *
 * `generate` is injectable so a test can force a collision → retry deterministic.
 * Throws after `RUGC_ID_MINT_MAX_ATTEMPTS` exhausted rather than silently mint a
 * colliding code (fail-closed) — astronomically unlikely with an 8.9e8 space.
 */
export async function mintUltraScriptPostId(
  generate: () => string = generateRugcCode,
): Promise<string> {
  for (let attempt = 0; attempt < RUGC_ID_MINT_MAX_ATTEMPTS; attempt += 1) {
    const code = generate();
    const clash = await prisma.scheduledPost.findFirst({
      where: { id: { startsWith: code } },
      select: { id: true },
    });
    if (!clash) return `${code}${createId()}`;
  }
  throw new Error(
    `mintUltraScriptPostId: no unique RUGC code after ${RUGC_ID_MINT_MAX_ATTEMPTS} attempts`,
  );
}

export interface MintResult {
  readonly created: boolean;
  readonly editTaskId: string | null;
}

/**
 * Idempotently mint an AVAILABLE pool task for an Ultra script row. Loads the
 * row to snapshot creator/campaign/brand, then creates the 1:1 task. A re-poll
 * of the same row collides on the `scheduledPostId` unique index → P2002 → a
 * no-op (created:false). Never throws on the duplicate path.
 */
export async function mintEditTask(
  scheduledPostId: string,
): Promise<MintResult> {
  const post = await prisma.scheduledPost.findUnique({
    where: { id: scheduledPostId },
    select: {
      id: true,
      userId: true,
      campaignId: true,
      editRevisionCount: true,
      campaign: { select: { brandId: true } },
    },
  });
  if (!post) return { created: false, editTaskId: null };

  try {
    const created = await prisma.editTask.create({
      data: {
        scheduledPostId: post.id,
        creatorUserId: post.userId,
        campaignId: post.campaignId,
        brandId: post.campaign?.brandId ?? null,
        status: EDIT_TASK_STATUS.AVAILABLE,
        editRevisionCount: post.editRevisionCount,
      },
      select: { id: true },
    });
    return { created: true, editTaskId: created.id };
  } catch (err) {
    if (isUniqueViolation(err)) {
      return { created: false, editTaskId: null };
    }
    throw err;
  }
}

export interface AcceptedTask {
  readonly ok: true;
  readonly scheduledPostId: string;
  readonly creatorUserId: string;
}

/**
 * Uber-ACCEPT — the atomic claim. `updateMany` guarded on
 * (status=AVAILABLE, editorUserId=null, brandId=actingOrg): count 0 means the
 * task was already claimed by another editor OR is out of the editor's org
 * (IDOR) OR does not exist → 409/404. On a win, the linked post enters
 * EDITING/IN_PROGRESS with the START stamps (editStartedAt + editedByUserId) so
 * the existing editor board + productivity analytics credit this editor.
 */
export async function acceptEditTask(
  editTaskId: string,
  editorUserId: string,
  brandId: string,
): Promise<AcceptedTask | { ok: false; status: 404 | 409; message: string }> {
  const now = new Date();
  const claim = await prisma.editTask.updateMany({
    where: {
      id: editTaskId,
      status: EDIT_TASK_STATUS.AVAILABLE,
      editorUserId: null,
      brandId,
    },
    data: {
      status: EDIT_TASK_STATUS.CLAIMED,
      editorUserId,
      claimedAt: now,
    },
  });
  if (claim.count === 0) {
    // Distinguish "gone" from "already claimed" without leaking cross-org ids.
    const exists = await prisma.editTask.findFirst({
      where: { id: editTaskId, brandId },
      select: { id: true },
    });
    return exists
      ? { ok: false, status: 409, message: "Another editor already claimed this task." }
      : { ok: false, status: 404, message: "Task not found." };
  }

  const task = await prisma.editTask.findUnique({
    where: { id: editTaskId },
    select: { scheduledPostId: true, creatorUserId: true },
  });
  if (!task) {
    return { ok: false, status: 404, message: "Task not found." };
  }

  // Enter the post into EDITING/IN_PROGRESS with the START stamps. Ultra rows
  // have no creator FILMING→HAND_OFF click, so accept IS the phase entry. A
  // re-claimed revision row is already EDITING; the guard on editorState
  // NOT_STARTED makes this a no-op if it somehow already moved.
  await prisma.scheduledPost
    .updateMany({
      where: { id: task.scheduledPostId, editorState: NOT_STARTED },
      data: {
        creativePhase: EDITING,
        editorState: IN_PROGRESS,
        editStartedAt: now,
        editedByUserId: editorUserId,
      },
    })
    .catch(() => ({ count: 0 }));

  return { ok: true, scheduledPostId: task.scheduledPostId, creatorUserId: task.creatorUserId };
}

/**
 * VA NEEDS_CHANGES re-open. Re-open the EXISTING pool task back into an
 * actionable state carrying the VA's note + the post's new editRevisionCount —
 * routes to the SAME editor (stays CLAIMED) when it had one, else re-opens
 * AVAILABLE. NO-OP when the post has no pool task (a non-Ultra / manually-created
 * post can reach the VA queue via the ungated per-creator editor flow, but the
 * pool is an ADDITIVE Ultra-only layer — it must never mint a task for one,
 * which would surface a phantom AVAILABLE row to the org's pool editors and
 * inflate the global stale-unclaimed admin alert forever).
 *
 * Clears submittedAt + lastNudgedAt AND (on the CLAIMED route) resets claimedAt
 * so the 6h stale-claim sweep (lib/editor/stale-nudge.ts, keyed on `claimedAt <
 * now-6h`) restarts its window from the revision moment — otherwise a task
 * claimed >6h ago is falsely nudged ("you claimed this over 6 hours ago") within
 * one sweep tick of receiving fresh revision work. Persists the WHY on the
 * durable row (closes the Inc-4 ephemeral-note gap).
 */
export async function reopenEditTaskForRevision(
  scheduledPostId: string,
  note: string | null,
  revisionCount: number,
): Promise<void> {
  const existing = await prisma.editTask.findUnique({
    where: { scheduledPostId },
    select: { id: true, editorUserId: true },
  });

  // Pool tasks are minted ONLY for Ultra script rows (lib/editor/pool-mint.ts).
  // No task ⇒ this post never entered the pool ⇒ re-open is a true no-op.
  if (!existing) return;

  const routeToClaimed = Boolean(existing.editorUserId);
  await prisma.editTask.update({
    where: { id: existing.id },
    data: {
      status: routeToClaimed
        ? EDIT_TASK_STATUS.CLAIMED
        : EDIT_TASK_STATUS.AVAILABLE,
      revisionNote: note,
      editRevisionCount: revisionCount,
      submittedAt: null,
      lastNudgedAt: null,
      // Reset the stale-claim clock ONLY when it stays with an editor (CLAIMED);
      // the AVAILABLE route has no editor, so claimedAt is left untouched.
      ...(routeToClaimed ? { claimedAt: new Date() } : {}),
    },
  });
}

function isUniqueViolation(err: unknown): boolean {
  return (
    typeof err === "object" &&
    err !== null &&
    (err as { code?: string }).code === "P2002"
  );
}
