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
 * Pagination uses a triple cursor on (createdAt, id, type) — required
 * because:
 *   * createdAt has millisecond resolution and ties cause skips/dups
 *     without a secondary key (TrendVideo + PublicCreatorVideo can use
 *     cuids that occasionally collide too).
 *   * In mixed-source mode the same `(createdAt, id)` pair could in
 *     principle appear in BOTH tables (cuid collisions across tables
 *     are extremely unlikely but not provably impossible). The `type`
 *     tertiary key gives a guaranteed total ordering.
 *
 * Sort direction is always DESC:
 *     ORDER BY "createdAt" DESC, "id" DESC, type DESC
 *
 * The cursor is opaque to the client — encoded as base64url JSON.
 */
import { prisma } from "@/lib/prisma";
import { selfHealingThumbUrl } from "@/lib/inspiration/thumbnail-proxy";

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
  /** Total views on the source video (0 when unknown). */
  readonly viewCount: number;
  /** Total likes on the source video (0 when unknown). */
  readonly likeCount: number;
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
  readonly type: InspirationVideoType;
}

const DEFAULT_LIMIT = 24;
const MAX_LIMIT = 100;

// Lexical comparison on the InspirationVideoType — gives a deterministic
// DESC ordering even between the two source tables. PUBLIC_CREATOR_VIDEO
// sorts after TREND_VIDEO in DESC order (P > T).
function typeRank(t: InspirationVideoType): number {
  return t === "PUBLIC_CREATOR_VIDEO" ? 1 : 0;
}

// ─── Cursor codec ───────────────────────────────────────────────────────────

/** Encode (createdAt, id, type) as a URL-safe opaque token. */
export function encodeCursor(
  createdAt: Date,
  id: string,
  type: InspirationVideoType,
): string {
  const payload: DecodedCursor = {
    createdAt: createdAt.toISOString(),
    id,
    type,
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
      !parsed ||
      typeof parsed !== "object" ||
      !("createdAt" in parsed) ||
      !("id" in parsed) ||
      typeof (parsed as DecodedCursor).createdAt !== "string" ||
      typeof (parsed as DecodedCursor).id !== "string"
    ) {
      return null;
    }
    const ts = new Date((parsed as DecodedCursor).createdAt);
    if (Number.isNaN(ts.getTime())) return null;

    // `type` is optional for backwards compatibility — legacy cursors
    // (no type) get defaulted so they still produce a defined ordering.
    const rawType = (parsed as { type?: unknown }).type;
    const type: InspirationVideoType =
      rawType === "PUBLIC_CREATOR_VIDEO" || rawType === "TREND_VIDEO"
        ? rawType
        : "PUBLIC_CREATOR_VIDEO";
    return {
      createdAt: (parsed as DecodedCursor).createdAt,
      id: (parsed as DecodedCursor).id,
      type,
    };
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
 * Returns up to `limit` items ordered by (createdAt DESC, id DESC, type DESC).
 * If a cursor is supplied, results are strictly older than that point in
 * the total ordering — the triple comparison prevents ms-tie and
 * cross-table dup/skip.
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
  const cursorTypeRank = decoded ? typeRank(decoded.type) : null;

  const wantTrend = filter === "all" || filter === "trend";
  const wantPublicCreator = filter === "all" || filter === "public_creator";

  // ── Per-source where clauses ─────────────────────────────────────────────
  //
  // Each source table only knows about its own rows, so the DB-level
  // tuple comparison only needs to include (createdAt, id). The third
  // dimension (type) is resolved during the in-memory merge below.
  // Edge case: if the cursor is from THIS source and the row at the
  // boundary has the same (createdAt, id), we exclude it because the
  // cursor by construction points to "the last item already returned".
  function buildWhere(thisType: InspirationVideoType) {
    if (!cursorDate || !cursorId || cursorTypeRank === null) return undefined;

    // For a same-type cursor: strict (createdAt, id) < cursor.
    // For a different-type cursor: include same-(createdAt, id) rows if
    // they're "after" the cursor type in the DESC ordering.
    const thisRank = typeRank(thisType);
    if (thisRank === cursorTypeRank) {
      return {
        OR: [
          { createdAt: { lt: cursorDate } },
          {
            AND: [
              { createdAt: cursorDate },
              { id: { lt: cursorId } },
            ],
          },
        ],
      };
    }
    if (thisRank < cursorTypeRank) {
      // This source comes after the cursor in DESC type order — same
      // (createdAt, id) is acceptable.
      return {
        OR: [
          { createdAt: { lt: cursorDate } },
          {
            AND: [
              { createdAt: cursorDate },
              { id: { lte: cursorId } },
            ],
          },
        ],
      };
    }
    // thisRank > cursorTypeRank — this source comes BEFORE the cursor
    // type in DESC order, so same (createdAt, id) must be excluded.
    return {
      OR: [
        { createdAt: { lt: cursorDate } },
        {
          AND: [
            { createdAt: cursorDate },
            { id: { lt: cursorId } },
          ],
        },
      ],
    };
  }

  const [trendRows, pcvRows] = await Promise.all([
    wantTrend
      ? prisma.trendVideo.findMany({
          // thumbnailDeadAt: null — exclude rows CONFIRMED permanently
          // unrecoverable (see lib/inspiration/thumbnail-dead-state.ts) so
          // the reference-video picker never shows a dead-tile card.
          where: { ...buildWhere("TREND_VIDEO"), thumbnailDeadAt: null },
          orderBy: [{ createdAt: "desc" }, { id: "desc" }],
          take: overFetch,
          select: {
            id: true,
            caption: true,
            thumbnailUrl: true,
            mediaUrl: true,
            platform: true,
            createdAt: true,
            viewCount: true,
            likeCount: true,
          },
        })
      : Promise.resolve([]),
    wantPublicCreator
      ? prisma.publicCreatorVideo.findMany({
          // thumbnailDeadAt: null — same dead-row exclusion as TrendVideo above.
          where: { ...buildWhere("PUBLIC_CREATOR_VIDEO"), thumbnailDeadAt: null },
          orderBy: [{ createdAt: "desc" }, { id: "desc" }],
          take: overFetch,
          select: {
            id: true,
            caption: true,
            thumbnailUrl: true,
            mediaUrl: true,
            createdAt: true,
            viewCount: true,
            likeCount: true,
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
      thumbnailUrl: selfHealingThumbUrl(v.id, "TREND_VIDEO", v.thumbnailUrl),
      videoUrl: v.mediaUrl,
      platform: v.platform,
      createdAt: v.createdAt.toISOString(),
      viewCount: v.viewCount,
      likeCount: v.likeCount,
      _createdAt: v.createdAt,
    })),
    ...pcvRows.map((v): NormalisedRow => ({
      id: v.id,
      type: "PUBLIC_CREATOR_VIDEO",
      title: v.caption,
      thumbnailUrl: selfHealingThumbUrl(
        v.id,
        "PUBLIC_CREATOR_VIDEO",
        v.thumbnailUrl,
      ),
      videoUrl: v.mediaUrl,
      platform: v.creator.platform,
      createdAt: v.createdAt.toISOString(),
      viewCount: v.viewCount,
      likeCount: v.likeCount,
      _createdAt: v.createdAt,
    })),
  ];

  // Sort by (createdAt DESC, id DESC, type DESC) — gives a guaranteed
  // total ordering across the two source tables.
  normalised.sort((a, b) => {
    const dt = b._createdAt.getTime() - a._createdAt.getTime();
    if (dt !== 0) return dt;
    if (a.id !== b.id) return a.id < b.id ? 1 : -1;
    return typeRank(b.type) - typeRank(a.type);
  });

  const sliced = normalised.slice(0, limit);
  const hasMore = normalised.length > limit;

  const lastItem = sliced[sliced.length - 1];
  const nextCursor =
    hasMore && lastItem
      ? encodeCursor(lastItem._createdAt, lastItem.id, lastItem.type)
      : null;

  // Strip the internal `_createdAt` Date before returning.
  const items: InspirationVideoCard[] = sliced.map((c) => ({
    id: c.id,
    type: c.type,
    title: c.title,
    thumbnailUrl: c.thumbnailUrl,
    videoUrl: c.videoUrl,
    platform: c.platform,
    createdAt: c.createdAt,
    viewCount: c.viewCount,
    likeCount: c.likeCount,
  }));

  return { items, nextCursor };
}
