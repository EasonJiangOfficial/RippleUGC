/** Shared Facebook cross-post analytics engine. Network reads happen outside transactions;
 * each page, its metrics/history and its resume cursor commit together.
 * No hard history cutoff: the bounded pass yields its cursor to the next tick.
 */
import { isDeepStrictEqual } from "node:util";
import { Prisma } from "@prisma/client";
import { differenceInDays, subDays } from "date-fns";
import { prisma } from "@/lib/prisma";
import { getSiteSettings } from "@/lib/site-settings";
import { getEffectiveAutoRefreshHour } from "@/lib/refresh-orchestrator-hour";
import { nextAutoRefreshWindow } from "@/lib/auto-refresh-schedule";
import { resolveViewFreezeDays } from "@/lib/view-freeze";
import { loadCampaignPaySnapshot } from "@/lib/sync/campaign-pay-snapshot";
import { appendViewSnapshot } from "@/lib/analytics/view-snapshots";
import { highestTierReached } from "@/lib/milestones/select";
import { mirrorThumbnails, platformPostThumbnailFields } from "@/lib/inspiration/thumbnail-mirror";
import { createFacebookScraper, createFacebookResourceScraper, FacebookScraperError, type FacebookPostPage } from "@/lib/scrape/facebook-scraper3";

import { facebookResourceKind, type FacebookResourceKind } from "@/lib/partner-analytics/facebook-resource-kind";
import { syncSwelloPostStatuses } from "@/lib/swello/status-sync";
import {
  buildCompletePfmBoostedPage,
  createPfmBoostedBridgeContext,
  findPfmBoostedCounterpart,
  syncPfmBoostedSource,
  lockValidAnalyticsLinkProof,
  type AnalyticsAccountLinkProof,
} from "@/lib/sync/pfm-boosted-bridge";

export interface FacebookSyncState {
  resourceKind?: FacebookResourceKind;
  v: 1;
  campaignId: string;
  handle: string;
  pageId: string;
  phase: "history" | "refresh";
  cursor: string | null;
  previousCursor: string | null;
  startDate: string | null;
  completedAt: string | null;
  nextSyncAt: string;
  retryAfterUntil?: string;
  revision: number;
}
export const FACEBOOK_PAGES_PER_PASS = 20;
interface Account {
  id: string; userId: string; username: string; campaignId: string | null;
  boostedFacebookScrapeUrl: string | null;
  boostedFacebookSyncState: Prisma.JsonValue | null;
  campaign: { viewFreezeDays: number | null } | null;
}
export function readFacebookSyncState(value: unknown): FacebookSyncState | null {
  if (value == null) return null;
  facebookResourceKind(value);
  if ((value as { v?: number }).v === 0 && Object.keys(value as object).every(k => ["v", "resourceKind"].includes(k))) return null;
  const s = value as FacebookSyncState;
  if (s.v !== 1 || typeof s.campaignId !== "string" || typeof s.handle !== "string" || typeof s.pageId !== "string" || !["history", "refresh"].includes(s.phase) || !(s.cursor === null || typeof s.cursor === "string") || !(s.previousCursor === null || typeof s.previousCursor === "string") || !(s.startDate === null || /^\d{4}-\d{2}-\d{2}$/.test(s.startDate)) || !(s.completedAt === null || Number.isFinite(Date.parse(s.completedAt))) || !Number.isFinite(Date.parse(s.nextSyncAt)) || !(s.retryAfterUntil === undefined || Number.isFinite(Date.parse(s.retryAfterUntil))) || !Number.isSafeInteger(s.revision)) throw new FacebookScraperError("payload");
  return s;
}
export function checkpointFacebookPage(state: FacebookSyncState, page: FacebookPostPage, now: Date, autoRefreshHour = 6): FacebookSyncState {
  if (page.cursor && (page.cursor === state.cursor || page.cursor === state.previousCursor)) throw new FacebookScraperError("payload");
  const terminal = page.cursor === null;
  return {
    ...state, revision: state.revision + 1,
    previousCursor: terminal ? null : state.cursor, cursor: page.cursor,
    phase: terminal ? "refresh" : state.phase,
    completedAt: state.completedAt ?? (terminal ? now.toISOString() : null),
    startDate: terminal ? null : state.startDate,
    nextSyncAt: (terminal ? nextAutoRefreshWindow(now, autoRefreshHour) : now).toISOString(),
    retryAfterUntil: undefined,
  };
}
function jsonState(state: FacebookSyncState): Prisma.InputJsonObject { return { ...state }; }
function sameState(a: unknown, b: unknown): boolean { return isDeepStrictEqual(a, b); }

async function deferPfmSourceRetry(account: Account, expected: Prisma.JsonValue | null, state: FacebookSyncState, now: Date) {
  const retryAt = new Date(now.getTime() + 60_000).toISOString();
  try {
    await prisma.$transaction(async tx => {
      if (!await lockEligibleAccount(tx, account)) return;
      const current = await tx.connectedAccount.findUnique({ where: { id: account.id }, select: { boostedFacebookSyncState: true } });
      if (current && sameState(current.boostedFacebookSyncState, expected)) await tx.connectedAccount.update({ where: { id: account.id }, data: { boostedFacebookSyncState: jsonState({ ...state, nextSyncAt: retryAt, retryAfterUntil: retryAt }) } });
    });
  } catch { /* The source DB failure itself may prevent durable rotation. */ }
}

/** Re-read and lock the account and campaign AFTER the provider returns. */
async function lockEligibleAccount(tx: Prisma.TransactionClient, account: Account, trustedSource?: {
  id: string; userId: string; platformUserId: string | null; providerAccountId: string | null;
  analyticsLinkProof?: AnalyticsAccountLinkProof;
}): Promise<boolean> {
  if (!account.campaignId) return false;
  await tx.$queryRaw`SELECT id FROM "Campaign" WHERE id=${account.campaignId} FOR UPDATE`;
  if (trustedSource) {
    if (!trustedSource.platformUserId || !trustedSource.providerAccountId || trustedSource.userId !== account.userId) return false;
    await tx.$queryRaw`SELECT "id" FROM "ConnectedAccount" WHERE "id" IN (${account.id}, ${trustedSource.id}) ORDER BY "id" FOR UPDATE`;
    const source = await tx.connectedAccount.findFirst({ where: { id: trustedSource.id, userId: account.userId, platform: "FACEBOOK", platformUserId: trustedSource.platformUserId, providerAccountId: trustedSource.providerAccountId, provider: "POST_FOR_ME", accessToken: { not: "" }, disconnectedAt: null }, select: { id: true } });
    if (!source) return false;
    if (trustedSource.analyticsLinkProof) {
      const proof = trustedSource.analyticsLinkProof;
      if (proof.targetAccountId !== account.id || proof.sourceAccountId !== trustedSource.id ||
          proof.metricPlatform !== "FACEBOOK" || !(await lockValidAnalyticsLinkProof(tx, proof))) return false;
    }
  }
  const rows = await tx.$queryRaw<{ id: string }[]>`
    SELECT a."id" FROM "ConnectedAccount" a JOIN "Campaign" c ON c."id" = a."campaignId"
    WHERE a."id" = ${account.id} AND a."campaignId" = ${account.campaignId}
      AND a."userId" = ${account.userId}
      AND a."username" = ${account.username} AND a."boostedFacebookScrapeUrl" = ${account.boostedFacebookScrapeUrl} AND a."platform" = 'INSTAGRAM'
      AND a."provider" = 'PARTNER' AND a."disconnectedAt" IS NULL
      AND c."fulfilment" = 'BOOSTED' AND c."archivedAt" IS NULL
    FOR UPDATE OF a`;
  return rows.length === 1;
}
export async function persistFacebookPage(args: {
  account: Account; expected: Prisma.JsonValue | null; state: FacebookSyncState;
  page: FacebookPostPage; now: Date; siteFreezeDays: number | null; autoRefreshHour?: number;
  trustedSource?: { id: string; userId: string; platformUserId: string | null; providerAccountId: string | null; analyticsLinkProof?: AnalyticsAccountLinkProof };
}): Promise<{ saved: boolean; discovered: number; updated: number }> {
  const { account, expected, state, page, now } = args;
  const next = checkpointFacebookPage(state, page, now, args.autoRefreshHour);
  // Asset fetches never hold a database lock. A failed mirror follows the
  // existing durable-thumbnail contract and never stalls cursor progress.
  const thumbnails = await mirrorThumbnails(page.posts.map(p => ({ key: p.id, url: p.thumbnail })));
  return prisma.$transaction(async tx => {
    if (!await lockEligibleAccount(tx, account, args.trustedSource)) return { saved: false, discovered: 0, updated: 0 };
    const current = await tx.connectedAccount.findUnique({ where: { id: account.id }, select: { boostedFacebookSyncState: true } });
    if (!current || !sameState(current.boostedFacebookSyncState, expected)) return { saved: false, discovered: 0, updated: 0 };
    const { campaignViewFreezeDays, ...pay } = await loadCampaignPaySnapshot(account.id, tx);
    const freezeDays = resolveViewFreezeDays(campaignViewFreezeDays, args.siteFreezeDays);
    // Once history is complete the provider date filter omits older rows.
    // Freeze them independently of which posts this page happens to contain.
    await tx.platformPost.updateMany({
      where: { connectedAccountId: account.id, platform: "FACEBOOK", viewsFrozen: false,
        postedAt: { lt: subDays(now, freezeDays + 1) },
        OR: [{ scheduledPostTarget: { is: null } }, { scheduledPostTarget: { is: { scheduledPost: { premiumRail: true, publishHandoff: { not: null } } } } }],
      }, data: { viewsFrozen: true },
    });
    let discovered = 0, updated = 0;
    for (const [index, post] of page.posts.entries()) {
      const bridgePost = post as typeof post & { metricsObservedAt?: unknown; metricsFinal?: unknown };
      const finalizedBridgeMetrics = args.trustedSource && bridgePost.metricsFinal === true
        ? bridgePost.metricsObservedAt
        : null;
      const matches = await tx.platformPost.findMany({
        where: { connectedAccountId: account.id, platform: "FACEBOOK", OR: [{ platformPostId: { in: [post.id, post.sourceId] } }, { permalinkUrl: post.url }] },
        select: { id: true },
      });
      if (matches.length > 1) throw new FacebookScraperError("payload");
      let rowId = matches[0]?.id;
      const outsideWindow = differenceInDays(now, post.postedAt) > freezeDays;
      if (finalizedBridgeMetrics !== null && (!(finalizedBridgeMetrics instanceof Date) || !Number.isFinite(finalizedBridgeMetrics.getTime()) || finalizedBridgeMetrics > now || !outsideWindow)) throw new FacebookScraperError("payload");
      if (!rowId) {
        const created = await tx.platformPost.createMany({ skipDuplicates: true, data: [{
          connectedAccountId: account.id, platform: "FACEBOOK", platformPostId: post.id,
          caption: post.caption, permalinkUrl: post.url, mediaType: post.mediaType,
          ...platformPostThumbnailFields(thumbnails[index]),
          postedAt: post.postedAt, viewCount: post.views ?? 0, likeCount: post.likes ?? 0,
          commentCount: post.comments ?? 0, shareCount: post.shares ?? 0,
          viewsFrozen: outsideWindow, viewsSyncedAt: post.views === null ? null : finalizedBridgeMetrics ?? now,
          milestoneEmailedViews: highestTierReached(post.views ?? 0), ...pay,
        }] });
        const found = await tx.platformPost.findMany({ where: { connectedAccountId: account.id, platform: "FACEBOOK", platformPostId: post.id }, select: { id: true } });
        if (found.length !== 1) throw new FacebookScraperError("payload");
        rowId = found[0].id;
        if (created.count === 1) {
          discovered++;
          if (post.views !== null && finalizedBridgeMetrics === null) await appendViewSnapshot(rowId, { views: post.views, likes: post.likes, comments: post.comments }, tx);
          continue;
        }
      }
      // Serialize with other metric writers before reading every count. GREATEST
      // alone on views would still let concurrent likes/comments move backwards.
      await tx.$queryRaw`SELECT "id" FROM "PlatformPost" WHERE "id" = ${rowId} FOR UPDATE`;
      const row = await tx.platformPost.findUnique({ where: { id: rowId }, select: {
        id: true, viewCount: true, likeCount: true, commentCount: true, shareCount: true,
        postedAt: true, viewsFrozen: true, excludeFromEarnings: true, markedIrrelevantAt: true,
        scheduledPostTarget: { select: { scheduledPost: { select: { premiumRail: true, publishHandoff: true } } } },
      } });
      if (!row || row.viewsFrozen || row.excludeFromEarnings || row.markedIrrelevantAt) continue;
      // Discovery-only metrics from a mature source must never overwrite an
      // active target row that happens to share the same native post id.
      if (finalizedBridgeMetrics !== null) continue;
      const origin = row.scheduledPostTarget?.scheduledPost;
      if (origin && (!origin.premiumRail || origin.publishHandoff == null)) continue;
      if (differenceInDays(now, row.postedAt) > freezeDays) {
        await tx.platformPost.update({ where: { id: row.id }, data: { viewsFrozen: true } });
        continue;
      }
      const data = {
        viewCount: Math.max(row.viewCount, post.views ?? row.viewCount),
        likeCount: Math.max(row.likeCount, post.likes ?? row.likeCount),
        commentCount: Math.max(row.commentCount, post.comments ?? row.commentCount),
        shareCount: Math.max(row.shareCount, post.shares ?? row.shareCount),
        ...(post.views === null ? {} : { viewsSyncedAt: now }),
      };
      await tx.platformPost.update({ where: { id: row.id }, data });
      if (post.views !== null) await appendViewSnapshot(row.id, { views: data.viewCount, likes: data.likeCount, comments: data.commentCount }, tx);
      updated++;
    }
    await tx.connectedAccount.update({ where: { id: account.id }, data: { boostedFacebookSyncState: jsonState(next) } });
    return { saved: true, discovered, updated };
  }, { timeout: 30_000 });
}
export async function runBoostedFacebookRefresh(options: {
  now?: () => Date; scraper?: ReturnType<typeof createFacebookScraper>; profileScraper?: ReturnType<typeof createFacebookResourceScraper>; maxPages?: number;
  /** Authenticated exact-account scope used by manual refresh. */
  accountScope?: { userId: string; accountId: string };
  manual?: boolean;
  pfmContext?: ReturnType<typeof createPfmBoostedBridgeContext>;
} = {}) {
  const result = { pages: 0, discovered: 0, updated: 0, errors: 0, status: "ok" };
  const now = options.now ?? (() => new Date());
  const scraper = options.scraper ?? createFacebookScraper();
  const profileScraper = options.profileScraper ?? createFacebookResourceScraper("PROFILE");
  const maxPages = Math.max(1, Math.min(options.maxPages ?? FACEBOOK_PAGES_PER_PASS, FACEBOOK_PAGES_PER_PASS));
  let requests = 0;
  let accountAttempts = 0;
  const maxRequests = maxPages + 10; // Resolver failures are bounded too.
  const settings = await getSiteSettings();
  const siteFreezeDays = settings.viewFreezeDays;
  const autoRefreshHour = getEffectiveAutoRefreshHour(settings);
  const pfmContext = options.pfmContext ?? createPfmBoostedBridgeContext();
  let afterAccountId: string | undefined;
  while (result.pages < maxPages && requests < maxRequests && accountAttempts < maxRequests) {
    const accounts = await prisma.connectedAccount.findMany({
      where: { ...(options.accountScope ? { id: options.accountScope.accountId, userId: options.accountScope.userId } : {}), platform: "INSTAGRAM", provider: "PARTNER", boostedFacebookScrapeUrl: { not: null }, disconnectedAt: null, campaign: { is: { fulfilment: "BOOSTED", archivedAt: null } } },
      select: { id: true, userId: true, username: true, campaignId: true, boostedFacebookScrapeUrl: true, boostedFacebookSyncState: true, campaign: { select: { viewFreezeDays: true } } },
      // Failed PFM sources get a checkpoint write. Oldest-updated-first moves
      // those rows behind untouched siblings on the next bounded cron pass.
      orderBy: [{ updatedAt: "asc" }, { id: "asc" }], take: 100,
      ...(afterAccountId ? { cursor: { id: afterAccountId }, skip: 1 } : {}),
    });
    for (const account of accounts) {
      if (result.pages >= maxPages || requests >= maxRequests || accountAttempts >= maxRequests) break;
      let expected = account.boostedFacebookSyncState;
      let state: FacebookSyncState | null = null;
      let savedPage = false;
      try {
        state = readFacebookSyncState(expected);
        if (state?.campaignId !== account.campaignId || state.handle !== account.boostedFacebookScrapeUrl) state = null;
        const resourceKind = state?.resourceKind ?? facebookResourceKind(expected);
        const resourceClient = resourceKind === "PROFILE" ? { resolvePage: profileScraper.resolveAccount, posts: profileScraper.posts } : scraper;
        if (state?.retryAfterUntil && Date.parse(state.retryAfterUntil) > now().getTime()) continue;
        if (state && !options.manual && Date.parse(state.nextSyncAt) > now().getTime()) continue;
        if (state?.completedAt && !options.manual && !settings.autoRefreshEnabled) continue;
        accountAttempts++;
        if (!state) {
          if (!options.scraper && !options.profileScraper && !process.env.RAPIDAPI_KEY) { result.status = "skipped-no-api-key"; continue; }
          requests++;
          state = { v: 1, campaignId: account.campaignId!, handle: account.boostedFacebookScrapeUrl!, resourceKind, pageId: await resourceClient.resolvePage(account.boostedFacebookScrapeUrl!), phase: "history", cursor: null, previousCursor: null, startDate: null, completedAt: null, nextSyncAt: now().toISOString(), revision: 0 };
        }
        // Prefer a verified same-owner native Facebook connection. The Page/
        // profile id resolved for this scrape source is the native identity;
        // usernames and campaign membership are never identity evidence.
        let counterpart = null;
        if (resourceKind === "PAGE") {
          try {
            counterpart = await findPfmBoostedCounterpart({ ...account, platform: "INSTAGRAM" }, state.pageId, "FACEBOOK");
          } catch {
            result.errors++;
            await deferPfmSourceRetry(account, expected, state, now());
            continue;
          }
        }
        if (counterpart) {
          let providerResult;
          try {
            providerResult = await syncPfmBoostedSource(counterpart, pfmContext, siteFreezeDays ?? undefined);
            result.errors += providerResult.errors;
          } catch {
            result.errors++;
            await deferPfmSourceRetry(account, expected, state, now());
            continue;
          }
          if (providerResult.errors === 0 && providerResult.feedCoverage) {
            let bridgePage;
            try {
              bridgePage = await buildCompletePfmBoostedPage(
                { ...account, platform: "INSTAGRAM" }, counterpart,
                providerResult.feedCoverage, "FACEBOOK",
                { targetFreezeDays: resolveViewFreezeDays(account.campaign?.viewFreezeDays ?? null, siteFreezeDays) },
              );
            } catch {
              result.errors++;
              await deferPfmSourceRetry(account, expected, state, now());
              continue;
            }
            if (bridgePage) {
              try {
                const saved = await persistFacebookPage({ account, expected, state, page: bridgePage, now: now(), siteFreezeDays, autoRefreshHour, trustedSource: { id: counterpart.id, userId: counterpart.userId, platformUserId: counterpart.platformUserId, providerAccountId: counterpart.providerAccountId, analyticsLinkProof: counterpart.analyticsLinkProof } });
                if (saved.saved) {
                  savedPage = true;
                  result.pages++;
                  result.discovered += saved.discovered;
                  result.updated += saved.updated;
                  await syncSwelloPostStatuses({}, { maxOperations: 3, maxRequests: 3, maxDurationMs: 15_000 }, { userId: account.userId, accountId: account.id });
                }
              } catch {
                result.errors++;
                await deferPfmSourceRetry(account, expected, state, now());
              }
              // Complete PFM coverage owns this account. Never buy the same
              // feed after success or after a DB/CAS persistence failure.
              continue;
            }
          }
        }
        if (!options.scraper && !options.profileScraper && !process.env.RAPIDAPI_KEY) { result.status = "skipped-no-api-key"; continue; }
        if (state.phase === "refresh" && !state.cursor) state = { ...state, startDate: subDays(now(), resolveViewFreezeDays(account.campaign?.viewFreezeDays ?? null, siteFreezeDays) + 1).toISOString().slice(0, 10) };
        const seen = new Set<string>();
        while (result.pages < maxPages && requests < maxRequests) {
          requests++;
          const page = await resourceClient.posts(state.pageId, state.cursor, state.startDate ?? undefined);
          if (page.cursor && seen.has(page.cursor)) throw new FacebookScraperError("payload");
          if (page.cursor) seen.add(page.cursor);
          const capturedAt = now();
          const saved = await persistFacebookPage({ account, expected, state, page, now: capturedAt, siteFreezeDays, autoRefreshHour });
          if (!saved.saved) break;
          result.pages++;
          savedPage = true;
          result.discovered += saved.discovered; result.updated += saved.updated;
          state = checkpointFacebookPage(state, page, capturedAt, autoRefreshHour);
          expected = jsonState(state) as Prisma.JsonValue;
          if (!page.cursor) break;
        }
        if (savedPage) await syncSwelloPostStatuses({}, { maxOperations: 3, maxRequests: 3, maxDurationMs: 15_000 }, { userId: account.userId, accountId: account.id });
      } catch (error) {
        result.errors++;
        // No cursor advances on failure. A rate limit stops the whole pass;
        // the next scheduled pass resumes the same page after Retry-After.
        if (error instanceof FacebookScraperError && state) {
          const retryAt = new Date(now().getTime() + error.retryAfterMs).toISOString();
          const retry = { ...state, nextSyncAt: retryAt, retryAfterUntil: retryAt };
          await prisma.$transaction(async tx => {
            if (!await lockEligibleAccount(tx, account)) return;
            const current = await tx.connectedAccount.findUnique({ where: { id: account.id }, select: { boostedFacebookSyncState: true } });
            if (current && sameState(current.boostedFacebookSyncState, expected)) await tx.connectedAccount.update({ where: { id: account.id }, data: { boostedFacebookSyncState: jsonState(retry) } });
          });
        }
        console.warn("[boosted-facebook] scan failed", { kind: error instanceof FacebookScraperError ? error.kind : "persistence" });
        if (error instanceof FacebookScraperError && ["rate-limit", "config"].includes(error.kind)) return { ...result, status: error.kind };
      }
    }
    if (accounts.length < 100) break;
    afterAccountId = accounts[accounts.length - 1].id;
  }
  return result;
}

/** Manual refresh entry point: never scans another account or tenant. */
export function refreshBoostedFacebookAccount(
  scope: { userId: string; accountId: string },
  options: Omit<Parameters<typeof runBoostedFacebookRefresh>[0], "accountScope"> = {},
) {
  if (!scope.userId || !scope.accountId) throw new Error("Exact Facebook refresh scope is required");
  return runBoostedFacebookRefresh({ ...options, accountScope: scope, manual: true });
}
