/**
 * Post view-milestone congrats emails (cron 06:45 UTC — registered in
 * worker/index.ts with the safeWithCronLock + heartbeat pattern).
 *
 * Detection: `PlatformPost.viewCount` crossing a tier (5k / 10k / 50k /
 * 100k / 500k / 1M). `milestoneEmailedViews` persists the highest tier
 * already emailed; each run sends ONLY the highest newly-crossed tier per
 * post (a 3k → 60k jump gets one 50k email). Ordering per post:
 * enqueue first, then advance the column — if the update fails, the next
 * run re-selects the post and the outbox messageKey
 * (`post-milestone:{platformPostId}:{tier}`) dedupes the send.
 *
 * Defensive caps: at most MILESTONE_EMAILS_PER_RUN_CAP emails per run AND
 * at most MILESTONE_EMAILS_PER_CREATOR_CAP per creator per run (highest
 * tiers win; overflow is logged and picked up next run) so a backfilled
 * view-sync can't blast thousands at once or flood one creator's inbox.
 *
 * Opt-out: `User.emailOnPerformance` skips the email but STILL advances the
 * column, so opting back in never unleashes a backlog of stale congrats.
 *
 * Fail-soft per post; money-free (views only, never pay data).
 */
import { prisma } from "@/lib/prisma";
import { recordAlert } from "@/lib/alerts/record";
import { ALERT_CODES, ALERT_SOURCES } from "@/lib/alerts/registry";
import { enqueueEmail } from "@/lib/email/outbox";
import { buildPostMilestoneEmail } from "@/lib/email/post-milestone";
import { getPlatformPostUrl } from "@/lib/platform-display";
import { autoPingCreatorWin } from "@/lib/alerts/auto-ping";
import {
  MILESTONE_TIERS,
  selectMilestoneSends,
  type MilestoneTier,
} from "@/lib/milestones/select";

/**
 * Defensive per-run email cap — overflow is deferred to the next run.
 * 50, not 200: the 2026-06-11 incident proved a 200-email run can eat the
 * entire Resend daily quota and starve transactional email.
 */
export const MILESTONE_EMAILS_PER_RUN_CAP = 50;

const FIRST_TIER = MILESTONE_TIERS[0];
const TOP_TIER = MILESTONE_TIERS[MILESTONE_TIERS.length - 1];

export interface MilestoneRunSummary {
  /** Candidate posts scanned (>= first tier, not at the top tier yet). */
  scanned: number;
  /** Posts with a newly-crossed tier selected this run (post-cap). */
  selected: number;
  emailed: number;
  /** Outbox already had the messageKey (retry after a failed column write). */
  deduped: number;
  /** Tier crossed but the creator opted out — column advanced, no email. */
  optedOut: number;
  /** Qualifying sends beyond the cap, deferred to the next run. */
  overflow: number;
  errors: number;
}

/** Advance the highest-emailed-tier marker for one post. */
async function markTierEmailed(
  postId: string,
  tier: MilestoneTier,
): Promise<void> {
  await prisma.platformPost.update({
    where: { id: postId },
    data: { milestoneEmailedViews: tier },
  });
}

/**
 * Run one milestone sweep: lean scan → pure capped selection → per-post
 * detail load + email + column advance. Fail-soft per post.
 */
export async function runPostMilestoneEmails(
  opts: { cap?: number } = {},
): Promise<MilestoneRunSummary> {
  const cap = opts.cap ?? MILESTONE_EMAILS_PER_RUN_CAP;

  // Lean scan: every post at/above the first tier that hasn't already been
  // congratulated at the top tier. Tier arithmetic happens in the pure
  // selector — Prisma can't express "viewCount >= next tier above the
  // emailed one" without raw SQL, and this candidate set stays small.
  // connectedAccount.userId rides along so the selector can group the
  // per-creator cap without a second query.
  const candidates = await prisma.platformPost.findMany({
    where: {
      viewCount: { gte: FIRST_TIER },
      connectedAccount: { disconnectedAt: null },
      OR: [
        { milestoneEmailedViews: null },
        { milestoneEmailedViews: { lt: TOP_TIER } },
      ],
    },
    select: {
      id: true,
      viewCount: true,
      milestoneEmailedViews: true,
      connectedAccount: { select: { userId: true } },
    },
  });

  const candidateRows = candidates.map((c) => ({
    id: c.id,
    viewCount: c.viewCount,
    milestoneEmailedViews: c.milestoneEmailedViews,
    userId: c.connectedAccount.userId,
  }));
  const { selected, overflow } = selectMilestoneSends(candidateRows, cap);
  const summary: MilestoneRunSummary = {
    scanned: candidates.length,
    selected: selected.length,
    emailed: 0,
    deduped: 0,
    optedOut: 0,
    overflow,
    errors: 0,
  };
  if (overflow > 0) {
    console.warn(
      `[post-milestone-emails] cap ${cap} exceeded: ${overflow} qualifying send(s) deferred to the next run`,
    );
  }
  if (selected.length === 0) {
    console.log(
      `[post-milestone-emails] scanned=${summary.scanned} selected=0, nothing to send`,
    );
    return summary;
  }

  // Detail load for the capped set only. MONEY-FREE select.
  const rows = await prisma.platformPost.findMany({
    where: { id: { in: selected.map((s) => s.id) } },
    select: {
      id: true,
      platformPostId: true,
      platform: true,
      caption: true,
      mediaUrl: true,
      permalinkUrl: true,
      viewCount: true,
      connectedAccount: {
        select: {
          username: true,
          user: {
            select: {
              id: true,
              email: true,
              name: true,
              emailOnPerformance: true,
            },
          },
        },
      },
    },
  });
  const rowById = new Map(rows.map((r) => [r.id, r]));

  for (const send of selected) {
    const post = rowById.get(send.id);
    if (!post) continue; // deleted between the two queries
    try {
      const user = post.connectedAccount.user;
      if (!user.emailOnPerformance || !user.email) {
        // Skip the email but still advance the marker so a later opt-in
        // doesn't unleash stale congrats for long-ago milestones.
        await markTierEmailed(post.id, send.tier);
        summary.optedOut += 1;
        // The org-level WIN ping is independent of the creator's personal
        // performance-email opt-out — still celebrate the milestone in the
        // org's shared Wins channel (money-free). Dedupe rides the advanced
        // column above: this tier won't be re-selected next run.
        await pingMilestoneWin(post, user, send.tier);
        continue;
      }

      const { subject, html } = buildPostMilestoneEmail({
        tier: send.tier,
        creatorName: user.name,
        videoCard: {
          caption: post.caption,
          thumbnailUrl: post.mediaUrl,
          platform: post.platform,
          viewCount: post.viewCount,
        },
        // Stored permalink wins; an IG row without one degrades to the
        // creator's profile URL instead of a dead /reel/<numeric-id>/ (B3).
        postUrl: getPlatformPostUrl(
          post.platform,
          post.platformPostId,
          post.connectedAccount.username,
          post.permalinkUrl,
        ),
      });

      // Enqueue BEFORE advancing the column: a failed column write makes the
      // next run re-select this post, and the messageKey dedupes the send.
      const result = await enqueueEmail({
        messageKey: `post-milestone:${post.id}:${send.tier}`,
        to: user.email,
        subject,
        html,
      });
      if (result.deduped) summary.deduped += 1;
      else summary.emailed += 1;
      await markTierEmailed(post.id, send.tier);
      // Best-effort org WIN ping (money-free) — after the column advance so a
      // re-run can't re-fire it. Never throws.
      await pingMilestoneWin(post, user, send.tier);
    } catch (err) {
      summary.errors += 1;
      console.error(
        `[post-milestone-emails] post ${send.id} (tier ${send.tier}) failed:`,
        err,
      );
      await recordAlert({
        severity: "ERROR",
        source: ALERT_SOURCES.CRON_POST_MILESTONE_EMAILS,
        code: ALERT_CODES.WORKER_UNHANDLED_ERROR,
        message: `Post milestone email failed for post ${send.id} (tier ${send.tier}): ${
          err instanceof Error ? err.message : String(err)
        }`,
        error: err,
      }).catch(() => {});
    }
  }

  console.log(
    `[post-milestone-emails] scanned=${summary.scanned} selected=${summary.selected} emailed=${summary.emailed} deduped=${summary.deduped} optedOut=${summary.optedOut} overflow=${summary.overflow} errors=${summary.errors}`,
  );
  return summary;
}

/**
 * Celebrate a newly-crossed view milestone in the shared Wins channel of every
 * org the creator belongs to that auto-pings the "view-milestone" alert.
 * MONEY-FREE (tier + platform only, never pay). Best-effort — `autoPingCreatorWin`
 * never throws; this wrapper additionally guards so a bad row can't break the
 * sweep. Dedup is inherited from the advanced `milestoneEmailedViews` column
 * (the caller pings only after the tier is stamped), so a given tier pings once.
 */
async function pingMilestoneWin(
  post: {
    platform: string;
    platformPostId: string;
    permalinkUrl: string | null;
    mediaUrl: string | null;
    connectedAccount: { username: string };
  },
  user: { id: string; name: string | null },
  tier: MilestoneTier,
): Promise<void> {
  try {
    const who = user.name ?? "A creator";
    const views = tier.toLocaleString("en-US");
    // The live post URL (stored permalink wins; degrades to the creator's
    // profile for an IG row without one — B3) so the win links to the video.
    const postUrl = getPlatformPostUrl(
      post.platform,
      post.platformPostId,
      post.connectedAccount.username,
      post.permalinkUrl,
    );
    const body =
      `A post just crossed ${views} views on ${post.platform}. Nice milestone!` +
      (postUrl ? `\n\n[▶ Watch the video](${postUrl})` : "");
    await autoPingCreatorWin({
      creatorUserId: user.id,
      alertType: "view-milestone",
      title: `${who} hit ${views} views 🎉`,
      body,
      // Clickable title → the video; thumbnail preview from the synced media
      // still (IG thumbnail_url / TikTok cover / YouTube thumbnail — always an
      // image, never pay data). Both optional: a null URL/thumb just omits them.
      ...(postUrl ? { url: postUrl } : {}),
      ...(post.mediaUrl ? { imageUrl: post.mediaUrl } : {}),
    });
  } catch {
    // best-effort — a WIN ping must never break the milestone sweep
  }
}
