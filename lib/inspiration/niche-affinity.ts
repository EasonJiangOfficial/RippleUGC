/**
 * Niche-centroid affinity — predictive niche assignment for the format-
 * discovery worker.
 *
 * Each niche has a `centroid` = AVG(embedding) across every enriched video
 * (TrendVideo + PublicCreatorVideo) tagged to that niche. We pre-compute the
 * centroids once per process (cached for 30 minutes) and then ask:
 *
 *   "Given a cluster centroid, which OTHER niches are predictively close
 *    enough that this format might cross over — but not so close that they
 *    duplicate the CURRENT niche?"
 *
 * This is the data behind a TrendingFormat's `EXPERIMENTAL` niche tags: a
 * cluster of POV-skit videos discovered primarily in `Fitness` might also
 * crossover to `Wellness` and `Lifestyle` but should NOT be tagged into
 * `Cooking` or `Finance` (too far away).
 *
 * Approach (deterministic, no LLM): cosine similarity to every niche
 * centroid, keep ones in the [0.55, 0.85] band, exclude the current niche,
 * take the top N. The band's lower bound filters distant niches; the upper
 * bound filters niches that are basically the same direction in embedding
 * space (would be the CURRENT niche, not EXPERIMENTAL).
 */
import { prisma } from "@/lib/prisma";
import { Prisma } from "@prisma/client";
import { EMBEDDING_DIMENSIONS } from "./openai";

// ─── Pure math (exported for unit testing) ─────────────────────────────────

/**
 * Cosine similarity in [-1, 1] (in practice [0, 1] for embeddings, which are
 * non-negative-projected through OpenAI's text-embedding-3 family). Two
 * unit-norm vectors return their dot product; we don't assume unit-norm so
 * the implementation divides by ‖a‖·‖b‖.
 *
 * Returns 0 when either vector is zero-length or the lengths mismatch — the
 * caller treats that as "not similar" rather than crashing.
 */
export function cosineSimilarity(a: number[], b: number[]): number {
  if (a.length === 0 || b.length === 0) return 0;
  if (a.length !== b.length) return 0;

  let dot = 0;
  let aMag = 0;
  let bMag = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    aMag += a[i] * a[i];
    bMag += b[i] * b[i];
  }
  const denom = Math.sqrt(aMag) * Math.sqrt(bMag);
  if (denom === 0) return 0;
  return dot / denom;
}

// ─── Centroid loading + cache ──────────────────────────────────────────────

/** Cached per-niche centroid map, plus the timestamp it was loaded. */
interface NicheCentroidCache {
  centroids: Map<string, { name: string; embedding: number[] }>;
  loadedAt: number;
}

const CENTROID_TTL_MS = 30 * 60 * 1000;
const MIN_VIDEOS_FOR_CENTROID = 5;

let cache: NicheCentroidCache | null = null;

/** Reset the cache — used by tests to force a fresh load. */
export function resetNicheCentroidCache(): void {
  cache = null;
}

/**
 * Returns a Map<nicheId, { name, embedding }> with the average embedding
 * across every enriched video (TrendVideo + PublicCreatorVideo whose
 * creator.popularNicheId matches). Niches with < 5 enriched videos are
 * excluded — their centroid would be too noisy to anchor an EXPERIMENTAL
 * assignment.
 *
 * Cached in-process for 30 minutes. Daily worker freshness is more than
 * enough since the corpus grows slowly relative to the discovery cadence.
 */
export async function getNicheCentroids(): Promise<
  Map<string, { name: string; embedding: number[] }>
> {
  const now = Date.now();
  if (cache && now - cache.loadedAt < CENTROID_TTL_MS) {
    return cache.centroids;
  }

  // The UNION pulls embeddings from both corpora keyed by their niche.
  // TrendVideo.nicheId is direct; PublicCreatorVideo joins through the
  // creator's popularNicheId (only populated for popular creators).
  // pgvector arrays come back as a bracketed string '[0.1,0.2,...]' —
  // parse before averaging.
  type Row = { nicheId: string; embedding: string };
  const rows = await prisma.$queryRaw<Row[]>(Prisma.sql`
    SELECT "nicheId", "embedding"::text AS "embedding"
    FROM (
      SELECT "nicheId", "embedding"
      FROM "TrendVideo"
      WHERE "embedding" IS NOT NULL
      UNION ALL
      SELECT pc."popularNicheId" AS "nicheId", pcv."embedding"
      FROM "PublicCreatorVideo" pcv
      JOIN "PublicCreator" pc ON pc."id" = pcv."creatorId"
      WHERE pcv."embedding" IS NOT NULL
        AND pc."popularNicheId" IS NOT NULL
    ) AS combined
  `);

  // Bucket per niche, then average. We accumulate sums + count to compute the
  // mean in one pass.
  const sums = new Map<string, { sum: number[]; count: number }>();
  for (const row of rows) {
    const vec = parsePgvectorLiteral(row.embedding);
    if (!vec) continue;
    const bucket = sums.get(row.nicheId);
    if (!bucket) {
      sums.set(row.nicheId, { sum: vec.slice(), count: 1 });
      continue;
    }
    for (let i = 0; i < vec.length; i++) bucket.sum[i] += vec[i];
    bucket.count += 1;
  }

  // Drop noisy centroids (< 5 videos) and join names.
  const eligibleIds = [...sums.entries()]
    .filter(([, b]) => b.count >= MIN_VIDEOS_FOR_CENTROID)
    .map(([id]) => id);

  const niches =
    eligibleIds.length === 0
      ? []
      : await prisma.niche.findMany({
          where: { id: { in: eligibleIds } },
          select: { id: true, name: true },
        });

  const centroids = new Map<string, { name: string; embedding: number[] }>();
  for (const n of niches) {
    const bucket = sums.get(n.id);
    if (!bucket) continue;
    const mean = bucket.sum.map((s) => s / bucket.count);
    centroids.set(n.id, { name: n.name, embedding: mean });
  }

  cache = { centroids, loadedAt: now };
  return centroids;
}

/**
 * Parse pgvector's text format `[0.1,0.2,...]` into a JS array. Returns null
 * if the string doesn't match the expected shape so caller can skip rather
 * than crash on corrupt rows.
 */
function parsePgvectorLiteral(text: string | null): number[] | null {
  if (!text) return null;
  const trimmed = text.trim();
  if (!trimmed.startsWith("[") || !trimmed.endsWith("]")) return null;
  const inner = trimmed.slice(1, -1);
  if (!inner) return null;
  const parts = inner.split(",");
  if (parts.length !== EMBEDDING_DIMENSIONS) return null;
  const out = new Array<number>(parts.length);
  for (let i = 0; i < parts.length; i++) {
    const n = Number(parts[i]);
    if (!Number.isFinite(n)) return null;
    out[i] = n;
  }
  return out;
}

// ─── Experimental niche picker ─────────────────────────────────────────────

export interface ExperimentalNichePick {
  nicheId: string;
  nicheName: string;
  similarity: number;
}

export interface PickExperimentalNichesOpts {
  /** Lower bound on cosine similarity (default 0.55). Below this is "too far". */
  bandMin?: number;
  /** Upper bound on cosine similarity (default 0.85). Above this is "same niche". */
  bandMax?: number;
  /** Max experimental niches to return (default 3). */
  maxCount?: number;
}

/**
 * Pick up to `maxCount` niches whose centroid sits in the predictive band
 * relative to the cluster centroid. The CURRENT niche is always excluded.
 *
 * Pure deterministic — no LLM call. Higher similarity wins ties.
 */
export async function pickExperimentalNiches(
  clusterCentroid: number[],
  currentNicheId: string,
  opts: PickExperimentalNichesOpts = {},
): Promise<ExperimentalNichePick[]> {
  const bandMin = opts.bandMin ?? 0.55;
  const bandMax = opts.bandMax ?? 0.85;
  const maxCount = Math.max(opts.maxCount ?? 3, 0);
  if (maxCount === 0) return [];

  const centroids = await getNicheCentroids();
  const scored: ExperimentalNichePick[] = [];

  for (const [nicheId, { name, embedding }] of centroids) {
    if (nicheId === currentNicheId) continue;
    const sim = cosineSimilarity(clusterCentroid, embedding);
    if (sim < bandMin || sim > bandMax) continue;
    scored.push({ nicheId, nicheName: name, similarity: sim });
  }

  scored.sort((a, b) => b.similarity - a.similarity);
  return scored.slice(0, maxCount);
}
