/**
 * Cross-table cached-transcript lookup for the enrichment pipeline.
 *
 * The same real-world video (same `platformVideoId` on the same `platform`)
 * can land in MULTIPLE enrichment-bearing tables:
 *
 *   1. `TrendVideo`         — hashtag scrape (worker/trend-ingest)
 *   2. `PublicCreatorVideo` — popular-creator scrape (worker/popular-creator-daily-sync)
 *
 * When admin promotes a popular-creator video into TrendVideo (the
 * "Seed Trend from creators" admin button), TrendVideo's row arrives with
 * `enrichedAt: null` and the enrich worker re-Deepgrams + re-OpenAIs a video
 * we ALREADY have a transcript for in PublicCreatorVideo. Pure waste.
 *
 * `lookupCachedEnrichment` runs before any Deepgram / OpenAI call inside
 * `enrichVideo`. If any other table has a non-null transcript for the same
 * `(platform, platformVideoId)`, it returns the cached enrichment so the
 * caller can copy-and-short-circuit. Pure read — never mutates.
 *
 * MUST scope by both platform AND platformVideoId — two different videos can
 * happen to share a numeric id across platforms (e.g. an IG and TT video
 * with the same digit sequence).
 */
import { prisma } from "@/lib/prisma";
import { Prisma } from "@prisma/client";

export interface CachedEnrichment {
  transcript: string;
  hook: string | null;
  format: string | null;
  /** May be null on older rows that pre-date the embedding column. */
  embedding: number[] | null;
  source: "TREND_VIDEO" | "PUBLIC_CREATOR_VIDEO";
}

/**
 * Look up an existing transcript for `(platform, platformVideoId)` across
 * every enrichment-bearing table.
 *
 * Returns `null` when no row in any table has a non-null transcript for that
 * exact pair. When multiple tables have a cached transcript, prefer the one
 * whose embedding is already populated so the caller can skip the
 * re-embedding step too.
 *
 * The function:
 *   - filters at the SQL level by BOTH `platform` and `platformVideoId`
 *   - traverses the `PublicCreator.platform` relation for `PublicCreatorVideo`
 *     (that table has no direct `platform` column)
 *   - returns the embedding as a `number[]` (parsed from the pgvector
 *     `'[0.1,0.2,...]'` literal) so the caller can persist it directly
 */
export async function lookupCachedEnrichment(
  platform: string,
  platformVideoId: string,
): Promise<CachedEnrichment | null> {
  if (!platform || !platformVideoId) return null;

  // Run both lookups in parallel — they hit independent tables.
  const [trendRow, publicRow] = await Promise.all([
    findTrendVideoTranscript(platform, platformVideoId),
    findPublicCreatorVideoTranscript(platform, platformVideoId),
  ]);

  // Both empty → cache miss.
  if (!trendRow && !publicRow) return null;

  // Single hit → use it.
  if (trendRow && !publicRow) return trendRow;
  if (publicRow && !trendRow) return publicRow;

  // Both hit → deterministic preference: the row that already has an
  // embedding wins so the caller can avoid the re-embed roundtrip. If both
  // have embeddings (or neither does) we prefer PublicCreatorVideo — that's
  // typically the upstream source when admin promotes a popular-creator
  // video into TrendVideo.
  const t = trendRow as CachedEnrichment;
  const p = publicRow as CachedEnrichment;
  if (t.embedding && !p.embedding) return t;
  if (p.embedding && !t.embedding) return p;
  return p;
}

/**
 * Pull `(transcript, hook, format, embedding)` from `TrendVideo` for the
 * given `(platform, platformVideoId)` if the row has a non-null transcript.
 *
 * Uses `$queryRaw` because Prisma can't type the
 * `Unsupported("vector(1536)")` embedding column directly. The embedding
 * comes back as a string in pgvector literal form (`'[0.1,0.2,...]'`) which
 * `parseVectorLiteral` converts to a `number[]`.
 */
async function findTrendVideoTranscript(
  platform: string,
  platformVideoId: string,
): Promise<CachedEnrichment | null> {
  const rows = await prisma.$queryRaw<
    Array<{
      transcript: string | null;
      hook: string | null;
      format: string | null;
      embedding: string | null;
    }>
  >(
    Prisma.sql`
      SELECT "transcript", "hook", "format", "embedding"::text AS "embedding"
      FROM "TrendVideo"
      WHERE "platform" = ${platform}::"Platform"
        AND "platformVideoId" = ${platformVideoId}
        AND "transcript" IS NOT NULL
      LIMIT 1
    `,
  );

  const row = rows[0];
  if (!row || !row.transcript) return null;

  return {
    transcript: row.transcript,
    hook: row.hook,
    format: row.format,
    embedding: parseVectorLiteral(row.embedding),
    source: "TREND_VIDEO",
  };
}

/**
 * Pull `(transcript, hook, format, embedding)` from `PublicCreatorVideo`
 * joined to its `PublicCreator` for the given `(platform, platformVideoId)`.
 *
 * `PublicCreatorVideo` has no direct `platform` column — the platform lives
 * on the parent `PublicCreator` row, so we join through `creatorId`.
 */
async function findPublicCreatorVideoTranscript(
  platform: string,
  platformVideoId: string,
): Promise<CachedEnrichment | null> {
  const rows = await prisma.$queryRaw<
    Array<{
      transcript: string | null;
      hook: string | null;
      format: string | null;
      embedding: string | null;
    }>
  >(
    Prisma.sql`
      SELECT pcv."transcript", pcv."hook", pcv."format", pcv."embedding"::text AS "embedding"
      FROM "PublicCreatorVideo" pcv
      JOIN "PublicCreator" pc ON pc."id" = pcv."creatorId"
      WHERE pc."platform" = ${platform}::"Platform"
        AND pcv."platformVideoId" = ${platformVideoId}
        AND pcv."transcript" IS NOT NULL
      LIMIT 1
    `,
  );

  const row = rows[0];
  if (!row || !row.transcript) return null;

  return {
    transcript: row.transcript,
    hook: row.hook,
    format: row.format,
    embedding: parseVectorLiteral(row.embedding),
    source: "PUBLIC_CREATOR_VIDEO",
  };
}

/**
 * pgvector renders a vector cast to text as `'[0.1,0.2,...]'`. Parse that
 * back into a `number[]`. Returns `null` for null/empty/malformed input so
 * the caller can fall back to a fresh embedding.
 */
export function parseVectorLiteral(literal: string | null): number[] | null {
  if (!literal) return null;
  const trimmed = literal.trim();
  if (!trimmed.startsWith("[") || !trimmed.endsWith("]")) return null;
  const inner = trimmed.slice(1, -1).trim();
  if (!inner) return null;

  const parts = inner.split(",");
  const out: number[] = new Array(parts.length);
  for (let i = 0; i < parts.length; i++) {
    const n = Number(parts[i]);
    if (!Number.isFinite(n)) return null;
    out[i] = n;
  }
  return out;
}
