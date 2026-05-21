/**
 * Popular Creators service — admin-curated `PublicCreator` rows surfaced on
 * the Inspiration page, grouped by niche. All DB access lives here.
 */
import { z } from "zod";
import { prisma } from "@/lib/prisma";

// ─── Zod schemas ────────────────────────────────────────────────────────────

export const setPopularSchema = z
  .object({
    creatorId: z.string().min(1, "creatorId is required"),
    isPopular: z.boolean(),
    popularNicheId: z.string().min(1).nullable().optional(),
    popularRank: z.number().int().min(0).optional(),
  })
  .refine((d) => !d.isPopular || !!d.popularNicheId, {
    message: "popularNicheId is required when isPopular is true",
    path: ["popularNicheId"],
  });

export type SetPopularInput = z.infer<typeof setPopularSchema>;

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
  topVideos: Array<{
    id: string;
    thumbnailUrl: string | null;
    postUrl: string;
    viewCount: number;
    likeCount: number;
  }>;
}

// ─── Read ───────────────────────────────────────────────────────────────────

/**
 * List admin-curated popular creators, optionally filtered by niche.
 * Each creator carries its top 3 videos (by view count) for the card preview.
 */
export async function listPopularCreators(
  nicheId?: string,
): Promise<PopularCreator[]> {
  const creators = await prisma.publicCreator.findMany({
    where: {
      isPopular: true,
      ...(nicheId ? { popularNicheId: nicheId } : {}),
    },
    orderBy: [{ popularRank: "asc" }, { followerCount: "desc" }],
    include: {
      _count: { select: { videos: true } },
      videos: {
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

  return creators.map((c) => ({
    id: c.id,
    platform: c.platform,
    username: c.username,
    displayName: c.displayName,
    profilePicUrl: c.profilePicUrl,
    followerCount: c.followerCount,
    popularNicheId: c.popularNicheId,
    popularRank: c.popularRank,
    videoCount: c._count.videos,
    topVideos: c.videos,
  }));
}

/**
 * List all public creators with their popular-flag state — used by the admin
 * panel to toggle creators on/off. Optional case-insensitive username search.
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
      popularRank: true,
      _count: { select: { videos: true } },
    },
  });

  return creators.map((c) => ({
    id: c.id,
    platform: c.platform,
    username: c.username,
    displayName: c.displayName,
    followerCount: c.followerCount,
    isPopular: c.isPopular,
    popularNicheId: c.popularNicheId,
    popularRank: c.popularRank,
    videoCount: c._count.videos,
  }));
}

// ─── Write ──────────────────────────────────────────────────────────────────

/**
 * Set the popular-creator state for a creator. When `isPopular` is false the
 * niche/rank fields are cleared.
 */
export async function setCreatorPopular(input: SetPopularInput) {
  const creator = await prisma.publicCreator.findUnique({
    where: { id: input.creatorId },
    select: { id: true },
  });
  if (!creator) throw new Error("Creator not found");

  // Validate the niche exists before writing — an unknown id would otherwise
  // fall through to a raw Prisma FK violation surfacing as an opaque 500.
  if (input.isPopular && input.popularNicheId) {
    const niche = await prisma.niche.findUnique({
      where: { id: input.popularNicheId },
      select: { id: true },
    });
    if (!niche) throw new Error("Niche not found");
  }

  return prisma.publicCreator.update({
    where: { id: input.creatorId },
    data: input.isPopular
      ? {
          isPopular: true,
          popularNicheId: input.popularNicheId ?? null,
          popularRank: input.popularRank ?? 0,
        }
      : {
          isPopular: false,
          popularNicheId: null,
          popularRank: 0,
        },
  });
}
