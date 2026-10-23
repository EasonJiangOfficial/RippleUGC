import { isLegacyPublishTransport } from "@/lib/swello/publish-transport";
/**
 * Stuck-PUBLISHING recovery — the per-row settlement logic behind
 * worker/index.ts's recovery sweep cron. Extracted out of worker/index.ts
 * (mirrors why lib/posting/batch-publish.ts and lib/posts/retry-publish.ts
 * were already extracted from that file) so this decision logic is
 * unit-testable without importing the whole worker entrypoint, which has
 * module-level side effects (BullMQ Worker/cron registration) unsafe to
 * trigger from a test process.
 *
 * Two independent recovery paths, both driven by worker/index.ts's
 * `recoverStuckPublishingTargets()` cron:
 *
 *  - `recoverStuckPublishingTarget` — a PUBLISHING target that DOES have a
 *    providerPostId (PFM accepted the create; our poll for the outcome was
 *    lost). Asks PFM directly what happened and settles PUBLISHED/FAILED.
 *  - `recoverStuckPublishingTargetsWithoutProviderId` — a PUBLISHING target
 *    with NO providerPostId (the worker was hard-killed before PFM ever
 *    confirmed a post). Nothing to ask PFM — always resolves FAILED.
 *
 * needsReauthAt wiring (health-sweep #40 follow-up): both paths are
 * failure-recording paths per the module docs in lib/posts/needs-reauth.ts —
 * a confirmed-published recovery clears any prior needsReauthAt flag (proof
 * the credential is alive); a confirmed-failed recovery stamps it when the
 * failure text matches a known hard-credential shape.
 *
 * The no-providerPostId path (recoverStuckPublishingTargetsWithoutProviderId)
 * carries NO provider error text of its own — the worker crashed before
 * recording one — so it has no per-account signal to classify at all. The
 * only thing it can look at is the most recent ERROR PostLog for the SAME
 * ScheduledPost. That is a SAFE classification source ONLY when the post has
 * exactly one PostTarget: PostLog has no account discriminator (its only
 * scoping column is scheduledPostId — prisma/schema.prisma's PostLog model),
 * while a ScheduledPost fans out to one PostTarget PER connected account
 * (ScheduledPost.targets). On a multi-target (multi-account) post, "most
 * recent ERROR log on this post" can belong to a DIFFERENT account than the
 * one being recovered — e.g. post P targets Instagram account A (dead token,
 * logs a hard-credential ERROR) and TikTok account B (healthy, but its
 * target gets stuck PUBLISHING with no providerPostId from an unrelated
 * worker crash); attributing A's error text to B would stamp needsReauthAt
 * on a perfectly healthy account, which retryPublishTarget's terminal
 * precheck would then use to hard-block B's future retries. So this path
 * classifies ONLY when scheduledPost._count.targets === 1 (unambiguous
 * attribution); on a multi-target post it still resolves the target FAILED
 * but skips the stamp lookup entirely. Deliberately NOT attributed by
 * parsing `@username` out of the log message prose — brittle (breaks
 * silently if the string is ever edited) and usernames aren't unique across
 * platforms. recoverStuckPublishingTarget (the providerPostId-present twin)
 * doesn't have this problem: PFM's own per-account result (`result.error`,
 * resolved via `providerAccountId` for batched posts) genuinely belongs to
 * `t.connectedAccountId`.
 */
import type { Platform } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { getPublicUrl } from "@/lib/storage";
import { getPostForMePublishStatus } from "@/lib/providers/post-for-me";
import { buildFinalCaption } from "@/lib/posts/final-caption";
import { trackPublishedPost } from "@/lib/sync/track-published-post";
import {
  stampNeedsReauthIfHardFailure,
  clearNeedsReauth,
} from "@/lib/posts/needs-reauth";

/**
 * Mint the PlatformPost for a target this module has just settled PUBLISHED.
 *
 * ⛳ WHY THIS EXISTS. FIVE code paths write `PostTarget.status = "PUBLISHED"`
 * and four of them (worker/index.ts, lib/posts/retry-publish.ts,
 * lib/posting/batch-publish.ts, lib/sheets/handoff-writeback.ts) call
 * `trackPublishedPost` in the same breath. This one did not, so a post whose
 * PFM result poll timed out — the ordinary "PFM accepted it, the answer was
 * slow" case — went PUBLISHED with NO PlatformPost behind it: no views, no
 * earnings row, no place in matching until the next feed sync discovered it.
 *
 * And the rate that sync then locked was the campaign's rate AT SYNC TIME:
 * `trackPublishedPost` writes the campaign pay-rate snapshot on CREATE only
 * ("the rate is locked to the campaign's value at publish time"), so a
 * `paymentPerVideo` edited between the publish and the sync was silently
 * applied to a post that was already live.
 *
 * Best-effort, exactly like the four siblings: the target is ALREADY settled
 * PUBLISHED when this runs, and a mint failure must never un-settle it. The
 * feed sync remains the backstop (the upsert is keyed on
 * (connectedAccountId, platformPostId), so it updates this row rather than
 * double-counting).
 */
async function mintRecoveredPlatformPost(t: {
  id: string;
  connectedAccountId: string;
  scheduledPostId: string;
  platform: string;
  username: string;
  platformPostId: string;
  publishedAt: Date;
}): Promise<void> {
  try {
    const post = await prisma.scheduledPost.findUnique({
      where: { id: t.scheduledPostId },
      select: {
        description: true,
        hashtags: true,
        campaign: { select: { defaultHashtags: true } },
        video: { select: { thumbnailPath: true } },
      },
    });
    await trackPublishedPost({
      postTargetId: t.id,
      connectedAccountId: t.connectedAccountId,
      // The sweep's caller selects this column as a plain string (it is a
      // Prisma enum on the row); every other trackPublishedPost caller hands it
      // straight off `ConnectedAccount.platform`.
      platform: t.platform as Platform,
      platformPostId: t.platformPostId,
      // Same derivation the worker and the retry engine use, so a recovered
      // row's caption matches what those paths would have stored.
      caption: post
        ? buildFinalCaption(
            post.description,
            post.hashtags,
            post.campaign?.defaultHashtags,
          )
        : null,
      // The THUMBNAIL, never the .mp4 — every other writer stores the image the
      // post-thumbnail surfaces render, and `null` when there is none.
      mediaUrl: post?.video?.thumbnailPath
        ? getPublicUrl(post.video.thumbnailPath)
        : null,
      postedAt: t.publishedAt,
    });
  } catch (err) {
    console.error(
      `[publish-recovery] recovered ${t.platform} @${t.username} but failed to register its PlatformPost:`,
      err instanceof Error ? err.message : String(err),
    );
  }
}

/**
 * How long a PUBLISHING target may keep getting a non-answer out of PFM
 * before the sweep stops asking and settles it FAILED.
 *
 * ── WHY AN ESCALATION EXISTS AT ALL (bug C2) ─────────────────────────────
 * `getPostForMePublishStatus` returns `pending` both when PFM genuinely
 * hasn't settled the post AND when PFM has no record of the id at all (a
 * missing/garbage `social_post_id` produces no result, which maps to
 * `pending`). The pending branch writes NOTHING, so such a target is asked
 * the same unanswerable question every 60s forever: production carried a
 * PUBLISHING target from 2026-07-01 that no sweep could ever resolve. The
 * post is not repairable by hand either — retry-target, PATCH and DELETE all
 * 409 on a live-parent / non-FAILED-target guard — so limbo is permanent
 * without a time-boxed exit.
 *
 * 6h is far outside any legitimate PFM processing window (the publish job's
 * own poll budget is ~5min per target) and far outside a transient PFM
 * outage, and the escalation is deliberately NOT applied to the `error`
 * (lookup threw) branch: a thrown lookup means WE could not ask, and a
 * multi-hour PFM outage must not mass-fail every in-flight target. Only PFM
 * answering "still nothing" for six hours counts.
 */
export const STUCK_PUBLISHING_ESCALATION_MS = 6 * 60 * 60 * 1000;

/**
 * How long a PostTarget row must have been UNTOUCHED before a recovery sweep
 * treats it as stuck rather than as an actively-publishing row.
 *
 * ── WHY THE ROW'S *OWN* updatedAt, AND WHY NO LOWER BOUND (bug C2) ───────
 * Both stuck-PUBLISHING sweeps used to filter on the PARENT:
 *
 *     scheduledPost: { updatedAt: { lt: cutoff, gt: now - 24h } }
 *
 * Two things are wrong with that, and together they made the sweeps
 * unreachable for 100% of the rows they exist to fix:
 *
 *  1. `ScheduledPost.updatedAt` only advances when something WRITES the
 *     parent — which, on the recovery path, only happens when the sweep
 *     SETTLES the post. The pending branch returns without a write, the catch
 *     returns without a write, and the settle branch writes
 *     `prisma.postTarget.updateMany`, whose @updatedAt touches the TARGET, not
 *     the parent (`recomputeScheduledPostStatusAfterRecovery` also returns
 *     early while any sibling is unresolved). So a target the sweep cannot
 *     settle freezes its parent's updatedAt and then ages out of the window
 *     the sweep uses to find it: the `gt: now-24h` floor is a 24-hour
 *     self-destruct on the recovery path. Verified in production — all four
 *     PUBLISHING PostTargets were already outside it.
 *  2. The parent is the wrong row anyway. On a multi-target post the parent is
 *     written once at the start of the job, so target #3 — claimed ten minutes
 *     later — inherits a ten-minute-old "quiet" reading and is eligible for
 *     recovery the instant it starts publishing. The target's own updatedAt
 *     advances on its PUBLISHING claim and on its providerPostId write, so it
 *     is the truthful "this row has not moved since" clock.
 *
 * The fix is therefore both halves: key on `PostTarget.updatedAt`, and drop
 * the lower bound entirely. Unboundedness is safe because `take: 50` already
 * bounds the tick, and it is REQUIRED because a row's age is precisely what
 * makes it need recovery.
 *
 * 3 minutes: anything fresher is plausibly an actively-polling worker, and the
 * settle path's atomic `where: { id, status: "PUBLISHING" }` claim protects
 * the overlap.
 */
export const STUCK_TARGET_QUIET_MS = 3 * 60 * 1000;

export interface StuckPublishingTargetRow {
  id: string;
  providerPostId: string | null;
  scheduledPostId: string;
  updatedAt: Date;
  connectedAccount: {
    id: string;
    platform: string;
    username: string | null;
    providerAccountId: string | null;
  };
}

/**
 * The scan behind worker/index.ts's `recoverStuckPublishingTargets()` cron:
 * PUBLISHING targets that DO carry a providerPostId and have not been touched
 * for {@link STUCK_TARGET_QUIET_MS}.
 *
 * Lives here (rather than inline in the cron) so the WHERE clause — the exact
 * thing bug C2 got wrong — is unit-testable without importing worker/index.ts's
 * module-level BullMQ/cron side effects. See {@link STUCK_TARGET_QUIET_MS} for
 * why it keys on the target's own `updatedAt` and carries no lower bound.
 */
export async function findStuckPublishingTargetsWithProviderId(
  now: number = Date.now(),
): Promise<StuckPublishingTargetRow[]> {
  return prisma.postTarget.findMany({
    where: {
      status: "PUBLISHING",
      scheduledPost: { publishTransport: null },
      providerPostId: { not: null },
      updatedAt: { lt: new Date(now - STUCK_TARGET_QUIET_MS) },
    },
    select: {
      id: true,
      providerPostId: true,
      scheduledPostId: true,
      updatedAt: true,
      connectedAccount: {
        select: {
          id: true,
          platform: true,
          username: true,
          providerAccountId: true,
        },
      },
    },
    // Oldest-quiet first so a row PFM can never answer for cannot permanently
    // occupy the budget ahead of a resolvable one (and so the age escalation
    // in recoverStuckPublishingTarget always sees the worst offenders).
    orderBy: [{ updatedAt: "asc" }, { id: "asc" }],
    take: 50,
  });
}

/**
 * Settle a single PUBLISHING target that has a providerPostId, by asking PFM
 * the authoritative outcome. Returns "pending" when PFM hasn't settled it yet
 * (leave alone, try again next tick) and "error" when the atomic claim was
 * lost to a concurrent recovery tick or the PFM lookup itself threw.
 *
 * `publishingSince` is the target row's own `updatedAt` — the last time
 * anything wrote this row, i.e. its PUBLISHING claim or its providerPostId
 * write. Once that is older than {@link STUCK_PUBLISHING_ESCALATION_MS} and
 * PFM is STILL answering `pending`, the target is settled FAILED with an
 * explicit PostLog rather than left in limbo (see the constant's docblock).
 */
export async function recoverStuckPublishingTarget(
  t: {
    id: string;
    providerPostId: string;
    providerAccountId: string | null;
    connectedAccountId: string;
    scheduledPostId: string;
    platform: string;
    username: string;
    publishingSince: Date;
  },
  now: number = Date.now(),
): Promise<"published" | "failed" | "pending" | "error"> {
  try {
    const owner = await prisma.scheduledPost.findUnique({ where: { id: t.scheduledPostId }, select: { publishTransport: true } });
    if (!owner || !isLegacyPublishTransport(owner)) return "error";
    // Pass providerAccountId so a BATCHED post (N targets share one
    // providerPostId) resolves THIS target's result by social_account_id.
    const result = await getPostForMePublishStatus(
      t.providerPostId,
      t.providerAccountId ?? undefined,
    );
    if (result.status === "pending") {
      const stuckForMs = now - t.publishingSince.getTime();
      if (stuckForMs < STUCK_PUBLISHING_ESCALATION_MS) return "pending";

      // Age escalation — PFM has had six hours and still has no answer for
      // this id. Leaving it PUBLISHING means it is unreachable by every other
      // repair path (retry-target/PATCH/DELETE all 409 on a live target or a
      // live parent), so settle it FAILED and say EXACTLY why, including the
      // verify-before-retry warning: we never got a confirmation either way,
      // so a blind retry is the one thing that could double-post.
      const claim = await prisma.postTarget.updateMany({
        where: { id: t.id, status: "PUBLISHING", scheduledPost: { publishTransport: null } },
        data: { status: "FAILED" },
      });
      if (claim.count === 0) return "error";
      const hours = Math.round(stuckForMs / (60 * 60 * 1000));
      console.warn(
        `[publish-recovery] ${t.platform} @${t.username} → FAILED (PFM still reported no outcome after ${hours}h — giving up)`,
      );
      await prisma.postLog
        .create({
          data: {
            scheduledPostId: t.scheduledPostId,
            level: "ERROR",
            message:
              `Gave up recovering ${t.platform} @${t.username} — it sat PUBLISHING for ${hours}h and the ` +
              `provider never reported an outcome for it. Marked FAILED so it can be retried. ` +
              `Check the account on-platform first: the post was never confirmed either way, so a retry ` +
              `could duplicate it.`,
          },
        })
        .catch(() => {});
      // No provider error text to classify, so no needsReauthAt stamp — the
      // provider told us nothing, which is not evidence about the credential.
      return "failed";
    }

    if (result.status === "published") {
      // Atomic claim — only flip from PUBLISHING so concurrent recovery
      // ticks can't both write the same row.
      const publishedAt = new Date();
      const claim = await prisma.postTarget.updateMany({
        where: { id: t.id, status: "PUBLISHING", scheduledPost: { publishTransport: null } },
        data: {
          status: "PUBLISHED",
          platformPostId: result.platformPostId,
          publishedAt,
        },
      });
      if (claim.count === 0) return "error";
      console.log(
        `[publish-recovery] ${t.platform} @${t.username} → PUBLISHED via PFM recovery (${result.platformPostId})`,
      );
      await prisma.postLog.create({
        data: {
          scheduledPostId: t.scheduledPostId,
          level: "INFO",
          message: `Recovered stuck ${t.platform} @${t.username} — post is live on platform (${result.platformPostId})`,
        },
      });

      // THE FIFTH PUBLISHED WRITER MINTS ITS PlatformPost TOO — see
      // {@link mintRecoveredPlatformPost} for why the pay-rate snapshot makes
      // this load-bearing rather than cosmetic.
      await mintRecoveredPlatformPost({
        id: t.id,
        connectedAccountId: t.connectedAccountId,
        scheduledPostId: t.scheduledPostId,
        platform: t.platform,
        username: t.username,
        platformPostId: result.platformPostId,
        publishedAt,
      });

      // A confirmed-published recovery is live proof the credential is
      // healthy — clear any prior needsReauthAt flag (health-sweep #40).
      // Best-effort: must never fail an already-live recovery. Mirrors the
      // worker publish loop / batch-publish's clear-on-success.
      await clearNeedsReauth(t.connectedAccountId).catch((e) => {
        console.error(
          `[publish-recovery] failed to clear needsReauthAt for account ${t.connectedAccountId}:`,
          e instanceof Error ? e.message : e,
        );
      });

      return "published";
    }

    // status === "failed"
    const claim = await prisma.postTarget.updateMany({
      where: { id: t.id, status: "PUBLISHING", scheduledPost: { publishTransport: null } },
      data: { status: "FAILED" },
    });
    if (claim.count === 0) return "error";
    console.log(
      `[publish-recovery] ${t.platform} @${t.username} → FAILED via PFM recovery (${result.error})`,
    );
    await prisma.postLog.create({
      data: {
        scheduledPostId: t.scheduledPostId,
        level: "ERROR",
        message: `Recovered stuck ${t.platform} @${t.username} — PFM reports failure: ${result.error}`,
      },
    });

    // Hard provider-credential failure (dead refresh token, invalidated/
    // revoked session) reported by PFM itself? Flag the account for
    // reconnect (health-sweep #40) — first detection wins. Best-effort: must
    // not abort the recovery sweep. This was one of two recovery-sweep paths
    // that never stamped, so an account failing on essentially every post
    // could stay invisible to the creator even after PFM confirmed the
    // failure server-side.
    await stampNeedsReauthIfHardFailure(t.connectedAccountId, result.error).catch(
      (e) => {
        console.error(
          `[publish-recovery] failed to stamp needsReauthAt for account ${t.connectedAccountId}:`,
          e instanceof Error ? e.message : e,
        );
      },
    );

    return "failed";
  } catch (err) {
    console.error(
      `[publish-recovery] PFM lookup failed for ${t.platform} target ${t.id}:`,
      err instanceof Error ? err.message : String(err),
    );
    return "error";
  }
}

// Minutes a PUBLISHING target may sit with a NULL providerPostId before the
// recovery cron gives up on it. A null providerPostId means the worker was
// hard-killed (OOM/SIGKILL) between the PUBLISHING claim commit and PFM
// returning the social_post_id — nothing was ever confirmed posted, and PFM
// can't be queried (no id). After this window we revert the target to FAILED
// so the user can retry. Set well above the publish job's own timeouts so a
// legitimately in-flight worker (mid-POST) is never clobbered.
export const STUCK_NULL_PROVIDER_RECOVERY_MS = 10 * 60 * 1000;

/**
 * Recover targets stuck in PUBLISHING with a NULL providerPostId. Unlike the
 * providerPostId-present path (which asks PFM the real outcome), these have no
 * id to query: the worker died before recording one, so nothing was confirmed
 * live. The safe, retry-friendly resolution is FAILED. Returns the set of
 * scheduledPostIds touched so the caller can recompute parent post status.
 */
export async function recoverStuckPublishingTargetsWithoutProviderId(
  now: number = Date.now(),
): Promise<Set<string>> {
  const cutoff = new Date(now - STUCK_NULL_PROVIDER_RECOVERY_MS);
  const stuck = await prisma.postTarget.findMany({
    where: {
      status: "PUBLISHING",
      scheduledPost: { publishTransport: null },
      providerPostId: null,
      // The TARGET's own updatedAt, with NO lower bound — see
      // {@link STUCK_TARGET_QUIET_MS} for why the old
      // `scheduledPost: { updatedAt: { lt: cutoff, gt: now-24h } }` made this
      // sweep structurally unable to see the rows it exists to fix.
      updatedAt: { lt: cutoff },
    },
    select: {
      id: true,
      scheduledPostId: true,
      connectedAccount: { select: { id: true, platform: true, username: true } },
      // Needed to gate the needsReauthAt classification lookup below to
      // single-target posts only — see the module docblock's cross-account
      // attribution hazard.
      scheduledPost: { select: { _count: { select: { targets: true } } } },
    },
    take: 50,
  });

  const touched = new Set<string>();
  if (stuck.length === 0) return touched;
  console.log(
    `[publish-recovery] scanning ${stuck.length} stuck PUBLISHING target(s) with no providerPostId`,
  );

  for (const t of stuck) {
    // Atomic claim — only flip from PUBLISHING *and* still-null providerPostId
    // so a worker that just recorded an id (and is mid-POST) is never reverted.
    const claim = await prisma.postTarget.updateMany({
      where: { id: t.id, status: "PUBLISHING", providerPostId: null, scheduledPost: { publishTransport: null } },
      data: { status: "FAILED" },
    });
    if (claim.count === 0) continue;
    const platform = t.connectedAccount.platform;
    const username = t.connectedAccount.username ?? "(unknown)";
    console.log(
      `[publish-recovery] ${platform} @${username} → FAILED (stuck PUBLISHING, no providerPostId — worker died before confirming a post)`,
    );

    // This crash carries no provider error text of its own (the worker died
    // before recording one) — but a PRIOR real ERROR PostLog on this SAME
    // post may hold the actual provider failure text from an earlier failed
    // attempt (e.g. a manual retry that crashed again before confirming a
    // post). PostLog has no account discriminator (only scheduledPostId), so
    // this classification source is ONLY safe to trust when the post has
    // exactly ONE target — otherwise "most recent ERROR on this post" could
    // belong to a DIFFERENT account than the one being recovered here, and
    // stamping needsReauthAt on that unrelated (possibly perfectly healthy)
    // account would hard-block its future retries via retryPublishTarget's
    // terminal precheck. See the module docblock for the full failure
    // scenario. On a multi-target post, skip classification entirely — the
    // target still resolves FAILED either way.
    const isSingleTargetPost = t.scheduledPost._count.targets === 1;

    // Look this up BEFORE writing our own synthetic recovery-log line below,
    // so that line never shadows a genuine earlier failure as "most recent".
    // Best-effort classification, mirrors retryPublishTarget's terminal-
    // precheck lookup (which is itself single-post-scoped the same way).
    const recentError = isSingleTargetPost
      ? await prisma.postLog
          .findFirst({
            where: { scheduledPostId: t.scheduledPostId, level: "ERROR" },
            orderBy: { createdAt: "desc" },
            select: { message: true },
          })
          .catch(() => null)
      : null;

    await prisma.postLog
      .create({
        data: {
          scheduledPostId: t.scheduledPostId,
          level: "ERROR",
          message: `Recovered stuck ${platform} @${username} — was PUBLISHING with no provider post id (worker likely crashed before posting). Marked FAILED so it can be retried.`,
        },
      })
      .catch(() => {});
    touched.add(t.scheduledPostId);

    // Hard provider-credential failure (dead refresh token, invalidated/
    // revoked session)? Flag the account for reconnect (health-sweep #40) —
    // first detection wins. Best-effort: must not abort the recovery sweep.
    // No-op when there's no prior ERROR log to classify (recentError null,
    // including the multi-target-post case above) or it doesn't match a
    // hard-failure shape.
    if (recentError) {
      await stampNeedsReauthIfHardFailure(
        t.connectedAccount.id,
        recentError.message,
      ).catch((e) => {
        console.error(
          `[publish-recovery] failed to stamp needsReauthAt for account ${t.connectedAccount.id}:`,
          e instanceof Error ? e.message : e,
        );
      });
    }
  }
  return touched;
}

/**
 * Parent statuses that mean the publish job for this post is OVER. A PostTarget
 * still sitting at SCHEDULED under one of these has been left behind — nothing
 * will ever come back for it (see
 * {@link recoverScheduledTargetsUnderSettledParent}).
 *
 * PENDING_APPROVAL / SCHEDULED / PUBLISHING are deliberately absent: a
 * SCHEDULED target under any of those is the NORMAL pre-publish state.
 */
const SETTLED_PARENT_STATUSES = [
  "PUBLISHED",
  "PARTIALLY_PUBLISHED",
  "FAILED",
  "CANCELLED",
  "REJECTED",
] as const;

/**
 * Minutes a SCHEDULED target may sit under an already-settled parent before
 * this sweep resolves it. Generous relative to the parent's own status write so
 * a job that is finalising right now (parent updated, targets a beat behind) is
 * never clobbered mid-transition.
 */
export const STRANDED_SCHEDULED_TARGET_MS = 10 * 60 * 1000;

/**
 * Resolve PostTargets left at SCHEDULED under a parent that has already
 * settled — the third limbo state, and until now the only one with NO sweep at
 * all (bug C7).
 *
 * ── HOW A ROW GETS HERE ──────────────────────────────────────────────────
 * `app/api/posts/[id]/route.ts` resets a FAILED target to SCHEDULED when the
 * post is edited (so the re-armed publish job will re-attempt it), while
 * `lib/posts/retry-publish.ts` moves the PARENT to PARTIALLY_PUBLISHED on any
 * successful single-target retry — folding the still-SCHEDULED siblings into
 * "partial". worker/index.ts's finalized guard then makes the re-armed publish
 * job a no-op before it ever reaches its claim, and the target stops moving
 * forever. Neither stuck-PUBLISHING sweep can see it (both filter
 * `status: "PUBLISHING"`), `recoverOverdueScheduledPosts`'s `publishableWhere`
 * requires the PARENT to be SCHEDULED, and retry-target refuses it outright
 * ("Only FAILED targets can be retried"). Production carried two such rows
 * stranded for 27 days with nothing surfaced to the creator.
 *
 * ── THE RESOLUTION ───────────────────────────────────────────────────────
 * A SCHEDULED target has never been handed to a provider, so there is no
 * double-post hazard in settling it and no on-platform state to reconcile:
 *   - under a CANCELLED/REJECTED parent it resolves CANCELLED, because making
 *     it retryable would let one click publish content the creator had
 *     explicitly cancelled or a reviewer had rejected;
 *   - under any other settled parent it resolves FAILED, which is the status
 *     retry-target accepts — so the creator gets a working retry button
 *     instead of a row that no surface can act on.
 * Either way a PostLog says what happened, and the caller recomputes the
 * parent from the now-complete tally.
 *
 * Returns the scheduledPostIds touched so the caller can recompute them.
 */
export async function recoverScheduledTargetsUnderSettledParent(
  now: number = Date.now(),
): Promise<Set<string>> {
  const cutoff = new Date(now - STRANDED_SCHEDULED_TARGET_MS);
  const stranded = await prisma.postTarget.findMany({
    where: {
      status: "SCHEDULED",
      // The target's own quiet clock — same reasoning as the sweeps above:
      // the parent's updatedAt is not a fact about this row.
      updatedAt: { lt: cutoff },
      scheduledPost: { publishTransport: null, status: { in: [...SETTLED_PARENT_STATUSES] } },
    },
    select: {
      id: true,
      scheduledPostId: true,
      connectedAccount: { select: { platform: true, username: true } },
      scheduledPost: { select: { status: true } },
    },
    take: 50,
  });

  const touched = new Set<string>();
  if (stranded.length === 0) return touched;
  console.log(
    `[publish-recovery] scanning ${stranded.length} SCHEDULED target(s) stranded under a settled post`,
  );

  for (const t of stranded) {
    const parentStatus = t.scheduledPost.status;
    const abandoned = parentStatus === "CANCELLED" || parentStatus === "REJECTED";
    const nextStatus = abandoned ? "CANCELLED" : "FAILED";

    // Atomic claim — only flip from SCHEDULED, so a publish job that has just
    // picked this target up is never clobbered.
    const claim = await prisma.postTarget.updateMany({
      where: { id: t.id, status: "SCHEDULED", scheduledPost: { publishTransport: null } },
      data: { status: nextStatus },
    });
    if (claim.count === 0) continue;

    const platform = t.connectedAccount.platform;
    const username = t.connectedAccount.username ?? "(unknown)";
    console.warn(
      `[publish-recovery] ${platform} @${username} → ${nextStatus} (left SCHEDULED under a ${parentStatus} post — nothing was ever going to publish it)`,
    );
    await prisma.postLog
      .create({
        data: {
          scheduledPostId: t.scheduledPostId,
          level: "ERROR",
          message: abandoned
            ? `Cleared ${platform} @${username} — it was still queued while the post itself was ${parentStatus}, ` +
              `so it was never going to publish. Marked CANCELLED (it is not retryable: the post was ${parentStatus.toLowerCase()}).`
            : `Cleared ${platform} @${username} — it was still queued while the post had already finished ` +
              `publishing (${parentStatus}), so nothing was ever going to pick it up. Marked FAILED so it can be retried.`,
        },
      })
      .catch(() => {});
    touched.add(t.scheduledPostId);
  }
  return touched;
}
