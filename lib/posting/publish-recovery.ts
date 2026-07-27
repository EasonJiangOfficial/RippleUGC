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
import { prisma } from "@/lib/prisma";
import { getPostForMePublishStatus } from "@/lib/providers/post-for-me";
import {
  stampNeedsReauthIfHardFailure,
  clearNeedsReauth,
} from "@/lib/posts/needs-reauth";

/**
 * Settle a single PUBLISHING target that has a providerPostId, by asking PFM
 * the authoritative outcome. Returns "pending" when PFM hasn't settled it yet
 * (leave alone, try again next tick) and "error" when the atomic claim was
 * lost to a concurrent recovery tick or the PFM lookup itself threw.
 */
export async function recoverStuckPublishingTarget(t: {
  id: string;
  providerPostId: string;
  providerAccountId: string | null;
  connectedAccountId: string;
  scheduledPostId: string;
  platform: string;
  username: string;
}): Promise<"published" | "failed" | "pending" | "error"> {
  try {
    // Pass providerAccountId so a BATCHED post (N targets share one
    // providerPostId) resolves THIS target's result by social_account_id.
    const result = await getPostForMePublishStatus(
      t.providerPostId,
      t.providerAccountId ?? undefined,
    );
    if (result.status === "pending") return "pending";

    if (result.status === "published") {
      // Atomic claim — only flip from PUBLISHING so concurrent recovery
      // ticks can't both write the same row.
      const claim = await prisma.postTarget.updateMany({
        where: { id: t.id, status: "PUBLISHING" },
        data: {
          status: "PUBLISHED",
          platformPostId: result.platformPostId,
          publishedAt: new Date(),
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
      where: { id: t.id, status: "PUBLISHING" },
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
const STUCK_NULL_PROVIDER_RECOVERY_MS = 10 * 60 * 1000;

/**
 * Recover targets stuck in PUBLISHING with a NULL providerPostId. Unlike the
 * providerPostId-present path (which asks PFM the real outcome), these have no
 * id to query: the worker died before recording one, so nothing was confirmed
 * live. The safe, retry-friendly resolution is FAILED. Returns the set of
 * scheduledPostIds touched so the caller can recompute parent post status.
 */
export async function recoverStuckPublishingTargetsWithoutProviderId(): Promise<
  Set<string>
> {
  const cutoff = new Date(Date.now() - STUCK_NULL_PROVIDER_RECOVERY_MS);
  const stuck = await prisma.postTarget.findMany({
    where: {
      status: "PUBLISHING",
      providerPostId: null,
      scheduledPost: {
        updatedAt: { lt: cutoff, gt: new Date(Date.now() - 24 * 60 * 60 * 1000) },
      },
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
      where: { id: t.id, status: "PUBLISHING", providerPostId: null },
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
