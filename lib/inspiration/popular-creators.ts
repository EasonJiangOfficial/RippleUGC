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
  resolveCampaignNicheId,
  deriveInspirationNichesForCreators,
} from "@/lib/campaign/niche-stamp";
import { syncInspirationForAssignedCampaign } from "@/lib/brand-inspiration";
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
 * The three curation decisions an admin can make about a creator. Mapped onto
 * the two override columns — see `promotedByAdmin` and `excludedByAdmin` in
 * prisma/schema.prisma. Every write path keeps them mutually exclusive, so a
 * row is always in exactly one state:
 *
 *   PROMOTE — promotedByAdmin: true,  excludedByAdmin: false → isPopular true.
 *             The ONLY way a creator becomes popular (owner ruling
 *             2026-07-26 killed view-based auto-promotion).
 *   DEMOTE  — both false → isPopular false, but the creator STAYS in the
 *             corpus and can be promoted again later. The soft option.
 *   EXCLUDE — promotedByAdmin: false, excludedByAdmin: true → isPopular false
 *             AND never suggested again: the row drops out of the review
 *             queue permanently. The hard option.
 *
 * DEMOTE vs EXCLUDE is the whole point of this enum (owner 2026-07-26: "in
 * popular creators section in admin allow me to depromote creators to normal
 * creators aswell, right now theres an option to just remove them but I want
 * that as an option aswell"). One button used to do the strong thing.
 *
 * DEMOTE replaces the former `AUTO` member. "Hand it back to the automatic
 * rule" stopped meaning anything the moment the automatic rule was deleted —
 * clearing both flags now simply means "not popular", so the state is named
 * for what it does.
 *
 * Deliberately does NOT require a niche, unlike setPopularSchema: a niche-less
 * popular creator surfaces under the "All" filter, and the admin can assign a
 * niche afterwards through the existing dropdown.
 */
export const setPopularOverrideSchema = z.object({
  creatorId: z.string().trim().min(1, "creatorId is required"),
  override: z.enum(["PROMOTE", "DEMOTE", "EXCLUDE"]),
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
      // An unresolved `ref:<platform>:<id>` placeholder row
      // (lib/inspiration/placeholder-handle.ts) must never be listed here even
      // while its `isPopular` column still reads true in the DB: it has no
      // real handle, so its card renders with a profile link that 404s.
      //
      // Two independent paths could otherwise put one on this page:
      //   1. The 33 rows that were already `isPopular: true` before the
      //      view-based promotion rule was killed. The grandfathering
      //      migration (20260726150000) deliberately skipped `ref:%`, so they
      //      DO self-heal — but only on the next daily reconcile tick
      //      (lib/inspiration/auto-popularity-reconcile.ts). This exclusion
      //      makes it take effect on deploy instead of up to a day later.
      //   2. An admin promoting one out of the review queue by hand. Under the
      //      admin-only model `promotedByAdmin` is the ONLY thing that sets
      //      isPopular, so nothing downstream would second-guess that click.
      // Both stop mattering once scripts/repair-ref-placeholder-creators.ts
      // resolves the rows to real handles; until then this is the guard.
      NOT: {
        username: { startsWith: PLACEHOLDER_HANDLE_PREFIX, mode: "insensitive" },
      },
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
      // PLATFORM rows only — false once the backing ConnectedAccount is gone,
      // which forces isPopular false even for a promoted row (see
      // deriveAutoIsPopular arm 1). Surfaced so the admin panel can say
      // "promoted but paused — the account disconnected" instead of showing a
      // promoted row that inexplicably isn't live.
      autoActive: true,
      excludedByAdmin: true,
      // Curation state + the number the review bar is judged against. The
      // admin panel renders these as a single status chip so promoted /
      // removed / not-popular are visibly different things.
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

  // Is each derived campaign a COMMUNITY program or an ordinary campaign?
  //
  // The owner misread this himself (2026-07-26): "some popular creators have
  // community tags, communities arent the same thing as campaigns". The blue
  // tag on a popular-creator row renders `derivedCampaignName`, and in
  // production the biggest one by far ("Creator Catalyst UGC Program", 29 of
  // 221 links) is a MASTER campaign owned by a User whose `orgType` is
  // COMMUNITY — i.e. a community's program, not a brand campaign. Rendering
  // both as one unlabelled blue name is what caused the confusion, so the
  // kind travels with the name and the UI labels it.
  const derivedCampaignIds = [
    ...new Set([...derivedCampaigns.values()].map((d) => d.campaignId)),
  ];
  const communityCampaignIds = new Set<string>();
  if (derivedCampaignIds.length > 0) {
    const campaignRows = await prisma.campaign.findMany({
      where: { id: { in: derivedCampaignIds } },
      select: { id: true, brand: { select: { orgType: true } } },
    });
    for (const row of campaignRows) {
      if (row.brand?.orgType === "COMMUNITY") communityCampaignIds.add(row.id);
    }
  }

  // Auto-assign ONLY when the handle's ConnectedAccount is attached to an
  // open brand campaign (fromOpenMembership). Never from refresh links or
  // sibling-handle joins (owner 2026-07-29). Also corrects mismatches where
  // popularCampaignId was previously set from the wrong open campaign.
  const assignedById = await persistDerivedBrandCampaignAssignments(
    creators.map((c) => ({
      id: c.id,
      isPopular: c.isPopular,
      popularCampaignId: c.popularCampaignId,
      popularNicheId: c.popularNicheId,
      derived: derivedCampaigns.get(c.id) ?? null,
    })),
    communityCampaignIds,
  );

  return creators.map((c) => ({
    id: c.id,
    platform: c.platform,
    username: c.username,
    displayName: c.displayName,
    followerCount: c.followerCount,
    isPopular: c.isPopular,
    popularNicheId: assignedById.get(c.id)?.popularNicheId ?? c.popularNicheId,
    // Persisted campaign provenance from the "Assign to campaign…" shortcut
    // (setCreatorPopular) — the admin UI binds the campaign <select> to this
    // so a successful assignment survives the next render/reload.
    popularCampaignId:
      assignedById.get(c.id)?.popularCampaignId ?? c.popularCampaignId,
    // Suggested (auto) niche — only meaningful when no manual niche is set.
    derivedNicheId: c.popularNicheId ? null : derived.get(c.id) ?? null,
    derivedCampaignId: derivedCampaigns.get(c.id)?.campaignId ?? null,
    derivedCampaignName: derivedCampaigns.get(c.id)?.campaignName ?? null,
    /**
     * "COMMUNITY" when the derived campaign belongs to a community org,
     * "CAMPAIGN" otherwise, null when nothing was derived. Display-only — see
     * the note above the lookup. Never a source of assignment.
     */
    derivedCampaignKind: derivedCampaigns.has(c.id)
      ? communityCampaignIds.has(derivedCampaigns.get(c.id)!.campaignId)
        ? ("COMMUNITY" as const)
        : ("CAMPAIGN" as const)
      : null,
    popularRank: c.popularRank,
    videoCount: c._count.videos,
    lastScrapedAt: c.lastScrapedAt,
    scrapeError: c.scrapeError,
    source: c.source,
    autoActive: c.autoActive,
    excludedByAdmin: c.excludedByAdmin,
    promotedByAdmin: c.promotedByAdmin,
    maxVideoViews: c.maxVideoViews,
  }));
}

// ─── Write ──────────────────────────────────────────────────────────────────

/**
 * Apply a curation decision to a creator — promote, demote, or remove. See
 * {@link setPopularOverrideSchema} for what each state means.
 *
 * WHY THIS SURVIVES A SYNC — the durability requirement. `isPopular` is a
 * DERIVED column: `recomputeAutoPopularity` rewrites it on every scrape
 * (syncCreator, refreshPublicCreator) and the DB-only reconcile pass rewrites
 * it daily for the whole corpus. So this function does NOT just flip
 * `isPopular` — that write would be reverted by the next tick, which is
 * strictly worse than having no button. It writes the durable override flags
 * that `deriveAutoIsPopular` actually reads. `isPopular` is set here too, but
 * only so the change is visible immediately instead of at the next tick;
 * every subsequent recomputation independently arrives at the same answer
 * from the flags.
 *
 * The one thing that outranks a promotion is a PLATFORM row whose backing
 * ConnectedAccount is gone (`autoActive: false`) — see deriveAutoIsPopular's
 * precedence list. `promotedByAdmin` is preserved through that, so the
 * promotion resumes by itself if the creator reconnects. `isPopular` is
 * therefore computed through the same derivation rather than hardcoded to
 * `true`, so the response can never claim a churned row went live.
 */
export async function setCreatorPopularOverride(
  input: SetPopularOverrideInput,
): Promise<SetPopularOverrideResult> {
  const existing = await prisma.publicCreator.findUnique({
    where: { id: input.creatorId },
    select: {
      id: true,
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
    data = {
      promotedByAdmin: true,
      excludedByAdmin: false,
      // Routed through the shared derivation, not hardcoded `true`: a
      // disconnected PLATFORM row stays off the page (arm 1) while KEEPING
      // the promotion stamp, so it goes live by itself on reconnect.
      isPopular: deriveAutoIsPopular({
        source: existing.source,
        promotedByAdmin: true,
        excludedByAdmin: false,
        autoActive: existing.autoActive,
        maxVideoViews: existing.maxVideoViews,
      }),
    };
  } else {
    // DEMOTE and EXCLUDE differ in exactly ONE column — `excludedByAdmin` —
    // and that difference is the entire feature (see the schema's enum doc):
    //
    //   DEMOTE  leaves excludedByAdmin false, so the creator stays a normal
    //           corpus row, keeps its videos, and can be promoted again at any
    //           time. It also becomes eligible for the review queue again if
    //           it is over the bar — which is correct: "not right now" is not
    //           "never".
    //   EXCLUDE stamps excludedByAdmin, which the derivation reads as a
    //           permanent no AND the review queue reads as "never suggest
    //           this again".
    //
    // Both clear the niche/campaign/rank triple, matching every other
    // un-popular write path (removeCreatorFromInspiration, setCreatorPopular's
    // false branch): no longer popular means no assignment provenance, so a
    // later re-promote never silently inherits a stale campaign. Nothing is
    // lost by clearing — the campaign association is re-derivable from
    // CampaignRefreshLink at any time (see deriveInspirationCampaignsForCreators
    // and scripts/assign-popular-creator-campaigns.ts).
    data = {
      promotedByAdmin: false,
      excludedByAdmin: input.override === "EXCLUDE",
      isPopular: false,
      popularNicheId: null,
      popularCampaignId: null,
      popularRank: 0,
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
 * The `promotedByAdmin` stamp is MANDATORY here, not cosmetic: since
 * 2026-07-26 `promotedByAdmin` is the ONLY input that makes a row popular, so
 * an un-stamped write to `isPopular` would be reverted by the very next
 * reconcile tick — the exact "a manual promote the next sync reverts" failure
 * this whole area exists to prevent. Same for `excludedByAdmin` on the false
 * branch, which is what keeps a removed creator out of the review queue.
 */

/**
 * Persist `popularCampaignId` when THIS handle's ConnectedAccount is attached
 * to an open joinable non-community master (`fromOpenMembership`). Never from
 * refresh links or sibling-handle joins (owner 2026-07-29).
 *
 * Also corrects mismatches: if popularCampaignId points at a different
 * campaign than the account attachment, overwrite to the attached master.
 */
async function persistDerivedBrandCampaignAssignments(
  rows: readonly {
    id: string;
    isPopular: boolean;
    popularCampaignId: string | null;
    popularNicheId: string | null;
    derived: {
      campaignId: string;
      campaignName: string;
      fromOpenMembership: boolean;
    } | null;
  }[],
  communityCampaignIds: ReadonlySet<string>,
): Promise<
  Map<string, { popularCampaignId: string; popularNicheId: string | null }>
> {
  const applied = new Map<
    string,
    { popularCampaignId: string; popularNicheId: string | null }
  >();
  const pending = rows.filter(
    (r) =>
      r.isPopular &&
      r.derived?.fromOpenMembership === true &&
      r.derived.campaignId &&
      !communityCampaignIds.has(r.derived.campaignId) &&
      r.popularCampaignId !== r.derived.campaignId,
  );
  if (pending.length === 0) return applied;

  // Resolve niches once per campaign; skip niche-less targets (same rule as
  // the assign dropdown — setCreatorPopular needs a niche to drive visibility).
  const nicheByCampaign = new Map<string, string | null>();
  for (const r of pending) {
    const campId = r.derived!.campaignId;
    if (!nicheByCampaign.has(campId)) {
      nicheByCampaign.set(campId, await resolveCampaignNicheId(campId));
    }
  }

  for (const r of pending) {
    const campId = r.derived!.campaignId;
    const nicheFromCamp = nicheByCampaign.get(campId) ?? null;
    if (!nicheFromCamp && !r.popularNicheId) continue;
    // Campaign must itself resolve a niche to be assignable via inspiration
    // (matches the dropdown's `m.niche` filter). A manual niche alone is not
    // enough to attach a niche-less campaign.
    if (!nicheFromCamp) continue;
    const nextNiche = r.popularNicheId ?? nicheFromCamp;
    await prisma.publicCreator.update({
      where: { id: r.id },
      data: {
        popularCampaignId: campId,
        ...(r.popularNicheId ? {} : { popularNicheId: nicheFromCamp }),
      },
    });
    applied.set(r.id, {
      popularCampaignId: campId,
      popularNicheId: nextNiche,
    });
    void syncInspirationForAssignedCampaign(campId);
  }
  return applied;
}

export async function setCreatorPopular(input: SetPopularInput) {
  const creator = await prisma.publicCreator.findUnique({
    where: { id: input.creatorId },
    select: {
      id: true,
      source: true,
      popularNicheId: true,
      popularCampaignId: true,
    },
  });
  if (!creator) throw new Error("Creator not found");
  const previousCampaignId = creator.popularCampaignId;

  // Assigning to a campaign ALWAYS syncs popularNicheId from that campaign
  // (owner 2026-07-28: changing the campaign assignment on Popular Creators
  // must update the niche too). A direct/manual niche pick (popularNicheId
  // without campaignId) still clears popularCampaignId — it has no campaign
  // backing. Turning isPopular off clears both.
  //
  // popularCampaignId is provenance for the "Assign to campaign…" dropdown;
  // popularNicheId (derived below) is what drives member visibility.
  let nicheId = input.popularNicheId ?? null;
  let campaignId: string | null = null;
  if (input.isPopular && input.campaignId) {
    campaignId = input.campaignId;
    nicheId = await resolveCampaignNiche(input.campaignId);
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

  const updated = await prisma.publicCreator.update({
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

  // Keep Same-Campaign Creators in sync with admin assignment (union of live
  // membership + popularCampaignId). Fire-and-forget — never block the write.
  const nextCampaignId = updated.popularCampaignId;
  const toSync = new Set<string>();
  if (previousCampaignId) toSync.add(previousCampaignId);
  if (nextCampaignId) toSync.add(nextCampaignId);
  for (const id of toSync) {
    void syncInspirationForAssignedCampaign(id);
  }

  return updated;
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
 * Admin override stamp: this ALSO stamps `excludedByAdmin: true` and clears
 * `promotedByAdmin`. That flag is what makes the removal PERMANENT — the
 * popularity derivation refuses the row, and the review queue
 * (lib/inspiration/popular-review-queue.ts) never offers it again no matter
 * how many views it accumulates. This is the HARD option; the soft one is
 * `setCreatorPopularOverride({ override: "DEMOTE" })`, which takes the creator
 * off the page but leaves it promotable and re-reviewable.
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
        // THE DURABLE STAMP. Without this, `markPopular` is a write to a
        // DERIVED column and nothing else: since 2026-07-26 `promotedByAdmin`
        // is the ONLY input `deriveAutoIsPopular` reads, so an unstamped row
        // is set back to `isPopular: false` by the very next reconcile tick —
        // i.e. the flag would silently expire within 24h, 100% of the time.
        //
        // This was the one write path the 2026-07-26 audit of every
        // `isPopular = true` site missed. It was survivable under the old
        // rule (a >=10k creator stayed popular via the view bar, so only
        // sub-threshold adds decayed); killing the view bar made it total.
        // The admin Add-creator form never sends `markPopular`, so this is
        // API-reachable only — via app/api/admin/inspiration/route.ts:142 —
        // but it is also exactly the helper a backfill script would reach for.
        promotedByAdmin: true as const,
        // Mutual exclusion, same invariant every other write path keeps:
        // re-adding a previously REMOVED creator with markPopular must clear
        // the removal, or the derivation's EXCLUDE arm would beat the
        // promotion and the row would come back not-popular.
        excludedByAdmin: false as const,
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
