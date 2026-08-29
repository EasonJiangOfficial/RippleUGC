/**
 * POST /api/tutorial/cleanup — Remove all tutorial demo data for the current user.
 *
 * LEGACY JANITOR. The old simulated demo tour (its seed/fake-post routes are
 * gone — replaced by the real first-campaign wizard at /onboarding) left
 * seeded "[Tutorial] " rows on accounts that were mid-demo when it was
 * removed. The wizard fires this route on finish to purge them; it is a
 * no-op for everyone else.
 *
 * Finds all records with the "[Tutorial] " prefix and deletes them.
 * The user's real campaign is preserved — only fake accounts, videos, posts,
 * and platform posts are removed.
 * Safe to call multiple times (idempotent).
 */
import { NextResponse } from "next/server";
import { requireSession } from "@/lib/session";
import { prisma } from "@/lib/prisma";
import { routeHandler } from "@/lib/api/json-boundary";
import {
  LIVE_PARENT_POST_STATUSES,
  LIVE_POST_TARGET_STATUSES,
} from "@/lib/posts/live-publication";
import { premiumPostChargeState, SCHEDULED_POST_REF_TYPE } from "@/lib/scheduling/hooks";
import { refundCredits } from "@/lib/credits/refund";

const TUTORIAL_PREFIX = "[Tutorial] ";

async function postHandler() {
  const { userId, error } = await requireSession();
  if (error) return error;

  // Find tutorial connected accounts (fake ones)
  const tutorialAccounts = await prisma.connectedAccount.findMany({
    where: { userId: userId!, username: { startsWith: TUTORIAL_PREFIX } },
    select: { id: true },
  });
  const accountIds = tutorialAccounts.map((a) => a.id);

  // Find tutorial videos (fake ones)
  const tutorialVideos = await prisma.video.findMany({
    where: { userId: userId!, filename: { startsWith: TUTORIAL_PREFIX } },
    select: { id: true },
  });
  const tutorialVideoIds = tutorialVideos.map((v) => v.id);

  // ⛔ NEVER TOUCH A POST THAT WENT OUT — *OR IS GOING OUT RIGHT NOW*.
  //
  // Both prefixes this janitor matches on are USER-CONTROLLED: `description` is
  // the creator's caption and `filename` is whatever they named the upload
  // (`POST /api/videos/presign` takes a bare `z.string().min(1)`; nothing
  // anywhere guards the "[Tutorial] " prefix on `Video.filename`). So the
  // *creator* chooses which of their own rows this route's `deleteMany` sees,
  // and the route has no rate limit and is documented idempotent — /onboarding
  // fires it fire-and-forget on every finish.
  //
  // ⚠️ 2026-08-28 — SETTLED-ONLY WAS NOT ENOUGH, THE SAME WAY IT WAS NOT ENOUGH
  // FOR `DELETE /api/videos`. This guard used to exclude only
  // TRIAL_COUNTED_POST_STATUSES (PUBLISHED / PARTIALLY_PUBLISHED). `PUBLISHING`
  // is deliberately absent from that set (it is shared with the trial meter and
  // lib/pay-cycle-service.ts — see lib/posts/live-publication.ts), and a post
  // sits at PUBLISHING for the WHOLE fan-out while the worker uploads to each
  // platform. Poll this route during that window and the video row was hard
  // deleted, the Cascade took the ScheduledPost and every PostTarget with it,
  // and the platform post STILL went live — published for real, with no record
  // on our side and no trial slot spent. The allowance is a live COUNT of rows,
  // so that is unbounded free posting, self-serve, on a $0 account.
  //
  // So ask the DELETE question, not the meter question, and ask it about every
  // row this call could destroy — directly (caption prefix) or by CASCADE
  // (`ScheduledPost.video` is `onDelete: Cascade`). Same predicate
  // `DELETE /api/posts/[id]`'s locked cancel gate uses to 409.
  const candidatePosts = await prisma.scheduledPost.findMany({
    where: {
      userId: userId!,
      OR: [
        { description: { startsWith: TUTORIAL_PREFIX } },
        ...(tutorialVideoIds.length > 0
          ? [{ videoId: { in: tutorialVideoIds } }]
          : []),
      ],
    },
    select: { id: true, videoId: true, status: true, description: true },
  });

  // The parent's status is a LAGGING SUMMARY, so a live TARGET is asked about
  // separately — the retry-target path flips one target to PUBLISHING while the
  // parent still reads FAILED.
  const livePostIds = new Set(
    candidatePosts.length === 0
      ? []
      : (
          await prisma.postTarget.findMany({
            where: {
              scheduledPostId: { in: candidatePosts.map((p) => p.id) },
              status: { in: [...LIVE_POST_TARGET_STATUSES] },
            },
            select: { scheduledPostId: true },
          })
        ).map((t) => t.scheduledPostId),
  );
  const isLive = (p: (typeof candidatePosts)[number]) =>
    LIVE_PARENT_POST_STATUSES.includes(p.status) || livePostIds.has(p.id);

  // A video is off-limits if ANY post on it is live/in-flight — one video can
  // carry several posts, and the cascade does not care which one we meant.
  const protectedVideoIds = new Set(
    candidatePosts.filter(isLive).map((p) => p.videoId),
  );
  const videoIds = tutorialVideoIds.filter((id) => !protectedVideoIds.has(id));

  // Find tutorial posts (by description prefix), minus the untouchable ones.
  const postIds = candidatePosts
    .filter((p) => p.description.startsWith(TUTORIAL_PREFIX) && !isLive(p))
    .map((p) => p.id);

  // ⛳ REFUND BEFORE DELETE (MONEY, 2026-08-14). A tutorial row can carry a
  // real PREMIUM_POST charge if it slipped past `POST /api/posts`'s door
  // before that door gained its own tutorial-prefix guard (belt-and-braces:
  // see the sibling fix + `tutorial-prefix-post-door.test.ts`), or from any
  // future door this file's own header warns might exist. Deleting a paid
  // row outright turned "charged, no rail" into "charged, then deleted, no
  // refund" — same money, a third door.
  //
  // `premiumPostChargeState` reads the SAME NET ledger position
  // (Σ DEBIT − Σ REFUND) the PATCH charge gate and its settlement receipt
  // use (lib/scheduling/hooks.ts) — never a "was a key claimed" check, which
  // would miss a row that was charged, refunded, then re-charged. An unpaid
  // row (the overwhelming common case — nothing mints a NEW "[Tutorial] "
  // row today) costs nothing extra: `refundCredits` no-ops when nothing is
  // refundable, and no CreditAccount is created for a user who never had one.
  //
  // This route is documented idempotent (`app/onboarding/page.tsx` fires it
  // fire-and-forget on every finish), and so is the refund it now issues:
  // `refundCredits` is bounded by Σ DEBIT for the `(SCHEDULED_POST, postId)`
  // reference, so a retry — even one that somehow re-reached an
  // already-deleted post's id — can never refund twice.
  for (const postId of postIds) {
    const { paid, idempotencyKey } = await premiumPostChargeState(userId!, postId, prisma);
    if (!paid) continue;
    await refundCredits({
      userId: userId!,
      refType: SCHEDULED_POST_REF_TYPE,
      refId: postId,
      // Distinct from the DEBIT's key (claimed on the ledger forever) and
      // from the unplaceable-post refund's `:unplaceable-refund` suffix —
      // still a pure function of the ledger, so a retry is a no-op duplicate.
      idempotencyKey: `${idempotencyKey}:tutorial-cleanup-refund`,
      memo: "Refund: tutorial demo post removed by cleanup janitor",
    });
  }

  // Delete in order respecting foreign keys (most dependent first)

  // Delete platform posts for tutorial accounts
  if (accountIds.length > 0) {
    await prisma.platformPost.deleteMany({
      where: {
        connectedAccountId: { in: accountIds },
        platformPostId: { startsWith: "tutorial_" },
      },
    });
  }

  // Delete scheduled posts (cascades to PostTarget, PostLog, etc.)
  if (postIds.length > 0) {
    await prisma.scheduledPost.deleteMany({
      where: { id: { in: postIds } },
    });
  }

  // Delete videos
  if (videoIds.length > 0) {
    await prisma.video.deleteMany({
      where: { id: { in: videoIds } },
    });
  }

  // Delete connected accounts (fake tutorial ones only)
  if (accountIds.length > 0) {
    await prisma.connectedAccount.deleteMany({
      where: { id: { in: accountIds } },
    });
  }

  // NOTE: We do NOT delete the user's campaign — it's their real campaign.
  // Only the fake data seeded into it is removed.

  // Mark onboarding as complete so user is never redirected back to tutorial
  await prisma.user.update({
    where: { id: userId! },
    data: { onboardingCompleted: true },
  }).catch(() => {});

  return NextResponse.json({
    success: true,
    deleted: {
      accounts: accountIds.length,
      videos: videoIds.length,
      posts: postIds.length,
    },
  });
}

export const POST = routeHandler("tutorial/cleanup POST", postHandler);
