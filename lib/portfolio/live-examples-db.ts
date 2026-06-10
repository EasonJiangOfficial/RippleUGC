/**
 * DB layer for account-driven portfolio example videos.
 *
 * Server-only (imports prisma) — keep OUT of anything bundled into the
 * client form. The pure pick rules live in `lib/portfolio/live-examples.ts`;
 * this module only knows how to load candidates and apply the saved
 * selection of a Portfolio row.
 *
 * Security contract: every query here is double-scoped — account ids are
 * only honored when the account row ALSO belongs to `userId` (the Ripple
 * user whose session saved the selection). A tampered/stale account id can
 * therefore never pull another creator's videos, and a disconnected account
 * silently drops out of the pick.
 */
import type { Portfolio } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import {
  pickTopLiveExamples,
  type LiveExampleCandidate,
  type LiveExamplePick,
} from "@/lib/portfolio/live-examples";

/**
 * Bound the candidate query. The picker needs at most 8 winners; 300
 * top-viewed rows is far more than enough headroom for dedup + brand
 * spread while keeping the endpoint cheap under CDN-cache misses.
 */
const CANDIDATE_QUERY_CAP = 300;

/**
 * Load brand-attributed candidates for a creator's selected accounts.
 * Instagram/TikTok only, owner-scoped, excludes disconnected accounts,
 * zero-view posts, thumbnail-less posts and brand-disowned posts.
 */
export async function fetchLiveExampleCandidates(params: {
  userId: string;
  accountIds: readonly string[];
}): Promise<LiveExampleCandidate[]> {
  const { userId, accountIds } = params;
  if (accountIds.length === 0) return [];

  const accounts = await prisma.connectedAccount.findMany({
    where: {
      id: { in: [...accountIds] },
      userId,
      disconnectedAt: null,
      platform: { in: ["INSTAGRAM", "TIKTOK"] },
    },
    select: {
      id: true,
      campaign: {
        select: {
          name: true,
          brandId: true,
          brand: { select: { id: true, brandName: true } },
        },
      },
    },
  });
  if (accounts.length === 0) return [];

  // Brand attribution per account: the brand behind the account's campaign.
  // Creator-only / detached campaigns attribute to the organic bucket.
  const brandByAccount = new Map(
    accounts.map((a) => {
      const brand = a.campaign?.brandId ? a.campaign.brand : null;
      return [
        a.id,
        brand
          ? {
              key: brand.id,
              name: brand.brandName ?? a.campaign?.name ?? "Brand",
            }
          : null,
      ] as const;
    }),
  );

  const posts = await prisma.platformPost.findMany({
    where: {
      connectedAccountId: { in: accounts.map((a) => a.id) },
      platform: { in: ["INSTAGRAM", "TIKTOK"] },
      viewCount: { gt: 0 },
      mediaUrl: { not: null },
      markedIrrelevantAt: null,
    },
    orderBy: { viewCount: "desc" },
    take: CANDIDATE_QUERY_CAP,
    select: {
      id: true,
      platform: true,
      viewCount: true,
      mediaUrl: true,
      caption: true,
      postedAt: true,
      connectedAccountId: true,
      unifiedVideoLink: { select: { unifiedVideoId: true } },
    },
  });

  return posts.map((p) => {
    const brand = brandByAccount.get(p.connectedAccountId) ?? null;
    return {
      postId: p.id,
      platform: p.platform,
      viewCount: p.viewCount,
      thumbnailUrl: p.mediaUrl,
      caption: p.caption,
      postedAt: p.postedAt,
      markedIrrelevant: false, // filtered in the query; kept explicit
      unifiedVideoId: p.unifiedVideoLink?.unifiedVideoId ?? null,
      brandKey: brand?.key ?? null,
      brandName: brand?.name ?? null,
    };
  });
}

/**
 * Resolve the CURRENT top picks for a portfolio's saved selection, or null
 * when the portfolio never opted in / the selection is unusable. Used by
 * the worker (build-time snapshot) and the public live endpoint — both
 * therefore agree on the pick.
 */
export async function getLiveExamplesForPortfolio(
  portfolio: Pick<
    Portfolio,
    "liveExamplesEnabled" | "liveExampleAccountIds" | "liveExampleUserId"
  >,
): Promise<LiveExamplePick[] | null> {
  if (
    !portfolio.liveExamplesEnabled ||
    !portfolio.liveExampleUserId ||
    portfolio.liveExampleAccountIds.length === 0
  ) {
    return null;
  }
  const candidates = await fetchLiveExampleCandidates({
    userId: portfolio.liveExampleUserId,
    accountIds: portfolio.liveExampleAccountIds,
  });
  return pickTopLiveExamples(candidates);
}
