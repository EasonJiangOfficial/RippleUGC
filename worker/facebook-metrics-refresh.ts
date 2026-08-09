/**
 * Facebook post-metrics ingestion via the Apify facebook-posts-scraper actor.
 *
 * Runs ON THE RAILWAY WORKER only (registered from worker/index.ts). Collects
 * published Facebook PlatformPost rows whose views are stale, crawls each
 * account's FB Page with the Apify actor — ONE actor run per account, because
 * `resultsLimit` is a per-RUN budget: batching several start urls into one run
 * let the first consume the budget and starved the rest. Maps `viewsCount` +
 * sibling engagement onto the same PlatformPost columns every other platform
 * uses, and updates them under a no-overwrite guard so a failed/partial run
 * never clobbers a real value with 0/null.
 *
 * THIS JOB IS THE **PAGE/PUBLISH** LANE, AND IT IS POST-DRIVEN. It starts from
 * `platformPost.findMany` and groups BY account, so an account with zero
 * PlatformPost rows is never even considered. A METRICS_ONLY Facebook profile
 * has zero by construction (nothing ever publishes to it), which is exactly why
 * profile ingestion needed a separate row-CREATING job —
 * worker/facebook-profile-discover.ts. The two jobs are disjoint by
 * `connectionMode` so they can never double-bill the same account: this one
 * EXCLUDES metrics-only accounts, that one selects only them.
 *
 * Feature-flag semantics: with APIFY_TOKEN unset the job logs a warning and
 * skips — the worker never crashes on an env that hasn't provisioned the token.
 *
 * NOTE (supplement, not sole source): Facebook metrics ALSO flow in via Post
 * for Me's feed sync (lib/providers/post-for-me.ts normalizeMetrics). This
 * Apify path is an additional writer of the same columns — see the PR / ledger
 * dual-writer concern.
 */
import { prisma } from "@/lib/prisma";
import { runFacebookPostsScraper } from "@/lib/apify/client";
import {
  buildFacebookCrawlUrl,
  buildFacebookMetricsUpdate,
  hasWritableMetrics,
  mapApifyPostMetrics,
} from "@/lib/apify/facebook-posts";
import { meterUsage } from "@/lib/usage/meter";
import { userAttributionKey, systemAttributionKey } from "@/lib/usage/attribution";
import { appendViewSnapshot } from "@/lib/analytics/view-snapshots";

/**
 * How stale a post's views must be before the Apify path refreshes it. Sized to
 * the 6-hourly cron cadence (minus a margin) so each run picks up the previous
 * run's cohort without re-hitting fresh posts (idempotency + cost control).
 */
const FACEBOOK_METRICS_STALE_MS = 5 * 60 * 60 * 1000;
/**
 * Recent posts to pull per start url — bounds actor `post`-event cost + run
 * time. This is a per-RUN budget, which is exactly why we submit ONE start url
 * per run: shared across many it would starve every one after the first.
 */
const RESULTS_LIMIT_PER_PAGE = 50;

export interface FacebookMetricsRefreshResult {
  status: "ok" | "skipped-no-token";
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
  /** Owner of the connected account — cost-dashboard attribution (Apify actor run). */
  userId: string;
  /** The rebuilt Page/profile url submitted as the run's single `startUrls` entry. */
  crawlUrl: string;
  /** platformPostId -> PlatformPost.id, for matching actor results back. */
  postIdByPlatformId: Map<string, string>;
}

function emptyResult(
  status: FacebookMetricsRefreshResult["status"],
): FacebookMetricsRefreshResult {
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

/** Read + validate APIFY_TOKEN (env-validation idiom: trim + presence check). */
function readApifyToken(): string | null {
  const raw = process.env.APIFY_TOKEN?.trim();
  return raw && raw.length > 0 ? raw : null;
}

/**
 * Group stale, refreshable Facebook PlatformPost rows by connected account and
 * resolve each account's crawlable FB url. Accounts without a usable Facebook
 * identifier are skipped (logged), so they never produce an empty actor run.
 *
 * METRICS_ONLY accounts are excluded in the WHERE clause: they belong to
 * worker/facebook-profile-discover.ts, which runs on its own (daily) cadence
 * and its own budget. Two jobs crawling one account would double the Apify
 * bill for it and race on the same columns.
 */
async function collectAccountGroups(): Promise<{
  groups: AccountGroup[];
  accountsConsidered: number;
}> {
  const stale = new Date(Date.now() - FACEBOOK_METRICS_STALE_MS);

  const posts = await prisma.platformPost.findMany({
    where: {
      platform: "FACEBOOK",
      viewsFrozen: false,
      markedIrrelevantAt: null,
      excludeFromEarnings: false,
      OR: [{ viewsSyncedAt: null }, { viewsSyncedAt: { lt: stale } }],
      connectedAccount: { disconnectedAt: null },
    },
    select: {
      id: true,
      platformPostId: true,
      connectedAccountId: true,
      connectedAccount: {
        select: {
          id: true,
          userId: true,
          fbPageId: true,
          platformUserId: true,
          username: true,
        },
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
      const crawlUrl = buildFacebookCrawlUrl(account);
      if (!crawlUrl) {
        console.warn(
          `[fb-metrics] account ${account.id} has no usable FB identifier — skipping`,
        );
        // Mark it seen but with no group so we never revisit it this run.
        byAccount.set(account.id, {
          accountId: account.id,
          userId: account.userId,
          crawlUrl: "",
          postIdByPlatformId: new Map(),
        });
        continue;
      }
      group = {
        accountId: account.id,
        userId: account.userId,
        crawlUrl,
        postIdByPlatformId: new Map(),
      };
      byAccount.set(account.id, group);
    }
    if (group.crawlUrl) group.postIdByPlatformId.set(post.platformPostId, post.id);
  }

  const groups = [...byAccount.values()].filter(
    (g) => g.crawlUrl && g.postIdByPlatformId.size > 0,
  );
  return { groups, accountsConsidered: seenAccounts.size };
}

/**
 * Run the Apify actor. Kept as an indirection so a caller/test can inject a
 * fake; defaults to the real client.
 */
export type RunActor = typeof runFacebookPostsScraper;

/**
 * Ingest Facebook post metrics for all accounts with stale views.
 *
 * @param runActor  the actor runner (defaults to the real Apify client; tests
 *                  inject a fake to avoid network + cost).
 */
export async function runFacebookMetricsRefresh(
  runActor: RunActor = runFacebookPostsScraper,
): Promise<FacebookMetricsRefreshResult> {
  const token = readApifyToken();
  if (!token) {
    console.warn(
      "[fb-metrics] APIFY_TOKEN not set — skipping Facebook metrics refresh (feature disabled).",
    );
    return emptyResult("skipped-no-token");
  }

  const result = emptyResult("ok");
  const { groups, accountsConsidered } = await collectAccountGroups();
  result.accountsConsidered = accountsConsidered;

  if (groups.length === 0) {
    console.log("[fb-metrics] no Facebook posts need a metrics refresh.");
    return result;
  }

  // ONE actor run per account (serial). `resultsLimit` is a per-RUN budget, so
  // each start url must own its own run. Serial keeps matching unambiguous —
  // the run IS exactly one account's Page — and bounds concurrent actor cost.
  for (const group of groups) {
    result.runs++;
    // Captured BEFORE the provider call (cost-dashboard meter.ts contract).
    const occurredAt = new Date();
    let run;
    try {
      run = await runActor(token, [group.crawlUrl], {
        resultsLimit: RESULTS_LIMIT_PER_PAGE,
      });
    } catch (err) {
      // runActor is documented never-throw, but guard anyway: a thrown run
      // must not sink the whole refresh, and must not write anything.
      run = {
        ok: false as const,
        items: [],
        error: err instanceof Error ? err.message : String(err),
      };
    }

    // Meter ONE attempted actor run per connected-account owner — regardless
    // of ok/failed, Apify bills the attempt (design doc: "one attempted
    // actor run per connected-account owner"). Awaited, fail-open (never
    // throws into this loop — see lib/usage/meter.ts). `group.userId` is
    // required by the schema (ConnectedAccount.userId is non-nullable) so
    // this is real defense-in-depth, not an expected path: an unexpectedly
    // missing owner still books SOMEWHERE observable rather than crashing
    // the whole refresh loop or silently dropping the metering point.
    await meterUsage({
      attributionKey: group.userId
        ? userAttributionKey(group.userId)
        : systemAttributionKey("fb-metrics-unknown-owner"),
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
        `[fb-metrics] actor run failed for account ${group.accountId} ` +
          `(status=${"status" in run ? run.status : "?"}) — metrics preserved: ${run.error ?? "unknown"}`,
      );
      continue; // no writes → existing metrics preserved
    }

    result.accountsCrawled++;
    const updatedPostIds = new Set<string>(); // idempotency within this run

    for (const item of run.items) {
      try {
        const metrics = mapApifyPostMetrics(item);
        if (metrics.candidateIds.length === 0) continue;

        // Matching is scoped to THIS run's account only. The run IS a single
        // page, so every returned item belongs to `group` — `inputUrl` (often
        // absent on items) is never needed here and is NEVER used as a
        // batch-wide or cross-account fallback. Collect ALL distinct rows any
        // candidate id resolves to; only an UNAMBIGUOUS single match is written
        // (two candidate ids resolving to two different rows = skip + log).
        const matchedDbIds = new Set<string>();
        for (const id of metrics.candidateIds) {
          const hit = group.postIdByPlatformId.get(id);
          if (hit) matchedDbIds.add(hit);
        }
        if (matchedDbIds.size === 0) continue;
        if (matchedDbIds.size > 1) {
          console.warn(
            `[fb-metrics] ambiguous match for account ${group.accountId}: ` +
              `candidate ids [${metrics.candidateIds.join(", ")}] resolve to ` +
              `${matchedDbIds.size} distinct rows [${[...matchedDbIds].join(", ")}] — skipping`,
          );
          continue;
        }
        const postDbId = [...matchedDbIds][0];
        if (updatedPostIds.has(postDbId)) continue;

        result.postsMatched++;
        const update = buildFacebookMetricsUpdate(metrics);
        if (!hasWritableMetrics(update)) continue;

        // Atomic write eligibility: re-assert the pay-relevant guards AT WRITE
        // time. `collectAccountGroups` read the row before the long actor run;
        // a concurrent freeze / earnings-exclude / mark-irrelevant in that gap
        // must win, so the guards live in the WHERE clause and we count a
        // success only when updateMany actually touched the row (count === 1).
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
          // View-history heartbeat — only when this write actually carried a
          // fresh view count (update.viewCount is set only by
          // buildFacebookMetricsUpdate's own positive-value guard).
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
          `[fb-metrics] failed to apply metrics for item ${
            typeof item.postId === "string" ? item.postId : "?"
          }:`,
          err instanceof Error ? err.message : String(err),
        );
      }
    }
  }

  console.log(
    `[fb-metrics] done: ${result.postsUpdated} updated / ${result.postsMatched} matched, ` +
      `${result.accountsCrawled} accounts, ${result.runs} runs (${result.runsFailed} failed), ` +
      `${result.errors} item errors.`,
  );
  return result;
}
