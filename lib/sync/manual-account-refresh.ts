import type { ConnectedAccount, Platform } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { hasApiRail } from "@/lib/connected-account/rails";
import { syncPostsForAccount, type SyncResult } from "@/lib/providers";
import { createBoostedFeedScraper, type BoostedFeedPlatform } from "@/lib/scrape/boosted-public-feed";
import { getSiteSettings } from "@/lib/site-settings";
import { getEffectiveAutoRefreshHour } from "@/lib/refresh-orchestrator-hour";
import { resolveViewFreezeDays } from "@/lib/view-freeze";
import {
  readBoostedFeedSyncState,
  refreshBoostedFeedAccount,
  persistBoostedFeedPage,
  type BoostedFeedSyncState,
} from "@/lib/sync/boosted-feed-refresh";
import {
  buildCompletePfmBoostedPage,
  createPfmBoostedBridgeContext,
  findPfmBoostedCounterpart,
  nativeIdentityFromBoostedPageId,
  syncPfmBoostedSource,
  type PfmBoostedBridgeContext,
} from "@/lib/sync/pfm-boosted-bridge";
import type { PfmBoostedCounterpart } from "@/lib/sync/pfm-boosted-bridge";

const PUBLIC_PLATFORMS = new Set<Platform>([
  "INSTAGRAM",
  "TIKTOK",
  "YOUTUBE",
]);

export interface ManualRefreshContext {
  /** One paid PFM feed drain per account for the whole manual request. */
  pfmSyncs: PfmBoostedBridgeContext["syncs"];
}

export function createManualRefreshContext(): ManualRefreshContext {
  return { pfmSyncs: createPfmBoostedBridgeContext().syncs };
}

export interface ManualAccountRefreshResult {
  synced: number;
  errors: number;
  source: "provider" | "provider-reuse" | "public" | "unsupported";
}

function resolvedNativeIdentity(account: ConnectedAccount): string | null {
  let state;
  try {
    state = readBoostedFeedSyncState(account.boostedFeedSyncState);
  } catch {
    return null;
  }
  if (
    !state ||
    state.platform !== account.platform ||
    state.campaignId !== account.campaignId ||
    state.handle !== account.username
  ) return null;
  return nativeIdentityFromBoostedPageId(account.platform, state.pageId);
}

function shouldPreResolveIdentity(account: ConnectedAccount): boolean {
  let state;
  try {
    state = readBoostedFeedSyncState(account.boostedFeedSyncState);
  } catch {
    // Let the exact-account helper classify a corrupt checkpoint before any
    // provider request is made.
    return false;
  }
  if (
    !state ||
    state.platform !== account.platform ||
    state.campaignId !== account.campaignId ||
    state.handle !== account.username
  ) return true;
  if (
    state.retryAfterAt &&
    Date.parse(state.retryAfterAt) > Date.now()
  ) return false;
  return nativeIdentityFromBoostedPageId(account.platform, state.pageId) === null;
}

function bridgeSyncState(
  account: ConnectedAccount,
  pageId: string | null,
  now: Date,
): BoostedFeedSyncState | null {
  try {
    const existing = readBoostedFeedSyncState(account.boostedFeedSyncState);
    if (
      existing &&
      existing.platform === account.platform &&
      existing.campaignId === account.campaignId &&
      existing.handle === account.username
    ) return existing;
  } catch {
    return null;
  }
  if (!pageId || !account.campaignId) return null;
  return {
    v: 1,
    platform: account.platform as BoostedFeedPlatform,
    campaignId: account.campaignId,
    handle: account.username,
    pageId,
    phase: "history",
    cursor: null,
    previousCursor: null,
    startDate: null,
    completedAt: null,
    nextSyncAt: now.toISOString(),
    retryAfterAt: null,
    revision: 0,
  };
}

async function matchingPfmAccount(
  account: ConnectedAccount,
  resolvedPageId?: string | null,
): Promise<PfmBoostedCounterpart | null> {
  const nativeIdentity = resolvedNativeIdentity(account) ??
    (resolvedPageId
      ? nativeIdentityFromBoostedPageId(account.platform, resolvedPageId)
      : null);
  return findPfmBoostedCounterpart(account, nativeIdentity);
}

/** Refresh one already-authorized account for an interactive/manual caller. */
async function refreshManualPrimaryAccount(
  account: ConnectedAccount,
  options: {
    context?: ManualRefreshContext;
    viewFreezeDays?: number;
  } = {},
): Promise<ManualAccountRefreshResult> {
  const context = options.context ?? createManualRefreshContext();
  if (account.disconnectedAt)
    return { synced: 0, errors: 0, source: "unsupported" };
  if (hasApiRail(account)) {
    const cached = context.pfmSyncs.has(account.id);
    const result = account.provider === "POST_FOR_ME"
      ? await syncPfmBoostedSource(
          account,
          { syncs: context.pfmSyncs },
          options.viewFreezeDays,
        )
      : await syncPostsForAccount(account, { viewFreezeDays: options.viewFreezeDays });
    return {
      synced: result.synced,
      errors: result.errors,
      source: cached ? "provider-reuse" : "provider",
    };
  }
  if (
    account.provider !== "PARTNER" ||
    !PUBLIC_PLATFORMS.has(account.platform) ||
    !account.campaignId
  ) return { synced: 0, errors: 0, source: "unsupported" };

  const campaign = await prisma.campaign.findFirst({
    where: {
      id: account.campaignId,
      userId: account.userId,
      fulfilment: "BOOSTED",
      archivedAt: null,
    },
    select: { viewFreezeDays: true },
  });
  if (!campaign)
    return { synced: 0, errors: 0, source: "unsupported" };

  const platform = account.platform as BoostedFeedPlatform;
  const scraper = createBoostedFeedScraper(platform, { maxRequests: 5 });
  let resolved: Promise<string> | null = null;
  const memoizedScraper = {
    ...scraper,
    resolve(handle: string) {
      resolved ??= scraper.resolve(handle);
      return resolved;
    },
  };
  let resolvedPageId: string | null = null;
  if (
    account.platform !== "TIKTOK" &&
    shouldPreResolveIdentity(account)
  ) {
    try {
      resolvedPageId = await memoizedScraper.resolve(account.username);
    } catch {
      // The exact-account helper below owns error classification, retry state,
      // and the response. Its memoized resolve sees this same rejection, so a
      // failed identity lookup is never billed twice.
    }
  }
  const counterpart = await matchingPfmAccount(account, resolvedPageId);
  let providerErrors = 0;
  if (counterpart) {
    if (account.platform === "TIKTOK" && counterpart.analyticsLinkProof?.kind === "linked") {
      try {
        // The target checkpoint always belongs to the target's public adapter.
        // Never persist PFM's app-scoped open id into that namespace.
        resolvedPageId = await memoizedScraper.resolve(account.username);
      } catch {
        // Leave it null. The bridge cannot persist without a target-native
        // checkpoint and falls through to the bounded public adapter below.
      }
    }
    let pfmResult: SyncResult | null = null;
    try {
      pfmResult = await syncPfmBoostedSource(
        counterpart,
        { syncs: context.pfmSyncs },
        options.viewFreezeDays,
      );
      providerErrors = pfmResult.errors;
    } catch {
      providerErrors = 1;
    }
    if (
      (account.platform !== "TIKTOK" || counterpart.analyticsLinkProof?.kind === "linked") &&
      pfmResult?.errors === 0 &&
      pfmResult.feedCoverage
    ) {
      const settings = await getSiteSettings();
      const page = await buildCompletePfmBoostedPage(
        account,
        counterpart,
        pfmResult.feedCoverage,
        account.platform,
        {
          targetFreezeDays: resolveViewFreezeDays(
            campaign.viewFreezeDays,
            settings.viewFreezeDays,
          ),
        },
      );
      const now = new Date();
      const state = bridgeSyncState(account, resolvedPageId, now);
      if (page && state) {
        try {
          const saved = await persistBoostedFeedPage({
            account: {
              platform,
              id: account.id,
              userId: account.userId,
              username: account.username,
              campaignId: account.campaignId,
              boostedFeedSyncState: account.boostedFeedSyncState,
              campaign,
            },
            expected: account.boostedFeedSyncState,
            state,
            page,
            now,
            siteFreezeDays: settings.viewFreezeDays,
            autoRefreshHour: getEffectiveAutoRefreshHour(settings),
            trustedSource: {
              id: counterpart.id,
              userId: counterpart.userId,
              platform,
              platformUserId: counterpart.platformUserId,
              providerAccountId: counterpart.providerAccountId,
              analyticsLinkProof: counterpart.analyticsLinkProof,
            },
          });
          return {
            synced: saved.discovered + saved.updated,
            errors: providerErrors,
            source: "provider-reuse",
          };
        } catch {
          // Persistence failed after a complete provider drain. Do not buy a
          // second feed that will hit the same database path.
          return { synced: 0, errors: providerErrors + 1, source: "provider-reuse" };
        }
      }
    }
    // Missing, partial, contradictory or over-budget coverage cannot prove
    // discovery is complete. The bounded public adapter remains the fallback.
  }

  const settings = await getSiteSettings();
  const result = await refreshBoostedFeedAccount({
    account: {
      platform,
      id: account.id,
      userId: account.userId,
      username: account.username,
      campaignId: account.campaignId,
      boostedFeedSyncState: account.boostedFeedSyncState,
      campaign,
    },
    scraper: memoizedScraper,
    siteFreezeDays: settings.viewFreezeDays,
    autoRefreshHour: getEffectiveAutoRefreshHour(settings),
    maxPages: 4,
    maxRequests: 5,
    force: true,
  });
  return {
    synced: result.discovered + result.updated,
    errors: providerErrors + result.errors,
    source: "public",
  };
}

/** Refresh the selected account plus its Facebook analytics sideband. The
 * sideband remains exact-account scoped even though its publishing owner is IG. */
export async function refreshManualAccount(
  account: ConnectedAccount,
  options: { context?: ManualRefreshContext; viewFreezeDays?: number } = {},
): Promise<ManualAccountRefreshResult> {
  const context = options.context ?? createManualRefreshContext();
  const eligibleFacebook = account.platform === "INSTAGRAM" && account.provider === "PARTNER" && !!account.campaignId && !!account.boostedFacebookScrapeUrl && !account.disconnectedAt;
  const facebookPromise = eligibleFacebook
    ? import("@/lib/sync/boosted-facebook-refresh").then(({ refreshBoostedFacebookAccount }) => refreshBoostedFacebookAccount(
        { userId: account.userId, accountId: account.id },
        { pfmContext: { syncs: context.pfmSyncs } },
      ))
    : null;
  const [primaryResult, facebookResult] = await Promise.allSettled([
    refreshManualPrimaryAccount(account, { ...options, context }),
    facebookPromise ?? Promise.resolve(null),
  ]);
  const primary = primaryResult.status === "fulfilled" ? primaryResult.value : { synced: 0, errors: 1, source: "unsupported" as const };
  if (!eligibleFacebook || facebookResult.status === "fulfilled" && facebookResult.value === null) return primary;
  if (facebookResult.status === "rejected") return { ...primary, errors: primary.errors + 1 };
  const facebook = facebookResult.value;
  if (!facebook) return primary;
  return { ...primary, synced: primary.synced + facebook.discovered + facebook.updated, errors: primary.errors + facebook.errors };
}
