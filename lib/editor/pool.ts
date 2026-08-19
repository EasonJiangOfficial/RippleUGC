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
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { EFFECTIVE_PLAN_SELECT } from "@/lib/plan";
import { isUltraManagedCreator } from "@/lib/ultra/managed";

export { submitEditTask } from "@/lib/editor/pool-submit";
import {
  editorExclusivityError,
  findExclusiveEditorOrgs,
} from "@/lib/editor/exclusivity";

export const EDIT_TASK_STATUS = {
  AVAILABLE: "AVAILABLE",
  CLAIMED: "CLAIMED",
  SUBMITTED: "SUBMITTED",
  DONE: "DONE",
  /**
   * TERMINAL void state (S11 / A6): a task whose linked script row was CANCELLED
   * (or otherwise reached a dead post status) by the creator. It leaves the pool
   * entirely — the AVAILABLE bucket, the CLAIMED bucket, AND the stale sweeps all
   * key on the live statuses above, so a VOID task surfaces to nobody and inflates
   * no alert. Stored in the same free-form String status column (no migration).
   */
  VOID: "VOID",
} as const;

export type EditTaskStatus =
  (typeof EDIT_TASK_STATUS)[keyof typeof EDIT_TASK_STATUS];

/**
 * ScheduledPost statuses that mean the video is DEAD — an editor must never be
 * routed onto one (S11). A pool accept whose linked post is in one of these
 * voids the claim instead of stranding a CLAIMED task on a video that will never
 * publish. Mirrors the creator-cancel void hook (A6).
 */
export const DEAD_POST_STATUSES = [
  "CANCELLED",
  "FAILED",
  "PUBLISHED",
  "PARTIALLY_PUBLISHED",
] as const;

/** A Prisma client OR an interactive-transaction client — reopen/accept run on
 *  either, so a caller can compose them into a larger atomic transaction. */
type PrismaOrTx = typeof prisma | Prisma.TransactionClient;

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
  /** Why the mint was skipped (diagnostic only): `no-brand` when fail-closed. */
  readonly reason?: "no-brand";
}

/**
 * Idempotently mint an AVAILABLE pool task for an Ultra script row. Loads the
 * row to snapshot creator/campaign/brand, then creates the 1:1 task. A re-poll
 * of the same row collides on the `scheduledPostId` unique index → P2002 → a
 * no-op (created:false). Never throws on the duplicate path.
 *
 * PRODUCT MODEL (owner): the Ultra tier is Ripple's own creator offer, unrelated
 * to brands — an Ultra creator's OWN content has a brand-null campaign, and its
 * cut must still flow to the VA queue. So the mint keys eligibility on the
 * CREATOR'S PLAN (isUltraManagedCreator), NOT on the campaign's brand shape:
 *   - Ultra-managed creator → mint even when brandId is null (own content) or
 *     the brand is a COMMUNITY org (EditTask.brandId is nullable — the truthful
 *     model, matching campaign.brandId null).
 *   - NON-Ultra creator with a brand-null campaign → STILL fail-closed with
 *     reason "no-brand" (the owner's explicit "thats separate"): a normal
 *     brand-team edit task must never be an org-less phantom in the pool
 *     (invisible to the brand pool read, unclaimable by a brand editor, yet
 *     counting toward the global stale-unclaimed admin alert forever).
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
      user: { select: EFFECTIVE_PLAN_SELECT },
    },
  });
  if (!post) return { created: false, editTaskId: null };

  const brandId = post.campaign?.brandId ?? null;
  if (brandId === null && !isUltraManagedCreator(post.user)) {
    // Never mint an org-less task for a NON-Ultra (brand) creator — it would be
    // a permanent phantom in the brand pool. Ultra-managed creators are exempt:
    // their own content is legitimately brand-null and reaches the VA queue.
    return { created: false, editTaskId: null, reason: "no-brand" };
  }

  try {
    const created = await prisma.editTask.create({
      data: {
        scheduledPostId: post.id,
        creatorUserId: post.userId,
        campaignId: post.campaignId,
        brandId,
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

/** 403 = the editor's org has editorsExclusive on and this task is elsewhere. */
type AcceptFailure = { ok: false; status: 403 | 404 | 409; message: string };

/**
 * Uber-ACCEPT — the atomic claim, ATOMIC with the post's validated phase entry
 * (S11). ONE `$transaction`:
 *   (a) claim the task — `updateMany` guarded on (status=AVAILABLE,
 *       editorUserId=null, brandId IN the editor's seats): count 0 means the task
 *       was already claimed by another editor OR is out of every org the editor
 *       holds a seat in (IDOR) OR does not exist → 409/404. `brandIds` is EVERY
 *       seat (see requireEditor) — an editor with a platform-pool seat and a
 *       brand seat claims from both pools without one seat burying the other.
 *       A `null` entry matches a brand-null Ultra own-content task on
 *       `brandId IS NULL`, exactly as the single-org `brandId: null` did.
 *
 *   (a0) EXCLUSIVITY, the CLAIM door — refuse the claim BEFORE it happens when
 *       an org this editor sits in has `editorsExclusive` on and the task is not
 *       that org's (lib/editor/exclusivity.ts). This is one of only two places
 *       the flag is read; it is deliberately absent from submitEditTask so an
 *       already-CLAIMED task still delivers and pays after a flip.
 *   (b) enter the linked post into EDITING/IN_PROGRESS with the START stamps,
 *       guarded on editorState=NOT_STARTED AND a LIVE post status (not
 *       CANCELLED/FAILED/PUBLISHED/PARTIALLY_PUBLISHED). Ultra rows have no
 *       creator FILMING→HAND_OFF click, so accept IS the phase entry.
 *   (c) if that transition matches 0 rows, re-read the post to learn WHY: a DEAD
 *       post (creator CANCELLED it) → VOID the just-won claim so it leaves the
 *       pool AND return 409 (the whole thing committed as VOID, so the transient
 *       CLAIMED never persists); a LIVE post already past NOT_STARTED (a benign
 *       re-claim / concurrent stamp) → the claim stands and the START stamp is a
 *       legitimate no-op, exactly as before. The transition failure is NEVER
 *       swallowed silently — it is classified, not `.catch(()=>{})`'d.
 */
export async function acceptEditTask(
  editTaskId: string,
  editorUserId: string,
  brandIds: readonly (string | null)[],
): Promise<AcceptedTask | AcceptFailure> {
  const now = new Date();
  // Multi-seat org fence. Prisma's `in` never matches NULL, so a brand-null
  // seat entry is OR-ed in explicitly rather than folded into the list.
  const seatOrgIds = brandIds.filter((id): id is string => id !== null);
  const brandScope = brandIds.includes(null)
    ? { OR: [{ brandId: { in: seatOrgIds } }, { brandId: null }] }
    : { brandId: { in: seatOrgIds } };
  return prisma.$transaction<AcceptedTask | AcceptFailure>(async (tx) => {
    // (a0) CLAIM-DOOR exclusivity check. Read in-transaction so it rolls back
    // with the claim, and BEFORE the compare-and-set so a refused claim never
    // transiently owns the task.
    // Cheap first: no exclusive seat is the case for EVERY org by default, and
    // it costs one indexed seat read. Only an editor who actually sits in an
    // exclusive org pays for the extra task lookup below, so the ordinary claim
    // path issues exactly the queries it always did.
    const exclusiveOrgs = await findExclusiveEditorOrgs(tx, editorUserId);
    if (exclusiveOrgs.length > 0) {
      const target = await tx.editTask.findFirst({
        where: { id: editTaskId, ...brandScope },
        select: { brandId: true },
      });
      // A task that is not visible at all falls through to the normal 404 path
      // below rather than being explained away as an exclusivity refusal.
      const blocking = target
        ? (exclusiveOrgs.find((org) => org.id !== target.brandId) ?? null)
        : null;
      if (blocking) {
        return {
          ok: false,
          status: 403,
          message: editorExclusivityError(blocking.name),
        };
      }
    }

    // (a) The atomic claim.
    const claim = await tx.editTask.updateMany({
      where: {
        id: editTaskId,
        status: EDIT_TASK_STATUS.AVAILABLE,
        editorUserId: null,
        ...brandScope,
      },
      data: {
        status: EDIT_TASK_STATUS.CLAIMED,
        editorUserId,
        claimedAt: now,
      },
    });
    if (claim.count === 0) {
      // Distinguish "gone" from "already claimed" without leaking cross-org ids.
      const exists = await tx.editTask.findFirst({
        where: { id: editTaskId, ...brandScope },
        select: { id: true },
      });
      return exists
        ? { ok: false, status: 409, message: "Another editor already claimed this task." }
        : { ok: false, status: 404, message: "Task not found." };
    }

    const task = await tx.editTask.findUnique({
      where: { id: editTaskId },
      select: { scheduledPostId: true, creatorUserId: true },
    });
    if (!task) {
      return { ok: false, status: 404, message: "Task not found." };
    }

    // (b) Enter the post into EDITING/IN_PROGRESS — guarded on NOT_STARTED AND a
    // live status so a creator-CANCELLED video can never be dragged into EDITING.
    const moved = await tx.scheduledPost.updateMany({
      where: {
        id: task.scheduledPostId,
        editorState: NOT_STARTED,
        status: { notIn: [...DEAD_POST_STATUSES] },
      },
      data: {
        creativePhase: EDITING,
        editorState: IN_PROGRESS,
        editStartedAt: now,
        editedByUserId: editorUserId,
      },
    });

    if (moved.count === 0) {
      // (c) Classify the miss: dead post → void the claim + 409; live but already
      // moved → the claim stands and the START stamp is a no-op (never re-stamp).
      const postState = await tx.scheduledPost.findUnique({
        where: { id: task.scheduledPostId },
        select: { status: true },
      });
      const dead =
        !postState ||
        (DEAD_POST_STATUSES as readonly string[]).includes(postState.status);
      if (dead) {
        // Void the claim we just won so it leaves the pool. Committing this write
        // (rather than throwing to roll back to AVAILABLE) is the point: an
        // AVAILABLE task on a cancelled post would be re-offered to the next
        // editor forever. The transient CLAIMED state is overwritten in the SAME
        // transaction, so no observer ever sees it committed.
        await tx.editTask.updateMany({
          where: { id: editTaskId, status: EDIT_TASK_STATUS.CLAIMED, editorUserId },
          data: {
            status: EDIT_TASK_STATUS.VOID,
            editorUserId: null,
            claimedAt: null,
          },
        });
        return {
          ok: false,
          status: 409,
          message: "This video was cancelled by the creator.",
        };
      }
      // Live post already past NOT_STARTED — benign re-claim; keep the claim.
    }

    return { ok: true, scheduledPostId: task.scheduledPostId, creatorUserId: task.creatorUserId };
  });
}

/**
 * A6 — creator-cancel void hook. When a creator CANCELS a script row, its pool
 * task must leave the editor pool. Voids the row's AVAILABLE task (so it stops
 * being offered) AND any CLAIMED task (an editor can never submit a cancelled
 * post, so leaving it CLAIMED would strand it + the editor's board forever).
 * Terminal (SUBMITTED/DONE/already-VOID) tasks are left untouched — the work
 * product already left the pool. Idempotent + best-effort: a non-pool post
 * (no task, or a non-Ultra row) matches 0 rows. Returns the count voided.
 */
export async function voidPoolTaskForCancelledPost(
  scheduledPostId: string,
): Promise<number> {
  const res = await prisma.editTask.updateMany({
    where: {
      scheduledPostId,
      status: { in: [EDIT_TASK_STATUS.AVAILABLE, EDIT_TASK_STATUS.CLAIMED] },
    },
    data: {
      status: EDIT_TASK_STATUS.VOID,
      editorUserId: null,
      claimedAt: null,
    },
  });
  return res.count;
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
  client: PrismaOrTx = prisma,
): Promise<void> {
  const existing = await client.editTask.findUnique({
    where: { scheduledPostId },
    select: { id: true, editorUserId: true, brandId: true },
  });

  // Pool tasks are minted ONLY for Ultra script rows (lib/editor/pool-mint.ts).
  // No task ⇒ this post never entered the pool ⇒ re-open is a true no-op.
  if (!existing) return;

  const wasClaimed = Boolean(existing.editorUserId);
  let routeToClaimed = wasClaimed;

  // DE2: never route a revision to a DEPARTED editor. A claimed task whose editor
  // no longer holds an active EDITOR/HEAD_EDITOR seat in the task's org would get
  // the revision INVISIBLY (the pool hides CLAIMED; the stale-nudge notifies the
  // departed editor). Verify the seat first; if gone, throw it back to the pool
  // (AVAILABLE) so any editor can pick up the revision. A null brandId can't be
  // verified this way — as of #774, brand-null Ultra mints ARE allowed (for
  // Ultra-managed creators posting their own/community content); those tasks
  // are unclaimable via the in-app editor board (pool-queue/accept are
  // brand-scoped) and drain only via the Drive READY import, so treat the seat
  // as unverifiable and leave the task as-is (stay CLAIMED) rather than
  // orphaning it. They're also excluded from the stale-unclaimed admin alert
  // (lib/editor/stale-nudge.ts) since sitting AVAILABLE for hours/days is
  // expected for these, not a signal of a stuck pool.
  if (wasClaimed && existing.editorUserId && existing.brandId) {
    const stillMember = await client.brandTeamMember.findFirst({
      where: {
        brandId: existing.brandId,
        userId: existing.editorUserId,
        role: { in: ["EDITOR", "HEAD_EDITOR"] },
      },
      select: { id: true },
    });
    if (!stillMember) routeToClaimed = false;
  }

  const departedEditorReopen = wasClaimed && !routeToClaimed;

  await client.editTask.update({
    where: { id: existing.id },
    data: {
      status: routeToClaimed
        ? EDIT_TASK_STATUS.CLAIMED
        : EDIT_TASK_STATUS.AVAILABLE,
      revisionNote: note,
      editRevisionCount: revisionCount,
      submittedAt: null,
      lastNudgedAt: null,
      // Stays with its editor → reset the stale-claim clock to now. Departed
      // editor → detach it (editorUserId + claimedAt null) so it re-enters the
      // pool clean. An ALREADY-unclaimed task → leave editorUserId/claimedAt as
      // they are (the stale sweep only ever reads CLAIMED rows' claimedAt).
      ...(routeToClaimed
        ? { claimedAt: new Date() }
        : departedEditorReopen
          ? { editorUserId: null, claimedAt: null }
          : {}),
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
