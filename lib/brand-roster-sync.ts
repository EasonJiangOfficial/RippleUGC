/**
 * Shared brand-roster view sync — re-syncs videos + view metrics for every
 * creator account on a brand's campaign, then links + enqueues cross-platform
 * matching for affected creators.
 *
 * Used by BOTH the manual brand refresh route (POST /api/brand/refresh, which
 * owns the daily rate-limit) and the payday auto-refresh cron (which runs the
 * morning a cycle is due so payouts close on fresh numbers). No rate-limit or
 * cap policy lives here — callers own that.
 */
import type { ConnectedAccount } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { getSiteSettings } from "@/lib/site-settings";
import { syncPostsForAccount } from "@/lib/providers";
import { ensureFreshAccountToken } from "@/lib/token-refresh";
import { syncFollowerCount } from "@/lib/sync/follower-sync";
import { linkFromScheduledPosts } from "@/lib/matching/link-scheduled";
import { matchQueue, matchJobId } from "@/lib/queue";
import { enqueueFreshMatch } from "@/lib/matching/after-refresh";
import { formatHandle } from "@/lib/platform-display";
import { PUBLIC_HANDLE_PROVIDER } from "@/lib/connected-account/rails";
import { createManualRefreshContext } from "@/lib/sync/manual-account-refresh";

/**
 * Hard ceiling on accounts synced for one brand in a single sweep — a backstop
 * so a brand with an unusually large roster can't run past budget. Exceeding it
 * is logged (never silently truncated); realistic brands stay well under.
 */
export const MAX_ACCOUNTS_PER_BRAND_SYNC = 200;

export interface BrandRosterSyncResult {
  synced: number;
  accountsSynced: number;
  creatorsAffected: number;
  syncErrors: string[];
  matchJobIds: string[];
}

/** Human label for sync error messages, covering every platform. */
export function platformLabel(platform: string): string {
  if (platform === "INSTAGRAM") return "Instagram";
  if (platform === "TIKTOK") return "TikTok";
  if (platform === "YOUTUBE") return "YouTube";
  if (platform === "FACEBOOK") return "Facebook";
  return platform;
}

/**
 * Resolve the creator accounts attached to `brandId`'s campaign — the exact
 * post set the brand dashboard + pay cycles aggregate
 * (`connectedAccount.campaign.brandId === brandId`). A creator's accounts on
 * another brand's campaign are excluded.
 */
export async function resolveBrandRosterAccounts(
  brandId: string,
): Promise<ConnectedAccount[]> {
  const memberships = await prisma.brandMembership.findMany({
    where: { brandId },
    select: { creatorId: true },
  });
  const creatorIds = memberships.map((m) => m.creatorId);
  if (creatorIds.length === 0) return [];
  return prisma.connectedAccount.findMany({
    where: {
      userId: { in: creatorIds },
      disconnectedAt: null,
      campaign: { brandId },
    },
  });
}

/**
 * Sync every creator account on `brandId`'s campaign, then link + enqueue
 * cross-platform matching for affected creators. Returns counts + per-account
 * error strings; never throws.
 *
 * `opts.accounts` lets a caller that already resolved the roster (the manual
 * refresh route, which needs the count for its pre-claim empty-check) pass it
 * in so we don't re-query; the cron omits it and we resolve here.
 */
export async function syncBrandRoster(
  brandId: string,
  opts: {
    accounts?: ConnectedAccount[];
    manual?: boolean;
    orgRefreshAt?: Date;
    includeTrackingOnly?: boolean;
  } = {},
): Promise<BrandRosterSyncResult> {
  const accounts =
    opts.accounts ?? (await resolveBrandRosterAccounts(brandId));

  if (accounts.length === 0) {
    return { synced: 0, accountsSynced: 0, creatorsAffected: 0, syncErrors: [], matchJobIds: [] };
  }

  const settings = await getSiteSettings();
  const toSync = accounts.slice(0, MAX_ACCOUNTS_PER_BRAND_SYNC);
  if (accounts.length > MAX_ACCOUNTS_PER_BRAND_SYNC) {
    console.warn(
      `[BrandRosterSync] brand ${brandId}: ${accounts.length} accounts exceed the ${MAX_ACCOUNTS_PER_BRAND_SYNC}/sweep cap — syncing the first ${MAX_ACCOUNTS_PER_BRAND_SYNC}.`,
    );
  }

  let totalSynced = 0;
  const syncErrors: string[] = [];
  const affectedCreators = new Set<string>();
  const manualContext = opts.manual ? createManualRefreshContext() : undefined;
  const postWindow = opts.orgRefreshAt ? { orgRefreshAt: opts.orgRefreshAt } : {};

  for (const account of toSync) {
    const label = `${platformLabel(account.platform)} ${formatHandle(account.username)}`;

    if (opts.includeTrackingOnly && account.provider === PUBLIC_HANDLE_PROVIDER) {
      try {
        const { refreshOnePublicHandleAccount } = await import("@/lib/sync/public-handle-refresh");
        const result = await refreshOnePublicHandleAccount(account.id, {
          mode: "manual",
          source: "community-refresh",
          ...postWindow,
        });
        const synced = result.discovered + result.updated;
        totalSynced += synced;
        if (synced > 0) affectedCreators.add(account.userId);
        if (["not-found", "config", "budget", "rate-limited"].includes(result.outcome) || result.outcome.startsWith("error:")) {
          syncErrors.push(`${label}: ${result.outcome}`);
        }
        await syncFollowerCount(account, { tier: "interactive" });
      } catch (err) {
        syncErrors.push(`${label}: ${err instanceof Error ? err.message : "Unknown error"}`);
      }
      continue;
    }

    // POST_FOR_ME accounts auto-refresh through PFM (tokenExpiresAt null);
    // direct-provider tokens are refreshed when stale.
    let freshAccount = account;
    try {
      freshAccount = await ensureFreshAccountToken(account);
    } catch {
      syncErrors.push(`${label}: token expired, creator must reconnect`);
      continue;
    }

    try {
      const result = await syncPostsForAccount(freshAccount, {
        viewFreezeDays: settings.viewFreezeDays,
        ...postWindow,
        ...(manualContext ? { manualContext } : {}),
      });
      totalSynced += result.synced;
      if (result.synced > 0) affectedCreators.add(account.userId);
      if (result.errors > 0) {
        syncErrors.push(`${label}: ${result.errors} sync errors`);
      }
      // Audience metric rides the same sync; never throws (keeps last-known-good).
      await syncFollowerCount(freshAccount, { tier: "interactive" });
    } catch (err: unknown) {
      const isAxiosLike = (
        e: unknown,
      ): e is { response?: { data?: { error?: { message?: string } } } } =>
        typeof e === "object" && e !== null && "response" in e;
      const msg = isAxiosLike(err)
        ? (err.response?.data?.error?.message ??
          (err instanceof Error ? err.message : "Unknown error"))
        : err instanceof Error
          ? err.message
          : "Unknown error";
      syncErrors.push(`${label}: ${msg}`);
      console.error(
        `[BrandRosterSync] Error syncing account ${account.id} (${label}):`,
        err,
      );
    }
  }

  // Manual refreshes match every visited creator, including zero-post syncs.
  const matchJobIds: string[] = [];
  const creatorsToMatch = opts.manual
    ? new Set(toSync.map((account) => account.userId))
    : affectedCreators;
  for (const creatorId of creatorsToMatch) {
    try {
      await linkFromScheduledPosts(creatorId);
    } catch (err) {
      console.error(
        `[BrandRosterSync] Scheduled-post linking failed for ${creatorId}:`,
        err,
      );
    }
    if (opts.manual) {
      const id = await enqueueFreshMatch(creatorId, "match-after-brand-refresh");
      if (id) matchJobIds.push(id);
      continue;
    }
    try {
      const id = matchJobId(creatorId);
      await matchQueue.add(
        "match-after-brand-refresh",
        { userId: creatorId },
        { jobId: id },
      );
      matchJobIds.push(id);
    } catch (err) {
      console.error(
        `[BrandRosterSync] match enqueue failed for ${creatorId}:`,
        err,
      );
    }
  }

  return {
    synced: totalSynced,
    accountsSynced: toSync.length,
    creatorsAffected: affectedCreators.size,
    syncErrors,
    matchJobIds,
  };
}
