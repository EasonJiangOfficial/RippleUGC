/**
 * Creator Marketplace — public discovery directory (server-only).
 *
 * Powers GET /api/marketplace/creators and the SSR /marketplace page. Returns
 * lean, ranked, PUBLIC-safe cards (no PII/money/tokens) for EVERY non-hidden
 * CREATOR-role user — not just the ones who built a listed portfolio. The
 * product decision is "literally every creator is discoverable", opt-out via
 * `User.marketplaceHidden`.
 *
 * A creator's card is enriched from their listed (or most-recent non-deleted)
 * Portfolio when one exists — headline, discovery tags, and the portfolio slug
 * preference flow from it. A creator WITHOUT a portfolio still appears: name +
 * avatar + live stats + platforms, headline null, tags [].
 *
 * SCALE NOTE: this aggregates per-creator stats with bulk queries (creators →
 * their accounts → their posts) and groups in memory — correct and cheap at
 * launch scale. The scale path is a SQL CTE that aggregates + paginates in one
 * query; swap it in behind this same signature when the creator set grows
 * large. A hard `CREATOR_SCAN_CAP` bounds the scan and is logged when hit so the
 * cutover isn't silent.
 */
import { prisma } from "@/lib/prisma";
import { PortfolioFormSchema } from "@/lib/portfolio/schema";
import { buildPlatformVideos } from "@/lib/community/dashboard/content";
import { getOrCreateMarketplaceSlug } from "./slug";
import { resolveAvatarUrl } from "./profile";
import type {
  MarketplaceDirectoryCard,
  MarketplaceDirectoryResult,
  MarketplacePlatform,
  MarketplaceSort,
} from "./types";

/** Max creators scanned per request (launch-scale guard). */
const CREATOR_SCAN_CAP = 2000;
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

/** Enrichment a creator may inherit from their listed/most-recent portfolio. */
interface PortfolioEnrichment {
  /** Portfolio slug preference (falls back to the user's marketplaceSlug). */
  slug: string | null;
  displayName: string | null;
  headline: string | null;
  tags: string[];
}

/**
 * Batch-load the discovery-relevant portfolio for each creator and key it by
 * userId. Prefers the LISTED portfolio; falls back to the most-recent
 * non-deleted one. Rows with an invalid stored brief still contribute their
 * headline/slug — only the formData-derived fields are skipped.
 */
async function loadPortfolioEnrichment(
  userIds: readonly string[],
): Promise<Map<string, PortfolioEnrichment>> {
  const out = new Map<string, PortfolioEnrichment>();
  if (userIds.length === 0) return out;

  const portfolios = (await prisma.portfolio.findMany({
    where: {
      userId: { in: [...userIds] },
      status: { not: "DELETED" },
    },
    select: {
      slug: true,
      headline: true,
      marketplaceListed: true,
      marketplaceTags: true,
      formData: true,
      userId: true,
      createdAt: true,
    },
    // Listed portfolios first, then newest — the first row we see per user wins.
    orderBy: [{ marketplaceListed: "desc" }, { createdAt: "desc" }],
  })) as unknown as {
    slug: string;
    headline: string | null;
    marketplaceListed: boolean;
    marketplaceTags: string[];
    formData: unknown;
    userId: string | null;
    createdAt: Date;
  }[];

  for (const row of portfolios) {
    if (!row.userId) continue;
    if (out.has(row.userId)) continue; // first (best) row per user wins

    const parsed = PortfolioFormSchema.safeParse(row.formData);
    const form = parsed.success ? parsed.data : null;

    const tags =
      row.marketplaceTags.length > 0
        ? row.marketplaceTags
        : (form?.niches ?? []);

    out.set(row.userId, {
      slug: row.slug,
      displayName: form?.displayName ?? null,
      headline: row.headline ?? form?.tagline ?? null,
      tags,
    });
  }

  return out;
}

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

  // BASE the directory on creators, not portfolios: every non-hidden
  // CREATOR-role user is discoverable. Tag/text/platform filters are applied in
  // memory after the card + stats + portfolio enrichment are assembled (the tag
  // & headline fields live on the optional portfolio, so they can't push down to
  // this User query the way the old portfolio-based scan did).
  const creators = (await prisma.user.findMany({
    where: {
      role: "CREATOR",
      marketplaceHidden: false,
    },
    select: {
      id: true,
      name: true,
      image: true,
      marketplaceSlug: true,
      createdAt: true,
    },
    take: CREATOR_SCAN_CAP,
  })) as unknown as {
    id: string;
    name: string | null;
    image: string | null;
    marketplaceSlug: string | null;
    createdAt: Date;
  }[];
  if (creators.length >= CREATOR_SCAN_CAP) {
    // eslint-disable-next-line no-console
    console.warn(
      `[marketplace] directory scan hit CREATOR_SCAN_CAP=${CREATOR_SCAN_CAP}; switch to the SQL CTE path.`,
    );
  }

  const userIds = creators.map((c) => c.id);
  const [statsByUser, enrichmentByUser] = await Promise.all([
    aggregateStats(userIds),
    loadPortfolioEnrichment(userIds),
  ]);

  const createdAtBySlug = new Map<string, number>();
  let cards: MarketplaceDirectoryCard[] = [];
  for (const user of creators) {
    const enrichment = enrichmentByUser.get(user.id) ?? null;

    // Canonical card slug = User.marketplaceSlug, lazily generated + persisted
    // for any creator still missing one (bounded to the page set). Falls back to
    // the portfolio slug, then a stable synthetic slug, so a card always has a
    // key even if generation fails.
    let slug = user.marketplaceSlug;
    if (!slug) {
      slug = await getOrCreateMarketplaceSlug(user.id);
    }
    const cardSlug = slug ?? enrichment?.slug ?? `creator-${user.id}`;

    const stats = statsByUser.get(user.id) ?? ZERO_STATS;
    const displayName =
      enrichment?.displayName ?? user.name ?? cardSlug;

    createdAtBySlug.set(cardSlug, user.createdAt.getTime());
    cards.push({
      slug: cardSlug,
      displayName,
      headline: enrichment?.headline ?? null,
      avatarUrl: resolveAvatarUrl(user.image ?? null),
      tags: enrichment?.tags ?? [],
      totalViews: stats.views,
      followers: stats.followers,
      videoCount: stats.videoCount,
      platforms: [...stats.platforms],
    });
  }

  // In-memory filters: tags (portfolio-derived), free-text, platform.
  if (tagFilter.length > 0) {
    cards = cards.filter((c) =>
      c.tags.some((t) => tagFilter.includes(t.toLowerCase())),
    );
  }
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
  const pageCreators = sorted.slice(start, start + limit);

  return { creators: pageCreators, total, page, limit };
}
