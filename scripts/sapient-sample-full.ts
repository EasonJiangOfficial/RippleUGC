/**
 * Full calibration SAMPLER (read-only, user-approved).
 *
 * Builds the ~300-video stratified calibration set per the agreed
 * methodology:
 *   - 5 performance-multiple bands × 60 videos (<0.5x, 0.5-1x, 1-3x,
 *     3-10x, >10x of the creator's median views)
 *   - max 6 videos per creator (no account dominates the fit)
 *   - settled outcomes only: postedAt >= 14 days ago, viewCount > 0,
 *     creator median >= 100 views (multiples meaningless below)
 *   - PublicCreatorVideo only (TrendVideo is trending-feed-biased)
 *   - within a band: prefer FRESHER rows (live CDN URLs), creator-cap
 *     enforced greedily
 *
 * Writes scripts/output/sapient/calibration-sample.json.
 */
import { writeFileSync } from "fs";
import { prisma } from "@/lib/prisma";

const PER_BAND = 60;
const PER_CREATOR_CAP = 6;
const MIN_CREATOR_MEDIAN = 100;
const SETTLE_DAYS = 14;

function median(xs: number[]): number {
  if (xs.length === 0) return 0;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

const BANDS: Array<[string, (m: number) => boolean]> = [
  ["under_0.5x", (m) => m < 0.5],
  ["0.5x_1x", (m) => m >= 0.5 && m < 1],
  ["1x_3x", (m) => m >= 1 && m < 3],
  ["3x_10x", (m) => m >= 3 && m < 10],
  ["over_10x", (m) => m >= 10],
];

async function main() {
  const settled = new Date(Date.now() - SETTLE_DAYS * 864e5);
  const rows = await prisma.publicCreatorVideo.findMany({
    where: {
      mediaUrl: { not: null },
      viewCount: { gt: 0 },
      postedAt: { lte: settled },
    },
    select: {
      id: true,
      creatorId: true,
      viewCount: true,
      postedAt: true,
      mediaUrl: true,
      creator: { select: { platform: true, username: true } },
    },
  });

  // Per-creator medians over the SAME settled pool.
  const byCreator = new Map<string, number[]>();
  for (const r of rows) {
    const arr = byCreator.get(r.creatorId) ?? [];
    arr.push(r.viewCount);
    byCreator.set(r.creatorId, arr);
  }
  const medians = new Map(
    [...byCreator.entries()].map(([cid, views]) => [cid, median(views)]),
  );

  const eligible = rows
    .filter((r) => (medians.get(r.creatorId) ?? 0) >= MIN_CREATOR_MEDIAN)
    .map((r) => ({
      ...r,
      multiple: r.viewCount / (medians.get(r.creatorId) as number),
    }));

  // Greedy stratified pick: per band, freshest first, creator cap GLOBAL
  // (a creator's slots are shared across bands).
  const creatorUsed = new Map<string, number>();
  const sample: unknown[] = [];
  const bandCounts: Record<string, number> = {};
  for (const [band, pred] of BANDS) {
    const candidates = eligible
      .filter((r) => pred(r.multiple))
      .sort((a, b) => b.postedAt.getTime() - a.postedAt.getTime());
    let taken = 0;
    for (const c of candidates) {
      if (taken >= PER_BAND) break;
      const used = creatorUsed.get(c.creatorId) ?? 0;
      if (used >= PER_CREATOR_CAP) continue;
      creatorUsed.set(c.creatorId, used + 1);
      taken += 1;
      sample.push({
        band,
        videoId: c.id,
        platform: c.creator.platform,
        username: c.creator.username,
        views: c.viewCount,
        creatorMedian: medians.get(c.creatorId),
        multiple: Number(c.multiple.toFixed(3)),
        postedAt: c.postedAt.toISOString(),
        mediaUrl: c.mediaUrl,
      });
    }
    bandCounts[band] = taken;
  }

  // Creator-concentration report (owner: "make sure the videos arent from
  // majorly the same creator"): distribution of videos-per-creator and the
  // share of the sample held by the single biggest creator.
  const usage = [...creatorUsed.values()].sort((a, b) => b - a);
  const concentration = {
    distinctCreators: creatorUsed.size,
    maxPerCreator: usage[0] ?? 0,
    biggestCreatorSharePct: Number(
      (((usage[0] ?? 0) / Math.max(1, sample.length)) * 100).toFixed(1),
    ),
    creatorsAtCap: usage.filter((n) => n >= PER_CREATOR_CAP).length,
    videosPerCreatorHistogram: usage.reduce<Record<string, number>>(
      (acc, n) => {
        acc[String(n)] = (acc[String(n)] ?? 0) + 1;
        return acc;
      },
      {},
    ),
  };

  const summary = {
    settledPool: rows.length,
    eligible: eligible.length,
    creatorsUsed: creatorUsed.size,
    bandCounts,
    concentration,
    sampleSize: sample.length,
    estimatedCostUsd: sample.length * 0.5,
  };
  console.log(JSON.stringify(summary, null, 2));
  writeFileSync(
    "scripts/output/sapient/calibration-sample.json",
    JSON.stringify(
      { generatedAt: new Date().toISOString(), summary, sample },
      null,
      2,
    ),
  );
  console.log("written to scripts/output/sapient/calibration-sample.json");
}
main().finally(() => prisma.$disconnect());
