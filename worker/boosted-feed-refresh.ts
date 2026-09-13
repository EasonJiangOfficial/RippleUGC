/** BoostedFeed PARTNER accounts only. Network reads happen outside transactions;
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
import { isVerifiedSwelloMetricsOriginInTx } from "@/lib/swello/boosted-metrics-origin";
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

export interface BoostedFeedSyncState {
  v: 1;
  platform: BoostedFeedPlatform;
  campaignId: string;
  handle: string;
  pageId: string;
  phase: "history" | "refresh";
  cursor: string | null;
  previousCursor: string | null;
  startDate: string | null;
  completedAt: string | null;
  nextSyncAt: string;
  revision: number;
  /** Independent bounded old-row freeze scan; absent on older checkpoints. */
  swelloFreezeAfterId?: string | null;
}
export const BOOSTED_FEED_PAGES_PER_PASS = 20;
export const BOOSTED_FEED_PAGES_PER_ACCOUNT = 4;
interface Account {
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
    typeof s.campaignId !== "string" ||
    typeof s.handle !== "string" ||
    typeof s.pageId !== "string" ||
    !["history", "refresh"].includes(s.phase) ||
    !(s.cursor === null || typeof s.cursor === "string") ||
    !(s.previousCursor === null || typeof s.previousCursor === "string") ||
    !(s.startDate === null || /^\d{4}-\d{2}-\d{2}$/.test(s.startDate)) ||
    !(s.completedAt === null || Number.isFinite(Date.parse(s.completedAt))) ||
    !Number.isFinite(Date.parse(s.nextSyncAt)) ||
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
  account: Account,
): Promise<boolean> {
  // Publication/linking locks campaign before account. PostgreSQL's joined
  // FOR UPDATE OF a,c locks a first and deadlocks against that order.
  // Pin the campaign explicitly, then revalidate both rows while locking a.
  if (!account.campaignId) return false;
  await tx.$queryRaw`SELECT id FROM "Campaign" WHERE id=${account.campaignId} FOR UPDATE`;
  const rows = await tx.$queryRaw<{ id: string }[]>`
    SELECT a."id" FROM "ConnectedAccount" a JOIN "Campaign" c ON c."id" = a."campaignId"
    WHERE a."id" = ${account.id} AND a."campaignId" = ${account.campaignId}
      AND a."userId" = ${account.userId}
      AND a."username" = ${account.username} AND a."platform" = ${account.platform}::"Platform"
      AND a."provider" = 'PARTNER' AND a."disconnectedAt" IS NULL
      AND c."fulfilment" = 'BOOSTED' AND c."archivedAt" IS NULL
    FOR UPDATE OF a`;
  return rows.length === 1;
}
export async function persistBoostedFeedPage(args: {
  account: Account;
  expected: Prisma.JsonValue | null;
  state: BoostedFeedSyncState;
  page: BoostedFeedPostPage;
  now: Date;
  siteFreezeDays: number | null;
  autoRefreshHour?: number;
}): Promise<{ saved: boolean; discovered: number; updated: number; checkpoint?: BoostedFeedSyncState }> {
  const { account, expected, state, page, now } = args;
  const next = checkpointBoostedFeedPage(state, page, now, args.autoRefreshHour);
  // Asset fetches never hold a database lock. A failed mirror follows the
  // existing durable-thumbnail contract and never stalls cursor progress.
  const thumbnails = await mirrorThumbnails(
    page.posts.map((p) => ({ key: p.id, url: p.thumbnail })),
  );
  return prisma.$transaction(
    async (tx) => {
      if (!(await lockEligibleAccount(tx, account)))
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
        connectedAccountId: account.id, viewsFrozen: false,
        ...(state.swelloFreezeAfterId ? { id: { gt: state.swelloFreezeAfterId } } : {}),
        postedAt: { lt: subDays(now, freezeDays + 1) },
        scheduledPostTarget: { is: { scheduledPost: { publishTransport: "SWELLO" } } },
      }, select: { id: true }, orderBy: { id: "asc" }, take: 21 });
      next.swelloFreezeAfterId = expiredSwello.length > 20 ? expiredSwello[19].id : null;
      for (const expired of expiredSwello.slice(0, 20)) {
        await tx.$queryRaw`SELECT id FROM "PlatformPost" WHERE id=${expired.id} FOR UPDATE`;
        if (await isVerifiedSwelloMetricsOriginInTx(tx, expired.id)) await tx.platformPost.updateMany({ where: { id: expired.id, viewsFrozen: false, postedAt: { lt: subDays(now, freezeDays + 1) } }, data: { viewsFrozen: true } });
      }
      }
      let discovered = 0,
        updated = 0;
      for (const [index, post] of page.posts.entries()) {
        const matches = await tx.platformPost.findMany({
          where: {
            connectedAccountId: account.id,
            OR: [
              { platformPostId: { in: [post.id, post.sourceId] } },
              { permalinkUrl: post.url },
            ],
          },
          select: { id: true },
        });
        if (matches.length > 1) throw new BoostedFeedScraperError("payload");
        let rowId = matches[0]?.id;
        const outsideWindow = differenceInDays(now, post.postedAt) > freezeDays;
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
                viewsSyncedAt: post.views === null ? null : now,
                milestoneEmailedViews: highestTierReached(post.views ?? 0),
                ...pay,
              },
            ],
          });
          const found = await tx.platformPost.findUnique({
            where: {
              connectedAccountId_platformPostId: {
                connectedAccountId: account.id,
                platformPostId: post.id,
              },
            },
            select: { id: true },
          });
          if (!found)
            throw new Error("BoostedFeed post insert did not resolve");
          rowId = found.id;
          if (created.count === 1) {
            discovered++;
            if (post.views !== null)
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
        if (
          !row ||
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
          ...(account.platform === "YOUTUBE" && next.completedAt
            ? { boostedScanCompletedAt: new Date(next.completedAt) }
            : {}),
        },
      });
      return { saved: true, discovered, updated, checkpoint: next };
    },
    { timeout: 30_000 },
  );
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
  const settings = await getSiteSettings();
  const siteFreezeDays = settings.viewFreezeDays;
  const autoRefreshHour = getEffectiveAutoRefreshHour(settings);
  let afterAccountId: string | undefined;
  while (result.pages < maxPages && requests < maxRequests) {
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
      if (result.pages >= maxPages || requests >= maxRequests) break;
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
        if (state && Date.parse(state.nextSyncAt) > now().getTime()) continue;
        if (state?.completedAt && !settings.autoRefreshEnabled) continue;
        if (!state) {
          requests++;
          state = {
            v: 1,
            platform: scraper.platform,
            campaignId: account.campaignId!,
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
                siteFreezeDays,
              ) + 1,
            )
              .toISOString()
              .slice(0, 10),
          };
        const seen = new Set<string>();
        let accountPages = 0;
        while (
          result.pages < maxPages &&
          requests < maxRequests &&
          accountPages < BOOSTED_FEED_PAGES_PER_ACCOUNT
        ) {
          accountPages++;
          requests++;
          const page = await scraper.posts(
            state.pageId,
            state.cursor,
            state.startDate ?? undefined,
          );
          result.pages++;
          if (page.cursor && seen.has(page.cursor))
            throw new BoostedFeedScraperError("payload");
          if (page.cursor) seen.add(page.cursor);
          const capturedAt = now();
          const saved = await persistBoostedFeedPage({
            account: { ...account, platform: scraper.platform },
            expected,
            state,
            page,
            now: capturedAt,
            siteFreezeDays,
            autoRefreshHour,
          });
          if (!saved.saved) break;
          result.discovered += saved.discovered;
          result.updated += saved.updated;
          // Use the exact committed state, including the independent freeze
          // cursor; rebuilding only the feed cursor breaks the next page CAS.
          state = saved.checkpoint!;
          expected = jsonState(state) as Prisma.JsonValue;
          if (!page.cursor) break;
        }
      } catch (error) {
        result.errors++;
        // No cursor advances on failure. A rate limit stops the whole pass;
        // the next scheduled pass resumes the same page after Retry-After.
        // Touch the attempt even for an invalid checkpoint/resolver failure so
        // an unreadable early handle cannot starve later accounts every tick.
        await prisma.$transaction(async (tx) => {
          if (
            !(await lockEligibleAccount(tx, {
              ...account,
              platform: scraper.platform,
            }))
          )
            return;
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
          await tx.connectedAccount.update({
            where: { id: account.id },
            data: {
              updatedAt: now(),
              ...(state
                ? {
                    boostedFeedSyncState: jsonState({
                      ...state,
                      nextSyncAt: new Date(
                        now().getTime() + delay,
                      ).toISOString(),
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
        });
        if (
          error instanceof BoostedFeedScraperError &&
          ["rate-limit", "config", "budget"].includes(error.kind)
        )
          return { ...result, status: error.kind };
      }
    }
    if (accounts.length < 100) break;
    afterAccountId = accounts[accounts.length - 1].id;
  }
  return result;
}
