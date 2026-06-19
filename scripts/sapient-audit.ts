/**
 * Read-only audit of the scannable scraped-video pool (user-approved).
 * Outputs counts + a stratified pilot sample to scripts/output/sapient/.
 * No PII: creator ids + public handles only; no emails.
 */
import { writeFileSync } from "fs";
import { prisma } from "@/lib/prisma";

function median(xs: number[]): number {
  if (xs.length === 0) return 0;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

async function main() {
  const [total, withMedia, unenrichable, trendWithMedia] = await Promise.all([
    prisma.publicCreatorVideo.count(),
    prisma.publicCreatorVideo.count({ where: { mediaUrl: { not: null } } }),
    prisma.publicCreatorVideo.count({ where: { unEnrichable: true } }),
    prisma.trendVideo.count({ where: { mediaUrl: { not: null } } }),
  ]);

  const fresh30 = await prisma.publicCreatorVideo.count({
    where: {
      mediaUrl: { not: null },
      OR: [
        { postedAt: { gte: new Date(Date.now() - 30 * 864e5) } },
        { lastMetricSyncAt: { gte: new Date(Date.now() - 30 * 864e5) } },
      ],
    },
  });

  // Pull the scannable pool (id, creator, views, postedAt, platform hint via creator)
  const rows = await prisma.publicCreatorVideo.findMany({
    where: { mediaUrl: { not: null } },
    select: {
      id: true,
      creatorId: true,
      viewCount: true,
      postedAt: true,
      mediaUrl: true,
      creator: { select: { platform: true, username: true } },
    },
  });

  // Per-creator median → performance multiple per video.
  const byCreator = new Map<string, number[]>();
  for (const r of rows) {
    const arr = byCreator.get(r.creatorId) ?? [];
    arr.push(r.viewCount);
    byCreator.set(r.creatorId, arr);
  }
  const medians = new Map(
    [...byCreator.entries()].map(([cid, views]) => [cid, median(views)]),
  );

  const MULT_BUCKETS: Array<[string, (m: number) => boolean]> = [
    ["under_0.5x", (m) => m < 0.5],
    ["0.5x_1x", (m) => m >= 0.5 && m < 1],
    ["1x_3x", (m) => m >= 1 && m < 3],
    ["3x_10x", (m) => m >= 3 && m < 10],
    ["over_10x", (m) => m >= 10],
  ];

  const withMult = rows
    .filter((r) => (medians.get(r.creatorId) ?? 0) > 0)
    .map((r) => ({
      ...r,
      multiple: r.viewCount / (medians.get(r.creatorId) as number),
    }));

  const bucketCounts: Record<string, number> = {};
  for (const [label, pred] of MULT_BUCKETS) {
    bucketCounts[label] = withMult.filter((r) => pred(r.multiple)).length;
  }

  const viewBuckets: Record<string, number> = {};
  for (const [label, gte, lt] of [
    ["<1k", 0, 1e3], ["1k-10k", 1e3, 1e4], ["10k-100k", 1e4, 1e5],
    ["100k-1M", 1e5, 1e6], [">=1M", 1e6, Infinity],
  ] as Array<[string, number, number]>) {
    viewBuckets[label] = rows.filter((r) => r.viewCount >= gte && r.viewCount < lt).length;
  }

  const platforms: Record<string, number> = {};
  for (const r of rows) {
    const p = r.creator.platform ?? "UNKNOWN";
    platforms[p] = (platforms[p] ?? 0) + 1;
  }

  // Pilot sample: 2 per multiple-bucket, freshest postedAt first (live URLs).
  const pilot: unknown[] = [];
  for (const [label, pred] of MULT_BUCKETS) {
    const candidates = withMult
      .filter((r) => pred(r.multiple))
      .sort((a, b) => b.postedAt.getTime() - a.postedAt.getTime())
      .slice(0, 2);
    for (const c of candidates) {
      pilot.push({
        bucket: label,
        videoId: c.id,
        platform: c.creator.platform,
        username: c.creator.username,
        views: c.viewCount,
        creatorMedian: medians.get(c.creatorId),
        multiple: Number(c.multiple.toFixed(2)),
        postedAt: c.postedAt.toISOString(),
        mediaUrl: c.mediaUrl,
      });
    }
  }

  const summary = {
    publicCreatorVideo: { total, withMedia, unenrichable, fresh30 },
    trendVideoWithMedia: trendWithMedia,
    creatorsInPool: byCreator.size,
    viewBuckets,
    multipleBuckets: bucketCounts,
    platforms,
    pilotSize: pilot.length,
  };
  console.log(JSON.stringify(summary, null, 2));
  writeFileSync(
    "scripts/output/sapient/pilot-sample.json",
    JSON.stringify({ generatedAt: new Date().toISOString(), summary, pilot }, null, 2),
  );
  console.log("pilot sample written to scripts/output/sapient/pilot-sample.json");
}
main().finally(() => prisma.$disconnect());
