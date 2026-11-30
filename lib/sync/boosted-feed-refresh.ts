/** Shared public-feed engine. Network reads happen outside transactions;
 * each page, its metrics/history and its resume cursor commit together.
 * No hard history cutoff: the bounded pass yields its cursor to the next tick.
 *
 * Two rails may write through it (lockEligibleAccount is the authority):
 *  - PARTNER on a BOOSTED deal: retired 2026-10-21. Nothing schedules
 *    runBoostedFeedRefresh any more; the branch stays only so the dormant
 *    engine and its integration tests keep their meaning.
 *  - PUBLIC_HANDLE (tracking-only, added by username) on a normal deal or on no
 *    deal: lib/sync/public-handle-refresh.ts runs these.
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
import { isVerifiedSwelloMetricsOriginInTx } from "@/lib/swello/boosted-metrics-origin";
import { PUBLIC_HANDLE_PROVIDER } from "@/lib/connected-account/rails";
import {
  mirrorThumbnails,
  platformPostThumbnailFields,
} from "@/lib/inspiration/thumbnail-mirror";
import {
  BoostedFeedScraperError,
  type BoostedFeedPostPage,
  type BoostedFeedScraper,
  type BoostedFeedPlatform,
} from "@/lib/scrape/boosted-public-feed";
import {
  buildCompletePfmBoostedPage,
  createPfmBoostedBridgeContext,
  findPfmBoostedCounterpart,
  nativeIdentityFromBoostedPageId,
  syncPfmBoostedSource,
  lockValidAnalyticsLinkProof,
} from "@/lib/sync/pfm-boosted-bridge";
import type { AnalyticsAccountLinkProof } from "@/lib/sync/pfm-boosted-bridge";

export interface BoostedFeedSyncState {
  v: 1;
  platform: BoostedFeedPlatform;
  /** null = a tracking-only account on no deal. A change resets the scan. */
  campaignId: string | null;
  handle: string;
  pageId: string;
  phase: "history" | "refresh";
  cursor: string | null;
  previousCursor: string | null;
  startDate: string | null;
  completedAt: string | null;
  nextSyncAt: string;
  /** Provider/persistence retry gate. Absent on checkpoints written before this field. */
  retryAfterAt?: string | null;
  revision: number;
  /** Independent bounded old-row freeze scan; absent on older checkpoints. */
  swelloFreezeAfterId?: string | null;
}
export const BOOSTED_FEED_PAGES_PER_PASS = 20;
export const BOOSTED_FEED_PAGES_PER_ACCOUNT = 4;
export interface BoostedFeedAccount {
  platform: BoostedFeedPlatform;
  id: string;
  userId: string;
  username: string;
  campaignId: string | null;
  boostedFeedSyncState: Prisma.JsonValue | null;
  campaign: { viewFreezeDays: number | null } | null;
}
export function readBoostedFeedSyncState(
  value: unknown,
): BoostedFeedSyncState | null {
  if (value == null) return null;
  const s = value as BoostedFeedSyncState;
  if (
    s.v !== 1 ||
    !["INSTAGRAM", "TIKTOK", "YOUTUBE"].includes(s.platform) ||
    !(s.campaignId === null || typeof s.campaignId === "string") ||
    typeof s.handle !== "string" ||
    typeof s.pageId !== "string" ||
    !["history", "refresh"].includes(s.phase) ||
    !(s.cursor === null || typeof s.cursor === "string") ||
    !(s.previousCursor === null || typeof s.previousCursor === "string") ||
    !(s.startDate === null || /^\d{4}-\d{2}-\d{2}$/.test(s.startDate)) ||
    !(s.completedAt === null || Number.isFinite(Date.parse(s.completedAt))) ||
    !Number.isFinite(Date.parse(s.nextSyncAt)) ||
    !(
      s.retryAfterAt === undefined ||
      s.retryAfterAt === null ||
      (typeof s.retryAfterAt === "string" &&
        Number.isFinite(Date.parse(s.retryAfterAt)))
    ) ||
    !Number.isSafeInteger(s.revision) ||
    !(s.swelloFreezeAfterId === undefined || s.swelloFreezeAfterId === null || (typeof s.swelloFreezeAfterId === "string" && s.swelloFreezeAfterId.length > 0))
  )
    throw new BoostedFeedScraperError("payload");
  return s;
}
export function checkpointBoostedFeedPage(
  state: BoostedFeedSyncState,
  page: BoostedFeedPostPage,
  now: Date,
  autoRefreshHour = 6,
): BoostedFeedSyncState {
  if (
    page.cursor &&
    (page.cursor === state.cursor || page.cursor === state.previousCursor)
  )
    throw new BoostedFeedScraperError("payload");
  const terminal = page.cursor === null;
  return {
    ...state,
    revision: state.revision + 1,
    previousCursor: terminal ? null : state.cursor,
    cursor: page.cursor,
    phase: terminal ? "refresh" : state.phase,
    completedAt: state.completedAt ?? (terminal ? now.toISOString() : null),
    startDate: terminal ? null : state.startDate,
    nextSyncAt: (terminal
      ? nextAutoRefreshWindow(now, autoRefreshHour)
      : now
    ).toISOString(),
    retryAfterAt: null,
  };
}
function jsonState(state: BoostedFeedSyncState): Prisma.InputJsonObject {
  return { ...state };
}
function sameState(a: unknown, b: unknown): boolean {
  return isDeepStrictEqual(a, b);
}

/** Re-read and lock the account and campaign AFTER the provider returns. */
async function lockEligibleAccount(
  tx: Prisma.TransactionClient,
  account: BoostedFeedAccount,
  trustedSource?: {
    id: string;
    userId: string;
    platform: BoostedFeedPlatform;
    platformUserId: string | null;
    providerAccountId: string | null;
    analyticsLinkProof?: AnalyticsAccountLinkProof;
  },
): Promise<boolean> {
  // Publication/linking locks campaign before account. PostgreSQL's joined
  // FOR UPDATE OF a,c locks a first and deadlocks against that order.
  // Pin the campaign explicitly, then revalidate both rows while locking a.
  // An unbound tracking-only account has no campaign to pin.
  if (account.campaignId)
    await tx.$queryRaw`SELECT id FROM "Campaign" WHERE id=${account.campaignId} FOR UPDATE`;
  if (trustedSource) {
    if (!trustedSource.providerAccountId || !trustedSource.platformUserId) return false;
    const providerAccountId = trustedSource.providerAccountId;
    const platformUserId = trustedSource.platformUserId;
    await tx.$queryRaw`SELECT "id" FROM "ConnectedAccount" WHERE "id" IN (${account.id}, ${trustedSource.id}) ORDER BY "id" FOR UPDATE`;
    const source = await tx.connectedAccount.findFirst({
      where: {
        id: trustedSource.id,
        userId: trustedSource.userId,
        platform: trustedSource.platform,
        platformUserId,
        providerAccountId,
        provider: "POST_FOR_ME",
        accessToken: { not: "" },
        disconnectedAt: null,
      },
      select: { id: true },
    });
    if (!source || trustedSource.userId !== account.userId || trustedSource.platform !== account.platform)
      return false;
    if (trustedSource.analyticsLinkProof) {
      const proof = trustedSource.analyticsLinkProof;
      if (proof.targetAccountId !== account.id || proof.sourceAccountId !== trustedSource.id ||
          proof.metricPlatform !== account.platform || !(await lockValidAnalyticsLinkProof(tx, proof))) return false;
    }
  }
  // Eligible = a live token-less row that is either a (retired) PARTNER handle
  // on an unarchived BOOSTED deal, or a tracking-only PUBLIC_HANDLE row on no
  // deal or on a non-BOOSTED deal that is not brand-sponsored (no brand, or a
  // COMMUNITY org's). A login row (any token) never qualifies: its own
  // provider sync owns its posts.
  const binding = account.campaignId
    ? Prisma.sql`a."campaignId" = ${account.campaignId}`
    : Prisma.sql`a."campaignId" IS NULL`;
  const rows = await tx.$queryRaw<{ id: string }[]>`
    SELECT a."id" FROM "ConnectedAccount" a LEFT JOIN "Campaign" c ON c."id" = a."campaignId"
    LEFT JOIN "User" b ON b."id" = c."brandId"
    WHERE a."id" = ${account.id} AND ${binding}
      AND a."userId" = ${account.userId}
      AND a."username" = ${account.username} AND a."platform" = ${account.platform}::"Platform"
      AND a."disconnectedAt" IS NULL AND a."accessToken" = ''
      AND (
        (a."provider" = 'PARTNER' AND c."fulfilment" = 'BOOSTED' AND c."archivedAt" IS NULL)
        OR (a."provider" = ${PUBLIC_HANDLE_PROVIDER}
          AND (a."campaignId" IS NULL OR (c."fulfilment" <> 'BOOSTED'
            AND (c."brandId" IS NULL OR b."orgType" = 'COMMUNITY'))))
      )
    FOR UPDATE OF a`;
  return rows.length === 1;
}
export async function persistBoostedFeedPage(args: {
  account: BoostedFeedAccount;
  expected: Prisma.JsonValue | null;
  state: BoostedFeedSyncState;
  page: BoostedFeedPostPage;
  now: Date;
  siteFreezeDays: number | null;
  autoRefreshHour?: number;
  /** Write the page's posts but leave the resume cursor where it is (only the
   * revision moves, so the CAS still holds). Used for the newest-page pass that
   * runs ahead of a history cursor whose own page keeps failing: the newest
   * posts land, and the history checkpoint is neither advanced nor replaced. */
  keepCheckpoint?: boolean;
  /** Optional verified PFM source for a zero-public-call manual bridge. It is
   * locked and revalidated in the same transaction as the target write. */
  trustedSource?: {
    id: string;
    userId: string;
    platform: BoostedFeedPlatform;
    platformUserId: string | null;
    providerAccountId: string | null;
    analyticsLinkProof?: AnalyticsAccountLinkProof;
  };
}): Promise<{ saved: boolean; discovered: number; updated: number; checkpoint?: BoostedFeedSyncState }> {
  const { account, expected, state, page, now } = args;
  const next = args.keepCheckpoint
    ? { ...state, revision: state.revision + 1 }
    : checkpointBoostedFeedPage(state, page, now, args.autoRefreshHour);
  // Asset fetches never hold a database lock. A failed mirror follows the
  // existing durable-thumbnail contract and never stalls cursor progress.
  const thumbnails = await mirrorThumbnails(
    page.posts.map((p) => ({ key: p.id, url: p.thumbnail })),
  );
  return prisma.$transaction(
    async (tx) => {
      if (!(await lockEligibleAccount(tx, account, args.trustedSource)))
        return { saved: false, discovered: 0, updated: 0 };
      const current = await tx.connectedAccount.findUnique({
        where: { id: account.id },
        select: { boostedFeedSyncState: true },
      });
      if (!current || !sameState(current.boostedFeedSyncState, expected))
        return { saved: false, discovered: 0, updated: 0 };
      const { campaignViewFreezeDays, ...pay } = await loadCampaignPaySnapshot(
        account.id,
        tx,
      );
      const freezeDays = resolveViewFreezeDays(
        campaignViewFreezeDays,
        args.siteFreezeDays,
      );
      // Once history is complete the provider date filter omits older rows.
      // Freeze them independently of which posts this page happens to contain.
      await tx.platformPost.updateMany({
        where: {
          connectedAccountId: account.id,
          platform: account.platform,
          viewsFrozen: false,
          postedAt: { lt: subDays(now, freezeDays + 1) },
          OR: [
            { scheduledPostTarget: { is: null } },
            {
              scheduledPostTarget: {
                is: {
                  scheduledPost: {
                    premiumRail: true,
                    publishHandoff: { not: null },
                  },
                },
              },
            },
          ],
        },
        data: { viewsFrozen: true },
      });
      // The bounded tail advances as rows freeze. Swello has no sheet marker;
      // authenticate its linked origin before applying the SAME old-row rule.
      if (account.platform === "INSTAGRAM") {
      const expiredSwello = await tx.platformPost.findMany({ where: {
        connectedAccountId: account.id, platform: account.platform, viewsFrozen: false,
        ...(state.swelloFreezeAfterId ? { id: { gt: state.swelloFreezeAfterId } } : {}),
        postedAt: { lt: subDays(now, freezeDays + 1) },
        scheduledPostTarget: { is: { scheduledPost: { publishTransport: "SWELLO" } } },
      }, select: { id: true }, orderBy: { id: "asc" }, take: 21 });
      next.swelloFreezeAfterId = expiredSwello.length > 20 ? expiredSwello[19].id : null;
      for (const expired of expiredSwello.slice(0, 20)) {
        await tx.$queryRaw`SELECT id FROM "PlatformPost" WHERE id=${expired.id} FOR UPDATE`;
        if (await isVerifiedSwelloMetricsOriginInTx(tx, expired.id)) await tx.platformPost.updateMany({ where: { id: expired.id, connectedAccountId: account.id, platform: account.platform, viewsFrozen: false, postedAt: { lt: subDays(now, freezeDays + 1) } }, data: { viewsFrozen: true } });
      }
      }
      let discovered = 0,
        updated = 0;
      for (const [index, post] of page.posts.entries()) {
        const bridgePost = post as typeof post & {
          metricsObservedAt?: unknown;
          metricsFinal?: unknown;
        };
        const outsideWindow = differenceInDays(now, post.postedAt) > freezeDays;
        const finalizedBridgeMetrics =
          args.trustedSource && bridgePost.metricsFinal === true
            ? bridgePost.metricsObservedAt
            : null;
        if (
          finalizedBridgeMetrics !== null &&
          (!(finalizedBridgeMetrics instanceof Date) ||
            !Number.isFinite(finalizedBridgeMetrics.getTime()) ||
            finalizedBridgeMetrics > now ||
            !outsideWindow)
        ) throw new BoostedFeedScraperError("payload");
        const matches = await tx.platformPost.findMany({
          where: {
            connectedAccountId: account.id,
            platform: account.platform,
            OR: [
              { platformPostId: { in: [post.id, post.sourceId] } },
              { permalinkUrl: post.url },
            ],
          },
          select: { id: true, platform: true },
        });
        if (
          matches.length > 1 ||
          matches.some((match) => match.platform !== account.platform)
        ) throw new BoostedFeedScraperError("payload");
        let rowId = matches[0]?.id;
        if (!rowId) {
          const created = await tx.platformPost.createMany({
            skipDuplicates: true,
            data: [
              {
                connectedAccountId: account.id,
                platform: account.platform,
                platformPostId: post.id,
                caption: post.caption,
                permalinkUrl: post.url,
                mediaType: post.mediaType,
                ...platformPostThumbnailFields(thumbnails[index]),
                postedAt: post.postedAt,
                viewCount: post.views ?? 0,
                likeCount: post.likes ?? 0,
                commentCount: post.comments ?? 0,
                shareCount: post.shares ?? 0,
                viewsFrozen: outsideWindow,
                viewsSyncedAt:
                  post.views === null
                    ? null
                    : finalizedBridgeMetrics ?? now,
                milestoneEmailedViews: highestTierReached(post.views ?? 0),
                ...pay,
              },
            ],
          });
          const found = await tx.platformPost.findFirst({
            where: {
              connectedAccountId: account.id,
              platform: account.platform,
              platformPostId: post.id,
            },
            select: { id: true, platform: true },
          });
          if (!found || found.platform !== account.platform)
            throw new BoostedFeedScraperError("payload");
          rowId = found.id;
          if (created.count === 1) {
            discovered++;
            if (post.views !== null && finalizedBridgeMetrics === null)
              await appendViewSnapshot(
                rowId,
                {
                  views: post.views,
                  likes: post.likes,
                  comments: post.comments,
                },
                tx,
              );
            continue;
          }
        }
        // Serialize with other metric writers before reading every count. GREATEST
        // alone on views would still let concurrent likes/comments move backwards.
        await tx.$queryRaw`SELECT "id" FROM "PlatformPost" WHERE "id" = ${rowId} FOR UPDATE`;
        const row = await tx.platformPost.findUnique({
          where: { id: rowId },
          select: {
            id: true,
            connectedAccountId: true,
            platform: true,
            caption: true,
            viewCount: true,
            likeCount: true,
            commentCount: true,
            shareCount: true,
            postedAt: true,
            viewsFrozen: true,
            excludeFromEarnings: true,
            markedIrrelevantAt: true,
            scheduledPostTarget: {
              select: {
                scheduledPost: {
                  select: { premiumRail: true, publishHandoff: true },
                },
              },
            },
          },
        });
        // A stored caption is never replaced, but an empty one is filled (YouTube
        // rows were created with an empty description). Done before the frozen
        // and excluded skips below: those rows still read as captionless.
        if (
          row &&
          row.connectedAccountId === account.id &&
          row.platform === account.platform &&
          (row.caption === null || row.caption === "") &&
          post.caption?.trim()
        )
          await tx.platformPost.update({
            where: { id: row.id },
            data: { caption: post.caption },
          });
        if (
          !row ||
          row.connectedAccountId !== account.id ||
          row.platform !== account.platform ||
          (finalizedBridgeMetrics !== null &&
            differenceInDays(now, row.postedAt) <= freezeDays) ||
          row.viewsFrozen ||
          row.excludeFromEarnings ||
          row.markedIrrelevantAt
        )
          continue;
        const origin = row.scheduledPostTarget?.scheduledPost;
        if (origin && (!origin.premiumRail || origin.publishHandoff == null) && !(await isVerifiedSwelloMetricsOriginInTx(tx, row.id)))
          continue;
        if (differenceInDays(now, row.postedAt) > freezeDays) {
          await tx.platformPost.update({
            where: { id: row.id },
            data: { viewsFrozen: true },
          });
          continue;
        }
        const data = {
          viewCount: Math.max(row.viewCount, post.views ?? row.viewCount),
          likeCount: Math.max(row.likeCount, post.likes ?? row.likeCount),
          commentCount: Math.max(
            row.commentCount,
            post.comments ?? row.commentCount,
          ),
          shareCount: Math.max(row.shareCount, post.shares ?? row.shareCount),
          ...(post.views === null ? {} : { viewsSyncedAt: now }),
        };
        await tx.platformPost.update({ where: { id: row.id }, data });
        if (post.views !== null)
          await appendViewSnapshot(
            row.id,
            {
              views: data.viewCount,
              likes: data.likeCount,
              comments: data.commentCount,
            },
            tx,
          );
        updated++;
      }
      await tx.connectedAccount.update({
        where: { id: account.id },
        data: {
          boostedFeedSyncState: jsonState(next),
          ...(!args.keepCheckpoint && account.platform === "YOUTUBE" && next.completedAt
            ? { boostedScanCompletedAt: new Date(next.completedAt) }
            : {}),
        },
      });
      return { saved: true, discovered, updated, checkpoint: next };
    },
    { timeout: 30_000 },
  );
}
export interface BoostedFeedAccountRefreshResult {
  pages: number;
  discovered: number;
  updated: number;
  errors: number;
  requests: number;
  skipped: boolean;
  status: "ok" | "rate-limit" | "config" | "budget";
}

function finiteBudget(
  value: number | undefined,
  fallback: number,
  ceiling: number,
): number {
  const candidate = value ?? fallback;
  if (!Number.isFinite(candidate) || candidate < 0) return 0;
  return Math.min(Math.floor(candidate), ceiling);
}

/**
 * Refresh one caller-supplied public-feed account (PARTNER or PUBLIC_HANDLE)
 * without discovering or touching any sibling account. The transaction in
 * `persistBoostedFeedPage` remains the authority after every provider response:
 * it locks and rechecks the exact account's owner, campaign, handle, platform,
 * rail and live state, then CASes the checkpoint before writing posts.
 *
 * `force` bypasses only the cadence timestamp. It does not bypass eligibility,
 * cursor/CAS checks, per-account page limits, or provider request budgets.
 */
export async function refreshBoostedFeedAccount(options: {
  account: BoostedFeedAccount;
  scraper: BoostedFeedScraper;
  siteFreezeDays: number | null;
  autoRefreshHour?: number;
  now?: () => Date;
  maxPages?: number;
  maxRequests?: number;
  force?: boolean;
}): Promise<BoostedFeedAccountRefreshResult> {
  const result: BoostedFeedAccountRefreshResult = {
    pages: 0,
    discovered: 0,
    updated: 0,
    errors: 0,
    requests: 0,
    skipped: false,
    status: "ok",
  };
  const now = options.now ?? (() => new Date());
  const scraper = options.scraper;
  const maxPages = finiteBudget(
    options.maxPages,
    BOOSTED_FEED_PAGES_PER_ACCOUNT,
    BOOSTED_FEED_PAGES_PER_ACCOUNT,
  );
  const maxRequests = finiteBudget(
    options.maxRequests,
    maxPages + 1,
    BOOSTED_FEED_PAGES_PER_ACCOUNT + 1,
  );
  const account = options.account;
  // No campaignId check here: an unbound tracking-only account is eligible,
  // and lockEligibleAccount refuses an unbound PARTNER row before any write.
  if (
    maxPages === 0 ||
    maxRequests === 0 ||
    account.platform !== scraper.platform
  ) {
    return { ...result, skipped: true };
  }

  let expected = account.boostedFeedSyncState;
  let state: BoostedFeedSyncState | null = null;
  try {
    state = readBoostedFeedSyncState(expected);
    if (
      state?.campaignId !== account.campaignId ||
      state.handle !== account.username ||
      state.platform !== scraper.platform
    )
      state = null;
    if (state) {
      const nowMs = now().getTime();
      if (
        (state.retryAfterAt && Date.parse(state.retryAfterAt) > nowMs) ||
        (!options.force && Date.parse(state.nextSyncAt) > nowMs)
      )
        return { ...result, skipped: true };
    }
    if (!state) {
      if (result.requests >= maxRequests)
        return { ...result, skipped: true };
      result.requests++;
      state = {
        v: 1,
        platform: scraper.platform,
        campaignId: account.campaignId,
        handle: account.username,
        pageId: await scraper.resolve(account.username),
        phase: "history",
        cursor: null,
        previousCursor: null,
        startDate: null,
        completedAt: null,
        nextSyncAt: now().toISOString(),
        revision: 0,
      };
    }
    if (state.phase === "refresh" && !state.cursor)
      state = {
        ...state,
        startDate: subDays(
          now(),
          resolveViewFreezeDays(
            account.campaign?.viewFreezeDays ?? null,
            options.siteFreezeDays,
          ) + 1,
        )
          .toISOString()
          .slice(0, 10),
      };
    // A history cursor whose page keeps failing (retryAfterAt is set, and a
    // success clears it) must not starve fresh posts: read the newest page from
    // the top first and store its posts, keeping the history cursor untouched.
    // Chosen over "switch to refresh after N failures" because that would drop
    // the unread history; this keeps history as the background cursor and costs
    // one request per attempt, only while the cursor is failing.
    if (
      state.phase === "history" &&
      state.cursor &&
      state.retryAfterAt &&
      result.requests < maxRequests
    ) {
      result.requests++;
      const newest = await scraper.posts(state.pageId, null);
      const saved = await persistBoostedFeedPage({
        account,
        expected,
        state,
        page: newest,
        now: now(),
        siteFreezeDays: options.siteFreezeDays,
        autoRefreshHour: options.autoRefreshHour,
        keepCheckpoint: true,
      });
      if (saved.saved) {
        result.pages++;
        result.discovered += saved.discovered;
        result.updated += saved.updated;
        state = saved.checkpoint!;
        expected = jsonState(state) as Prisma.JsonValue;
      }
    }
    const seen = new Set<string>();
    while (
      result.pages < maxPages &&
      result.requests < maxRequests
    ) {
      result.requests++;
      const page = await scraper.posts(
        state.pageId,
        state.cursor,
        state.startDate ?? undefined,
      );
      if (page.cursor && seen.has(page.cursor))
        throw new BoostedFeedScraperError("payload");
      if (page.cursor) seen.add(page.cursor);
      const saved = await persistBoostedFeedPage({
        account,
        expected,
        state,
        page,
        now: now(),
        siteFreezeDays: options.siteFreezeDays,
        autoRefreshHour: options.autoRefreshHour,
      });
      if (!saved.saved) break;
      result.pages++;
      result.discovered += saved.discovered;
      result.updated += saved.updated;
      state = saved.checkpoint!;
      expected = jsonState(state) as Prisma.JsonValue;
      if (!page.cursor) break;
    }
  } catch (error) {
    result.errors++;
    // Leave the cursor on the failed page. Revalidate under the same locks used
    // by successful persistence before touching the retry checkpoint.
    await prisma.$transaction(async (tx) => {
      if (!(await lockEligibleAccount(tx, account))) return;
      const current = await tx.connectedAccount.findUnique({
        where: { id: account.id },
        select: { boostedFeedSyncState: true },
      });
      if (!current || !sameState(current.boostedFeedSyncState, expected))
        return;
      const delay =
        error instanceof BoostedFeedScraperError
          ? error.retryAfterMs
          : 60_000;
      const retryAfterAt = new Date(now().getTime() + delay).toISOString();
      await tx.connectedAccount.update({
        where: { id: account.id },
        data: {
          updatedAt: now(),
          ...(state
            ? {
                boostedFeedSyncState: jsonState({
                  ...state,
                  nextSyncAt: retryAfterAt,
                  retryAfterAt,
                }),
              }
            : {}),
        },
      });
    });
    console.warn("[boosted-feed] scan failed", {
      kind:
        error instanceof BoostedFeedScraperError
          ? error.kind
          : "persistence",
      ...(error instanceof BoostedFeedScraperError && error.cause
        ? { cause: error.cause }
        : {}),
    });
    if (
      error instanceof BoostedFeedScraperError &&
      ["rate-limit", "config", "budget"].includes(error.kind)
    )
      result.status = error.kind as "rate-limit" | "config" | "budget";
  }
  return result;
}

/** Best-effort fairness rotation after a pre-write bridge failure. */
async function rotateFailedBoostedAttempt(
  account: BoostedFeedAccount,
  expected: Prisma.JsonValue | null,
  attemptedAt: Date,
): Promise<void> {
  try {
    await prisma.$transaction(async (tx) => {
      if (!(await lockEligibleAccount(tx, account))) return;
      const current = await tx.connectedAccount.findUnique({
        where: { id: account.id },
        select: { boostedFeedSyncState: true },
      });
      if (!current || !sameState(current.boostedFeedSyncState, expected)) return;
      await tx.connectedAccount.update({
        where: { id: account.id },
        data: { updatedAt: attemptedAt },
      });
    });
  } catch {
    // The original provider/DB error is already counted. Rotation is only a
    // fairness hint and must never replace it with a second failure.
  }
}

export async function runBoostedFeedRefresh(options: {
  now?: () => Date;
  scraper: BoostedFeedScraper;
  maxPages?: number;
}) {
  const result = {
    pages: 0,
    discovered: 0,
    updated: 0,
    errors: 0,
    status: "ok",
  };
  const now = options.now ?? (() => new Date());
  const scraper = options.scraper;
  const maxPages = Math.max(
    1,
    Math.min(
      options.maxPages ?? BOOSTED_FEED_PAGES_PER_PASS,
      BOOSTED_FEED_PAGES_PER_PASS,
    ),
  );
  let requests = 0;
  const maxRequests = maxPages + 10; // Resolver failures are bounded too.
  let accountAttempts = 0;
  const settings = await getSiteSettings();
  const siteFreezeDays = settings.viewFreezeDays;
  const autoRefreshHour = getEffectiveAutoRefreshHour(settings);
  const pfmContext = createPfmBoostedBridgeContext();
  let afterAccountId: string | undefined;
  while (
    result.pages < maxPages &&
    requests < maxRequests &&
    accountAttempts < maxRequests
  ) {
    const accounts = await prisma.connectedAccount.findMany({
      where: {
        platform: scraper.platform,
        provider: "PARTNER",
        disconnectedAt: null,
        campaign: { is: { fulfilment: "BOOSTED", archivedAt: null } },
      },
      select: {
        platform: true,
        id: true,
        userId: true,
        username: true,
        campaignId: true,
        boostedFeedSyncState: true,
        campaign: { select: { viewFreezeDays: true } },
      },
      orderBy: [{ updatedAt: "asc" }, { id: "asc" }],
      take: 100,
      ...(afterAccountId ? { cursor: { id: afterAccountId }, skip: 1 } : {}),
    });
    for (const account of accounts) {
      if (
        result.pages >= maxPages ||
        requests >= maxRequests ||
        accountAttempts >= maxRequests
      ) break;
      let dueState: BoostedFeedSyncState | null = null;
      try {
        dueState = readBoostedFeedSyncState(account.boostedFeedSyncState);
        if (
          dueState?.campaignId !== account.campaignId ||
          dueState.handle !== account.username ||
          dueState.platform !== scraper.platform
        ) dueState = null;
      } catch {
        // The public exact-account path owns corrupt checkpoint retry state.
        dueState = null;
      }
      if (dueState?.completedAt && !settings.autoRefreshEnabled) continue;
      if (dueState) {
        const nowMs = now().getTime();
        if (
          (dueState.retryAfterAt && Date.parse(dueState.retryAfterAt) > nowMs) ||
          Date.parse(dueState.nextSyncAt) > nowMs
        ) continue;
      }
      // One bounded roster attempt is charged before any counterpart lookup
      // or PFM/public provider work. A complete PFM bridge can consume many
      // feed pages internally, so public request counters alone do not bound
      // a pass whose early accounts repeatedly fail before saving a page.
      accountAttempts++;

      if (dueState) {
        const nativeIdentity = nativeIdentityFromBoostedPageId(
          scraper.platform,
          dueState.pageId,
        );
        let counterpart;
        try {
          counterpart = await findPfmBoostedCounterpart(
            { ...account, platform: scraper.platform },
            nativeIdentity,
          );
        } catch {
          // A database identity lookup failure is not evidence that no PFM
          // counterpart exists. Report it and avoid buying a fallback feed.
          result.errors++;
          await rotateFailedBoostedAttempt(
            { ...account, platform: scraper.platform },
            account.boostedFeedSyncState,
            now(),
          );
          continue;
        }
        if (counterpart) {
          let providerResult;
          try {
            providerResult = await syncPfmBoostedSource(
              counterpart,
              pfmContext,
              siteFreezeDays ?? undefined,
            );
            result.errors += providerResult.errors;
          } catch {
            result.errors++;
            providerResult = null;
          }
          if (providerResult?.errors === 0 && providerResult.feedCoverage) {
            let bridgePage;
            try {
              bridgePage = await buildCompletePfmBoostedPage(
                { ...account, platform: scraper.platform },
                counterpart,
                providerResult.feedCoverage,
                scraper.platform,
                {
                  targetFreezeDays: resolveViewFreezeDays(
                    account.campaign?.viewFreezeDays ?? null,
                    siteFreezeDays,
                  ),
                },
              );
            } catch {
              // The PFM feed completed but its durable rows could not be read.
              // A paid public call cannot heal that persistence failure.
              result.errors++;
              await rotateFailedBoostedAttempt(
                { ...account, platform: scraper.platform },
                account.boostedFeedSyncState,
                now(),
              );
              continue;
            }
            if (bridgePage) {
              try {
                const saved = await persistBoostedFeedPage({
                  account: { ...account, platform: scraper.platform },
                  expected: account.boostedFeedSyncState,
                  state: dueState,
                  page: bridgePage,
                  now: now(),
                  siteFreezeDays,
                  autoRefreshHour,
                  trustedSource: {
                    id: counterpart.id,
                    userId: counterpart.userId,
                    platform: scraper.platform,
                    platformUserId: counterpart.platformUserId,
                    providerAccountId: counterpart.providerAccountId,
                    analyticsLinkProof: counterpart.analyticsLinkProof,
                  },
                });
                if (saved.saved) {
                  result.pages++;
                  result.discovered += saved.discovered;
                  result.updated += saved.updated;
                }
              } catch {
                result.errors++;
                await rotateFailedBoostedAttempt(
                  { ...account, platform: scraper.platform },
                  account.boostedFeedSyncState,
                  now(),
                );
              }
              // A complete PFM drain owns this account. Never buy the same
              // feed after either a successful write or a DB/CAS failure.
              continue;
            }
          }
        }
      }
      const one = await refreshBoostedFeedAccount({
        account: { ...account, platform: scraper.platform },
        scraper,
        now,
        siteFreezeDays,
        autoRefreshHour,
        maxPages: Math.min(
          BOOSTED_FEED_PAGES_PER_ACCOUNT,
          maxPages - result.pages,
        ),
        maxRequests: maxRequests - requests,
      });
      requests += one.requests;
      result.pages += one.pages;
      result.discovered += one.discovered;
      result.updated += one.updated;
      result.errors += one.errors;
      if (one.status !== "ok") return { ...result, status: one.status };
    }
    if (accounts.length < 100) break;
    afterAccountId = accounts[accounts.length - 1].id;
  }
  return result;
}
