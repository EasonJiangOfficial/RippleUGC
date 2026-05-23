/**
 * Cursor-paginated listing of inspiration videos for the planner's
 * reference-video picker.
 *
 * Two source models feed this:
 *   * TrendVideo            — niche-wide discovered corpus
 *   * PublicCreatorVideo    — per-creator scraped video
 *
 * Both are Pro-gated inspiration content (the route layer enforces the
 * plan check before calling here). They share the same shape on the
 * wire — normalised into `InspirationVideoCard`.
 *
 * Pagination uses a tuple cursor on (createdAt, id) — required because
 * createdAt has millisecond resolution and ties at the millisecond
 * boundary would otherwise cause rows to be skipped or duplicated as
 * the user scrolls. We always paginate in DESCENDING order:
 *     ORDER BY "createdAt" DESC, "id" DESC
 *
 * The cursor is opaque to the client — encoded as base64url JSON.
 */
import { prisma } from "@/lib/prisma";

// ─── Types ───────────────────────────────────────────────────────────────────

export type InspirationVideoType = "TREND_VIDEO" | "PUBLIC_CREATOR_VIDEO";
export type InspirationVideoFilter = "all" | "trend" | "public_creator";

export interface InspirationVideoCard {
  readonly id: string;
  readonly type: InspirationVideoType;
  readonly title: string | null;
  readonly thumbnailUrl: string | null;
  readonly videoUrl: string | null;
  readonly platform: string;
  /** ISO 8601. */
  readonly createdAt: string;
}

export interface InspirationVideoListPage {
  readonly items: readonly InspirationVideoCard[];
  /** Opaque cursor — pass back as `cursor=` to fetch the next page. */
  readonly nextCursor: string | null;
}

interface ListOptions {
  readonly cursor?: string | null;
  readonly limit?: number;
  readonly type?: InspirationVideoFilter;
}

interface DecodedCursor {
  readonly createdAt: string; // ISO
  readonly id: string;
}

const DEFAULT_LIMIT = 24;
const MAX_LIMIT = 100;

// ─── Cursor codec ───────────────────────────────────────────────────────────

/** Encode (createdAt, id) as a URL-safe opaque token. */
export function encodeCursor(createdAt: Date, id: string): string {
  const payload: DecodedCursor = {
    createdAt: createdAt.toISOString(),
    id,
  };
  return Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
}

/**
 * Decode an opaque cursor token. Returns `null` on any malformed input —
 * the caller treats it as the first page (no crash, no leaked stack).
 */
export function decodeCursor(token: string | null | undefined): DecodedCursor | null {
  if (!token) return null;
  try {
    const json = Buffer.from(token, "base64url").toString("utf8");
    const parsed: unknown = JSON.parse(json);
    if (
      parsed &&
      typeof parsed === "object" &&
      "createdAt" in parsed &&
      "id" in parsed &&
      typeof (parsed as DecodedCursor).createdAt === "string" &&
      typeof (parsed as DecodedCursor).id === "string"
    ) {
      const ts = new Date((parsed as DecodedCursor).createdAt);
      if (Number.isNaN(ts.getTime())) return null;
      return parsed as DecodedCursor;
    }
    return null;
  } catch {
    return null;
  }
}

// ─── List ───────────────────────────────────────────────────────────────────

function clampLimit(raw: number | undefined): number {
  if (raw === undefined || !Number.isFinite(raw)) return DEFAULT_LIMIT;
  const n = Math.floor(raw);
  if (n < 1) return DEFAULT_LIMIT;
  return Math.min(n, MAX_LIMIT);
}

/**
 * Fetch one page of inspiration videos.
 *
 * Returns up to `limit` items ordered by (createdAt DESC, id DESC). If a
 * cursor is supplied, results are strictly older than that point — the
 * tuple comparison `(createdAt, id) < cursor` prevents ms-tie dups.
 */
export async function listInspirationVideos(
  options: ListOptions = {},
): Promise<InspirationVideoListPage> {
  const limit = clampLimit(options.limit);
  const decoded = decodeCursor(options.cursor);
  const filter: InspirationVideoFilter = options.type ?? "all";

  // Fetch from both tables, normalise, then merge and slice. For mixed
  // pagination the merge happens in memory — we over-fetch `limit + 1`
  // from each side to guarantee enough candidates and detect a next page.
  const overFetch = limit + 1;
  const cursorDate = decoded ? new Date(decoded.createdAt) : null;
  const cursorId = decoded ? decoded.id : null;

  const wantTrend = filter === "all" || filter === "trend";
  const wantPublicCreator = filter === "all" || filter === "public_creator";

  const [trendRows, pcvRows] = await Promise.all([
    wantTrend
      ? prisma.trendVideo.findMany({
          where: cursorDate
            ? {
                OR: [
                  { createdAt: { lt: cursorDate } },
                  {
                    AND: [
                      { createdAt: cursorDate },
                      { id: { lt: cursorId ?? "" } },
                    ],
                  },
                ],
              }
            : undefined,
          orderBy: [{ createdAt: "desc" }, { id: "desc" }],
          take: overFetch,
          select: {
            id: true,
            caption: true,
            thumbnailUrl: true,
            mediaUrl: true,
            platform: true,
            createdAt: true,
          },
        })
      : Promise.resolve([]),
    wantPublicCreator
      ? prisma.publicCreatorVideo.findMany({
          where: cursorDate
            ? {
                OR: [
                  { createdAt: { lt: cursorDate } },
                  {
                    AND: [
                      { createdAt: cursorDate },
                      { id: { lt: cursorId ?? "" } },
                    ],
                  },
                ],
              }
            : undefined,
          orderBy: [{ createdAt: "desc" }, { id: "desc" }],
          take: overFetch,
          select: {
            id: true,
            caption: true,
            thumbnailUrl: true,
            mediaUrl: true,
            createdAt: true,
            creator: { select: { platform: true } },
          },
        })
      : Promise.resolve([]),
  ]);

  // Internal row carrying the raw Date for stable sorting + cursor encoding.
  interface NormalisedRow extends InspirationVideoCard {
    readonly _createdAt: Date;
  }

  const normalised: NormalisedRow[] = [
    ...trendRows.map((v): NormalisedRow => ({
      id: v.id,
      type: "TREND_VIDEO",
      title: v.caption,
      thumbnailUrl: v.thumbnailUrl,
      videoUrl: v.mediaUrl,
      platform: v.platform,
      createdAt: v.createdAt.toISOString(),
      _createdAt: v.createdAt,
    })),
    ...pcvRows.map((v): NormalisedRow => ({
      id: v.id,
      type: "PUBLIC_CREATOR_VIDEO",
      title: v.caption,
      thumbnailUrl: v.thumbnailUrl,
      videoUrl: v.mediaUrl,
      platform: v.creator.platform,
      createdAt: v.createdAt.toISOString(),
      _createdAt: v.createdAt,
    })),
  ];

  // Sort by (createdAt DESC, id DESC) — same total ordering as the DB query
  // so the cursor stays consistent across mixed sources.
  normalised.sort((a, b) => {
    const diff = b._createdAt.getTime() - a._createdAt.getTime();
    if (diff !== 0) return diff;
    if (a.id === b.id) return 0;
    return a.id < b.id ? 1 : -1;
  });

  const sliced = normalised.slice(0, limit);
  const hasMore = normalised.length > limit;

  const lastItem = sliced[sliced.length - 1];
  const nextCursor =
    hasMore && lastItem ? encodeCursor(lastItem._createdAt, lastItem.id) : null;

  // Strip the internal `_createdAt` Date before returning.
  const items: InspirationVideoCard[] = sliced.map((c) => ({
    id: c.id,
    type: c.type,
    title: c.title,
    thumbnailUrl: c.thumbnailUrl,
    videoUrl: c.videoUrl,
    platform: c.platform,
    createdAt: c.createdAt,
  }));

  return { items, nextCursor };
}
