/**
 * lib/ultra/dispatch.ts — the single ULTRA approval→dispatch choke point.
 *
 * When a VA marks a brand-sponsored video approved (on the brand's behalf),
 * `dispatchUltraPost` is the ONE place that:
 *   1. re-validates it's an Ultra brand post with a video,
 *   2. computes the grid posting time (Inc-1 pure scheduler),
 *   3. in ONE interactive transaction — atomically claims PENDING_APPROVAL →
 *      SCHEDULED (idempotency gate + publishJobId CAS, stamps `scheduledAt` +
 *      `vaDecidedAt`) and promotes the PostTargets. Both commit together or
 *      neither does,
 *   4. enqueues the publish job via `@/lib/queue` (NEVER worker/index.ts) AFTER
 *      the tx commits — and SELF-HEALS (never reverts) if that enqueue fails:
 *      the committed row is already CONSISTENT, so an enqueue failure just fires
 *      an ops alert and STILL returns ok — `recoverOverdueScheduledPosts`
 *      re-enqueues the missing BullMQ job (publishJobId CAS) once overdue, and
 *   5. (re)fires the creator pre-publish reminder best-effort.
 *
 * dispatchUltraPost NEVER throws: every failure resolves to a DispatchUltraResult
 * (tx failure → retryable { ok:false }; lost claim race → already-dispatched;
 * unexpected throw → guarded alert + { ok:false }), so approval never crashes.
 *
 * Idempotent by construction: the atomic claim makes a replay a no-op
 * (claim.count === 0 → tx aborts), the versioned publishJobId dedups the BullMQ
 * job, and the @@unique([scheduledPostId, kind]) upsert prevents double-minting.
 * A failure anywhere in claim → promote → mint rolls back, so a retry is safe.
 *
 * SCOPE: the approval→dispatch path only. The worker drive-flow
 * (loadVaDriveScheduleContext / getNextScheduleTimeForVA) is untouched (Inc 5).
 */

import { prisma } from "@/lib/prisma";
import { postQueue, type PublishJobData } from "@/lib/queue";
import { publishPostEvent } from "@/lib/redis-pubsub";
import {
  MANAGED_FULFILMENT_SELECT,
  isVaManagedFulfilmentActive,
  type ManagedFulfilmentUser,
} from "@/lib/va/managed-creator";
import {
  buildDayGrids,
  onBrandApproval,
  NoQualifyingSlotError,
  instantToLocal,
} from "@/lib/va/schedule";
import {
  loadUltraScheduleContext,
  acquireVaSlotLockForCreator,
  type UltraScheduleContext,
} from "@/lib/ultra/schedule-context";
import { isSlotConflictError } from "@/lib/ultra/snap-schedule";
import {
  refireReminders,
  alertAdminDispatchFailed,
} from "@/lib/ultra/dispatch-effects";
import { isHandoffSheetConfigured } from "@/lib/sheets/handoff-config";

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

/**
 * Sentinel thrown INSIDE the dispatch transaction when the post's campaign is
 * paused (dailyVideos 0 → no VA-grid slot). Distinct from the horizon-exhausted
 * NoQualifyingSlotError: a paused campaign is an intentional brand action, NOT
 * an ops/capacity failure, so it must resolve to a clean, NON-alerting outcome
 * (no misleading "no posting slot" admin email) — the post stays PENDING_APPROVAL
 * with an actionable VA message.
 */
class CampaignPausedError extends Error {
  constructor() {
    super("ultra dispatch: campaign is paused (0 daily videos)");
    this.name = "CampaignPausedError";
  }
}

/**
 * Bounded re-snap retries for a dispatch claim that hits the partial slot-unique
 * index (an exact-instant duplicate the per-VA advisory lock missed). Mirrors
 * `createManagedUltraPost`'s `MAX_SLOT_CONFLICT_RETRIES` so the create and
 * dispatch paths recover identically; exhausting them surfaces the retryable
 * generic-failure result (nothing half-committed — the tx rolled back).
 */
const MAX_DISPATCH_SLOT_CONFLICT_RETRIES = 4;

/** Why a dispatch attempt resolved the way it did (diagnostic; callers gate on `ok`). */
export type DispatchUltraReason =
  | "scheduled"
  | "not-ultra"
  | "no-video"
  | "not-ready"
  | "already-dispatched"
  | "campaign-paused"
  | "no-slot";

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
 * Dispatch a brand-approved ULTRA post: assign its posting time and fire its
 * reminders. Returns `ok: true` only for the winner of the atomic
 * PENDING_APPROVAL → SCHEDULED claim.
 */
export async function dispatchUltraPost(args: {
  postId: string;
  /** Injectable "now" (defaults to new Date()) — the moment approval landed. */
  now?: Date;
}): Promise<DispatchUltraResult> {
  const now = args.now ?? new Date();
  try {
    return await runUltraDispatch(args.postId, now);
  } catch (err) {
    // Belt-and-suspenders: runUltraDispatch resolves every failure to a result;
    // if an unexpected throw still escapes, degrade to a guarded alert + { ok:false }.
    const message = err instanceof Error ? err.message : "unexpected dispatch failure";
    await alertAdminDispatchFailed(
      args.postId,
      `unexpected dispatch failure: ${message}`,
      err,
    ).catch(() => {});
    return {
      ok: false,
      error: "Failed to schedule the post for publishing. Please retry.",
    };
  }
}

/**
 * The dispatch pipeline proper (guards → schedule → atomic claim/promote/mint →
 * enqueue self-heal → reminders). Split from the exported entry point so
 * `dispatchUltraPost` can wrap it in a final belt-and-suspenders catch.
 */
async function runUltraDispatch(
  postId: string,
  now: Date,
): Promise<DispatchUltraResult> {
  // ── Guards (fail → handleApprovalDecision falls back to the legacy block) ──
  const post = await prisma.scheduledPost.findUnique({
    where: { id: postId },
    select: {
      id: true,
      userId: true,
      campaignId: true,
      videoId: true,
      status: true,
      // Footage-readiness gate (Inc 9): a row sent back for revision is
      // (creativePhase EDITING/NOT_STARTED, editorState NOT_STARTED) with status
      // STILL PENDING_APPROVAL — and, for an ULTRA SCRIPT row (Inc 8,
      // brand-decision.ts), the revision ALSO CLEARS videoId so the editor's
      // re-exported READY file can re-fill it (a NON-script row keeps its video).
      // A live Discord/Slack approve or an on-site TOCTOU could otherwise schedule
      // the STALE (or, for a script row, VIDEOLESS) cut. Read creativePhase +
      // editorState FRESH here so the guard sees any concurrent
      // requestBrandRevision that already committed; the atomic claim WHERE below
      // re-pins these SAME invariants (+ videoId) to close the read→claim race.
      creativePhase: true,
      editorState: true,
      user: { select: MANAGED_FULFILMENT_SELECT },
    },
  });
  if (!post) return { ok: false, error: "Post not found" };
  if (!post.campaignId) {
    return { ok: false, reason: "not-ultra", error: "Post has no campaign" };
  }
  // PRODUCT MODEL (owner): dispatch is gated on ROSTER MEMBERSHIP — an assigned
  // creator's own / community post is dispatched exactly like a brand-sponsored
  // one (the old isBrandSponsoredCampaign gate is retired) — AND on CURRENT
  // ENTITLEMENT, so a lapsed plan suspends staff dispatch the way the old
  // `plan === "ULTRA"` gate did. Unrostered creators never reach this choke
  // point (handleApprovalDecision keeps them on the legacy path); this is the
  // fail-closed backstop for a direct caller. See lib/va/managed-creator.ts.
  if (!isVaManagedFulfilmentActive(post.user as ManagedFulfilmentUser)) {
    return {
      ok: false,
      reason: "not-ultra",
      error: "Creator is not on the managed roster",
    };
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
  // Footage-readiness gate: only a brand-READY cut (editor finished →
  // creativePhase FEEDBACK, editorState DONE) may be scheduled. This mirrors the
  // on-site VA route's precondition (app/api/va/posts/[id]/brand-decision), but
  // enforced HERE at the single choke point so it ALSO covers the Discord/Slack
  // webhook (which has no footage gate) and defeats the revise-then-approve
  // TOCTOU that a snapshot-based route gate cannot catch. A post mid-revision
  // stays PENDING_APPROVAL, retryable once the editor re-finishes it.
  if (post.creativePhase !== "FEEDBACK" || post.editorState !== "DONE") {
    return {
      ok: false,
      reason: "not-ready",
      error: "Post was sent back for revision and is not brand-ready.",
    };
  }

  // The campaign is non-null past the guard above — capture it as a `string` so
  // the closure below (which loses property narrowing) can pass it to the pure
  // scheduler without a non-null assertion.
  const campaignId = post.campaignId;
  // Pin the exact video the readiness guard just saw. The claim WHERE re-checks it
  // so a revision that CLEARS an Ultra script row's videoId (Inc 8) — or a
  // re-import that swapped the attached video — during the claim window FAILS the
  // claim instead of scheduling a stale/videoless cut. Non-null past the guard.
  const expectedVideoId = post.videoId;

  // ── Locked schedule + atomic claim in ONE transaction (Inc 9 race fix). ────
  // Slot selection (placed-pool read → pick) AND the claim/promote run UNDER a
  // per-VA advisory lock, so two concurrent dispatches for the same VA
  // serialize: the second re-reads the first's committed slot instead of both
  // picking the same one. Either BOTH of {status SCHEDULED, targets promoted}
  // commit, or NEITHER does (the post stays PENDING_APPROVAL → fully
  // retryable). The publish job is enqueued AFTER the commit.
  //
  // Because the claim now STAMPS vaGridManaged (the row ENTERS the managed
  // protocol), it can hit the partial slot-unique index — an exact-instant
  // duplicate the advisory lock missed. On that P2002 (isSlotConflictError) the
  // WHOLE locked tx is re-run (re-acquire lock → reload context → re-pick slot →
  // re-claim) so the re-snap sees the now-committed sibling and picks a fresh
  // slot. Bounded (mirrors createManagedUltraPost); on exhaustion nothing is
  // half-committed (the tx rolled back on the throw) and the retryable generic
  // failure result surfaces.
  let committed: { ctx: UltraScheduleContext; slot: Date; jobId: string } | null = null;
  for (
    let attempt = 1;
    attempt <= MAX_DISPATCH_SLOT_CONFLICT_RETRIES;
    attempt += 1
  ) {
    // Fresh publishJobId per attempt — only the committed attempt's id is used
    // for the post-commit enqueue (and persisted as the CAS token).
    const jobId = `post-${postId}-${Date.now()}`;
    try {
      const result = await prisma.$transaction(async (tx) => {
        // (a) Serialize per-VA BEFORE reading the placed pool.
        await acquireVaSlotLockForCreator(tx, post.userId);

        // (b) Load the context + pick the slot UNDER the lock (reads via `tx`).
        const ctx = await loadUltraScheduleContext(postId, now, tx);

        // Paused campaign: dailyVideos 0 drops it from the VA roster → no grid.
        // Surface a DISTINCT, NON-alerting outcome (caught below) rather than
        // letting onBrandApproval throw a generic "no grid" error that would spam
        // a misleading admin capacity alert. The post stays PENDING_APPROVAL.
        if (!ctx.campaigns.some((c) => c.campaignId === campaignId)) {
          throw new CampaignPausedError();
        }

        const slot = onBrandApproval({
          campaignId,
          videoId: postId,
          grids: buildDayGrids(
            ctx.profile,
            ctx.campaigns,
            toDateISO(now, ctx.profile.timezone),
          ),
          placedTimesUtc: ctx.placedTimesUtc,
          lastPostOnAccountUtc: ctx.lastPostOnAccountUtc,
          nowUtc: now,
          profile: ctx.profile,
        });

        // (c) Conditional claim (idempotency gate + publishJobId CAS + time authority
        //     + footage-readiness invariants). The readiness fields are re-pinned
        //     HERE — not just in the pre-tx guard — because that guard read happens
        //     BEFORE the advisory-lock wait + ~6 context queries. A
        //     requestBrandRevision committing inside that window leaves status
        //     PENDING_APPROVAL (so a status-only claim would still match) while
        //     resetting creativePhase→EDITING/editorState→NOT_STARTED and, for an
        //     Ultra SCRIPT row, CLEARING videoId. Pinning creativePhase/editorState/
        //     videoId makes the claim MISS a revision-mutated row → count 0 → the
        //     stale/videoless cut is never scheduled.
        const claim = await tx.scheduledPost.updateMany({
          where: {
            id: postId,
            status: "PENDING_APPROVAL",
            creativePhase: "FEEDBACK",
            editorState: "DONE",
            videoId: expectedVideoId,
          },
          data: {
            status: "SCHEDULED",
            scheduledAt: slot,
            publishJobId: jobId,
            rejectionReason: null,
            vaDecidedAt: now,
            // Inc 9 (scoped slot index): the row now ENTERS the managed scheduling
            // protocol — stamp the discriminator so the partial slot-unique index
            // (WHERE vaGridManaged IS TRUE) constrains it. Script-drop rows are
            // created UNFLAGGED and acquire the flag HERE, at their first dispatch.
            vaGridManaged: true,
          },
        });
        // Lost the race (replay / concurrent dispatch already claimed, OR a
        // concurrent revision made the row no longer brand-ready). Abort the tx with
        // a sentinel so NOTHING commits; the outcome is disambiguated below.
        if (claim.count === 0) throw new LostDispatchRaceError();

        // (d) Promote the post's targets so the worker will publish them.
        await tx.postTarget.updateMany({
          where: { scheduledPostId: postId, status: "PENDING_APPROVAL" },
          data: { status: "SCHEDULED" },
        });

        // (e) TOMBSTONE (2026-08-08): the two PRE/POST `VaWarmupTask` rows used
        //     to be minted here, in the SAME atomic unit as the claim + target
        //     promotion. The in-app warmup product is gone; nothing is minted.

        return { ctx, slot };
      });
      committed = { ctx: result.ctx, slot: result.slot, jobId };
      break;
    } catch (err) {
      // Defense-in-depth re-snap retry: the stamped claim hit the partial
      // slot-unique index (an exact-instant duplicate the advisory lock missed).
      // Re-run the whole locked tx so the re-snap reads the now-committed sibling
      // and picks a fresh slot. Bounded — a persistent conflict falls through to
      // the generic handler below and surfaces the retryable failure.
      if (isSlotConflictError(err) && attempt < MAX_DISPATCH_SLOT_CONFLICT_RETRIES) {
        continue;
      }
      // Paused campaign — intentional brand action, NOT an ops failure. Clean,
      // NON-alerting outcome; the post stays PENDING_APPROVAL for the VA to retry
      // once the brand resumes the campaign.
      if (err instanceof CampaignPausedError) {
        return {
          ok: false,
          reason: "campaign-paused",
          error: "Campaign is paused (0 daily videos) — resume it to schedule this post.",
        };
      }
      // The claim matched 0 rows. Re-read the row and disambiguate WHY:
      //   • status STILL PENDING_APPROVAL but no longer brand-ready (creativePhase
      //     not FEEDBACK, editorState not DONE, or videoId cleared) → a
      //     requestBrandRevision landed inside the claim window. This is a RETRYABLE
      //     "not-ready" (the editor will re-finish the cut) — NOT an ops failure, so
      //     it must NEVER alert admin.
      //   • otherwise (status moved on: a concurrent dispatch claimed it, or a
      //     reject/cancel) → the existing already-dispatched outcome.
      if (err instanceof LostDispatchRaceError) {
        const fresh = await prisma.scheduledPost.findUnique({
          where: { id: postId },
          select: {
            status: true,
            creativePhase: true,
            editorState: true,
            videoId: true,
          },
        });
        if (
          fresh?.status === "PENDING_APPROVAL" &&
          (fresh.creativePhase !== "FEEDBACK" ||
            fresh.editorState !== "DONE" ||
            !fresh.videoId)
        ) {
          return {
            ok: false,
            reason: "not-ready",
            error: "Post was sent back for revision and is not brand-ready.",
          };
        }
        return {
          ok: false,
          reason: "already-dispatched",
          error: `Post is already ${fresh?.status ?? "not pending approval"}`,
        };
      }
      // Horizon genuinely exhausted → real capacity/backlog. Alert ops.
      if (err instanceof NoQualifyingSlotError) {
        await alertAdminDispatchFailed(postId, err.message).catch(() => {});
        return {
          ok: false,
          reason: "no-slot",
          error: "No available posting slot — capacity/backlog issue.",
        };
      }
      // Any other failure — a scheduling misconfig (missing VA/profile, malformed
      // hours), an EXHAUSTED slot-conflict retry, OR a genuine DB write failure
      // inside the tx. Nothing committed (the tx rolled back) → the post stays
      // PENDING_APPROVAL, fully retryable. Alert ops with the cause + surface the
      // message; never a half-scheduled row.
      const message = err instanceof Error ? err.message : "dispatch failed";
      await alertAdminDispatchFailed(postId, message, err).catch(() => {});
      return { ok: false, error: message };
    }
  }

  // Unreachable: each loop iteration either commits (break) or returns from the
  // catch. Guards the type narrowing and defends against a future refactor that
  // could exit the loop without committing.
  if (!committed) {
    return {
      ok: false,
      error: "Failed to schedule the post for publishing. Please retry.",
    };
  }

  const { ctx, slot, jobId } = committed;

  // ⛳ V2 DESTINATION SEAM (spec Q4) — BYPASS SITE 3 of 4, DELIBERATELY LEFT OPEN.
  //
  // This is the ONE of the four job-minting paths that is NOT routed through
  // `resolvePublishDestination`, and the omission is a decision, not an
  // oversight. Read this before "finishing the job".
  //
  // ═══ WHY ROUTING IT WOULD NOT BE A FIX ════════════════════════════════════
  // The other three sites serve a MIXED population — a LITE creator and a MAX
  // creator both release a hold, reschedule, or get approved — so consulting the
  // resolver there changes behaviour for exactly the rows spec Q4 names and for
  // no others. This path is different: it is reachable ONLY through
  // `isVaManagedFulfilmentActive` (lib/va/managed-creator.ts), which REQUIRES
  // `effectivePlan ∈ PRO-tier`, so every post that reaches this line is already
  // PRO/MAX by construction. Diverting managed dispatch to the Sheet would be a
  // redesign of the managed product, not a bug fix.
  //
  // ⚠️ THE OLD WORDING SAID "100% OF MANAGED DISPATCH", AND THAT WAS OBSOLETE
  // (Codex gpt-5.6, 2026-08). Since the 2026-08-08 ladder the rail also requires
  // a per-post OPT-IN, so consulting the resolver would divert only the managed
  // posts whose creator ticked the premium box — a minority, not everything.
  // The exemption survives on the argument BELOW (the post already has a human),
  // not on that number.
  //
  // ═══ AND IT IS FREE, WHICH IS WHAT MAKES IT SAFE RATHER THAN MERELY LOUD ═══
  // The finding under the obsolete number was real money: a managed post could
  // be charged 2 credits for the premium rail at creation and then auto-publish
  // over the free API rail here. It cannot any more, and not by a rule anyone has
  // to remember — by construction:
  //
  //   · a managed post is created HELD (PENDING_APPROVAL), and since 2026-08 a
  //     held row is not chargeable at all (`isChargeableScheduleIntent` now
  //     requires `willPublish` — lib/scheduling/hooks.ts);
  //   · the charge falls where the rail is CHOSEN, and the only path that
  //     charges an approval is `handleApprovalDecision`'s legacy branch, which
  //     managed posts do not take — they come here instead.
  //
  // So this path never delivers a rail anybody paid for. ⛔ IF A CHARGE IS EVER
  // ADDED TO THE MANAGED APPROVAL PATH, THIS EXEMPTION DIES WITH IT — the post
  // would then be billed for the partner and published over the API.
  // `lib/scheduling/__tests__/publish-enqueue-call-sites.test.ts` re-derives that
  // condition from source and fails if it stops holding.
  //
  // ═══ AND THE POST IS NOT UNATTENDED ═══════════════════════════════════════
  // Q4 wants a human between a PRO/MAX post and the platforms. A managed post
  // HAS one: a VA wrote the script, an editor cut it, a VA approved it, and it
  // occupies a VA-grid slot constrained by the partial slot-unique index, keyed
  // on THIS publish time. Diverting the publish alone would leave that slot
  // pointing at a go-live nobody is obliged to perform, while a second staff
  // queue (the Sheet, which Q9 defines as the queue for posts nobody is
  // otherwise fulfilling) owned the actual posting. Two staff queues, one post.
  //
  // ═══ SO IT IS AN OWNER DECISION, AND IT IS NO LONGER SILENT ═══════════════
  // How VA-managed fulfilment composes with the Q4 Sheet handoff is a product
  // question the spec never contemplated (Q4 predates the roster split; measured
  // production 2026-07-31: ZERO VaAssignment rows, so this path is reachable by
  // nobody today). Until the owner answers it, behaviour is UNCHANGED — and the
  // warning below makes the divergence observable the moment the handoff Sheet
  // is actually switched on, which is the only world in which it matters.
  //
  // `isHandoffSheetConfigured` is a pure `process.env` read: no DB, no network,
  // nothing to fail. It is checked so that the overwhelmingly common state today
  // (Sheet unconfigured → PRO/MAX auto-publish is the DOCUMENTED fallback, see
  // the rollout gate in lib/scheduling/destination.ts) stays silent.
  if (isHandoffSheetConfigured()) {
    console.warn(
      `[ultra/dispatch] post ${postId} is being AUTO-PUBLISHED by the managed ` +
        `dispatch path while the V2 staff-Sheet handoff is configured. Every post ` +
        `here is PRO/MAX by construction (the fulfilment gate requires it), so ` +
        `spec Q4 would route it to the Sheet — but it is already owned by a named ` +
        `VA and its grid slot. Routing managed dispatch to the Sheet is an OWNER ` +
        `decision; see the block comment at this line.`,
    );
  }

  // ── Committed. Enqueue the publish job; SELF-HEAL (never revert) on failure. ──
  // The tx already persisted a CONSISTENT post (SCHEDULED + targets promoted);
  // the ONLY missing piece on an enqueue failure is the
  // BullMQ job, which `recoverOverdueScheduledPosts` re-enqueues (publishJobId
  // CAS) once the slot passes. So we do NOT unwind: alert ops and STILL return ok.
  const delay = Math.max(0, slot.getTime() - now.getTime());
  try {
    await postQueue.add(
      "publish-post",
      { scheduledPostId: postId } satisfies PublishJobData,
      { delay, jobId },
    );
  } catch (enqueueErr) {
    await alertAdminDispatchFailed(
      postId,
      "publish enqueue failed after commit — post is SCHEDULED with targets promoted; recover-scheduled will re-enqueue",
      enqueueErr,
    ).catch(() => {});
    // Fall through: the post IS scheduled. Reminders + SSE below still run.
  }

  publishPostEvent(postId, { status: "SCHEDULED" });

  // ── Best-effort reminders AFTER commit + enqueue. The minted tasks are the
  // source of truth, so a reminder failure must NEVER unwind the dispatch. ──
  try {
    await refireReminders(postId, slot, now);
  } catch (err) {
    console.error(
      `[ultra/dispatch] reminders failed for ${postId} (post still scheduled):`,
      err,
    );
  }

  return { ok: true, scheduledAt: slot, reason: "scheduled" };
}
