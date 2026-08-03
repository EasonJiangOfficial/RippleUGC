/**
 * The side effects that must run ONCE a ScheduledPost reaches a settled
 * publish outcome: cross-platform auto-linking, and the creator-facing
 * email + in-app notification.
 *
 * ── WHY THIS IS SHARED (bug C8) ──────────────────────────────────────────
 * These effects used to live inline at the end of worker/index.ts's publish
 * job, which meant they only ever ran on the tick that finished the job. Once
 * `derivePublishStatus` was fixed to report PUBLISHING while ANY target is
 * still in flight (see lib/posts/publish-summary.ts), that tick STOPS being
 * the settling tick for a post whose last target is deferred to the
 * reconciliation cron — the post settles later, inside
 * `recomputeScheduledPostStatusAfterRecovery`. Leaving the effects behind in
 * the worker would have traded the old bug (a premature FAILURE email on a
 * post that was still publishing) for a new one (NO email at all once it
 * finished). So the recovery recompute calls this too, and it is the same
 * code — not a second copy that can drift.
 *
 * It also closes a hole that predates that change: a post with zero live
 * targets and one deferred target already resolved to PUBLISHING, so when the
 * recovery cron later settled that target to FAILED the creator was never
 * told the post had failed. The recompute now notifies.
 *
 * ── IDEMPOTENCY ──────────────────────────────────────────────────────────
 * Safe to call more than once for the same post:
 *   - emails go through the outbox `messageKey` (`post-success:<id>` /
 *     `post-failure:<id>`), which collapses repeats (lib/notifications.ts);
 *   - the in-app rows pass a `dedupeKey` (`post-published:<id>` /
 *     `post-failed:<id>`) so Notification.dedupeKey's unique index turns a
 *     repeat into a no-op (lib/notification-service.ts);
 *   - `linkFromScheduledPosts` is itself idempotent (it upserts links).
 * The success and failure keys are DISTINCT, so a post that was reported
 * failed and then genuinely finished publishing still gets its correction.
 *
 * Pure lib module (prisma + sibling lib helpers only) — the worker imports
 * lib, lib never imports worker.
 */
import { prisma } from "@/lib/prisma";
import {
  sendFailureEmail,
  sendPostSuccessEmail,
  type TargetSummary,
} from "@/lib/notifications";
import {
  notifyPostPublished,
  notifyPostFailed,
} from "@/lib/notification-service";
import { linkFromScheduledPosts } from "@/lib/matching/link-scheduled";
import type { FinalPostStatus } from "@/lib/posts/publish-summary";

/**
 * Only these four platforms get a deep-link in the email — anything else
 * (PFM provider-only rows, future platforms) is skipped so we never ship an
 * unknown @username/platform to Resend.
 */
const EMAILABLE_PLATFORMS = ["INSTAGRAM", "TIKTOK", "YOUTUBE", "FACEBOOK"];

/**
 * Run the post-settlement effects for `scheduledPostId`, whose status has
 * ALREADY been written as `finalStatus`.
 *
 * A PUBLISHING `finalStatus` is a no-op by design: the post has not settled,
 * so nothing is linked and nothing is emailed. Whoever settles it later calls
 * this again.
 *
 * Never throws — a failure here must not poison a publish job or a recovery
 * tick, because the post row is already committed by the time we are called.
 */
export async function runPublishOutcomeEffects(
  scheduledPostId: string,
  finalStatus: FinalPostStatus,
): Promise<void> {
  if (finalStatus === "PUBLISHING") return;

  try {
    const post = await prisma.scheduledPost.findUnique({
      where: { id: scheduledPostId },
      select: {
        userId: true,
        user: {
          select: {
            email: true,
            name: true,
            emailOnPostFailure: true,
            emailOnPostSuccess: true,
          },
        },
        targets: {
          select: {
            id: true,
            status: true,
            platformPostId: true,
            connectedAccount: {
              select: { platform: true, username: true, provider: true },
            },
          },
        },
      },
    });
    if (!post) return;

    const publishedTargets = post.targets.filter(
      (t) => t.status === "PUBLISHED",
    ).length;

    // Auto-link the PlatformPosts from this publish. A partial publish still
    // links the targets that DID go live. Guarded at 2+ live targets — a
    // single-platform post has nothing to unify.
    if (
      (finalStatus === "PUBLISHED" || finalStatus === "PARTIALLY_PUBLISHED") &&
      publishedTargets >= 2
    ) {
      await linkFromScheduledPosts(post.userId, scheduledPostId).catch((e) =>
        console.error("[publish-effects] Failed to auto-link published posts:", e),
      );

      // For PFM accounts the PlatformPost rows only exist once the PFM feed
      // sync pulls them — which has NOT run yet, so the call above silently
      // links nothing for PFM targets. Enqueue a match job: the match worker
      // syncs feeds first, so the posts get unified once the feed surfaces
      // them instead of waiting for the next daily cron.
      if (
        post.targets.some((t) => t.connectedAccount.provider === "POST_FOR_ME")
      ) {
        try {
          const { matchQueue, matchJobId } = await import("@/lib/queue");
          await matchQueue.add(
            "match-after-publish",
            { userId: post.userId },
            { jobId: matchJobId(post.userId) },
          );
        } catch (e) {
          console.error(
            "[publish-effects] Failed to enqueue post-publish match job:",
            e,
          );
        }
      }
    }

    // The email breakdown is built from the CURRENT target rows so it reflects
    // the final committed state, including targets settled by a prior run or
    // by the recovery cron.
    if (!post.user?.email) return;
    const targetSummaries: TargetSummary[] = post.targets
      .filter((t) => EMAILABLE_PLATFORMS.includes(t.connectedAccount.platform))
      .map((t) => ({
        platform: t.connectedAccount.platform as TargetSummary["platform"],
        username: t.connectedAccount.username,
        status: t.status as TargetSummary["status"],
        platformPostId: t.platformPostId,
        // Powers the one-click "Retry this post" link in the failure email.
        targetId: t.id,
      }));
    const firstName = post.user.name?.split(" ")[0] ?? null;

    // Failure path — PARTIALLY_PUBLISHED also counts as "had an issue". Both
    // are now only reachable with a FULLY SETTLED target tally, so this can no
    // longer fire on a post that is still publishing.
    if (
      (finalStatus === "FAILED" || finalStatus === "PARTIALLY_PUBLISHED") &&
      post.user.emailOnPostFailure
    ) {
      await sendFailureEmail(
        post.user.email,
        scheduledPostId,
        targetSummaries,
        { firstName, userId: post.userId },
      ).catch((e) =>
        console.error("[publish-effects] Failed to enqueue failure email:", e),
      );
    }

    // Success path — every target live, user opted in.
    if (finalStatus === "PUBLISHED" && post.user.emailOnPostSuccess) {
      await sendPostSuccessEmail(
        post.user.email,
        scheduledPostId,
        targetSummaries,
        { firstName, userId: post.userId },
      ).catch((e) =>
        console.error("[publish-effects] Failed to send success email:", e),
      );
    }

    // In-app Notification Center entries — independent of the email opt-ins
    // above, so the bell + sound/OS alert always reflect published vs failed.
    if (finalStatus === "PUBLISHED") {
      await notifyPostPublished({
        userId: post.userId,
        postId: scheduledPostId,
        dedupeKey: `post-published:${scheduledPostId}`,
      }).catch((e) =>
        console.error("[publish-effects] published notification failed:", e),
      );
    } else if (
      finalStatus === "FAILED" ||
      finalStatus === "PARTIALLY_PUBLISHED"
    ) {
      await notifyPostFailed({
        userId: post.userId,
        postId: scheduledPostId,
        partial: finalStatus === "PARTIALLY_PUBLISHED",
        dedupeKey: `post-failed:${scheduledPostId}`,
      }).catch((e) =>
        console.error("[publish-effects] failure notification failed:", e),
      );
    }
  } catch (e) {
    // A bug here must never poison the publish job or the recovery tick — the
    // post row is already committed at this point.
    console.error(
      `[publish-effects] post-settlement effects failed for ${scheduledPostId}:`,
      e instanceof Error ? e.message : e,
    );
  }
}
