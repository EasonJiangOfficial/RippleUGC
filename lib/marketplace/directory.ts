/**
 * Creator Marketplace — public discovery directory (server-only).
 *
 * Powers GET /api/marketplace/creators and the SSR /marketplace page. Returns
 * lean, ranked, PUBLIC-safe cards (no PII/money/tokens) for every LISTED +
 * claimed + non-deleted portfolio, with text/tag/platform filtering, sorting,
 * and pagination.
 *
 * SCALE NOTE: this aggregates per-creator stats with three bulk queries (listed
 * portfolios → their accounts → their posts) and groups in memory — correct and
 * cheap at launch scale (opt-in, few listed creators). The scale path is a SQL
 * CTE that aggregates + paginates in one query; swap it in behind this same
 * signature when the listed set grows large. A hard `LISTED_SCAN_CAP` bounds the
 * scan and is logged when hit so the cutover isn't silent.
 */
import { prisma } from "@/lib/prisma";
import { PortfolioFormSchema } from "@/lib/portfolio/schema";
import { buildPlatformVideos } from "@/lib/community/dashboard/content";
import { resolveAvatarUrl } from "./profile";
import type {
  MarketplaceDirectoryCard,
  MarketplaceDirectoryResult,
  MarketplacePlatform,
  MarketplaceSort,
} from "./types";

/** Max listed portfolios scanned per request (launch-scale guard). */
const LISTED_SCAN_CAP = 2000;
const DEFAULT_LIMIT = 24;
const MAX_LIMIT = 60;

const KNOWN_PLATFORMS: ReadonlySet<string> = new Set([
  "INSTAGRAM",
  "TIKTOK",
  "YOUTUBE",
  "FACEBOOK",
]);
function isKnownPlatform(p: string): p is MarketplacePlatform {
  return KNOWN_PLATFORMS.has(p);
}

export interface DirectoryParams {
  q?: string;
  tags?: string[];
  platform?: MarketplacePlatform;
  sort?: MarketplaceSort;
  page?: number;
  limit?: number;
}

interface PerCreatorStats {
  views: number;
  followers: number;
  videoCount: number;
  platforms: Set<MarketplacePlatform>;
}

/** Aggregate per-creator stats for a set of creators with two bulk queries. */
async function aggregateStats(
  userIds: readonly string[],
): Promise<Map<string, PerCreatorStats>> {
  const out = new Map<string, PerCreatorStats>();
  if (userIds.length === 0) return out;
  const ids = [...userIds];

  const [accounts, posts] = await Promise.all([
    prisma.connectedAccount.findMany({
      where: { userId: { in: ids }, disconnectedAt: null },
      select: { userId: true, platform: true, followersCount: true },
    }) as unknown as Promise<
      { userId: string; platform: string; followersCount: number | null }[]
    >,
    prisma.platformPost.findMany({
      where: {
        connectedAccount: { userId: { in: ids }, disconnectedAt: null },
        markedIrrelevantAt: null,
        mediaUrl: { not: null },
      },
      select: {
        viewCount: true,
        platform: true,
        connectedAccount: { select: { userId: true } },
        unifiedVideoLink: { select: { unifiedVideoId: true } },
      },
    }) as unknown as Promise<
      {
        viewCount: number;
        platform: string;
        connectedAccount: { userId: string } | null;
        unifiedVideoLink: { unifiedVideoId: string } | null;
      }[]
    >,
  ]);

  const ensure = (uid: string): PerCreatorStats => {
    let s = out.get(uid);
    if (!s) {
      s = { views: 0, followers: 0, videoCount: 0, platforms: new Set() };
      out.set(uid, s);
    }
    return s;
  };

  for (const a of accounts) {
    const s = ensure(a.userId);
    s.followers += a.followersCount ?? 0;
    if (isKnownPlatform(a.platform)) s.platforms.add(a.platform);
  }

  // Sum views inline; defer the deduped video count to buildPlatformVideos
  // (the same source of truth the profile uses) by grouping posts per creator.
  const postsByUser = new Map<
    string,
    { platform: string; unifiedVideoId: string | null }[]
  >();
  for (const p of posts) {
    const uid = p.connectedAccount?.userId;
    if (!uid) continue;
    ensure(uid).views += p.viewCount;
    let rows = postsByUser.get(uid);
    if (!rows) {
      rows = [];
      postsByUser.set(uid, rows);
    }
    rows.push({
      platform: p.platform,
      unifiedVideoId: p.unifiedVideoLink?.unifiedVideoId ?? null,
    });
  }
  for (const [uid, rows] of postsByUser) {
    ensure(uid).videoCount = buildPlatformVideos(
      rows.map((r) => ({
        platform: r.platform as never,
        unifiedVideoId: r.unifiedVideoId,
      })),
    ).totalVideosDeduped;
  }

  return out;
}

const ZERO_STATS: PerCreatorStats = {
  views: 0,
  followers: 0,
  videoCount: 0,
  platforms: new Set(),
};

function matchesQuery(card: MarketplaceDirectoryCard, q: string): boolean {
  const needle = q.toLowerCase();
  return (
    card.displayName.toLowerCase().includes(needle) ||
    (card.headline?.toLowerCase().includes(needle) ?? false) ||
    card.tags.some((t) => t.toLowerCase().includes(needle))
  );
}

function sortCards(
  cards: MarketplaceDirectoryCard[],
  createdAtBySlug: Map<string, number>,
  sort: MarketplaceSort,
): MarketplaceDirectoryCard[] {
  const byMetric = (sel: (c: MarketplaceDirectoryCard) => number) =>
    [...cards].sort((a, b) => sel(b) - sel(a) || a.slug.localeCompare(b.slug));
  switch (sort) {
    case "views":
      return byMetric((c) => c.totalViews);
    case "followers":
      return byMetric((c) => c.followers);
    case "videos":
      return byMetric((c) => c.videoCount);
    case "newest":
    default:
      return [...cards].sort(
        (a, b) =>
          (createdAtBySlug.get(b.slug) ?? 0) - (createdAtBySlug.get(a.slug) ?? 0) ||
          a.slug.localeCompare(b.slug),
      );
  }
}

/**
 * Fetch a filtered, sorted, paginated page of the public creator directory.
 */
export async function getMarketplaceDirectory(
  params: DirectoryParams,
): Promise<MarketplaceDirectoryResult> {
  const page = Math.max(1, Math.floor(params.page ?? 1));
  const limit = Math.min(MAX_LIMIT, Math.max(1, Math.floor(params.limit ?? DEFAULT_LIMIT)));
  const tagFilter = (params.tags ?? [])
    .map((t) => t.trim().toLowerCase())
    .filter(Boolean);

  // Tag filter pushes down to the DB (indexed array overlap); text + platform
  // are applied in memory after the card + stats are assembled.
  const listed = await prisma.portfolio.findMany({
    where: {
      marketplaceListed: true,
      userId: { not: null },
      status: { not: "DELETED" },
      ...(tagFilter.length > 0 ? { marketplaceTags: { hasSome: tagFilter } } : {}),
    },
    select: {
      slug: true,
      headline: true,
      marketplaceTags: true,
      formData: true,
      userId: true,
      createdAt: true,
      user: { select: { name: true, image: true } },
    },
    take: LISTED_SCAN_CAP,
  });
  if (listed.length >= LISTED_SCAN_CAP) {
    // eslint-disable-next-line no-console
    console.warn(
      `[marketplace] directory scan hit LISTED_SCAN_CAP=${LISTED_SCAN_CAP}; switch to the SQL CTE path.`,
    );
  }

  const userIds = listed.map((r) => r.userId!).filter(Boolean);
  const statsByUser = await aggregateStats(userIds);

  const createdAtBySlug = new Map<string, number>();
  let cards: MarketplaceDirectoryCard[] = [];
  for (const row of listed) {
    const parsed = PortfolioFormSchema.safeParse(row.formData);
    if (!parsed.success) continue; // skip rows with invalid stored briefs
    const form = parsed.data;
    const stats = statsByUser.get(row.userId!) ?? ZERO_STATS;
    createdAtBySlug.set(row.slug, row.createdAt.getTime());
    cards.push({
      slug: row.slug,
      displayName: form.displayName,
      headline: row.headline ?? form.tagline ?? null,
      avatarUrl: resolveAvatarUrl(row.user?.image ?? null),
      tags: row.marketplaceTags.length > 0 ? row.marketplaceTags : form.niches,
      totalViews: stats.views,
      followers: stats.followers,
      videoCount: stats.videoCount,
      platforms: [...stats.platforms],
    });
  }

  // In-memory filters: free-text + platform.
  if (params.q?.trim()) {
    const q = params.q.trim();
    cards = cards.filter((c) => matchesQuery(c, q));
  }
  if (params.platform) {
    cards = cards.filter((c) => c.platforms.includes(params.platform!));
  }

  const total = cards.length;
  const sorted = sortCards(cards, createdAtBySlug, params.sort ?? "newest");
  const start = (page - 1) * limit;
  const creators = sorted.slice(start, start + limit);

  return { creators, total, page, limit };
}
