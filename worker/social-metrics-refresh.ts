/**
 * Instagram + TikTok post-metrics ingestion via Apify — the provider-independent
 * view-metrics path, modelled on worker/facebook-metrics-refresh.ts.
 *
 * WHY: the direct platform syncs need a real platform access token that
 * Outstand never gives us (we store a placeholder `outstand:<id>` credential).
 *
 * ⚠ AMENDED 2026-08-19: this used to read "Outstand returns no per-post
 * metrics". That is false — `GET /v1/posts/{id}/analytics` exists and
 * lib/providers/outstand.ts `syncPosts` now reads it. This job is still
 * REQUIRED because Outstand's `GET /posts` lists only posts CREATED THROUGH
 * OUTSTAND, so Outstand analytics can never reach a creator's back catalogue
 * or a post published by any other provider. The two paths are complements.
 *
 * This job scrapes the account's PUBLIC profile, so it works
 * for a post regardless of which provider published it — the candidate rows are
 * selected by `platform` + staleness and matched against ANY PlatformPost of
 * the account, never by `connectedAccount.provider`.
 *
 * Runs ON THE RAILWAY WORKER only (registered from worker/index.ts).
 *
 * TWO gates, both fail-closed:
 *   1. APIFY_SOCIAL_METRICS_ENABLED must be exactly "true" (OFF by default, so
 *      merging this changes nothing in production until the owner turns it on).
 *   2. APIFY_TOKEN must be set; otherwise the job logs a warning and skips.
 *
 * MONEY RAIL: a metric column is written ONLY from a usable POSITIVE number
 * (lib/apify/metrics-update.ts). A failed run, a missing field, a partial item
 * or an unmatched post writes NOTHING — never a 0, never a placeholder.
 * PlatformPost.viewCount is `Int @default(0)` with no null state, so a
 * fabricated 0 would be indistinguishable from a real one and would silently
 * price the video at $0 in lib/campaign-earnings.ts.
 */
import { prisma } from "@/lib/prisma";
import { runInstagramScraper, runTikTokScraper } from "@/lib/apify/client";
import type { ApifyRunResult } from "@/lib/apify/client";
import {
  buildInstagramProfileUrl,
  extractInstagramShortcode,
  extractTikTokVideoId,
  mapInstagramMetrics,
  mapTikTokMetrics,
  normalizeHandle,
  type ApifyInstagramPost,
  type ApifyTikTokPost,
} from "@/lib/apify/social-posts";
import {
  buildMetricsUpdate,
  hasWritableMetrics,
  type MappedPostMetrics,
} from "@/lib/apify/metrics-update";
import { meterUsage } from "@/lib/usage/meter";
import { userAttributionKey, systemAttributionKey } from "@/lib/usage/attribution";
import { appendViewSnapshot } from "@/lib/analytics/view-snapshots";

/** Matches the Facebook path: sized just under the 6-hourly cron cadence. */
const SOCIAL_METRICS_STALE_MS = 5 * 60 * 60 * 1000;
/** Recent posts to pull per profile — bounds actor cost and run time. */
const RESULTS_LIMIT_PER_PROFILE = 50;
/**
 * Sentinel for a candidate id that maps to more than one stored row. A leading
 * space makes it unusable as a real PlatformPost.id (cuid), so it can never
 * collide with a genuine value.
 */
const AMBIGUOUS = " ambiguous";

export type SocialMetricsPlatform = "INSTAGRAM" | "TIKTOK";

export interface SocialMetricsRefreshResult {
  status: "ok" | "skipped-disabled" | "skipped-no-token";
  accountsConsidered: number;
  accountsCrawled: number;
  runs: number;
  runsFailed: number;
  postsMatched: number;
  postsUpdated: number;
  errors: number;
}

interface AccountGroup {
  accountId: string;
  /** Owner of the connected account — cost-dashboard attribution. */
  userId: string;
  /** What the actor is pointed at: a profile url (IG) or a handle (TikTok). */
  target: string;
  /**
   * Every id an actor item may present, mapped to our PlatformPost.id. Holds
   * BOTH `platformPostId` and the id parsed out of `permalinkUrl`, because a
   * PFM/Outstand-published row and a directly-synced row do not agree on which
   * id-space `platformPostId` is in.
   */
  postIdByCandidate: Map<string, string>;
}

/**
 * Per-platform differences, isolated so the whole select/match/guard/write loop
 * below is written once instead of copy-pasted per platform.
 */
interface PlatformAdapter<TItem> {
  platform: SocialMetricsPlatform;
  log: string;
  /** Actor target for an account, or null when the handle is unusable. */
  buildTarget(account: { username: string | null }): string | null;
  /** Alternate id for a stored row, parsed from its permalink. */
  idFromPermalink(url: string | null): string | null;
  mapMetrics(item: TItem): MappedPostMetrics;
  runActor(
    token: string,
    targets: string[],
    options: { resultsLimit?: number },
  ): Promise<ApifyRunResult<TItem>>;
  itemLabel(item: TItem): string;
}

const INSTAGRAM_ADAPTER: PlatformAdapter<ApifyInstagramPost> = {
  platform: "INSTAGRAM",
  log: "ig-metrics",
  buildTarget: buildInstagramProfileUrl,
  idFromPermalink: extractInstagramShortcode,
  mapMetrics: mapInstagramMetrics,
  runActor: runInstagramScraper,
  itemLabel: (item) => (typeof item.id === "string" ? item.id : "?"),
};

const TIKTOK_ADAPTER: PlatformAdapter<ApifyTikTokPost> = {
  platform: "TIKTOK",
  log: "tt-metrics",
  buildTarget: (account) => normalizeHandle(account.username),
  idFromPermalink: extractTikTokVideoId,
  mapMetrics: mapTikTokMetrics,
  runActor: runTikTokScraper,
  itemLabel: (item) => (typeof item.id === "string" ? item.id : "?"),
};

function emptyResult(
  status: SocialMetricsRefreshResult["status"],
): SocialMetricsRefreshResult {
  return {
    status,
    accountsConsidered: 0,
    accountsCrawled: 0,
    runs: 0,
    runsFailed: 0,
    postsMatched: 0,
    postsUpdated: 0,
    errors: 0,
  };
}

/** OFF by default — only the exact string "true" enables the job. */
export function isSocialMetricsEnabled(): boolean {
  return process.env.APIFY_SOCIAL_METRICS_ENABLED?.trim() === "true";
}

function readApifyToken(): string | null {
  const raw = process.env.APIFY_TOKEN?.trim();
  return raw && raw.length > 0 ? raw : null;
}

/**
 * Group stale, refreshable rows of ONE platform by connected account.
 *
 * NOTE the deliberate absence of any `provider` filter: a post is eligible
 * because it is stale and unfrozen, not because of who published it.
 */
async function collectAccountGroups<TItem>(
  adapter: PlatformAdapter<TItem>,
): Promise<{ groups: AccountGroup[]; accountsConsidered: number }> {
  const stale = new Date(Date.now() - SOCIAL_METRICS_STALE_MS);

  const posts = await prisma.platformPost.findMany({
    where: {
      platform: adapter.platform,
      viewsFrozen: false,
      markedIrrelevantAt: null,
      excludeFromEarnings: false,
      OR: [{ viewsSyncedAt: null }, { viewsSyncedAt: { lt: stale } }],
      connectedAccount: { disconnectedAt: null },
    },
    select: {
      id: true,
      platformPostId: true,
      permalinkUrl: true,
      connectedAccountId: true,
      connectedAccount: {
        select: { id: true, userId: true, username: true },
      },
    },
    orderBy: { viewsSyncedAt: { sort: "asc", nulls: "first" } },
  });

  const byAccount = new Map<string, AccountGroup>();
  const seenAccounts = new Set<string>();

  for (const post of posts) {
    const account = post.connectedAccount;
    seenAccounts.add(account.id);

    let group = byAccount.get(account.id);
    if (!group) {
      const target = adapter.buildTarget(account);
      if (!target) {
        console.warn(
          `[${adapter.log}] account ${account.id} has no usable handle — skipping`,
        );
      }
      group = {
        accountId: account.id,
        userId: account.userId,
        target: target ?? "",
        postIdByCandidate: new Map(),
      };
      byAccount.set(account.id, group);
    }
    if (!group.target) continue;

    const keys = [post.platformPostId, adapter.idFromPermalink(post.permalinkUrl)];
    for (const key of keys) {
      if (!key) continue;
      // A key that already points at a DIFFERENT row is ambiguous across the
      // account (two rows claiming one id). Poison it with a sentinel so the
      // match step refuses it rather than writing to an arbitrary row.
      const existing = group.postIdByCandidate.get(key);
      if (existing === AMBIGUOUS) continue;
      if (existing && existing !== post.id) {
        group.postIdByCandidate.set(key, AMBIGUOUS);
        continue;
      }
      group.postIdByCandidate.set(key, post.id);
    }
  }

  const groups = [...byAccount.values()].filter(
    (g) => g.target && g.postIdByCandidate.size > 0,
  );
  return { groups, accountsConsidered: seenAccounts.size };
}

/**
 * Refresh metrics for one platform. `runActor` is injectable so tests exercise
 * the whole loop with zero network and zero Apify spend.
 */
async function runPlatformRefresh<TItem>(
  adapter: PlatformAdapter<TItem>,
  runActor: PlatformAdapter<TItem>["runActor"],
): Promise<SocialMetricsRefreshResult> {
  if (!isSocialMetricsEnabled()) {
    console.warn(
      `[${adapter.log}] APIFY_SOCIAL_METRICS_ENABLED is not "true" — skipping (feature off).`,
    );
    return emptyResult("skipped-disabled");
  }
  const token = readApifyToken();
  if (!token) {
    console.warn(
      `[${adapter.log}] APIFY_TOKEN not set — skipping metrics refresh.`,
    );
    return emptyResult("skipped-no-token");
  }

  const result = emptyResult("ok");
  const { groups, accountsConsidered } = await collectAccountGroups(adapter);
  result.accountsConsidered = accountsConsidered;

  if (groups.length === 0) {
    console.log(`[${adapter.log}] no posts need a metrics refresh.`);
    return result;
  }

  // ONE actor run per profile, serial: the results limit is a per-run budget,
  // matching stays unambiguous (the run IS one account), and concurrent actor
  // spend stays bounded.
  for (const group of groups) {
    result.runs++;
    // Captured BEFORE the provider call (lib/usage/meter.ts contract).
    const occurredAt = new Date();
    let run: ApifyRunResult<TItem>;
    try {
      run = await runActor(token, [group.target], {
        resultsLimit: RESULTS_LIMIT_PER_PROFILE,
      });
    } catch (err) {
      // runActor is documented never-throw; guard anyway. A thrown run must
      // not sink the refresh and must not write anything.
      run = {
        ok: false,
        items: [],
        error: err instanceof Error ? err.message : String(err),
      };
    }

    // Apify bills the attempt whether or not it succeeded, so meter every
    // attempted run. Fail-open — meterUsage never throws into this loop.
    await meterUsage({
      attributionKey: group.userId
        ? userAttributionKey(group.userId)
        : systemAttributionKey(`${adapter.log}-unknown-owner`),
      userId: group.userId || null,
      occurredAt,
      provider: "apify",
      operation: "actor-run",
      unit: "run",
      quantity: 1,
    });

    if (!run.ok) {
      result.runsFailed++;
      console.error(
        `[${adapter.log}] actor run failed for account ${group.accountId} ` +
          `(status=${run.status ?? "?"}) — metrics preserved: ${run.error ?? "unknown"}`,
      );
      continue; // no writes so existing metrics are preserved
    }

    result.accountsCrawled++;
    const updatedPostIds = new Set<string>(); // idempotency within this run

    for (const item of run.items) {
      try {
        const metrics = adapter.mapMetrics(item);
        if (metrics.candidateIds.length === 0) continue;

        // Matching is scoped to THIS run's account. Collect every distinct row
        // the candidate ids resolve to; only an UNAMBIGUOUS single match is
        // ever written.
        const matchedDbIds = new Set<string>();
        let poisoned = false;
        for (const id of metrics.candidateIds) {
          const hit = group.postIdByCandidate.get(id);
          if (hit === AMBIGUOUS) poisoned = true;
          else if (hit) matchedDbIds.add(hit);
        }
        if (poisoned || matchedDbIds.size > 1) {
          console.warn(
            `[${adapter.log}] ambiguous match for account ${group.accountId}: ` +
              `candidate ids [${metrics.candidateIds.join(", ")}] — skipping`,
          );
          continue;
        }
        if (matchedDbIds.size === 0) continue;

        const postDbId = [...matchedDbIds][0];
        if (updatedPostIds.has(postDbId)) continue;

        result.postsMatched++;
        const update = buildMetricsUpdate(metrics);
        // Nothing usable in this item means no write at all. This is the branch
        // that stops a metric-less/partial payload becoming a zero.
        if (!hasWritableMetrics(update)) continue;

        // Re-assert the pay-relevant guards AT WRITE time: the row was read
        // before a long actor run, so a concurrent freeze / earnings-exclude /
        // mark-irrelevant in that gap must win.
        const written = await prisma.platformPost.updateMany({
          where: {
            id: postDbId,
            viewsFrozen: false,
            excludeFromEarnings: false,
            markedIrrelevantAt: null,
          },
          data: update,
        });
        if (written.count === 1) {
          updatedPostIds.add(postDbId);
          result.postsUpdated++;
          // View-history heartbeat, only when a fresh view count landed.
          if (update.viewCount !== undefined) {
            await appendViewSnapshot(postDbId, {
              views: update.viewCount,
              likes: update.likeCount,
              comments: update.commentCount,
            });
          }
        }
      } catch (err) {
        // One bad item never sinks the run.
        result.errors++;
        console.error(
          `[${adapter.log}] failed to apply metrics for item ${adapter.itemLabel(item)}:`,
          err instanceof Error ? err.message : String(err),
        );
      }
    }
  }

  console.log(
    `[${adapter.log}] done: ${result.postsUpdated} updated / ${result.postsMatched} matched, ` +
      `${result.accountsCrawled} accounts, ${result.runs} runs (${result.runsFailed} failed), ` +
      `${result.errors} item errors.`,
  );
  return result;
}

export function runInstagramMetricsRefresh(
  runActor: PlatformAdapter<ApifyInstagramPost>["runActor"] = runInstagramScraper,
): Promise<SocialMetricsRefreshResult> {
  return runPlatformRefresh(INSTAGRAM_ADAPTER, runActor);
}

export function runTikTokMetricsRefresh(
  runActor: PlatformAdapter<ApifyTikTokPost>["runActor"] = runTikTokScraper,
): Promise<SocialMetricsRefreshResult> {
  return runPlatformRefresh(TIKTOK_ADAPTER, runActor);
}

/** Both platforms, serial. This is what the cron calls. */
export async function runSocialMetricsRefresh(): Promise<{
  instagram: SocialMetricsRefreshResult;
  tiktok: SocialMetricsRefreshResult;
}> {
  return {
    instagram: await runInstagramMetricsRefresh(),
    tiktok: await runTikTokMetricsRefresh(),
  };
}
