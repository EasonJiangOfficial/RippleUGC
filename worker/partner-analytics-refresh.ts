/**
 * Partner-managed handle metrics refresh.
 *
 * Structural copy of `worker/facebook-metrics-refresh.ts`: select stale
 * PlatformPost rows, call a scraper (here: the partner API), write under a
 * no-overwrite / never-write-0 guard, snapshot when views move, skip with
 * `skipped-no-token` when the env is unset.
 *
 * ── The per-deal view-freeze window ────────────────────────────────────────
 * Since 2026-09-03 this job applies the SAME live window every other refresh
 * path uses — `resolveViewFreezeDays(Campaign.viewFreezeDays,
 * SiteSettings.viewFreezeDays)`, default 14 — in `collectAccountGroups`. It
 * had only ever READ the `viewsFrozen` flag, and nothing stamps that flag for
 * a partner-managed post (`syncPostsForAccount` returns early for a handle
 * with no API rail, so the sync paths that stamp it never see these rows), so
 * a boosted post took view updates forever, well past its deal's window.
 *
 * Callers: worker/index.ts (6-hourly enrich cron). Tests: worker/__tests__/partner-analytics-refresh.test.ts.
 * No schema. User: "Build partner scrape refresh + permalink passthrough on writeback."
 */
import { differenceInDays } from "date-fns";
import { prisma } from "@/lib/prisma";
import { getSiteSettings } from "@/lib/site-settings";
import { resolveViewFreezeDays } from "@/lib/view-freeze";
import { recordAlert } from "@/lib/alerts/record";
import { ALERT_CODES, ALERT_SOURCES } from "@/lib/alerts/registry";
import { appendViewSnapshot } from "@/lib/analytics/view-snapshots";
import { fetchPartnerAnalytics } from "@/lib/partner-analytics/client";
import { getPartnerAnalyticsConfig } from "@/lib/partner-analytics/config";
import { systemAttributionKey } from "@/lib/usage/attribution";
import { meterUsage } from "@/lib/usage/meter";
import {
  PartnerAnalyticsCircuitOpenError,
  PartnerAnalyticsConfigError,
  PartnerAnalyticsRateLimitError,
  PartnerAnalyticsTransientError,
} from "@/lib/partner-analytics/errors";
import {
  buildPartnerMetricsUpdate,
  matchPartnerPostToRow,
  partnerHandleFromAccount,
} from "@/lib/partner-analytics/metrics";
import type {
  PartnerAnalyticsAccountRequest,
  PartnerAnalyticsResponse,
} from "@/lib/partner-analytics/types";

const PARTNER_METRICS_STALE_MS = 5 * 60 * 60 * 1000;
export const PARTNER_HANDLE_MISS_THRESHOLD = 3;

export interface PartnerAnalyticsRefreshResult {
  status: "ok" | "skipped-no-token";
  accountsConsidered: number;
  postsMatched: number;
  postsUpdated: number;
  errors: number;
}

export type PartnerAnalyticsFetch = (args: {
  config: { apiUrl: string; apiToken: string };
  accounts: PartnerAnalyticsAccountRequest[];
}) => Promise<PartnerAnalyticsResponse>;

const handleMissCounts = new Map<string, number>();
let rateLimitSeen = false;

export function resetPartnerHandleMissCounts(): void {
  handleMissCounts.clear();
  rateLimitSeen = false;
}

function emptyResult(
  status: PartnerAnalyticsRefreshResult["status"],
): PartnerAnalyticsRefreshResult {
  return {
    status,
    accountsConsidered: 0,
    postsMatched: 0,
    postsUpdated: 0,
    errors: 0,
  };
}

function normalizeHandle(handle: string): string {
  return handle.trim().toLowerCase().replace(/^@/, "");
}

function partnerResultKey(handle: string, platform: string): string {
  return `${normalizeHandle(handle)}::${platform.trim().toUpperCase()}`;
}

function creatorLabel(user: { name: string | null; email: string }): string {
  const name = user.name?.trim();
  if (name && name.length > 0) return name;
  return user.email;
}

interface AccountGroup {
  accountId: string;
  handle: string;
  platform: string;
  creatorName: string;
  campaignName: string;
  posts: {
    id: string;
    platformPostId: string;
    permalinkUrl: string | null;
    viewCount: number;
    likeCount: number;
    commentCount: number;
  }[];
}

async function collectAccountGroups(): Promise<AccountGroup[]> {
  const stale = new Date(Date.now() - PARTNER_METRICS_STALE_MS);
  const posts = await prisma.platformPost.findMany({
    where: {
      viewsFrozen: false,
      markedIrrelevantAt: null,
      excludeFromEarnings: false,
      OR: [{ viewsSyncedAt: null }, { viewsSyncedAt: { lt: stale } }],
      connectedAccount: {
        disconnectedAt: null,
        OR: [
          { provider: "PARTNER" },
          { platformUserId: { startsWith: "partner:" } },
        ],
      },
    },
    select: {
      id: true,
      platformPostId: true,
      permalinkUrl: true,
      viewCount: true,
      likeCount: true,
      commentCount: true,
      postedAt: true,
      connectedAccountId: true,
      connectedAccount: {
        select: {
          id: true,
          username: true,
          platform: true,
          platformUserId: true,
          provider: true,
          user: { select: { name: true, email: true } },
          campaign: { select: { id: true, name: true, viewFreezeDays: true } },
        },
      },
    },
    orderBy: { viewsSyncedAt: { sort: "asc", nulls: "first" } },
  });

  // ── The per-deal view-freeze window (owner, 2026-09-03) ─────────────────
  // `viewsFrozen: false` in the WHERE above is only the FLAG. Nothing stamps
  // that flag for a partner-managed post: `syncPostsForAccount` returns early
  // for a no-API-rail handle, so the sync paths that DO stamp it
  // (lib/sync/{instagram,tiktok,youtube}-sync.ts, lib/providers/post-for-me.ts)
  // never see these rows. Before this block a boosted IG/TikTok post kept
  // taking view updates forever, long past the window its deal had set —
  // exactly the earnings drift the window exists to stop.
  //
  // Same LIVE rule as everywhere else, no local copy:
  //   differenceInDays(now, postedAt) > resolveViewFreezeDays(campaign, site)
  const siteFreezeDays = (await getSiteSettings()).viewFreezeDays;
  const now = new Date();
  const newlyFrozen: string[] = [];

  const byAccount = new Map<string, AccountGroup>();
  for (const post of posts) {
    const account = post.connectedAccount;
    const freezeDays = resolveViewFreezeDays(
      account.campaign?.viewFreezeDays ?? null,
      siteFreezeDays,
    );
    if (differenceInDays(now, post.postedAt) > freezeDays) {
      // Derived, never asserted: the row has left its deal's window, so its
      // stored count is final. Stamp the flag so every other surface
      // (earnings, the deal-page drift banner, the next run's WHERE) agrees,
      // and drop it from this run.
      newlyFrozen.push(post.id);
      continue;
    }
    let group = byAccount.get(account.id);
    if (!group) {
      group = {
        accountId: account.id,
        handle: partnerHandleFromAccount(account),
        platform: account.platform,
        creatorName: creatorLabel(account.user),
        campaignName: account.campaign?.name ?? "unknown campaign",
        posts: [],
      };
      byAccount.set(account.id, group);
    }
    group.posts.push({
      id: post.id,
      platformPostId: post.platformPostId,
      permalinkUrl: post.permalinkUrl,
      viewCount: post.viewCount,
      likeCount: post.likeCount,
      commentCount: post.commentCount,
    });
  }
  if (newlyFrozen.length > 0) {
    await prisma.platformPost.updateMany({
      where: { id: { in: newlyFrozen }, viewsFrozen: false },
      data: { viewsFrozen: true },
    });
    console.log(
      `[partner-analytics] froze ${newlyFrozen.length} post(s) past their deal's view-freeze window.`,
    );
  }
  return [...byAccount.values()].filter((g) => g.handle.length > 0 && g.posts.length > 0);
}

async function alertHandleUnknown(group: AccountGroup, misses: number): Promise<void> {
  await recordAlert({
    severity: "WARN",
    source: ALERT_SOURCES.CRON_PARTNER_ANALYTICS,
    code: ALERT_CODES.PARTNER_ANALYTICS_HANDLE_UNKNOWN,
    message:
      `Partner scrape does not know handle @${group.handle} for creator ${group.creatorName} ` +
      `on campaign ${group.campaignName} (${misses} consecutive misses). ` +
      `The handle may be bound to the wrong creator — do not zero metrics.`,
    context: {
      handle: group.handle,
      creatorName: group.creatorName,
      campaignName: group.campaignName,
      accountId: group.accountId,
      misses,
    },
    entityType: "ConnectedAccount",
    entityId: group.accountId,
  });
}

export async function runPartnerAnalyticsRefresh(opts?: {
  fetchAnalytics?: PartnerAnalyticsFetch;
}): Promise<PartnerAnalyticsRefreshResult> {
  const config = getPartnerAnalyticsConfig();
  if (!config.configured) {
    console.warn(
      "[partner-analytics] PARTNER_ANALYTICS_API_URL / PARTNER_ANALYTICS_API_TOKEN not set — skipping (feature disabled).",
    );
    return emptyResult("skipped-no-token");
  }

  const result = emptyResult("ok");
  const groups = await collectAccountGroups();
  result.accountsConsidered = groups.length;
  if (groups.length === 0) {
    console.log("[partner-analytics] no partner-managed posts need a metrics refresh.");
    return result;
  }

  const accounts: PartnerAnalyticsAccountRequest[] = groups.map((g) => ({
    platform: g.platform,
    handle: g.handle,
  }));

  const occurredAt = new Date();
  let response: PartnerAnalyticsResponse | null = null;
  let fetchError: unknown = null;
  try {
    response = opts?.fetchAnalytics
      ? await opts.fetchAnalytics({ config: config.value, accounts })
      : await fetchPartnerAnalytics({ config: config.value, accounts });
  } catch (err) {
    fetchError = err;
  }

  // Captured BEFORE the provider call (cost-dashboard meter.ts contract).
  // One attempted partner scrape for the whole batch — billed whether it
  // succeeds or returns 429/5xx/config. Awaited, fail-open.
  await meterUsage({
    attributionKey: systemAttributionKey("partner-analytics"),
    userId: null,
    occurredAt,
    provider: "partner-analytics",
    operation: "scrape",
    unit: "call",
    quantity: 1,
  });

  if (fetchError !== null) {
    const err = fetchError;
    if (err instanceof PartnerAnalyticsRateLimitError) {
      if (!rateLimitSeen) {
        rateLimitSeen = true;
        console.warn("[partner-analytics] 429 — backing off, no alert on first rate limit.");
        return result;
      }
      console.warn("[partner-analytics] 429 again — still writing nothing.");
      return result;
    }
    if (err instanceof PartnerAnalyticsConfigError) {
      await recordAlert({
        severity: "CRITICAL",
        source: ALERT_SOURCES.CRON_PARTNER_ANALYTICS,
        code: ALERT_CODES.PARTNER_ANALYTICS_CONFIG_FAILED,
        message:
          "Partner analytics API rejected the token (401/403). This is a CONFIG fault — " +
          "an operator must fix PARTNER_ANALYTICS_API_TOKEN on this service. " +
          "Stored handles are fine; this is not a creator grant fault.",
        error: err,
      });
      return result;
    }
    if (
      err instanceof PartnerAnalyticsTransientError ||
      err instanceof PartnerAnalyticsCircuitOpenError
    ) {
      await recordAlert({
        severity: "WARN",
        source: ALERT_SOURCES.CRON_PARTNER_ANALYTICS,
        code: ALERT_CODES.PARTNER_ANALYTICS_TRANSIENT_FAILED,
        message:
          "Partner analytics scrape timed out or returned 5xx — leaving stale metrics in place. Never writing 0.",
        error: err,
      });
      return result;
    }
    throw err;
  }
  if (response === null) {
    return result;
  }

  const byHandlePlatform = new Map<string, (typeof response.results)[number]>();
  for (const item of response.results) {
    if (!item.platform || item.platform.trim().length === 0) continue;
    byHandlePlatform.set(partnerResultKey(item.handle, item.platform), item);
  }

  for (const group of groups) {
    const item = byHandlePlatform.get(partnerResultKey(group.handle, group.platform));
    if (!item || item.unknown === true) {
      const misses = (handleMissCounts.get(group.accountId) ?? 0) + 1;
      handleMissCounts.set(group.accountId, misses);
      if (misses >= PARTNER_HANDLE_MISS_THRESHOLD) {
        await alertHandleUnknown(group, misses);
      }
      continue;
    }
    handleMissCounts.delete(group.accountId);

    const updatedPostIds = new Set<string>();
    for (const post of item.posts ?? []) {
      try {
        const matched = matchPartnerPostToRow(post, group.posts);
        if (!matched) continue;
        if (updatedPostIds.has(matched.id)) continue;
        result.postsMatched++;
        const stored = group.posts.find((p) => p.id === matched.id);
        if (!stored) continue;
        const update = buildPartnerMetricsUpdate({
          stored,
          incoming: {
            views: post.views,
            likes: post.likes,
            comments: post.comments,
          },
        });
        if (Object.keys(update).length === 0) continue;

        // Keep-higher at WRITE time: a concurrent higher view count must
        // win. The stale `stored` snapshot is only used to skip a no-op;
        // the WHERE clause compares against the live row.
        const written = await prisma.platformPost.updateMany({
          where: {
            id: matched.id,
            viewsFrozen: false,
            excludeFromEarnings: false,
            markedIrrelevantAt: null,
            ...(update.viewCount !== undefined
              ? { viewCount: { lte: update.viewCount } }
              : {}),
          },
          data: update,
        });
        if (written.count === 1) {
          updatedPostIds.add(matched.id);
          result.postsUpdated++;
          if (update.viewCount !== undefined) {
            await appendViewSnapshot(matched.id, {
              views: update.viewCount,
              likes: update.likeCount,
              comments: update.commentCount,
            });
          }
        }
      } catch (err) {
        result.errors++;
        console.error(
          `[partner-analytics] failed to apply metrics for handle @${group.handle}:`,
          err instanceof Error ? err.message : String(err),
        );
      }
    }
  }

  console.log(
    `[partner-analytics] done: ${result.postsUpdated} updated / ${result.postsMatched} matched, ` +
      `${result.accountsConsidered} accounts, ${result.errors} item errors.`,
  );
  return result;
}
