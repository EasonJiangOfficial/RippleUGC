/**
 * Popular Creators service — admin-curated `PublicCreator` rows surfaced on
 * the Inspiration page, grouped by niche. All DB access lives here.
 */
import { z } from "zod";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { parseCreatorInput } from "@/lib/inspiration/parse-creator-url";
import {
  deriveInspirationCampaignsForCreators,
  deriveInspirationNichesForCreators,
} from "@/lib/campaign/niche-stamp";
import { deriveAutoIsPopular } from "@/lib/inspiration/popular-view-threshold";
import { PLACEHOLDER_HANDLE_PREFIX } from "@/lib/inspiration/placeholder-handle";

/**
 * Only surface creator videos POSTED within this window on the popular-creators
 * preview, so the cards reflect what's working right now rather than an
 * all-time viral hit from years ago. The daily sync worker keeps these fresh.
 */
const POPULAR_VIDEO_RECENCY_DAYS = 30;

function recentVideoCutoff(): Date {
  return new Date(Date.now() - POPULAR_VIDEO_RECENCY_DAYS * 24 * 60 * 60 * 1000);
}

// ─── Zod schemas ────────────────────────────────────────────────────────────

export const setPopularSchema = z
  .object({
    creatorId: z.string().min(1, "creatorId is required"),
    isPopular: z.boolean(),
    popularNicheId: z.string().min(1).nullable().optional(),
    popularRank: z.number().int().min(0).optional(),
    // Optional shortcut: assign the creator to an OPEN campaign instead of
    // hand-picking a niche. The campaign's niche is derived server-side and
    // written as popularNicheId, so the campaign's members — who inherit its
    // niche when they connect accounts — surface this creator automatically,
    // reusing the existing niche→member inspiration channel. (Owner 2026-07-02.)
    campaignId: z.string().min(1).nullable().optional(),
  })
  .refine((d) => !d.isPopular || !!d.popularNicheId || !!d.campaignId, {
    message: "popularNicheId or campaignId is required when isPopular is true",
    path: ["popularNicheId"],
  });

export type SetPopularInput = z.infer<typeof setPopularSchema>;

/**
 * The manual popular-creator override (owner ask 2026-07-26: "Also allow me
 * to just promote someone to popular creator. I just add a button there that
 * overrides the 10k requirement. Yeah just allow me to promote them manually
 * aswell").
 *
 * Three states, mapped onto the two override columns — see `promotedByAdmin`
 * and `excludedByAdmin` in prisma/schema.prisma. They are kept mutually
 * exclusive by every write path, so the row is always in exactly one:
 *
 *   PROMOTE — promotedByAdmin: true,  excludedByAdmin: false → isPopular true
 *             regardless of view count. THIS is the threshold override.
 *   EXCLUDE — promotedByAdmin: false, excludedByAdmin: true  → isPopular false
 *             regardless of view count.
 *   AUTO    — both false → hand the row back to the >=10k view threshold,
 *             which is evaluated immediately here (so the admin sees the
 *             consequence right away rather than after the next sync).
 *
 * Deliberately does NOT require a niche, unlike setPopularSchema. Auto-
 * promotion has never set a niche either, so requiring one for the manual
 * twin would make the explicit control STRICTER than the automatic one it
 * overrides. A niche-less popular creator surfaces under the "All" filter;
 * the admin can still assign a niche afterwards through the existing
 * dropdown.
 */
export const setPopularOverrideSchema = z.object({
  creatorId: z.string().trim().min(1, "creatorId is required"),
  override: z.enum(["PROMOTE", "EXCLUDE", "AUTO"]),
});

export type SetPopularOverrideInput = z.infer<typeof setPopularOverrideSchema>;

export interface SetPopularOverrideResult {
  id: string;
  username: string;
  platform: "INSTAGRAM" | "TIKTOK" | "YOUTUBE";
  isPopular: boolean;
  promotedByAdmin: boolean;
  excludedByAdmin: boolean;
  maxVideoViews: number;
}

/**
 * Schema for adding (upserting) a public creator from the admin UI. Either
 * `url` or `handle` must be present; if both are present, `url` wins.
 * `platform` is required when only `handle` is provided, but the URL parser
 * may override the hint when a URL is supplied.
 */
export const addCreatorSchema = z
  .object({
    url: z.string().trim().min(1).optional(),
    handle: z.string().trim().min(1).optional(),
    platform: z.enum(["INSTAGRAM", "TIKTOK", "YOUTUBE"]).optional(),
    popularNicheId: z.string().min(1).optional(),
    popularRank: z.number().int().min(0).optional(),
    markPopular: z.boolean().optional(),
  })
  .refine((d) => Boolean(d.url || d.handle), {
    message: "Either url or handle is required",
    path: ["url"],
  })
  .refine((d) => Boolean(d.url) || Boolean(d.platform), {
    message: "platform is required when adding by handle",
    path: ["platform"],
  })
  .refine((d) => !d.markPopular || Boolean(d.popularNicheId), {
    message: "popularNicheId is required when markPopular is true",
    path: ["popularNicheId"],
  });

export type AddCreatorInput = z.infer<typeof addCreatorSchema>;

export interface AddCreatorResult {
  creator: {
    id: string;
    platform: "INSTAGRAM" | "TIKTOK" | "YOUTUBE";
    username: string;
    displayName: string | null;
    followerCount: number | null;
    isPopular: boolean;
    popularNicheId: string | null;
    popularRank: number;
    videoCount: number;
    lastScrapedAt: Date | null;
    scrapeError: string | null;
  };
  /** True when the row already existed (we only refreshed the popular flags). */
  alreadyExisted: boolean;
}

export interface PopularCreator {
  id: string;
  platform: "INSTAGRAM" | "TIKTOK" | "YOUTUBE";
  username: string;
  displayName: string | null;
  profilePicUrl: string | null;
  followerCount: number | null;
  popularNicheId: string | null;
  popularRank: number;
  videoCount: number;
  /**
   * True when the creator has ZERO videos posted within the recency window
   * (POPULAR_VIDEO_RECENCY_DAYS) but DOES have older videos — `videoCount`
   * and `topVideos` were backfilled from the creator's all-time top-viewed
   * videos instead of the (empty) recent set, so the card never renders as a
   * broken-looking empty shell. Recency doesn't matter on this card (owner
   * ruling 2026-07-24 — a Creator Card is for inspiration, not freshness), so
   * the UI surfaces this only as neutral hover metadata, never a visible
   * warning. False both for creators with ≥1 recent video (no fallback
   * needed) AND for creators with zero videos ever (there is nothing to fall
   * back to, so it's a genuine empty state, not staleness).
   */
  recencyFallback: boolean;
  topVideos: Array<{
    id: string;
    thumbnailUrl: string | null;
    postUrl: string;
    viewCount: number;
    likeCount: number;
  }>;
}

/** Trimmed video shape shared by the recency-window and all-time paths. */
type PopularVideoPreview = PopularCreator["topVideos"][number];

// ─── Read ───────────────────────────────────────────────────────────────────

/**
 * List popular creators (admin-curated AND connected-account auto-sourced —
 * see lib/inspiration/connected-account-popular-sync.ts), optionally
 * filtered by niche. Each creator carries its top 3 videos (by view count)
 * for the card preview.
 *
 * ORDERING (owner ruling 2026-07-23): "sort by most viral, like people that
 * have gotten the most views on their videos" — descending by
 * `maxVideoViews`, the denormalized MAX(PublicCreatorVideo.viewCount)
 * maintained at sync time (lib/popular-creator-sync.ts::syncCreator). This
 * is a single query-level orderBy (not an in-memory sort) so it's cheap and
 * applies identically everywhere this function is called — today that's the
 * one shared endpoint (app/api/inspiration/popular-creators/route.ts) that
 * backs the creator, brand, AND community inspiration pages, so there is no
 * per-surface sort to keep in sync. `popularRank` (admin manual ordering)
 * and `followerCount` remain as tiebreakers for creators tied on views
 * (most commonly two rows both sitting at maxVideoViews = 0, e.g. freshly
 * reconciled auto rows not yet scraped) — this preserves today's admin-rank
 * behavior for that case instead of falling back to arbitrary DB order.
 *
 * Cards must never render as an empty shell just because a creator's recent
 * catalog is thin: when the recency window yields zero videos for a creator
 * but they DO have an all-time back catalog, we fall back to their all-time
 * top 3 (by viewCount) + all-time count instead — see `recencyFallback` on
 * {@link PopularCreator}. The fallback data for every empty-window creator is
 * fetched in a SINGLE batched query (see `fetchAllTimeTopVideos`), never one
 * query per creator, so a page full of dormant creators doesn't turn into an
 * N+1.
 */
export async function listPopularCreators(
  nicheId?: string,
): Promise<PopularCreator[]> {
  // thumbnailDeadAt: null — exclude videos CONFIRMED permanently
  // unrecoverable (see lib/inspiration/thumbnail-dead-state.ts) from the
  // Creator Card previews.
  const recentOnly = {
    postedAt: { gte: recentVideoCutoff() },
    thumbnailDeadAt: null,
  };
  const creators = await prisma.publicCreator.findMany({
    where: {
      isPopular: true,
      ...(nicheId ? { popularNicheId: nicheId } : {}),
      // Defence-in-depth (a2): an unresolved `ref:<platform>:<id>` placeholder
      // row (lib/inspiration/placeholder-handle.ts) must never be listed here
      // even while its `isPopular` column still reads true in the DB. The
      // structural guard in deriveAutoIsPopular (rung 0 —
      // lib/inspiration/popular-view-threshold.ts) stops any NEW write of
      // isPopular:true for such a row, but a row written BEFORE that guard
      // existed only self-heals on the next daily reconcile tick
      // (lib/inspiration/auto-popularity-reconcile.ts). This exclusion makes
      // the fix take effect immediately on deploy instead of waiting for that
      // tick — 33 production rows were live `isPopular: true` at the time this
      // guard was added.
      NOT: { username: { startsWith: PLACEHOLDER_HANDLE_PREFIX, mode: "insensitive" } },
    },
    orderBy: [
      { maxVideoViews: "desc" },
      { popularRank: "asc" },
      { followerCount: "desc" },
    ],
    include: {
      // Count only videos within the recency window so the card's video count
      // matches the previews shown below it — UNLESS the window is empty, in
      // which case we backfill from the all-time query below.
      _count: { select: { videos: { where: recentOnly } } },
      videos: {
        where: recentOnly,
        orderBy: { viewCount: "desc" },
        take: 3,
        select: {
          id: true,
          thumbnailUrl: true,
          postUrl: true,
          viewCount: true,
          likeCount: true,
        },
      },
    },
  });

  const emptyWindowIds = creators
    .filter((c) => c._count.videos === 0)
    .map((c) => c.id);
  const allTimeByCreator = emptyWindowIds.length
    ? await fetchAllTimeTopVideos(emptyWindowIds)
    : new Map<string, { count: number; topVideos: PopularVideoPreview[] }>();

  return creators.map((c) => {
    const allTime = c._count.videos === 0 ? allTimeByCreator.get(c.id) : undefined;
    // Only treat it as a fallback when the all-time catalog actually has
    // something to show — a creator with truly zero videos ever stays a
    // plain (non-flagged) zero, not a "stale" state.
    const useFallback = !!allTime && allTime.count > 0;

    return {
      id: c.id,
      // Safe narrow: PublicCreator rows are created only by the inspiration
      // scrape pipeline (RapidAPI / yt-dlp), which supports IG/TikTok/YouTube
      // exclusively — FACEBOOK exists only on ConnectedAccount.
      platform: c.platform as PopularCreator["platform"],
      username: c.username,
      displayName: c.displayName,
      profilePicUrl: c.profilePicUrl,
      followerCount: c.followerCount,
      popularNicheId: c.popularNicheId,
      popularRank: c.popularRank,
      videoCount: useFallback ? allTime!.count : c._count.videos,
      recencyFallback: useFallback,
      topVideos: useFallback ? allTime!.topVideos : c.videos,
    };
  });
}

/**
 * Cap on all-time top videos fetched PER CREATOR in {@link fetchAllTimeTopVideos}.
 * Exported so tests can pin the exact bound.
 */
export const ALL_TIME_TOP_N_PER_CREATOR = 3;

/**
 * Batched all-time (no recency filter) top-3-by-viewCount + total count per
 * creator, for exactly the creators whose recency window came back empty.
 *
 * TWO queries for the whole batch (never one per creator — still a fixed
 * ~2 extra queries regardless of how many cards need the fallback):
 *
 *   1. A raw `ROW_NUMBER() OVER (PARTITION BY "creatorId" ...)` query that
 *      returns AT MOST {@link ALL_TIME_TOP_N_PER_CREATOR} rows PER creator —
 *      genuinely bounded (previously: the creator's ENTIRE all-time video
 *      list, unbounded, since a plain `findMany` + in-JS "keep first 3 seen"
 *      still has to fetch every row server-side to sort them). A dormant
 *      creator with a large historical catalog no longer pulls that whole
 *      catalog over the wire just to keep 3 rows of it.
 *   2. A cheap `groupBy` COUNT for the all-time video count (used for
 *      `videoCount` on the fallback card) — an aggregate, so it costs nothing
 *      proportional to catalog size either.
 */
async function fetchAllTimeTopVideos(
  creatorIds: string[],
): Promise<Map<string, { count: number; topVideos: PopularVideoPreview[] }>> {
  if (creatorIds.length === 0) {
    return new Map();
  }

  const [topRows, counts] = await Promise.all([
    prisma.$queryRaw<
      Array<{
        id: string;
        creatorId: string;
        thumbnailUrl: string | null;
        postUrl: string;
        viewCount: number;
        likeCount: number;
      }>
    >(Prisma.sql`
      SELECT id, "creatorId", "thumbnailUrl", "postUrl", "viewCount", "likeCount"
      FROM (
        SELECT
          id, "creatorId", "thumbnailUrl", "postUrl", "viewCount", "likeCount",
          ROW_NUMBER() OVER (
            PARTITION BY "creatorId" ORDER BY "viewCount" DESC
          ) AS rn
        FROM "PublicCreatorVideo"
        WHERE "creatorId" IN (${Prisma.join(creatorIds)})
          AND "thumbnailDeadAt" IS NULL
      ) ranked
      WHERE rn <= ${ALL_TIME_TOP_N_PER_CREATOR}
      ORDER BY "creatorId" ASC, rn ASC
    `),
    prisma.publicCreatorVideo.groupBy({
      by: ["creatorId"],
      where: { creatorId: { in: creatorIds }, thumbnailDeadAt: null },
      _count: { _all: true },
    }),
  ]);

  const byCreator = new Map<
    string,
    { count: number; topVideos: PopularVideoPreview[] }
  >();
  // topRows already arrive rn-ordered (1..N) per creator courtesy of the
  // window function, so pushing in array order preserves rank.
  for (const row of topRows) {
    let entry = byCreator.get(row.creatorId);
    if (!entry) {
      entry = { count: 0, topVideos: [] };
      byCreator.set(row.creatorId, entry);
    }
    entry.topVideos.push({
      id: row.id,
      thumbnailUrl: row.thumbnailUrl,
      postUrl: row.postUrl,
      viewCount: row.viewCount,
      likeCount: row.likeCount,
    });
  }
  for (const c of counts) {
    const entry = byCreator.get(c.creatorId) ?? { count: 0, topVideos: [] };
    entry.count = c._count._all;
    byCreator.set(c.creatorId, entry);
  }
  return byCreator;
}

/**
 * List all public creators with their popular-flag state — used by the admin
 * panel to toggle creators on/off. Optional case-insensitive username search.
 *
 * Returns scrape status (lastScrapedAt, scrapeError, videoCount) so the admin
 * can see at a glance whether a freshly added creator has been scraped yet.
 *
 * Also returns `derivedNicheId`: for rows WITHOUT a manually-set niche, the
 * niche auto-derived from the campaign the creator inspires (via
 * InspirationSource → Campaign.nicheId). The admin dropdown defaults to it so
 * competitor creators land in the right niche automatically, while a
 * manually-set `popularNicheId` always overrides (fill-if-null precedence). It
 * is null when the creator has a manual niche or inspires no niche-bearing
 * campaign.
 */
export async function listCreatorsForAdmin(search?: string) {
  const creators = await prisma.publicCreator.findMany({
    where: search
      ? { username: { contains: search.toLowerCase(), mode: "insensitive" } }
      : undefined,
    orderBy: [{ isPopular: "desc" }, { username: "asc" }],
    take: 200,
    select: {
      id: true,
      platform: true,
      username: true,
      displayName: true,
      followerCount: true,
      isPopular: true,
      popularNicheId: true,
      popularCampaignId: true,
      popularRank: true,
      lastScrapedAt: true,
      scrapeError: true,
      // Provenance — see lib/inspiration/connected-account-popular-sync.ts.
      // The admin panel uses these to render an "Auto" chip and never let
      // the reconciler's own writes look like unexplained admin edits.
      source: true,
      excludedByAdmin: true,
      // Manual-override state + the number the threshold is judged against.
      // The admin panel renders these as a single status chip so
      // auto-qualified / manually promoted / admin-excluded / below-the-bar
      // are four visibly different things rather than one opaque checkbox.
      promotedByAdmin: true,
      maxVideoViews: true,
      _count: { select: { videos: true } },
    },
  });

  // Only derive for rows that have no manual niche — a manually-set niche
  // always wins, so there's nothing to suggest for those.
  const needDerive = creators.filter((c) => !c.popularNicheId).map((c) => c.id);
  const [derived, derivedCampaigns] = await Promise.all([
    deriveInspirationNichesForCreators(needDerive),
    deriveInspirationCampaignsForCreators(creators.map((c) => c.id)),
  ]);

  return creators.map((c) => ({
    id: c.id,
    platform: c.platform,
    username: c.username,
    displayName: c.displayName,
    followerCount: c.followerCount,
    isPopular: c.isPopular,
    popularNicheId: c.popularNicheId,
    // Persisted campaign provenance from the "Assign to campaign…" shortcut
    // (setCreatorPopular) — the admin UI binds the campaign <select> to this
    // so a successful assignment survives the next render/reload.
    popularCampaignId: c.popularCampaignId,
    // Suggested (auto) niche — only meaningful when no manual niche is set.
    derivedNicheId: c.popularNicheId ? null : derived.get(c.id) ?? null,
    derivedCampaignId: derivedCampaigns.get(c.id)?.campaignId ?? null,
    derivedCampaignName: derivedCampaigns.get(c.id)?.campaignName ?? null,
    popularRank: c.popularRank,
    videoCount: c._count.videos,
    lastScrapedAt: c.lastScrapedAt,
    scrapeError: c.scrapeError,
    source: c.source,
    excludedByAdmin: c.excludedByAdmin,
    promotedByAdmin: c.promotedByAdmin,
    maxVideoViews: c.maxVideoViews,
  }));
}

// ─── Write ──────────────────────────────────────────────────────────────────

/**
 * Manually promote / exclude a creator, or hand it back to the automatic
 * view threshold. The owner's "just allow me to promote them manually"
 * control — see {@link setPopularOverrideSchema} for the three states.
 *
 * WHY THIS SURVIVES A SYNC — the durability requirement. `isPopular` is a
 * DERIVED column: `recomputeAutoPopularity` rewrites it on every scrape
 * (syncCreator, refreshPublicCreator) and the DB-only reconcile pass rewrites
 * it daily for the whole corpus. So this function does NOT just flip
 * `isPopular` — that write would be reverted by the next tick, which is
 * strictly worse than having no button. It writes `promotedByAdmin`, the
 * durable INPUT `deriveAutoIsPopular` reads and returns `true` for
 * unconditionally. `isPopular` is set here too, but only so the change is
 * visible immediately instead of at the next tick; every subsequent
 * recomputation independently arrives at the same answer from the flag.
 *
 * The one thing that still outranks a manual promotion is a PLATFORM row
 * whose backing ConnectedAccount is gone (`autoActive: false`) — see
 * deriveAutoIsPopular's precedence list. `promotedByAdmin` is preserved
 * through that, so the promotion resumes by itself if the creator reconnects.
 */
export async function setCreatorPopularOverride(
  input: SetPopularOverrideInput,
): Promise<SetPopularOverrideResult> {
  const existing = await prisma.publicCreator.findUnique({
    where: { id: input.creatorId },
    select: {
      id: true,
      username: true,
      source: true,
      autoActive: true,
      maxVideoViews: true,
    },
  });
  if (!existing) throw new Error("Creator not found");

  // Both override flags are always written, never spread-conditionally, so
  // the mutual-exclusion invariant holds no matter which state we came from.
  let data: {
    promotedByAdmin: boolean;
    excludedByAdmin: boolean;
    isPopular: boolean;
    popularNicheId?: null;
    popularCampaignId?: null;
    popularRank?: number;
  };

  if (input.override === "PROMOTE") {
    data = { promotedByAdmin: true, excludedByAdmin: false, isPopular: true };
  } else if (input.override === "EXCLUDE") {
    // Same field-clearing invariant as removeCreatorFromInspiration: no
    // longer popular means no niche/campaign provenance or curated rank
    // either, so a later re-promote never inherits stale assignment state.
    data = {
      promotedByAdmin: false,
      excludedByAdmin: true,
      isPopular: false,
      popularNicheId: null,
      popularCampaignId: null,
      popularRank: 0,
    };
  } else {
    // AUTO — clear both overrides and evaluate the threshold right now, using
    // the SAME derivation the sync uses (never a re-typed `>= 10000` here),
    // so the admin immediately sees where the row actually lands instead of
    // waiting a tick to find out.
    data = {
      promotedByAdmin: false,
      excludedByAdmin: false,
      isPopular: deriveAutoIsPopular({
        source: existing.source,
        username: existing.username,
        promotedByAdmin: false,
        excludedByAdmin: false,
        autoActive: existing.autoActive,
        maxVideoViews: existing.maxVideoViews,
      }),
    };
  }

  const creator = await prisma.publicCreator.update({
    where: { id: input.creatorId },
    data,
    select: {
      id: true,
      username: true,
      platform: true,
      isPopular: true,
      promotedByAdmin: true,
      excludedByAdmin: true,
      maxVideoViews: true,
    },
  });

  return {
    id: creator.id,
    username: creator.username,
    // Safe narrow — see listPopularCreators (the scrape pipeline never
    // creates FACEBOOK PublicCreator rows).
    platform: creator.platform as SetPopularOverrideResult["platform"],
    isPopular: creator.isPopular,
    promotedByAdmin: creator.promotedByAdmin,
    excludedByAdmin: creator.excludedByAdmin,
    maxVideoViews: creator.maxVideoViews,
  };
}

/**
 * Set the popular-creator state for a creator. When `isPopular` is false the
 * niche/rank fields are cleared.
 *
 * Admin override flags (owner ruling 2026-07-23, widened 2026-07-26): this is
 * a secondary "turn popular on/off" path (see removeCreatorFromInspiration's
 * doc comment for the primary one), and it maintains the SAME durable
 * override flags {@link setCreatorPopularOverride} does — `isPopular: true`
 * stamps `promotedByAdmin`, `isPopular: false` stamps `excludedByAdmin`, and
 * each clears the other.
 *
 * Checking the box HAS to stamp `promotedByAdmin` now. Before 2026-07-26 the
 * derivation abstained on ADMIN rows, so an admin could tick a 500-view
 * external creator popular and it simply stayed that way. Now that the
 * threshold applies to every source, an un-stamped manual tick would be
 * silently demoted by the next reconcile — the exact "a manual promote the
 * next sync reverts" failure this work exists to prevent.
 *
 * The `excludedByAdmin` stamp is likewise no longer conditional on
 * `source === "PLATFORM"`: for the same reason, an ADMIN row that an admin
 * un-features needs a durable reason to stay un-featured.
 */
export async function setCreatorPopular(input: SetPopularInput) {
  const creator = await prisma.publicCreator.findUnique({
    where: { id: input.creatorId },
    select: { id: true, source: true },
  });
  if (!creator) throw new Error("Creator not found");

  // Assigning to a campaign DERIVES the niche from that campaign (server-side
  // and authoritative, even if the client is stale). Everything downstream is
  // the ordinary niche path — so a campaign's members automatically surface
  // this creator, no per-campaign link required.
  //
  // popularCampaignId is provenance ONLY — it records which campaign the
  // admin used the "Assign to campaign…" shortcut for, so the UI can bind the
  // dropdown to it (previously nothing was persisted, so the select reset to
  // the placeholder right after a successful assign — the reported bug). It
  // is NOT what drives visibility; popularNicheId (derived below) still is.
  // A direct/manual niche pick has no campaign backing it, so it always
  // clears this field, and turning isPopular off clears it along with the
  // rest of the popular-flag state.
  let nicheId = input.popularNicheId ?? null;
  let campaignId: string | null = null;
  if (input.isPopular && input.campaignId) {
    nicheId = await resolveCampaignNiche(input.campaignId);
    campaignId = input.campaignId;
  }

  // Validate the niche exists before writing — an unknown id would otherwise
  // fall through to a raw Prisma FK violation surfacing as an opaque 500.
  if (input.isPopular && nicheId) {
    const niche = await prisma.niche.findUnique({
      where: { id: nicheId },
      select: { id: true },
    });
    if (!niche) throw new Error("Niche not found");
  }

  return prisma.publicCreator.update({
    where: { id: input.creatorId },
    data: input.isPopular
      ? {
          isPopular: true,
          popularNicheId: nicheId,
          popularCampaignId: campaignId,
          // `?? undefined` (not `?? 0`): neither UI path that reaches here —
          // the manual niche pick nor the "Assign to campaign…" shortcut —
          // ever sends popularRank, so defaulting to 0 would silently reset a
          // curated rank on every niche/campaign edit. `undefined` tells
          // Prisma to omit the column from the UPDATE entirely, leaving
          // whatever rank was already there untouched. A caller that DOES
          // pass popularRank explicitly still wins, same as before. Fresh
          // popularizations still land on 0 — the column's own schema
          // default (see prisma/schema.prisma) — since this is only ever an
          // UPDATE on an existing row (never a create).
          popularRank: input.popularRank ?? undefined,
          // Durable manual promotion — see this function's doc comment and
          // setCreatorPopularOverride. Both flags always written so the
          // mutual-exclusion invariant holds from any prior state.
          promotedByAdmin: true,
          excludedByAdmin: false,
        }
      : {
          isPopular: false,
          popularNicheId: null,
          popularCampaignId: null,
          popularRank: 0,
          promotedByAdmin: false,
          excludedByAdmin: true,
        },
  });
}

/**
 * Resolve the niche a campaign belongs to — its own `nicheId`, or its master's
 * when the row is a replica. Throws a friendly error when the campaign is
 * missing or has no niche so the admin knows to set one first.
 */
async function resolveCampaignNiche(campaignId: string): Promise<string> {
  const campaign = await prisma.campaign.findUnique({
    where: { id: campaignId },
    select: { nicheId: true, masterCampaignId: true },
  });
  if (!campaign) throw new Error("Campaign not found");
  let resolved = campaign.nicheId;
  if (!resolved && campaign.masterCampaignId) {
    const master = await prisma.campaign.findUnique({
      where: { id: campaign.masterCampaignId },
      select: { nicheId: true },
    });
    resolved = master?.nicheId ?? null;
  }
  if (!resolved) {
    throw new Error(
      "This campaign has no niche yet — set a niche on the campaign first, then assign creators to it.",
    );
  }
  return resolved;
}

// ─── Remove from the inspiration list ────────────────────────────────────────

export const removeFromInspirationSchema = z.object({
  creatorId: z.string().trim().min(1, "creatorId is required"),
});

export type RemoveFromInspirationInput = z.infer<
  typeof removeFromInspirationSchema
>;

export interface RemoveFromInspirationResult {
  id: string;
  username: string;
  platform: "INSTAGRAM" | "TIKTOK" | "YOUTUBE";
  isPopular: boolean;
}

/**
 * Remove a creator from the inspiration (popular creators) list.
 *
 * Clears the `isPopular` flag plus its niche/rank. This is a durable removal:
 * the daily sync worker (worker/popular-creator-daily-sync.ts) only scrapes
 * creators where `isPopular = true`, so a removed creator will NOT be re-added
 * by the next sync. The underlying `PublicCreator` row and its scraped
 * videos are intentionally KEPT so the creator can be re-added later and so any
 * per-campaign `InspirationSource` links that reference it are not orphaned —
 * we only un-feature it from the public inspiration feed.
 *
 * Throws `Error("Creator not found")` when the id doesn't exist so the route
 * handler can map it to a 404.
 *
 * Admin override stamp (owner ruling 2026-07-23, widened 2026-07-26): this
 * ALSO stamps `excludedByAdmin: true` and clears `promotedByAdmin`. The
 * reconciler, the sync-time derivation and the DB-only popularity reconcile
 * all check that flag and never flip `isPopular` back to true for this row
 * again — an admin's removal is a PERMANENT override, not just a one-tick
 * clear that the next sync (or the creator crossing 10k views) would
 * silently undo.
 *
 * The stamp used to be conditional on `source === "PLATFORM"`, reasoning that
 * ADMIN curation was already fully manual so the flag was dead weight there.
 * That stopped being true on 2026-07-26, when the >=10k auto-promotion was
 * widened to every source: an unstamped removal of a >=10k ADMIN creator
 * would now be undone by the very next reconcile pass.
 */
export async function removeCreatorFromInspiration(
  input: RemoveFromInspirationInput,
): Promise<RemoveFromInspirationResult> {
  const existing = await prisma.publicCreator.findUnique({
    where: { id: input.creatorId },
    select: { id: true, source: true },
  });
  if (!existing) throw new Error("Creator not found");

  const creator = await prisma.publicCreator.update({
    where: { id: input.creatorId },
    data: {
      isPopular: false,
      popularNicheId: null,
      // This is the product's actual "turn off popular" path (the trash
      // button, and the Popular checkbox's uncheck handler both route here,
      // not through setCreatorPopular({isPopular:false})) — same invariant
      // as that function's isPopular:false branch: no longer popular means
      // no campaign provenance either, so a future re-assign never inherits
      // a stale campaign from before this removal.
      popularCampaignId: null,
      popularRank: 0,
      // Durable, source-agnostic as of 2026-07-26 — see the doc comment.
      // Both flags always written so the mutual-exclusion invariant holds
      // even when the row was previously manually promoted.
      promotedByAdmin: false,
      excludedByAdmin: true,
    },
    select: { id: true, username: true, platform: true, isPopular: true },
  });

  return {
    id: creator.id,
    username: creator.username,
    // Safe narrow — see listPopularCreators (the scrape pipeline never
    // creates FACEBOOK PublicCreator rows).
    platform: creator.platform as RemoveFromInspirationResult["platform"],
    isPopular: creator.isPopular,
  };
}

// ─── Add (upsert) by URL or handle ──────────────────────────────────────────

/**
 * Parses an admin-supplied URL or `@handle` + platform, upserts the
 * `PublicCreator`, and optionally marks it popular with niche/rank.
 *
 * Returns the creator row plus an `alreadyExisted` flag the caller can use to
 * decide whether to enqueue a scrape (we always enqueue, but the flag is
 * surfaced for analytics/UX). The caller is responsible for queueing the
 * background scrape — this function never blocks on the network.
 *
 * Throws `Error("Niche not found")` when an invalid niche id is provided so
 * the route handler can map it to a 404, and `Error(<parser message>)` when
 * the URL/handle can't be parsed.
 */
export async function addPublicCreator(
  input: AddCreatorInput,
): Promise<AddCreatorResult> {
  const parseInput = input.url ?? input.handle ?? "";
  const parsed = parseCreatorInput(parseInput, input.platform);
  if ("error" in parsed) {
    throw new Error(parsed.error);
  }

  // Validate niche exists up-front — Prisma FK errors are opaque otherwise.
  if (input.markPopular && input.popularNicheId) {
    const niche = await prisma.niche.findUnique({
      where: { id: input.popularNicheId },
      select: { id: true },
    });
    if (!niche) throw new Error("Niche not found");
  }

  const existing = await prisma.publicCreator.findUnique({
    where: {
      platform_username: {
        platform: parsed.platform,
        username: parsed.handle,
      },
    },
    select: { id: true },
  });

  const popularPatchBase = input.markPopular
    ? {
        isPopular: true as const,
        popularNicheId: input.popularNicheId ?? null,
        // The Add-creator flow is always a direct/manual niche pick — no
        // campaign backs it — so it clears campaign provenance, the same
        // invariant as setCreatorPopular's manual path. Without this, re-
        // adding a creator that was previously "Assign to campaign…"-ed
        // keeps a stale popularCampaignId whose campaign no longer derives
        // the niche, and the admin dropdown re-binds to the wrong campaign
        // after reload. (On the create branch this is the column's default
        // anyway — a fresh row has no provenance to clear.)
        popularCampaignId: null,
      }
    : {};

  // popularRank needs different fallbacks for CREATE vs UPDATE, same
  // invariant fixed in setCreatorPopular (see its matching comment): a
  // brand-new row has no
  // curated rank to protect, so an omitted rank lands on an effective 0
  // (also the column's own schema default). Re-adding an EXISTING creator
  // through this URL/handle "Add creator" flow, though, must not clobber a
  // curated nonzero rank just because the admin didn't type one in — so the
  // update branch uses `?? undefined`, which Prisma omits from the UPDATE
  // entirely, leaving whatever rank was already on the row untouched. An
  // explicit popularRank in the input still wins in both branches.
  const createPopularPatch = input.markPopular
    ? { ...popularPatchBase, popularRank: input.popularRank ?? 0 }
    : {};
  const updatePopularPatch = input.markPopular
    ? { ...popularPatchBase, popularRank: input.popularRank ?? undefined }
    : {};

  const creator = await prisma.publicCreator.upsert({
    where: {
      platform_username: {
        platform: parsed.platform,
        username: parsed.handle,
      },
    },
    create: {
      platform: parsed.platform,
      username: parsed.handle,
      ...createPopularPatch,
    },
    update: {
      // Clear stale errors so the row doesn't keep displaying a failed status
      // when an admin re-adds it; the next scrape will populate fresh values.
      scrapeError: null,
      ...updatePopularPatch,
    },
    select: {
      id: true,
      platform: true,
      username: true,
      displayName: true,
      followerCount: true,
      isPopular: true,
      popularNicheId: true,
      popularRank: true,
      lastScrapedAt: true,
      scrapeError: true,
      _count: { select: { videos: true } },
    },
  });

  return {
    creator: {
      id: creator.id,
      // Safe narrow — addCreatorSchema only accepts IG/TikTok/YouTube input.
      platform: creator.platform as AddCreatorResult["creator"]["platform"],
      username: creator.username,
      displayName: creator.displayName,
      followerCount: creator.followerCount,
      isPopular: creator.isPopular,
      popularNicheId: creator.popularNicheId,
      popularRank: creator.popularRank,
      videoCount: creator._count.videos,
      lastScrapedAt: creator.lastScrapedAt,
      scrapeError: creator.scrapeError,
    },
    alreadyExisted: existing !== null,
  };
}
