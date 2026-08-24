/**
 * Brand dashboard — TOP CREATORS aggregation (range-filtered + paginated).
 *
 * Server-only: imports `prisma`. The brand dashboard's "Top Creators" section
 * ranks the brand's creators by in-range VIEWS for a selectable Day / Week /
 * Month / Custom range, mirroring the Top-Videos controls (range tabs + custom
 * picker + "Show more"). This is the creator-level companion to
 * `aggregateTopVideos`, sharing its range resolver + dedup + deterministic
 * ordering so the two surfaces behave identically.
 *
 * Brand scope (#244 leak guard): every post is sourced ONLY from accounts on
 * THIS brand's campaigns (`connectedAccount.campaign.brandId === scopeBrandId`),
 * so a creator shared with another brand never exposes that brand's views here.
 * Views are de-duped per UnifiedVideo (a cross-posted video's reach counts once
 * per creator, on its best-performing platform) so a creator who cross-posts
 * isn't double-credited.
 *
 * Ranking: views desc; ties broken by de-duped video count desc, then creatorId
 * asc — a TOTAL, deterministic order so offset pagination can't skip/repeat a
 * creator across "Show more" boundaries.
 */
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { dedupePlatformPosts } from "@/lib/platform-post-identity";
import { resolveDisplayImage } from "@/lib/resolve-image";
import { resolveRangeWindow } from "@/lib/community/dashboard/content";
import { buildProfileUrlMap } from "@/lib/account-profile-url";
import type {
  TopCreator,
  TopCreatorAccount,
  TopCreatorsPage,
  TopVideosRange,
} from "@/lib/community/dashboard-types";

/** Max creators returnable in one "Show more" batch (payload cap). */
export const TOP_CREATORS_MAX_LIMIT = 48;
/** Default batch size when the caller doesn't specify a `limit`. */
export const TOP_CREATORS_DEFAULT_LIMIT = 12;

/** Columns every Top-Creators read selects — the view/dedup/identity fields. */
const TOP_CREATORS_SELECT = {
  viewCount: true,
  postedAt: true,
  // Cross-provider identity (lib/platform-post-identity.ts) — one social
  // account connected through both Outstand and Post for Me syncs the SAME
  // media twice, and nothing here filters on provider.
  platform: true,
  platformPostId: true,
  connectedAccount: { select: { userId: true } },
  unifiedVideoLink: { select: { unifiedVideoId: true } },
} satisfies Prisma.PlatformPostSelect;

type RawRow = Prisma.PlatformPostGetPayload<{
  select: typeof TOP_CREATORS_SELECT;
}>;

/** Normalized post row for the creator rollup. */
interface PostRow {
  viewCount: number;
  creatorId: string;
  unifiedVideoId: string | null;
  platform: string;
  platformPostId: string;
}

function toPostRow(p: RawRow): PostRow {
  return {
    viewCount: p.viewCount ?? 0,
    creatorId: p.connectedAccount.userId,
    unifiedVideoId: p.unifiedVideoLink?.unifiedVideoId ?? null,
    platform: p.platform,
    platformPostId: p.platformPostId,
  };
}

/** Inputs for {@link aggregateTopCreators}. */
export interface TopCreatorsQuery {
  range: TopVideosRange;
  /** ISO date — only read when `range === "custom"`. */
  start?: string | null;
  end?: string | null;
  /** 0-based offset into the ranked, de-duped list (the "Show more" cursor). */
  offset?: number;
  /** Page size; clamped to `[1, TOP_CREATORS_MAX_LIMIT]`. */
  limit?: number;
  /** Injectable clock for deterministic trailing-window tests. */
  now?: Date;
}

/** Per-creator accumulator during the rollup. */
interface CreatorAgg {
  creatorId: string;
  views: number;
  /** De-duped video count: distinct UnifiedVideo ids + standalone posts. */
  unified: Set<string>;
  standaloneVideos: number;
  /** Best (max) views seen for each UnifiedVideo, so a cross-post counts once. */
  bestViewsByVideo: Map<string, number>;
}

/**
 * Roll posts up per creator, de-duping cross-platform copies of one video by
 * UnifiedVideo (the video's reach counts ONCE per creator, on its best-viewed
 * platform). Standalone posts each contribute their own views + one video.
 */
function rollupByCreator(rows: readonly PostRow[]): Map<string, CreatorAgg> {
  const byCreator = new Map<string, CreatorAgg>();
  for (const r of rows) {
    let agg = byCreator.get(r.creatorId);
    if (!agg) {
      agg = {
        creatorId: r.creatorId,
        views: 0,
        unified: new Set<string>(),
        standaloneVideos: 0,
        bestViewsByVideo: new Map<string, number>(),
      };
      byCreator.set(r.creatorId, agg);
    }
    if (r.unifiedVideoId) {
      agg.unified.add(r.unifiedVideoId);
      const prev = agg.bestViewsByVideo.get(r.unifiedVideoId);
      // Keep only the best-viewed copy's views for this video (dedup reach).
      if (prev === undefined || r.viewCount > prev) {
        agg.bestViewsByVideo.set(r.unifiedVideoId, r.viewCount);
      }
    } else {
      agg.standaloneVideos += 1;
      agg.views += r.viewCount;
    }
  }
  // Fold each video's best-viewed copy into the creator's view total.
  for (const agg of byCreator.values()) {
    for (const v of agg.bestViewsByVideo.values()) agg.views += v;
  }
  return byCreator;
}

/**
 * Rank creators by views desc; ties broken by de-duped video count desc, then
 * creatorId asc — a TOTAL order so paging is stable across "Show more".
 */
function rankCreators(
  byCreator: Map<string, CreatorAgg>,
): Array<{ creatorId: string; views: number; videos: number }> {
  const rows = [...byCreator.values()].map((a) => ({
    creatorId: a.creatorId,
    views: a.views,
    videos: a.unified.size + a.standaloneVideos,
  }));
  rows.sort((a, b) => {
    if (b.views !== a.views) return b.views - a.views;
    if (b.videos !== a.videos) return b.videos - a.videos;
    return a.creatorId < b.creatorId ? -1 : a.creatorId > b.creatorId ? 1 : 0;
  });
  return rows;
}

/**
 * Paginated, range-filtered top creators for a brand (ranked by in-range views).
 *
 * @param memberIds   the brand's member creator ids (already brand-resolved).
 * @param identities  `{creatorId, name, image}` for label/avatar resolution; the
 *                    image is run through {@link resolveDisplayImage} so a
 *                    Supabase-path avatar renders. Creators missing here still
 *                    rank (name/image null).
 * @param query       range + custom bounds + offset/limit + injectable `now`.
 * @param scopeBrandId BRAND scope — pins every post to this brand's campaign
 *                    accounts (#244). Omit only in pure ranking tests.
 */
export async function aggregateTopCreators(
  memberIds: readonly string[],
  identities: ReadonlyArray<{
    creatorId: string;
    name: string | null;
    /** Optional — brand callers pass it for the ranked-row layout. */
    email?: string | null;
    image: string | null;
  }>,
  query: TopCreatorsQuery,
  scopeBrandId?: string,
): Promise<TopCreatorsPage> {
  const range = query.range;
  const offset = Math.max(0, Math.floor(query.offset ?? 0));
  const limit = Math.min(
    TOP_CREATORS_MAX_LIMIT,
    Math.max(1, Math.floor(query.limit ?? TOP_CREATORS_DEFAULT_LIMIT)),
  );

  if (memberIds.length === 0) {
    return { creators: [], nextOffset: null, total: 0, range };
  }

  const window = resolveRangeWindow(range, {
    start: query.start,
    end: query.end,
    now: query.now,
  });
  const postedAtFilter =
    window.gte || window.lte
      ? {
          postedAt: {
            ...(window.gte ? { gte: window.gte } : {}),
            ...(window.lte ? { lte: window.lte } : {}),
          },
        }
      : {};

  const rows: PostRow[] = (
    await prisma.platformPost.findMany({
      where: {
        connectedAccount: {
          userId: { in: [...memberIds] },
          disconnectedAt: null,
          // BRAND scope: pin to THIS brand's campaign accounts (#244).
          ...(scopeBrandId ? { campaign: { brandId: scopeBrandId } } : {}),
        },
        ...postedAtFilter,
        // BRAND lens only: a marked-irrelevant post contributes nothing to
        // the brand's Top Creators ranking. No-scope readers keep it.
        ...(scopeBrandId ? { markedIrrelevantAt: null } : {}),
      },
      select: TOP_CREATORS_SELECT,
    })
  ).map(toPostRow);

  // Collapse the same real-world post fetched under two providers BEFORE the
  // rollup: an un-unified duplicate would otherwise add a whole video AND its
  // views to the creator's ranking.
  const ranked = rankCreators(rollupByCreator(dedupePlatformPosts(rows)));
  const total = ranked.length;
  const slice = ranked.slice(offset, offset + limit);
  const nextOffset =
    offset + slice.length < total ? offset + slice.length : null;

  // Resolve display image (Supabase path → signed/usable URL) only for the page.
  const nameById = new Map(identities.map((m) => [m.creatorId, m.name]));
  const emailById = new Map(
    identities.map((m) => [m.creatorId, m.email ?? null]),
  );
  const imageById = new Map(identities.map((m) => [m.creatorId, m.image]));
  const resolvedImages = await Promise.all(
    slice.map((r) => resolveDisplayImage(imageById.get(r.creatorId) ?? null)),
  );

  // Connected-account handles for the PAGE's creators only (the row renders
  // platform-icon + @handle chips). Brand-scoped exactly like the post query
  // above (#244) so a shared creator's accounts on OTHER brands never leak.
  // Deduped per (platform, lowercased handle); deterministic platform → handle
  // order so a row's chips don't reshuffle between loads.
  const accountsByCreator = new Map<string, TopCreatorAccount[]>();
  if (slice.length > 0) {
    const accountRows = await prisma.connectedAccount.findMany({
      where: {
        userId: { in: slice.map((r) => r.creatorId) },
        disconnectedAt: null,
        ...(scopeBrandId ? { campaign: { brandId: scopeBrandId } } : {}),
      },
      select: {
        id: true,
        userId: true,
        platform: true,
        username: true,
        platformUserId: true,
      },
      orderBy: [{ platform: "asc" }, { username: "asc" }],
    });
    // Working profile URL per account (YouTube channel id / TikTok handle).
    const profileUrls = await buildProfileUrlMap(accountRows);
    const seen = new Set<string>();
    for (const a of accountRows) {
      if (!a.username) continue;
      const key = `${a.userId}:${a.platform}:${a.username.toLowerCase()}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const list = accountsByCreator.get(a.userId) ?? [];
      list.push({
        platform: a.platform as TopCreatorAccount["platform"],
        username: a.username,
        profileUrl: profileUrls.get(a.id) ?? null,
      });
      accountsByCreator.set(a.userId, list);
    }
  }

  const creators: TopCreator[] = slice.map((r, i) => ({
    creatorId: r.creatorId,
    name: nameById.get(r.creatorId) ?? null,
    email: emailById.get(r.creatorId) ?? null,
    image: resolvedImages[i],
    views: r.views,
    videos: r.videos,
    accounts: accountsByCreator.get(r.creatorId) ?? [],
  }));

  return { creators, nextOffset, total, range };
}
