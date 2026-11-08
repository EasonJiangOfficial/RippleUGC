/**
 * ONE creator's manual refresh: every live account's posts and views, its
 * follower count, then the scheduled-post links and the match job.
 *
 * The loop the creator's own "Refresh" (POST /api/dashboard) has always run,
 * moved here verbatim so a community coach's refresh of one student
 * (POST /api/org/members/[creatorId]/refresh) runs the SAME code. Owner,
 * 2026-11-05: "It should just refresh all of the videos across all of the
 * accounts attached to that student. As if I were logged in as Eason and
 * refreshed my own".
 *
 * Quotas live in the callers (the dashboard's plan cap, the coach's per-student
 * window); this function never checks or spends one.
 *
 * `includeTrackingOnly`: a tracking-only (PUBLIC_HANDLE) row has no API rail,
 * so `syncPostsForAccount` reads nothing for it. When set, such a row's posts
 * come from the public-feed tick's own per-account step instead
 * (refreshOnePublicHandleAccount, mode "manual": same eligibility, login-held
 * skip, hourly gate and provider budgets). Both callers set it, so the
 * creator's own refresh and the coach's cover every attached account.
 */
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { syncPostsForAccount } from "@/lib/providers";
import type { ManualRefreshContext } from "@/lib/sync/manual-account-refresh";
import { ensureFreshAccountToken } from "@/lib/token-refresh";
import { syncFollowerCount } from "@/lib/sync/follower-sync";
import { matchQueue, matchJobId } from "@/lib/queue";
import { linkFromScheduledPosts } from "@/lib/matching/link-scheduled";
import { PUBLIC_HANDLE_PROVIDER } from "@/lib/connected-account/rails";

export interface CreatorRefreshResult {
  /** Posts written or updated, summed over every account. */
  synced: number;
  /** Accounts the loop visited. */
  accounts: number;
}

export async function refreshCreatorAccounts(
  userId: string,
  options: {
    manualContext: ManualRefreshContext;
    viewFreezeDays?: number;
    orgRefreshAt?: Date;
    /** Follower-read budget tier. A person pressed the button: interactive. */
    tier?: "interactive" | "bulk";
    /** Defaults to every live account of the user, as the dashboard reads them. */
    accountWhere?: Prisma.ConnectedAccountWhereInput;
    includeTrackingOnly?: boolean;
    /** Log label; also the source tag on tracking-only lines. */
    label?: string;
  },
): Promise<CreatorRefreshResult> {
  const label = options.label ?? "Dashboard Refresh";
  const tier = options.tier ?? "interactive";
  const postWindow = options.orgRefreshAt ? { orgRefreshAt: options.orgRefreshAt } : {};
  // Full rows — syncPostsForAccount needs provider + providerAccountId in
  // addition to the legacy direct-API fields.
  const accounts = await prisma.connectedAccount.findMany({
    where: options.accountWhere ?? { userId, disconnectedAt: null },
  });

  let totalSynced = 0;
  for (const account of accounts) {
    try {
      if (options.includeTrackingOnly && account.provider === PUBLIC_HANDLE_PROVIDER) {
        const { refreshOnePublicHandleAccount } = await import("@/lib/sync/public-handle-refresh");
        const run = await refreshOnePublicHandleAccount(account.id, {
          mode: "manual",
          source: label.toLowerCase().replace(/\s+/g, "-"),
          ...postWindow,
        });
        totalSynced += run.discovered + run.updated;
        await syncFollowerCount(account, { tier });
        continue;
      }
      // ALL platforms sync — the previous INSTAGRAM/TIKTOK filter meant the
      // user-facing refresh never pulled YouTube or Facebook history, so
      // those accounts' stats stayed frozen at whatever the one-shot
      // on-connect sync landed (often zero). syncPostsForAccount routes by
      // account.provider, so direct and POST_FOR_ME rows both work.
      // Direct tokens are refreshed first (YouTube's expire after 1 hour).
      const freshAccount = await ensureFreshAccountToken(account);
      const result = await syncPostsForAccount(freshAccount, {
        viewFreezeDays: options.viewFreezeDays,
        ...postWindow,
        manualContext: options.manualContext,
      });
      totalSynced += result.synced;
      if (options.includeTrackingOnly) {
        console.info(
          `[${label}] account=${account.id} platform=${account.platform} outcome=${result.errors ? "error" : "ok"} synced=${result.synced}`,
        );
      }
      // Audience metric: followersCount rides the same refresh trigger
      // (user-triggered → interactive budget tier). Never throws; a failed
      // fetch keeps the last-known-good value.
      await syncFollowerCount(freshAccount, { tier });
    } catch (err) {
      console.error(`[${label}] Error syncing account ${account.id}:`, err);
    }
  }

  // Link posts from scheduled posts (these are known same-video pairs)
  try {
    await linkFromScheduledPosts(userId);
  } catch (err) {
    console.error(`[${label}] Scheduled post linking failed:`, err);
  }

  // Trigger hash + caption matching for any new PlatformPost rows. The
  // worker's match-after-oauth job runs generateHashes + matchByHash;
  // hashes are cached on PlatformPostHash so it only processes posts
  // that don't yet have a hash (i.e. ones synced this refresh). Without
  // this, IG + TikTok copies of the same video remain unlinked and
  // metrics double-count.
  if (totalSynced > 0) {
    try {
      // Bucketed id (lib/queue.ts matchJobId): a static `match-user-<id>`
      // collapsed every later refresh onto the retained COMPLETED job, so a
      // second refresh never regrouped anything.
      await matchQueue.add("match-after-refresh", { userId }, { jobId: matchJobId(userId) });
    } catch (err) {
      console.error(`[${label}] match enqueue failed:`, err);
    }
  }

  return { synced: totalSynced, accounts: accounts.length };
}
