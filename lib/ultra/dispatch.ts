/**
 * lib/ultra/dispatch.ts — the single ULTRA approval→dispatch choke point.
 *
 * When a VA marks a brand-sponsored video approved (on the brand's behalf),
 * `dispatchUltraPost` is the ONE place that:
 *   1. re-validates it's an Ultra brand post with a video,
 *   2. computes the grid posting time (Inc-1 pure scheduler),
 *   3. in ONE interactive transaction — atomically claims PENDING_APPROVAL →
 *      SCHEDULED (idempotency gate + publishJobId CAS, stamps `scheduledAt` +
 *      `vaDecidedAt`), promotes the PostTargets, and mints the two VaWarmupTask
 *      rows (PRE/POST). All three commit together or none do,
 *   4. enqueues the publish job via `@/lib/queue` (NEVER worker/index.ts) AFTER
 *      the tx commits — COMPENSATING the whole unit back to PENDING_APPROVAL if
 *      the enqueue fails, and
 *   5. (re)fires the creator + VA reminders best-effort, with an immediate
 *      "warm up now" fallback when the pre-window has already opened.
 *
 * Idempotent by construction: the atomic claim makes a replay/double-click a
 * no-op (claim.count === 0 → the tx aborts), the versioned publishJobId dedups
 * the BullMQ job, and the @@unique([scheduledPostId, kind]) upsert prevents
 * double-minting. Atomic by construction: a failure anywhere in the claim →
 * promote → mint unit rolls the whole thing back, so a retry is always safe.
 *
 * SCOPE: the approval→dispatch path only. The worker drive-flow
 * (loadVaDriveScheduleContext / getNextScheduleTimeForVA) is untouched (Inc 5).
 */

import { prisma } from "@/lib/prisma";
import { postQueue, type PublishJobData } from "@/lib/queue";
import { publishPostEvent } from "@/lib/redis-pubsub";
import {
  effectivePlan,
  EFFECTIVE_PLAN_SELECT,
  type EffectivePlanUser,
} from "@/lib/plan";
import { isBrandSponsoredCampaign } from "@/lib/posts/warmup-gate";
import {
  buildDayGrids,
  onBrandApproval,
  NoQualifyingSlotError,
  instantToLocal,
} from "@/lib/va/schedule";
import {
  loadUltraScheduleContext,
  type UltraScheduleContext,
} from "@/lib/ultra/schedule-context";
import {
  mintWarmupTasks,
  refireReminders,
  alertAdminDispatchFailed,
  compensateDispatch,
} from "@/lib/ultra/dispatch-effects";

/**
 * Sentinel thrown INSIDE the dispatch transaction when the atomic
 * PENDING_APPROVAL → SCHEDULED claim matches 0 rows (a replay or a concurrent
 * dispatch already claimed the post). It aborts the tx so NOTHING commits, then
 * maps to the "already-dispatched" result — a lost race is not an error.
 */
class LostDispatchRaceError extends Error {
  constructor() {
    super("ultra dispatch: lost the PENDING_APPROVAL claim race");
    this.name = "LostDispatchRaceError";
  }
}

/** Why a dispatch attempt resolved the way it did (diagnostic; callers gate on `ok`). */
export type DispatchUltraReason =
  | "scheduled"
  | "not-ultra"
  | "no-video"
  | "already-dispatched"
  | "no-slot"
  | "enqueue-failed";

/** Result of a dispatch attempt. `ok` is true ONLY for the atomic-claim winner. */
export interface DispatchUltraResult {
  readonly ok: boolean;
  /** The assigned grid slot (UTC) — present only when `ok`. */
  readonly scheduledAt?: Date;
  /** 409/loser/validation message for handleApprovalDecision to surface. */
  readonly error?: string;
  readonly reason?: DispatchUltraReason;
}

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

/** "YYYY-MM-DD" for `now` in the VA's timezone (grid anchor day). */
function toDateISO(now: Date, timezone: string): string {
  const { cal } = instantToLocal(now, timezone);
  return `${cal.year}-${pad2(cal.month)}-${pad2(cal.day)}`;
}

/**
 * Dispatch a brand-approved ULTRA post: assign its posting time and mint the
 * warmup tasks + reminders. Returns `ok: true` only for the winner of the
 * atomic PENDING_APPROVAL → SCHEDULED claim.
 */
export async function dispatchUltraPost(args: {
  postId: string;
  /** Injectable "now" (defaults to new Date()) — the moment approval landed. */
  now?: Date;
}): Promise<DispatchUltraResult> {
  const { postId } = args;
  const now = args.now ?? new Date();

  // ── Guards (fail → handleApprovalDecision falls back to the legacy block) ──
  const post = await prisma.scheduledPost.findUnique({
    where: { id: postId },
    select: {
      id: true,
      userId: true,
      campaignId: true,
      videoId: true,
      status: true,
      user: { select: EFFECTIVE_PLAN_SELECT },
      campaign: {
        select: { brandId: true, brand: { select: { orgType: true } } },
      },
    },
  });
  if (!post) return { ok: false, error: "Post not found" };
  if (!post.campaignId) {
    return { ok: false, reason: "not-ultra", error: "Post has no campaign" };
  }
  if (effectivePlan(post.user as EffectivePlanUser) !== "ULTRA") {
    return { ok: false, reason: "not-ultra", error: "Creator is not on the Ultra plan" };
  }
  if (!isBrandSponsoredCampaign(post.campaign)) {
    return { ok: false, reason: "not-ultra", error: "Not a brand-sponsored campaign" };
  }
  if (!post.videoId) {
    return { ok: false, reason: "no-video", error: "Post has no video attached" };
  }
  if (post.status !== "PENDING_APPROVAL") {
    return {
      ok: false,
      reason: "already-dispatched",
      error: `Post is already ${post.status}`,
    };
  }

  // ── Compute the grid slot (pure scheduler). ────────────────────────────────
  let ctx: UltraScheduleContext;
  let slot: Date;
  try {
    ctx = await loadUltraScheduleContext(postId, now);
    const grids = buildDayGrids(
      ctx.profile,
      ctx.campaigns,
      toDateISO(now, ctx.profile.timezone),
    );
    slot = onBrandApproval({
      campaignId: post.campaignId,
      videoId: postId,
      grids,
      placedTimesUtc: ctx.placedTimesUtc,
      lastPostOnAccountUtc: ctx.lastPostOnAccountUtc,
      nowUtc: now,
      profile: ctx.profile,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : "scheduling failed";
    await alertAdminDispatchFailed(postId, message);
    if (err instanceof NoQualifyingSlotError) {
      return {
        ok: false,
        reason: "no-slot",
        error: "No available posting slot — capacity/backlog issue.",
      };
    }
    return { ok: false, error: message };
  }

  // ── Atomic unit: claim + promote targets + mint tasks in ONE transaction. ──
  // Either ALL of {status SCHEDULED, targets promoted, PRE/POST tasks minted}
  // commit, or NONE do (the post stays PENDING_APPROVAL → fully retryable). A
  // mid-write failure can therefore never leave a SCHEDULED row with un-promoted
  // targets (which the worker refuses to publish) or missing warmup tasks. The
  // publish job is enqueued AFTER the tx commits (see below).
  const jobId = `post-${postId}-${Date.now()}`;
  try {
    await prisma.$transaction(async (tx) => {
      // (a) Conditional claim (idempotency gate + publishJobId CAS + time authority).
      const claim = await tx.scheduledPost.updateMany({
        where: { id: postId, status: "PENDING_APPROVAL" },
        data: {
          status: "SCHEDULED",
          scheduledAt: slot,
          publishJobId: jobId,
          rejectionReason: null,
          vaDecidedAt: now,
        },
      });
      // Lost the race (replay / concurrent dispatch already claimed). Abort the
      // tx with a sentinel so NOTHING commits; the loser is not an error.
      if (claim.count === 0) throw new LostDispatchRaceError();

      // (b) Promote the post's targets so the worker will publish them.
      await tx.postTarget.updateMany({
        where: { scheduledPostId: postId, status: "PENDING_APPROVAL" },
        data: { status: "SCHEDULED" },
      });

      // (c) Mint the two PRE/POST warmup tasks in the SAME unit.
      await mintWarmupTasks(postId, ctx.vaUserId, slot, ctx.profile, tx);
    });
  } catch (err) {
    if (err instanceof LostDispatchRaceError) {
      const fresh = await prisma.scheduledPost.findUnique({
        where: { id: postId },
        select: { status: true },
      });
      return {
        ok: false,
        reason: "already-dispatched",
        error: `Post is already ${fresh?.status ?? "not pending approval"}`,
      };
    }
    // A genuine DB failure inside the tx → nothing committed, post still
    // PENDING_APPROVAL (retryable). Surface + alert; never a half-scheduled row.
    const message = err instanceof Error ? err.message : "dispatch transaction failed";
    await alertAdminDispatchFailed(postId, message);
    return { ok: false, error: message };
  }

  // ── Committed. Enqueue the publish job; COMPENSATE the whole unit on failure. ──
  const delay = Math.max(0, slot.getTime() - now.getTime());
  try {
    await postQueue.add(
      "publish-post",
      { scheduledPostId: postId } satisfies PublishJobData,
      { delay, jobId },
    );
  } catch (err) {
    await compensateDispatch(postId, jobId);
    const message = err instanceof Error ? err.message : "publish enqueue failed";
    await alertAdminDispatchFailed(postId, `publish enqueue failed: ${message}`);
    console.error(
      `[ultra/dispatch] enqueue failed for ${postId}; compensated back to PENDING_APPROVAL (retryable):`,
      err,
    );
    return {
      ok: false,
      reason: "enqueue-failed",
      error: "Failed to schedule the post for publishing. Please retry.",
    };
  }

  publishPostEvent(postId, { status: "SCHEDULED" });

  // ── Best-effort reminders AFTER the commit + enqueue. The minted tasks are the
  // source of truth, so a reminder failure must NEVER unwind the committed
  // dispatch (creator enqueuePostReminder + VA reminders are re-derivable). ──
  try {
    await refireReminders(
      postId,
      ctx.creatorUserId,
      ctx.vaUserId,
      slot,
      now,
      ctx.profile.warmupPreMin,
      ctx.profile.warmupPostMin,
    );
  } catch (err) {
    console.error(
      `[ultra/dispatch] reminders failed for ${postId} (post still scheduled):`,
      err,
    );
  }

  return { ok: true, scheduledAt: slot, reason: "scheduled" };
}
