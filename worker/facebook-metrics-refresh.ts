/**
 * Facebook post-metrics ingestion via the Apify facebook-posts-scraper actor.
 *
 * Runs ON THE RAILWAY WORKER only (registered from worker/index.ts). Collects
 * published Facebook PlatformPost rows whose views are stale, crawls each
 * account's FB Page with the Apify actor (batched into as few runs as the
 * actor's PAGE-url input schema allows), maps `viewsCount` + sibling engagement
 * onto the same PlatformPost columns every other platform uses, and updates
 * them under a no-overwrite guard so a failed/partial run never clobbers a real
 * value with 0/null.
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
  buildFacebookMetricsUpdate,
  buildFacebookPageUrl,
  hasWritableMetrics,
  mapApifyPostMetrics,
} from "@/lib/apify/facebook-posts";

/**
 * How stale a post's views must be before the Apify path refreshes it. Sized to
 * the 6-hourly cron cadence (minus a margin) so each run picks up the previous
 * run's cohort without re-hitting fresh posts (idempotency + cost control).
 */
const FACEBOOK_METRICS_STALE_MS = 5 * 60 * 60 * 1000;
/** Recent posts to pull per page — bounds actor `post`-event cost + run time. */
const RESULTS_LIMIT_PER_PAGE = 50;
/** FB pages per actor run — chunked to stay well under the 300s run-sync cap. */
const PAGES_PER_RUN = 5;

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
  pageUrl: string;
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

function chunk<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

/**
 * Group stale, refreshable Facebook PlatformPost rows by connected account and
 * resolve each account's crawlable FB Page url. Accounts without a usable page
 * identifier are skipped (logged), so they never produce an empty actor run.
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
      const pageUrl = buildFacebookPageUrl(account);
      if (!pageUrl) {
        console.warn(
          `[fb-metrics] account ${account.id} has no usable FB Page identifier — skipping`,
        );
        // Mark it seen but with no group so we never revisit it this run.
        byAccount.set(account.id, {
          accountId: account.id,
          pageUrl: "",
          postIdByPlatformId: new Map(),
        });
        continue;
      }
      group = {
        accountId: account.id,
        pageUrl,
        postIdByPlatformId: new Map(),
      };
      byAccount.set(account.id, group);
    }
    if (group.pageUrl) group.postIdByPlatformId.set(post.platformPostId, post.id);
  }

  const groups = [...byAccount.values()].filter(
    (g) => g.pageUrl && g.postIdByPlatformId.size > 0,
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

  // Index groups by their submitted page url so each returned item (which echoes
  // `inputUrl`) is matched back to the right account scope — the same
  // platformPostId can exist under two accounts, so we never match globally.
  for (const batch of chunk(groups, PAGES_PER_RUN)) {
    const pageUrls = [...new Set(batch.map((g) => g.pageUrl))];
    const groupsByPageUrl = new Map<string, AccountGroup[]>();
    for (const g of batch) {
      const list = groupsByPageUrl.get(g.pageUrl) ?? [];
      list.push(g);
      groupsByPageUrl.set(g.pageUrl, list);
    }

    result.runs++;
    let run;
    try {
      run = await runActor(token, pageUrls, {
        resultsLimit: RESULTS_LIMIT_PER_PAGE,
      });
    } catch (err) {
      // runActor is documented never-throw, but guard anyway: a thrown batch
      // must not sink the whole refresh, and must not write anything.
      run = {
        ok: false as const,
        items: [],
        error: err instanceof Error ? err.message : String(err),
      };
    }

    if (!run.ok) {
      result.runsFailed++;
      console.error(
        `[fb-metrics] actor run failed (status=${"status" in run ? run.status : "?"}) — ` +
          `skipping ${batch.length} account(s), metrics preserved: ${run.error ?? "unknown"}`,
      );
      continue; // no writes → existing metrics preserved
    }

    result.accountsCrawled += batch.length;
    const updatedPostIds = new Set<string>(); // idempotency within a run

    for (const item of run.items) {
      try {
        const metrics = mapApifyPostMetrics(item);
        if (metrics.candidateIds.length === 0) continue;

        // Scope to the account(s) whose page produced this item; fall back to
        // the whole batch when inputUrl is absent on the item.
        const inputUrl = typeof item.inputUrl === "string" ? item.inputUrl : "";
        const candidateGroups =
          groupsByPageUrl.get(inputUrl) ?? (inputUrl ? [] : batch);

        for (const group of candidateGroups) {
          let postDbId: string | undefined;
          for (const id of metrics.candidateIds) {
            const hit = group.postIdByPlatformId.get(id);
            if (hit) {
              postDbId = hit;
              break;
            }
          }
          if (!postDbId || updatedPostIds.has(postDbId)) continue;

          result.postsMatched++;
          const update = buildFacebookMetricsUpdate(metrics);
          if (!hasWritableMetrics(update)) continue;

          await prisma.platformPost.update({
            where: { id: postDbId },
            data: update,
          });
          updatedPostIds.add(postDbId);
          result.postsUpdated++;
        }
      } catch (err) {
        // One bad item never sinks the batch.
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
