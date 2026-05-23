/**
 * Trending Formats service — fully admin-authored content formats with
 * current/experimental niche tags and example videos (pasted post URLs).
 * All DB access for the `TrendingFormat` family lives here.
 */
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { exampleVideoQueue } from "@/lib/queue";
import { parseVideoUrl } from "@/lib/scrape/fetch-single-video";

// ─── Zod schemas ────────────────────────────────────────────────────────────

const exampleVideoUrlSchema = z.object({
  postUrl: z.string().url("Must be a valid URL").max(500),
});

// NOTE: `.trim()` must precede `.min(1)` — otherwise a whitespace-only string
// passes `.min(1)` and is then trimmed to "".
export const createTrendingFormatSchema = z.object({
  name: z.string().trim().min(1, "Name is required").max(120),
  description: z.string().trim().min(1, "Description is required").max(2000),
  isPublished: z.boolean().optional(),
  sortOrder: z.number().int().min(0).optional(),
  currentNicheIds: z.array(z.string().min(1)).max(20).optional(),
  experimentalNicheIds: z.array(z.string().min(1)).max(20).optional(),
  exampleVideoUrls: z.array(exampleVideoUrlSchema).max(20).optional(),
});

export const updateTrendingFormatSchema = z.object({
  id: z.string().min(1, "id is required"),
  name: z.string().trim().min(1).max(120).optional(),
  description: z.string().trim().min(1).max(2000).optional(),
  isPublished: z.boolean().optional(),
  sortOrder: z.number().int().min(0).optional(),
  currentNicheIds: z.array(z.string().min(1)).max(20).optional(),
  experimentalNicheIds: z.array(z.string().min(1)).max(20).optional(),
  exampleVideoUrls: z.array(exampleVideoUrlSchema).max(20).optional(),
});

export const deleteTrendingFormatSchema = z.object({
  id: z.string().min(1, "id is required"),
});

export type CreateTrendingFormatInput = z.infer<
  typeof createTrendingFormatSchema
>;
export type UpdateTrendingFormatInput = z.infer<
  typeof updateTrendingFormatSchema
>;

// ─── Shapes ─────────────────────────────────────────────────────────────────

export interface TrendingFormatExampleVideoView {
  id: string;
  platform: "INSTAGRAM" | "TIKTOK" | "YOUTUBE";
  postUrl: string;
  caption: string | null;
  thumbnailUrl: string | null;
  viewCount: number;
  likeCount: number;
  commentCount: number;
  postedAt: string | null;
  fetchStatus: string;
  fetchError: string | null;
  /**
   * Last-updated ISO timestamp. Surfaced to the admin UI so the live-status
   * poller can detect status transitions (PENDING → OK/FAILED) reliably even
   * if the worker writes the same fetchStatus string twice in a row.
   */
  updatedAt: string;
}

export interface TrendingFormatView {
  id: string;
  name: string;
  description: string;
  isPublished: boolean;
  sortOrder: number;
  currentNicheIds: string[];
  experimentalNicheIds: string[];
  exampleVideos: TrendingFormatExampleVideoView[];
}

// ─── Helpers ────────────────────────────────────────────────────────────────

interface FormatRecord {
  id: string;
  name: string;
  description: string;
  isPublished: boolean;
  sortOrder: number;
  niches: Array<{ nicheId: string; kind: "CURRENT" | "EXPERIMENTAL" }>;
  exampleVideos: Array<{
    id: string;
    platform: "INSTAGRAM" | "TIKTOK" | "YOUTUBE";
    postUrl: string;
    caption: string | null;
    thumbnailUrl: string | null;
    viewCount: number;
    likeCount: number;
    commentCount: number;
    postedAt: Date | null;
    fetchStatus: string;
    fetchError: string | null;
    updatedAt: Date;
  }>;
}

function toFormatView(format: FormatRecord): TrendingFormatView {
  return {
    id: format.id,
    name: format.name,
    description: format.description,
    isPublished: format.isPublished,
    sortOrder: format.sortOrder,
    currentNicheIds: format.niches
      .filter((n) => n.kind === "CURRENT")
      .map((n) => n.nicheId),
    experimentalNicheIds: format.niches
      .filter((n) => n.kind === "EXPERIMENTAL")
      .map((n) => n.nicheId),
    exampleVideos: format.exampleVideos.map((v) => ({
      id: v.id,
      platform: v.platform,
      postUrl: v.postUrl,
      caption: v.caption,
      thumbnailUrl: v.thumbnailUrl,
      viewCount: v.viewCount,
      likeCount: v.likeCount,
      commentCount: v.commentCount,
      postedAt: v.postedAt ? v.postedAt.toISOString() : null,
      fetchStatus: v.fetchStatus,
      fetchError: v.fetchError,
      updatedAt: v.updatedAt.toISOString(),
    })),
  };
}

const formatInclude = {
  niches: { select: { nicheId: true, kind: true } },
  exampleVideos: { orderBy: { sortOrder: "asc" } },
} as const;

/**
 * Validate that every supplied niche id exists. Throws `InvalidNicheIds` (a
 * 400-class error) listing the unknown ids — without this, a bad id falls
 * through to a raw Prisma FK violation and surfaces as an opaque 500.
 */
export class InvalidNicheIdsError extends Error {
  constructor(public readonly ids: string[]) {
    super(`Unknown niche id(s): ${ids.join(", ")}`);
    this.name = "InvalidNicheIdsError";
  }
}

async function assertNicheIdsExist(ids: string[]): Promise<void> {
  const unique = [...new Set(ids)];
  if (unique.length === 0) return;
  const found = await prisma.niche.findMany({
    where: { id: { in: unique } },
    select: { id: true },
  });
  const foundIds = new Set(found.map((n) => n.id));
  const missing = unique.filter((id) => !foundIds.has(id));
  if (missing.length > 0) throw new InvalidNicheIdsError(missing);
}

/**
 * Enqueue an example-video metadata fetch. Best-effort: a Redis/queue failure
 * must NOT fail the surrounding API call (the DB rows are already committed).
 * On failure the row is marked FAILED so the admin can see it and refetch.
 */
async function enqueueExampleVideo(id: string, jobIdPrefix: string): Promise<void> {
  try {
    await exampleVideoQueue.add(
      `example-${id}`,
      { exampleVideoId: id },
      { jobId: `${jobIdPrefix}-${id}-${Date.now()}` },
    );
  } catch (err) {
    console.error(
      `[trending-formats] Failed to enqueue example video ${id}:`,
      err instanceof Error ? err.message : String(err),
    );
    await prisma.trendingFormatExampleVideo
      .update({
        where: { id },
        data: {
          fetchStatus: "FAILED",
          fetchError: "Could not queue metadata fetch — use Refetch to retry",
        },
      })
      .catch(() => {
        /* row may have been deleted — ignore */
      });
  }
}

// ─── Read ───────────────────────────────────────────────────────────────────

/**
 * List trending formats for the admin panel — includes unpublished formats
 * and every example-video row regardless of fetch status.
 */
export async function listTrendingFormatsForAdmin(): Promise<
  TrendingFormatView[]
> {
  const formats = await prisma.trendingFormat.findMany({
    orderBy: [{ sortOrder: "asc" }, { createdAt: "desc" }],
    include: formatInclude,
  });
  return formats.map(toFormatView);
}

/**
 * List published trending formats for the public Inspiration page, optionally
 * filtered by niche (matches CURRENT or EXPERIMENTAL tags). Only example
 * videos with fetchStatus === "OK" are returned.
 */
export async function listPublishedTrendingFormats(
  nicheId?: string,
): Promise<TrendingFormatView[]> {
  const formats = await prisma.trendingFormat.findMany({
    where: {
      isPublished: true,
      ...(nicheId ? { niches: { some: { nicheId } } } : {}),
    },
    orderBy: [{ sortOrder: "asc" }, { createdAt: "desc" }],
    include: formatInclude,
  });

  return formats.map(toFormatView).map((f) => ({
    ...f,
    exampleVideos: f.exampleVideos.filter((v) => v.fetchStatus === "OK"),
  }));
}

// ─── Write ──────────────────────────────────────────────────────────────────

/** Replace a format's niche tags inside an existing transaction client. */
async function replaceNicheTags(
  tx: Pick<typeof prisma, "trendingFormatNiche">,
  formatId: string,
  currentNicheIds: string[],
  experimentalNicheIds: string[],
): Promise<void> {
  await tx.trendingFormatNiche.deleteMany({ where: { formatId } });
  const rows = [
    ...currentNicheIds.map((nicheId) => ({
      formatId,
      nicheId,
      kind: "CURRENT" as const,
    })),
    ...experimentalNicheIds.map((nicheId) => ({
      formatId,
      nicheId,
      kind: "EXPERIMENTAL" as const,
    })),
  ];
  if (rows.length > 0) {
    await tx.trendingFormatNiche.createMany({ data: rows, skipDuplicates: true });
  }
}

/**
 * Create a trending format with niche tags and example videos. Example videos
 * start in PENDING and are queued for async metadata fetching.
 */
export async function createTrendingFormat(
  input: CreateTrendingFormatInput,
): Promise<{ id: string; queuedVideoIds: string[] }> {
  await assertNicheIdsExist([
    ...(input.currentNicheIds ?? []),
    ...(input.experimentalNicheIds ?? []),
  ]);

  const parsedUrls = (input.exampleVideoUrls ?? []).map((v) => ({
    raw: v.postUrl,
    parsed: parseVideoUrl(v.postUrl),
  }));

  const format = await prisma.$transaction(async (tx) => {
    const created = await tx.trendingFormat.create({
      data: {
        name: input.name,
        description: input.description,
        isPublished: input.isPublished ?? false,
        sortOrder: input.sortOrder ?? 0,
      },
    });

    await replaceNicheTags(
      tx,
      created.id,
      input.currentNicheIds ?? [],
      input.experimentalNicheIds ?? [],
    );

    const videoIds: string[] = [];
    for (let i = 0; i < parsedUrls.length; i++) {
      const { raw, parsed } = parsedUrls[i];
      const video = await tx.trendingFormatExampleVideo.create({
        data: {
          formatId: created.id,
          platform: parsed?.platform ?? "TIKTOK",
          postUrl: raw,
          platformVideoId: parsed?.platformVideoId ?? null,
          sortOrder: i,
          fetchStatus: parsed ? "PENDING" : "FAILED",
          fetchError: parsed ? null : "Unrecognized video URL",
        },
      });
      if (parsed) videoIds.push(video.id);
    }

    return { id: created.id, videoIds };
  });

  for (const id of format.videoIds) {
    await enqueueExampleVideo(id, "example");
  }

  return { id: format.id, queuedVideoIds: format.videoIds };
}

/**
 * Update a trending format. When `exampleVideoUrls` is supplied the example
 * video list is fully replaced (existing rows deleted, new ones queued).
 */
export async function updateTrendingFormat(
  input: UpdateTrendingFormatInput,
): Promise<{ id: string; queuedVideoIds: string[] }> {
  const existing = await prisma.trendingFormat.findUnique({
    where: { id: input.id },
    select: {
      id: true,
      niches: { select: { nicheId: true, kind: true } },
    },
  });
  if (!existing) throw new Error("Trending format not found");

  if (
    input.currentNicheIds !== undefined ||
    input.experimentalNicheIds !== undefined
  ) {
    await assertNicheIdsExist([
      ...(input.currentNicheIds ?? []),
      ...(input.experimentalNicheIds ?? []),
    ]);
  }

  // Preserve the omitted kind: PATCHing only `currentNicheIds` must NOT wipe
  // the existing EXPERIMENTAL tags (and vice versa).
  const nextCurrentNicheIds =
    input.currentNicheIds ??
    existing.niches.filter((n) => n.kind === "CURRENT").map((n) => n.nicheId);
  const nextExperimentalNicheIds =
    input.experimentalNicheIds ??
    existing.niches
      .filter((n) => n.kind === "EXPERIMENTAL")
      .map((n) => n.nicheId);

  const parsedUrls =
    input.exampleVideoUrls !== undefined
      ? input.exampleVideoUrls.map((v) => ({
          raw: v.postUrl,
          parsed: parseVideoUrl(v.postUrl),
        }))
      : null;

  const result = await prisma.$transaction(async (tx) => {
    const data: {
      name?: string;
      description?: string;
      isPublished?: boolean;
      sortOrder?: number;
    } = {};
    if (input.name !== undefined) data.name = input.name;
    if (input.description !== undefined) data.description = input.description;
    if (input.isPublished !== undefined) data.isPublished = input.isPublished;
    if (input.sortOrder !== undefined) data.sortOrder = input.sortOrder;

    await tx.trendingFormat.update({ where: { id: input.id }, data });

    if (
      input.currentNicheIds !== undefined ||
      input.experimentalNicheIds !== undefined
    ) {
      await replaceNicheTags(
        tx,
        input.id,
        nextCurrentNicheIds,
        nextExperimentalNicheIds,
      );
    }

    const videoIds: string[] = [];
    if (parsedUrls !== null) {
      await tx.trendingFormatExampleVideo.deleteMany({
        where: { formatId: input.id },
      });
      for (let i = 0; i < parsedUrls.length; i++) {
        const { raw, parsed } = parsedUrls[i];
        const video = await tx.trendingFormatExampleVideo.create({
          data: {
            formatId: input.id,
            platform: parsed?.platform ?? "TIKTOK",
            postUrl: raw,
            platformVideoId: parsed?.platformVideoId ?? null,
            sortOrder: i,
            fetchStatus: parsed ? "PENDING" : "FAILED",
            fetchError: parsed ? null : "Unrecognized video URL",
          },
        });
        if (parsed) videoIds.push(video.id);
      }
    }

    return { id: input.id, videoIds };
  });

  for (const id of result.videoIds) {
    await enqueueExampleVideo(id, "example");
  }

  return { id: result.id, queuedVideoIds: result.videoIds };
}

/** Delete a trending format — niche tags and example videos cascade. */
export async function deleteTrendingFormat(id: string): Promise<void> {
  await prisma.trendingFormat.delete({ where: { id } });
}

/**
 * Re-queue a single example video for metadata fetching. Resets it to PENDING.
 */
export async function refetchExampleVideo(
  formatId: string,
  videoId: string,
): Promise<void> {
  const video = await prisma.trendingFormatExampleVideo.findFirst({
    where: { id: videoId, formatId },
    select: { id: true },
  });
  if (!video) throw new Error("Example video not found");

  await prisma.trendingFormatExampleVideo.update({
    where: { id: videoId },
    data: { fetchStatus: "PENDING", fetchError: null },
  });

  // enqueueExampleVideo flips the row back to FAILED if the queue is down,
  // so it never gets stuck on PENDING.
  await enqueueExampleVideo(videoId, "example-refetch");
}
