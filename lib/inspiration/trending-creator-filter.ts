/**
 * The popular-creator gate for the Trending Now corpus.
 *
 * ─── Why this exists ────────────────────────────────────────────────────────
 * Owner ruling (2026-07-26): *"for the trending videos section those videos
 * should only be from popular creators not anywhere else or any other type of
 * creator"* — filed after F1, Sky News, Bleacher Report and BBNaija showed up
 * in the feed. Those are real `TrendVideo` rows: niche ingestion discovers by
 * TikTok hashtag/keyword search, which returns whatever account is winning the
 * tag, and a media brand trivially clears any view-based bar.
 *
 * `TrendVideo` has no foreign key to `PublicCreator` — it carries a bare
 * `creatorHandle` string — so "is this creator popular?" can only be answered
 * by matching that handle back onto the creator corpus.
 *
 * ─── Why the match is `lower(btrim(...))`, platform-scoped ──────────────────
 * `@@unique([platform, username])` on PublicCreator is a Postgres unique index
 * and therefore CASE-SENSITIVE, which is why the corpus currently holds 74
 * case-collision duplicate pairs (`rence` / `Rence`, `vincent` / `Vincent`,
 * `Lokiemployed ` with a trailing space, …). A concurrent unit is merging
 * those. An exact-equality join would silently drop a popular creator whose
 * surviving row happens to be the Title-Case one, so the match folds case AND
 * whitespace on BOTH sides. It is scoped to `platform` because a handle is
 * only unique within a platform (`@f1` on TikTok and `@f1` on Instagram are
 * different accounts).
 *
 * Matching is done as an EXISTS semi-join rather than an inner join precisely
 * BECAUSE of those duplicate pairs: an inner join would emit one row per
 * matching creator, so a duplicated creator would consume two slots of the
 * `LIMIT` for one video.
 *
 * ─── Why a live join and not a denormalized flag on TrendVideo ──────────────
 * Popularity is dynamic — a creator demoted today must drop out of Trending
 * immediately, and one approved tomorrow must appear without a backfill. A
 * copied `isPopular` column would need a writer on every popularity change
 * (admin promote/demote, the auto-popularity reconciler, the connected-account
 * sync, creator deletion) and would silently rot the first time one of those
 * paths forgot. The join is measured at **0.86 ms** against production
 * (2,662 TrendVideo rows, 149 popular creators, 14-day window, EXPLAIN
 * ANALYZE + BUFFERS, 2026-07-26) using only indexes that already exist —
 * `TrendVideo_nicheId_postedAt_idx` bounds the scan by `postedAt` and
 * `PublicCreator_isPopular_popularNicheId_idx` supplies the popular set — so
 * there is nothing to buy by denormalizing. NO new column and NO new index
 * were added; see this module's test for the shape the query must keep.
 *
 * Note the recency window, not the table size, is what bounds this query: it
 * is the leading filter in the plan, so the corpus growing does not make the
 * scan grow.
 */
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";

/**
 * Fold a handle to its comparison key.
 *
 * MUST stay equivalent to the SQL side's `lower(btrim(...))`. The one
 * theoretical divergence is that JS `.trim()` strips all Unicode whitespace
 * while Postgres `btrim()` with no second argument strips spaces only; a
 * read-only production probe on 2026-07-26 found ZERO `TrendVideo.creatorHandle`
 * values containing any whitespace at all (0 of 2,662, and 0 non-lowercase),
 * so the two are indistinguishable on real data. The folding is kept anyway
 * because `PublicCreator.username` demonstrably does carry stray case and
 * trailing spaces.
 */
export function normalisePopularHandle(handle: string): string {
  return handle.trim().toLowerCase();
}

/**
 * Composite comparison key — a handle is only unique within a platform.
 *
 * The separator is an explicit `\u0000` escape, not a literal NUL byte: NUL
 * cannot occur in a Platform enum value or in any handle, so it is the one
 * separator that can never let two different (platform, handle) pairs collide
 * into the same key — but writing it raw makes git treat this file as binary
 * and hides every future diff.
 */
export function popularCreatorKey(platform: string, handle: string): string {
  return `${platform}\u0000${normalisePopularHandle(handle)}`;
}

/**
 * Every currently-popular creator, as a set of `popularCreatorKey`s.
 *
 * Read fresh on each call — this is the live-popularity contract. The set is
 * small (149 rows in production) and the query is a single index scan.
 */
export async function loadPopularCreatorKeys(): Promise<Set<string>> {
  const creators = await prisma.publicCreator.findMany({
    where: { isPopular: true },
    select: { platform: true, username: true },
  });
  return new Set(creators.map((c) => popularCreatorKey(c.platform, c.username)));
}

/** Whether `handle` on `platform` belongs to a creator in `keys`. */
export function isFromPopularCreator(
  keys: ReadonlySet<string>,
  platform: string,
  handle: string | null | undefined,
): boolean {
  if (!handle) return false;
  return keys.has(popularCreatorKey(platform, handle));
}

export interface PopularTrendVideoIdQuery {
  /** Only videos POSTED at or after this instant. */
  since: Date;
  /** Optional niche filter — matches `TrendVideo.nicheId` exactly. */
  nicheId?: string;
  /** Hard cap on ids returned. */
  limit: number;
}

/**
 * Build the id-prefilter query.
 *
 * Exported separately from the executor so its SQL shape can be asserted by a
 * pure unit test — the popularity gate is the whole point of this module and
 * an accidental edit to the join predicate (dropping the platform scope, or
 * the case fold) would silently let non-popular creators back into the feed
 * with every behavioural test still green.
 *
 * Returns only ids: the caller re-reads the rows through Prisma so the typed
 * `include: { metrics }` relation load, and every other `where` clause the
 * feed applies, stay in one typed place rather than being duplicated in SQL.
 */
export function buildPopularCreatorTrendVideoIdQuery(
  opts: PopularTrendVideoIdQuery,
): Prisma.Sql {
  return Prisma.sql`
    SELECT tv."id"
    FROM "TrendVideo" tv
    WHERE tv."postedAt" >= ${opts.since}
      AND tv."thumbnailDeadAt" IS NULL
      ${opts.nicheId ? Prisma.sql`AND tv."nicheId" = ${opts.nicheId}` : Prisma.empty}
      AND EXISTS (
        SELECT 1
        FROM "PublicCreator" pc
        WHERE pc."isPopular" = true
          AND pc."platform" = tv."platform"
          AND lower(btrim(pc."username")) = lower(btrim(tv."creatorHandle"))
      )
    ORDER BY tv."postedAt" DESC
    LIMIT ${opts.limit}
  `;
}

/**
 * Ids of the `TrendVideo` rows in `[since, now]` whose creator is CURRENTLY
 * popular, most-recently-posted first, capped at `limit`.
 */
export async function selectPopularCreatorTrendVideoIds(
  opts: PopularTrendVideoIdQuery,
): Promise<string[]> {
  const rows = await prisma.$queryRaw<Array<{ id: string }>>(
    buildPopularCreatorTrendVideoIdQuery(opts),
  );
  return rows.map((r) => r.id);
}
