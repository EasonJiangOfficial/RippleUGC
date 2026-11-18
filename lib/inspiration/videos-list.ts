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
 * ─── Two ordering modes ────────────────────────────────────────────────────
 *
 * "recent"  — the `all` and `public_creator` tabs. Newest first, but
 *             DIVERSIFIED BY CREATOR (see below).
 * "trending" — the `trend` tab. Ranked by trendScore (engagement velocity ×
 *             recency decay), i.e. the exact ranking the Inspiration page's
 *             "Trending Now" feed uses (lib/inspiration/trends.ts).
 *
 * ─── Why recent mode is windowed (2026-07-26) ──────────────────────────────
 *
 * A strict `createdAt DESC` order made the picker's "All" tab useless: the
 * scraper ingests one creator's whole back-catalogue in a single batch, so the
 * newest N rows are all the same person. Measured on production 2026-07-26:
 * the newest 24 rows were 24/24 from ONE creator.
 *
 * Fixing it by simply re-sorting each page would silently break pagination —
 * a keyset cursor only works when the emitted order matches the order the
 * cursor compares against. So instead the strict (createdAt, id, type) total
 * order is kept as the SPINE and diversification is applied inside a
 * WINDOW of that order:
 *
 *   1. Take the next `windowSize` rows in strict order (windowSize = 8 pages'
 *      worth, capped — see `diversityWindowSize`).
 *   2. Round-robin those rows by creator (`diversifyByCreator` with an
 *      effectively-uncapped cap) → a PERMUTATION of the window. Nothing is
 *      dropped, nothing is added.
 *   3. Serve `limit` rows at a time out of that permutation.
 *
 * Windows partition the strict total order, and each window is emitted as an
 * exact permutation of itself, so every row is still returned EXACTLY ONCE
 * across pages — no dups, no skips. The cursor therefore carries the window's
 * INCLUSIVE start key plus an offset into the permutation, instead of the old
 * "exclusive key of the last row returned".
 *
 * Pagination still uses a triple key on (createdAt, id, type) — required
 * because:
 *   * createdAt has millisecond resolution and ties cause skips/dups
 *     without a secondary key (TrendVideo + PublicCreatorVideo can use
 *     cuids that occasionally collide too).
 *   * In mixed-source mode the same `(createdAt, id)` pair could in
 *     principle appear in BOTH tables. The `type` tertiary key gives a
 *     guaranteed total ordering.
 *
 * Sort direction is always DESC:
 *     ORDER BY "createdAt" DESC, "id" DESC, type DESC
 *
 * The cursor is opaque to the client — encoded as base64url JSON.
 *
 * ─── Trending mode pagination ──────────────────────────────────────────────
 *
 * trendScore is computed in JS from `viewCount` and `postedAt`, so there is
 * no DB column to keyset on. Instead the tab pages through a BOUNDED ranked
 * pool (the same 300-candidate pool + 14-day window `getTrendingFeed` uses):
 * every page recomputes the identical ranked sequence and slices it. The
 * cursor pins the scoring instant (`anchor`) so the scores — and therefore the
 * ordering — are byte-identical across pages, and also carries the last
 * emitted row id so the boundary can be relocated exactly even if the
 * candidate pool shifted underneath. This is a top-N feed, not an exhaustive
 * archive, so it ends after the pool is exhausted.
 */
import { prisma } from "@/lib/prisma";
import { selfHealingThumbUrl } from "@/lib/inspiration/thumbnail-proxy";
import { trendScore } from "@/lib/inspiration/trends";
import {
  diversifyByCreator,
  MAX_VIDEOS_PER_CREATOR,
} from "@/lib/inspiration/diversify";
import { selectPopularCreatorTrendVideoIds } from "@/lib/inspiration/trending-creator-filter";
// ─── Types ───────────────────────────────────────────────────────────────────

export type InspirationVideoType = "TREND_VIDEO" | "PUBLIC_CREATOR_VIDEO";
export type InspirationVideoFilter = "all" | "trend" | "public_creator";

export interface InspirationVideoCard {
  readonly id: string;
  readonly type: InspirationVideoType;
  readonly title: string | null;
  readonly thumbnailUrl: string | null;
  readonly videoUrl: string | null;
  /**
   * Permalink to the original post.
   *
   * This USED to be stripped by `toCard` — it was selected purely as a
   * cross-source identity key for `dedupePromotedPad` and the comments here
   * said "never exposed on the wire". That was a statement of scope, not a
   * privacy decision: it is a public permalink to a public post, the same
   * value `GET /api/campaigns/[id]/inspiration` already returns for campaign
   * inspiration videos and `lib/inspiration/ask-links.ts` already returns for
   * Ask citation cards, and the picker already surfaces a source link built
   * from `videoUrl` behind its "Copy link" button. Nothing about it was being
   * withheld from the user; it simply had no client-side consumer.
   *
   * Now it has one. `InlineVideoPlayer` renders an "Open on <Platform>"
   * escape hatch in its FAILED state, and without a permalink a failed play
   * in the reference-video picker is a dead end.
   */
  readonly postUrl: string | null;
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
  /**
   * Scoring / recency instant. Test-only seam — production always uses the
   * cursor's pinned anchor or `new Date()`.
   */
  readonly now?: Date;
}

/** Which ordering a cursor belongs to. A cursor is never valid across modes. */
type CursorMode = "recent" | "trending";

interface DecodedCursor {
  /**
   * ISO. Recent mode: the createdAt of the window's FIRST row (INCLUSIVE
   * boundary). Trending mode: the createdAt of the last emitted row (unused
   * for filtering — the anchor drives the ordering).
   */
  readonly createdAt: string;
  /** Id at the same boundary as `createdAt`. */
  readonly id: string;
  readonly type: InspirationVideoType;
  /**
   * Offset into the current window's permutation (recent) or into the ranked
   * sequence (trending). Absent on legacy cursors ⇒ 0.
   */
  readonly offset?: number;
  /** Absent on legacy cursors ⇒ "recent". */
  readonly mode?: CursorMode;
  /** Trending mode only: ISO instant the scores were computed at. */
  readonly anchor?: string;
}

const DEFAULT_LIMIT = 24;
const MAX_LIMIT = 100;

/**
 * How many pages' worth of the strict order to diversify over at once.
 * Bigger = a better creator spread on page 1 (more creators are in scope to
 * interleave) at the cost of a wider index scan per page.
 *
 * Measured on production 2026-07-26 (page size 24, top creator's share of
 * page 1, distinct creators on page 1):
 *     window  96 → 9/24 from one creator,  6 distinct
 *     window 144 → 2/24,                  17 distinct
 *     window 192 → 2/24,                  19 distinct   ← chosen
 *     window 240 → 2/24,                  21 distinct
 * 192 is the knee of that curve. Both tables now have an index on this order
 * (`TrendVideo_createdAt_id_idx` and `PublicCreatorVideo_createdAt_id_idx`,
 * 2026-11-16 data-architecture audit, S5), so the query reads `take` rows off
 * the index instead of sorting the whole table: a larger window is no longer
 * free, it costs a proportionally wider index scan.
 */
const DIVERSITY_WINDOW_PAGES = 8;
/** Hard ceiling on the window regardless of the requested page size. */
const MAX_DIVERSITY_WINDOW = 240;

/** Lookback for the trending pool — matches `getTrendingFeed`'s default. */
const TRENDING_RECENCY_DAYS = 14;
/** Candidate rows scored per source table — matches `getTrendingFeed`. */
const TRENDING_CANDIDATE_POOL = 300;

// Lexical comparison on the InspirationVideoType — gives a deterministic
// DESC ordering even between the two source tables. PUBLIC_CREATOR_VIDEO
// sorts after TREND_VIDEO in DESC order (P > T).
function typeRank(t: InspirationVideoType): number {
  return t === "PUBLIC_CREATOR_VIDEO" ? 1 : 0;
}

/**
 * Rows whose thumbnail we know will render as a blank tile are excluded from
 * every tab:
 *   * `thumbnailDeadAt` non-null — CONFIRMED permanently unrecoverable (see
 *     lib/inspiration/thumbnail-dead-state.ts).
 *   * `thumbnailUrl` null — `selfHealingThumbUrl` returns null for these, so
 *     the card renders the "no preview" placeholder with nothing to heal.
 *
 * On production 2026-07-26 both clauses excluded ZERO of the 15,421 live rows
 * (0 dead, 0 null/empty thumbnails) — they are guards against future rows, not
 * a filter that is currently hiding anything.
 */
const ALIVE_THUMBNAIL_WHERE = {
  thumbnailDeadAt: null,
  thumbnailUrl: { not: null },
} as const;

/** Size of the diversification window for a given page size. */
export function diversityWindowSize(limit: number): number {
  return Math.min(
    MAX_DIVERSITY_WINDOW,
    Math.max(limit, limit * DIVERSITY_WINDOW_PAGES),
  );
}

// ─── Cursor codec ───────────────────────────────────────────────────────────

/**
 * Encode a pagination boundary as a URL-safe opaque token.
 *
 * `offset` / `mode` / `anchor` are omitted from the payload at their defaults
 * so a plain three-argument call produces exactly the legacy token shape.
 */
export function encodeCursor(
  createdAt: Date,
  id: string,
  type: InspirationVideoType,
  extra: { offset?: number; mode?: CursorMode; anchor?: Date } = {},
): string {
  const payload: Record<string, unknown> = {
    createdAt: createdAt.toISOString(),
    id,
    type,
  };
  if (extra.offset) payload.offset = extra.offset;
  if (extra.mode && extra.mode !== "recent") payload.mode = extra.mode;
  if (extra.anchor) payload.anchor = extra.anchor.toISOString();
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

    const rawOffset = (parsed as { offset?: unknown }).offset;
    const offset =
      typeof rawOffset === "number" && Number.isFinite(rawOffset) && rawOffset > 0
        ? Math.floor(rawOffset)
        : undefined;

    const rawMode = (parsed as { mode?: unknown }).mode;
    const mode: CursorMode | undefined =
      rawMode === "trending" ? "trending" : undefined;

    const rawAnchor = (parsed as { anchor?: unknown }).anchor;
    let anchor: string | undefined;
    if (typeof rawAnchor === "string") {
      const parsedAnchor = new Date(rawAnchor);
      if (!Number.isNaN(parsedAnchor.getTime())) anchor = rawAnchor;
    }

    return {
      createdAt: (parsed as DecodedCursor).createdAt,
      id: (parsed as DecodedCursor).id,
      type,
      offset,
      mode,
      anchor,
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

/** Internal row carrying raw values needed for sorting / ranking / cursors. */
interface NormalisedRow extends InspirationVideoCard {
  readonly _createdAt: Date;
  /** Creator handle (TrendVideo.creatorHandle / PublicCreator.username). */
  readonly creatorHandle: string | null;
}

const TREND_SELECT = {
  id: true,
  caption: true,
  thumbnailUrl: true,
  mediaUrl: true,
  platform: true,
  createdAt: true,
  postedAt: true,
  viewCount: true,
  likeCount: true,
  creatorHandle: true,
  // Serves two purposes: the cross-source identity key `dedupePromotedPad`
  // needs, AND the permalink `toCard` now returns (see InspirationVideoCard).
  postUrl: true,
} as const;

const PCV_SELECT = {
  id: true,
  caption: true,
  thumbnailUrl: true,
  mediaUrl: true,
  createdAt: true,
  postedAt: true,
  viewCount: true,
  likeCount: true,
  creator: { select: { platform: true, username: true } },
  // Identity key for `dedupePromotedPad` AND the permalink `toCard` returns.
  postUrl: true,
} as const;

/* eslint-disable @typescript-eslint/no-explicit-any */
function normaliseTrend(v: any): NormalisedRow {
  return {
    id: v.id,
    type: "TREND_VIDEO",
    title: v.caption ?? null,
    thumbnailUrl: selfHealingThumbUrl(v.id, "TREND_VIDEO", v.thumbnailUrl),
    videoUrl: v.mediaUrl ?? null,
    platform: v.platform,
    createdAt: v.createdAt.toISOString(),
    viewCount: v.viewCount ?? 0,
    likeCount: v.likeCount ?? 0,
    _createdAt: v.createdAt,
    creatorHandle: v.creatorHandle ?? null,
    postUrl: v.postUrl ?? null,
  };
}

function normalisePcv(v: any): NormalisedRow {
  return {
    id: v.id,
    type: "PUBLIC_CREATOR_VIDEO",
    title: v.caption ?? null,
    thumbnailUrl: selfHealingThumbUrl(v.id, "PUBLIC_CREATOR_VIDEO", v.thumbnailUrl),
    videoUrl: v.mediaUrl ?? null,
    platform: v.creator?.platform,
    createdAt: v.createdAt.toISOString(),
    viewCount: v.viewCount ?? 0,
    likeCount: v.likeCount ?? 0,
    _createdAt: v.createdAt,
    creatorHandle: v.creator?.username ?? null,
    postUrl: v.postUrl ?? null,
  };
}
/* eslint-enable @typescript-eslint/no-explicit-any */

/**
 * Drop PublicCreatorVideo rows that `lib/inspiration/ingest.ts`'s Lane A has
 * already PROMOTED into a TrendVideo row (see that module's doc comment).
 * Lane A copies `postUrl` verbatim onto the new/upserted TrendVideo row, so a
 * promoted video temporarily exists as two distinct DB rows — the original
 * PublicCreatorVideo and its TrendVideo copy — sharing one real-world
 * `postUrl`.
 *
 * `lib/inspiration/trending-feed.ts`'s `getTrendingFeed` already guards this
 * exact case for the Inspiration page's "Trending Now" section (primary wins
 * on a shared `postUrl`). This picker's "All" and "Trending" tabs merge the
 * same two tables but had no equivalent guard, so a promoted video rendered
 * TWICE in the campaign planner's reference-video picker: once as its
 * TREND_VIDEO copy, once as the original PUBLIC_CREATOR_VIDEO row.
 *
 * TrendVideo (`primaryRows`) always wins — same precedence as
 * `getTrendingFeed`. `postUrl` is required (non-null) on both models in the
 * schema; the `Boolean(u)` guard is defensive only (e.g. legacy/mocked rows
 * that omit it), never a case the DB can actually produce.
 */
function dedupePromotedPad(
  primaryRows: readonly NormalisedRow[],
  padRows: readonly NormalisedRow[],
): NormalisedRow[] {
  const primaryPostUrls = new Set(
    primaryRows.map((r) => r.postUrl).filter((u): u is string => Boolean(u)),
  );
  if (primaryPostUrls.size === 0) return [...padRows];
  return padRows.filter((r) => !r.postUrl || !primaryPostUrls.has(r.postUrl));
}

/** Strip the internal sort/dedupe fields before returning on the wire. */
function toCard(c: NormalisedRow): InspirationVideoCard {
  return {
    id: c.id,
    type: c.type,
    title: c.title,
    thumbnailUrl: c.thumbnailUrl,
    videoUrl: c.videoUrl,
    postUrl: c.postUrl,
    platform: c.platform,
    createdAt: c.createdAt,
    viewCount: c.viewCount,
    likeCount: c.likeCount,
  };
}

/** (createdAt DESC, id DESC, type DESC) — the strict total order. */
function compareStrictDesc(a: NormalisedRow, b: NormalisedRow): number {
  const dt = b._createdAt.getTime() - a._createdAt.getTime();
  if (dt !== 0) return dt;
  if (a.id !== b.id) return a.id < b.id ? 1 : -1;
  return typeRank(b.type) - typeRank(a.type);
}

/**
 * Fetch one page of inspiration videos.
 *
 * `type: "trend"` returns the velocity-ranked trending feed; every other
 * filter returns newest-first rows diversified across creators. Either way a
 * row is returned at most once across the pages of a single scroll.
 */
export async function listInspirationVideos(
  options: ListOptions = {},
): Promise<InspirationVideoListPage> {
  const limit = clampLimit(options.limit);
  const decoded = decodeCursor(options.cursor);
  const filter: InspirationVideoFilter = options.type ?? "all";

  if (filter === "trend") {
    return listTrending(limit, decoded, options.now);
  }
  return listRecent(limit, decoded, filter);
}

/**
 * The picker's "Niche" tab — the same newest-first, creator-diversified
 * listing "All" serves, narrowed to ONE niche.
 *
 * "In this niche" is NOT a new definition. It is the pair of columns the
 * codebase already treats as a video's niche, and the exact pair
 * `loadNicheViralPoolVideos` (lib/ultra/script-drop.ts) reads when it builds a
 * niche-scoped viral pool for script drops:
 *
 *   * `TrendVideo.nicheId`               — the niche-wide discovered corpus is
 *                                          ingested per-niche, so the column
 *                                          is on the row itself.
 *   * `PublicCreator.popularNicheId`     — creator-scoped rows inherit their
 *                                          creator's niche.
 *
 * READ-ONLY, deliberately. Nothing on this path writes `popularNicheId`, so a
 * niche a human set by hand (`hasManuallySetNiche`,
 * lib/inspiration/niche-provenance.ts) cannot be clobbered by browsing.
 *
 * A separate entry point rather than a `nicheId` option on
 * `listInspirationVideos` so the "All" and "Trending" tabs keep calling a
 * function whose behaviour is literally unchanged — the niche scope can never
 * leak into them by a defaulted argument.
 */
export async function listNicheInspirationVideos(options: {
  readonly nicheId: string;
  readonly cursor?: string | null;
  readonly limit?: number;
}): Promise<InspirationVideoListPage> {
  return listRecent(
    clampLimit(options.limit),
    decodeCursor(options.cursor),
    "all",
    options.nicheId,
  );
}

// ─── Recent mode (tabs: all / public_creator / niche) ────────────────────────

async function listRecent(
  limit: number,
  decoded: DecodedCursor | null,
  filter: "all" | "public_creator",
  /** Non-null ⇒ scope both source tables to one niche (see
   *  `listNicheInspirationVideos`). Null ⇒ the unscoped listing, byte-identical
   *  to what "All" has always returned. */
  nicheId: string | null = null,
): Promise<InspirationVideoListPage> {
  const windowSize = diversityWindowSize(limit);
  // A trending cursor pasted into a recent request is meaningless — start over
  // rather than paginate against an ordering that doesn't exist here.
  const boundary = decoded && decoded.mode !== "trending" ? decoded : null;
  const offset = boundary?.offset ?? 0;

  const boundaryDate = boundary ? new Date(boundary.createdAt) : null;
  const boundaryId = boundary ? boundary.id : null;
  const boundaryRank = boundary ? typeRank(boundary.type) : null;

  const wantTrend = filter === "all";
  const wantPublicCreator = filter === "all" || filter === "public_creator";

  // ── Per-source where clause ──────────────────────────────────────────────
  //
  // The boundary is the strict-order key of the window's FIRST row and is
  // INCLUSIVE, so each page of a window re-materialises the identical window.
  // Row `r` is at-or-after boundary `B` in (createdAt DESC, id DESC, type DESC)
  // iff  r.createdAt < B.createdAt
  //   OR (equal createdAt AND r.id < B.id)
  //   OR (equal createdAt AND equal id AND typeRank(r) <= typeRank(B)).
  // Only the last clause depends on which table we are querying, so a source
  // whose rank is <= the boundary's keeps the `id` tie (lte) and one whose
  // rank is greater drops it (lt).
  //
  // Legacy cursors (emitted before 2026-07-26) pointed at the last row already
  // RETURNED and were exclusive. Read inclusively they re-show that one row
  // once, which the client's `mergeInspirationPages` de-dupes by key — a
  // deliberately harmless one-deploy transition.
  function buildWhere(thisType: InspirationVideoType) {
    if (!boundaryDate || !boundaryId || boundaryRank === null) return undefined;
    const inclusiveTie = typeRank(thisType) <= boundaryRank;
    return {
      OR: [
        { createdAt: { lt: boundaryDate } },
        {
          AND: [
            { createdAt: boundaryDate },
            inclusiveTie ? { id: { lte: boundaryId } } : { id: { lt: boundaryId } },
          ],
        },
      ],
    };
  }

  // Over-fetch one past the window so we can (a) detect a next window and
  // (b) read off its first row as the next boundary.
  const overFetch = windowSize + 1;

  // Niche scope. Empty objects when unscoped, so the spread below produces the
  // EXACT where clause the unscoped listing has always sent.
  const trendNicheWhere = nicheId ? { nicheId } : {};
  const pcvNicheWhere = nicheId ? { creator: { popularNicheId: nicheId } } : {};

  const [trendRows, pcvRows] = await Promise.all([
    wantTrend
      ? prisma.trendVideo.findMany({
          where: {
            ...buildWhere("TREND_VIDEO"),
            ...ALIVE_THUMBNAIL_WHERE,
            ...trendNicheWhere,
          },
          orderBy: [{ createdAt: "desc" }, { id: "desc" }],
          take: overFetch,
          select: TREND_SELECT,
        })
      : Promise.resolve([]),
    wantPublicCreator
      ? prisma.publicCreatorVideo.findMany({
          where: {
            ...buildWhere("PUBLIC_CREATOR_VIDEO"),
            ...ALIVE_THUMBNAIL_WHERE,
            ...pcvNicheWhere,
          },
          orderBy: [{ createdAt: "desc" }, { id: "desc" }],
          take: overFetch,
          select: PCV_SELECT,
        })
      : Promise.resolve([]),
  ]);

  // TrendVideo is primary; drop any PublicCreatorVideo row Lane A has already
  // promoted into a TrendVideo row (shared `postUrl`) so the same real-world
  // video can't render twice in the "All" tab. See `dedupePromotedPad`.
  const normalisedTrend = trendRows.map(normaliseTrend);
  const dedupedPcv = dedupePromotedPad(normalisedTrend, pcvRows.map(normalisePcv));

  const merged: NormalisedRow[] = [...normalisedTrend, ...dedupedPcv].sort(
    compareStrictDesc,
  );

  const windowRows = merged.slice(0, windowSize);
  // The row that will start the NEXT window, if there is one.
  const nextWindowHead = merged.length > windowSize ? merged[windowSize] : null;

  // Uncapped round-robin ⇒ a pure permutation of `windowRows`: every row in
  // the window is emitted exactly once across this window's pages.
  const permutation = diversifyByCreator(windowRows, windowRows.length || 1);

  const slice = permutation.slice(offset, offset + limit);
  const nextOffset = offset + limit;

  let nextCursor: string | null = null;
  if (nextOffset < permutation.length) {
    // More rows left inside THIS window — keep the same boundary, advance the
    // offset. The window's first row is the boundary (inclusive).
    const head = windowRows[0];
    nextCursor = head
      ? encodeCursor(head._createdAt, head.id, head.type, { offset: nextOffset })
      : null;
  } else if (nextWindowHead) {
    nextCursor = encodeCursor(
      nextWindowHead._createdAt,
      nextWindowHead.id,
      nextWindowHead.type,
    );
  }

  return { items: slice.map(toCard), nextCursor };
}

// ─── Trending mode (tab: trend) ──────────────────────────────────────────────

/**
 * The picker's "Trending" tab. Same SELECTION as the Inspiration page's
 * "Trending Now" (`getTrendingFeed`): both pools are restricted to creators
 * who are CURRENTLY popular —
 *   - TrendVideo via `selectPopularCreatorTrendVideoIds` (handle→PublicCreator
 *     semi-join on `lower(btrim(...))`, platform-scoped);
 *   - PublicCreatorVideo via `creator.isPopular: true`.
 *
 * Ranking stays independent of `getTrendingFeed`'s return shape: every
 * surviving row is scored with `trendScore`, the UNION is sorted by score
 * (then id), then the per-creator cap is applied. Keyset pagination walks
 * that ranked sequence with PAGE_SIZE=24 — it does NOT inherit a single
 * concatenated page from `getTrendingFeed`.
 *
 * Alive-thumbnail exclusions (`thumbnailDeadAt` + non-null `thumbnailUrl`)
 * stay picker-specific so blank tiles never render in the grid.
 */
async function listTrending(
  limit: number,
  decoded: DecodedCursor | null,
  nowOverride?: Date,
): Promise<InspirationVideoListPage> {
  // A recent-mode cursor here is meaningless — restart.
  const cursor = decoded && decoded.mode === "trending" ? decoded : null;
  // Pin the scoring instant so every page of one scroll ranks identically.
  const now = cursor?.anchor
    ? new Date(cursor.anchor)
    : (nowOverride ?? new Date());
  const offset = cursor?.offset ?? 0;
  const since = new Date(now.getTime() - TRENDING_RECENCY_DAYS * 24 * 60 * 60 * 1000);

  // Popular-creator gate for the primary pool — same helper getTrendingFeed
  // uses. Resolved to ids first so the CANDIDATE_POOL cap applies AFTER the
  // gate (capping first and filtering in JS would throw most rows away).
  const popularTrendVideoIds = await selectPopularCreatorTrendVideoIds({
    since,
    limit: TRENDING_CANDIDATE_POOL,
  });

  const fetchTrendRows = () =>
    prisma.trendVideo.findMany({
      where: {
        id: { in: popularTrendVideoIds },
        postedAt: { gte: since },
        ...ALIVE_THUMBNAIL_WHERE,
      },
      orderBy: { postedAt: "desc" },
      take: TRENDING_CANDIDATE_POOL,
      select: TREND_SELECT,
    });

  // Skip the round-trip when the gate admitted nothing — same short-circuit
  // getTrendingFeed uses (an `id IN ()` query is wasteful, and an empty gate
  // is the common case today while hashtag discovery still fills TrendVideo
  // with non-popular creators).
  const trendRowsPromise =
    popularTrendVideoIds.length === 0
      ? Promise.resolve([])
      : fetchTrendRows();

  const [trendRows, pcvRows] = await Promise.all([
    trendRowsPromise,
    prisma.publicCreatorVideo.findMany({
      where: {
        postedAt: { gte: since },
        creator: { isPopular: true },
        ...ALIVE_THUMBNAIL_WHERE,
      },
      orderBy: [{ viewCount: "desc" }, { postedAt: "desc" }],
      take: TRENDING_CANDIDATE_POOL,
      select: PCV_SELECT,
    }),
  ]);

  interface ScoredRow extends NormalisedRow {
    readonly _score: number;
  }

  /* eslint-disable @typescript-eslint/no-explicit-any */
  const score = (row: NormalisedRow, postedAt: any): number => {
    const posted = postedAt instanceof Date ? postedAt : new Date(postedAt);
    if (Number.isNaN(posted.getTime())) return 0;
    return trendScore(row.viewCount, posted, now);
  };

  const scoredTrend: ScoredRow[] = trendRows.map((v: any) => {
    const row = normaliseTrend(v);
    return { ...row, _score: score(row, v.postedAt) };
  });
  const scoredPcv: ScoredRow[] = pcvRows.map((v: any) => {
    const row = normalisePcv(v);
    return { ...row, _score: score(row, v.postedAt) };
  });
  // TrendVideo is primary; drop any PublicCreatorVideo row Lane A has already
  // promoted into a TrendVideo row (shared `postUrl`) — same guard as the
  // "All" tab in `listRecent`. See `dedupePromotedPad`.
  const scored: ScoredRow[] = [
    ...scoredTrend,
    ...(dedupePromotedPad(scoredTrend, scoredPcv) as ScoredRow[]),
  ];
  /* eslint-enable @typescript-eslint/no-explicit-any */

  // Explicit id tiebreak so the ordering does not depend on sort stability.
  scored.sort((a, b) => {
    if (b._score !== a._score) return b._score - a._score;
    if (a.id !== b.id) return a.id < b.id ? 1 : -1;
    return typeRank(b.type) - typeRank(a.type);
  });

  // Same per-creator cap the Inspiration page applies. Unlike recent mode this
  // DROPS rows past the cap — correct for a top-N feed, and the drop is
  // deterministic so it is identical on every page of the same scroll.
  const ranked = diversifyByCreator(scored, MAX_VIDEOS_PER_CREATOR);

  // Relocate the boundary by id when possible: if the candidate pool shifted
  // between pages, the recorded offset alone could skip or repeat a row.
  let start = offset;
  if (cursor) {
    const found = ranked.findIndex(
      (r) => r.id === cursor.id && r.type === cursor.type,
    );
    if (found >= 0) start = found + 1;
  }

  const slice = ranked.slice(start, start + limit);
  const last = slice[slice.length - 1];
  const nextCursor =
    last && start + slice.length < ranked.length
      ? encodeCursor(last._createdAt, last.id, last.type, {
          offset: start + slice.length,
          mode: "trending",
          anchor: now,
        })
      : null;

  return { items: slice.map(toCard), nextCursor };
}
