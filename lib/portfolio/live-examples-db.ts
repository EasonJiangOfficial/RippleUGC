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
import { normalizeStoredMediaUrl } from "@/lib/storage-url";
import {
  LIVE_EXAMPLES_MAX,
  pickTopLiveExamples,
  type LiveExampleCandidate,
  type LiveExamplePick,
} from "@/lib/portfolio/live-examples";

/**
 * Bound the candidate query PER BRAND BUCKET, not globally. A single
 * globally-capped top-N query lets one viral brand fill the whole pool:
 * a smaller brand whose best video ranks below the cutoff never reaches
 * the picker, so the round-robin brand spread silently fails. Querying
 * each bucket (every campaign brand + the organic/unbranded bucket)
 * independently guarantees every brand's best videos enter the pool no
 * matter how viral the others are.
 *
 * The picker never takes more than LIVE_EXAMPLES_MAX tiles from one
 * bucket; the 4× headroom absorbs UnifiedVideo dedup collapsing
 * cross-posted rows (the same clip on a brand's IG + TikTok accounts is
 * two rows but one tile) so a deep bucket still yields a full grid.
 * Creators work with a handful of brands, so a few tiny indexed queries
 * stay cheap under CDN-cache misses.
 */
const PER_BUCKET_QUERY_CAP = LIVE_EXAMPLES_MAX * 4;

/** Bucket key for accounts with no brand-attributed campaign. */
const ORGANIC_BUCKET = "__organic__";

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

  // Group accounts into brand buckets (organic accounts share one bucket)
  // and fetch each bucket's top posts independently — see the cap comment
  // for why a single globally-capped query is wrong here.
  const accountIdsByBucket = new Map<string, string[]>();
  for (const a of accounts) {
    const key = brandByAccount.get(a.id)?.key ?? ORGANIC_BUCKET;
    accountIdsByBucket.set(key, [
      ...(accountIdsByBucket.get(key) ?? []),
      a.id,
    ]);
  }

  const postBatches = await Promise.all(
    [...accountIdsByBucket.values()].map((bucketAccountIds) =>
      prisma.platformPost.findMany({
        where: {
          connectedAccountId: { in: bucketAccountIds },
          platform: { in: ["INSTAGRAM", "TIKTOK"] },
          viewCount: { gt: 0 },
          mediaUrl: { not: null },
          markedIrrelevantAt: null,
        },
        orderBy: { viewCount: "desc" },
        take: PER_BUCKET_QUERY_CAP,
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
      }),
    ),
  );

  // Union of all buckets. Each post belongs to exactly one account and
  // therefore one bucket, so post ids never repeat — but the same
  // UnifiedVideo group CAN appear in several buckets (cross-brand
  // cross-posting). `pickTopLiveExamples` dedups the union by unified
  // group id BEFORE the brand spread, so a cross-bucket group still
  // renders as one tile.
  const posts = postBatches.flat();

  return posts.map((p) => {
    const brand = brandByAccount.get(p.connectedAccountId) ?? null;
    return {
      postId: p.id,
      platform: p.platform,
      viewCount: p.viewCount,
      // Host-swap a bare-bucket S3 URL onto the CDN. This value is NOT signed
      // (despite being read as `signedUrl` downstream in lib/portfolio/brief.ts)
      // — worker/portfolio.ts `downloadTo` fetches it anonymously, so a
      // bare-bucket value 403s once the bucket blocks public access and the
      // asset is silently dropped from the generated site.
      //
      // ⚠️ ENV GAP: this runs on the Railway Portfolio-builder service, where
      // MEDIA_CDN_URL is NOT set — so this call currently NO-OPS there. The
      // code is correct and starts working the moment that service gets the
      // variable; until then, live-example thumbnails on that service are the
      // one path this PR cannot fix from code alone.
      thumbnailUrl: normalizeStoredMediaUrl(p.mediaUrl),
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
