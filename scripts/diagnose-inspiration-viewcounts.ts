/**
 * Read-only diagnostic: dump viewCount values for the most-recent rows of
 * the two underlying Inspiration-page models.
 *
 * Usage:
 *   npx dotenv -e .env.local -- npx tsx scripts/diagnose-inspiration-viewcounts.ts
 *
 * Prints a one-line summary per model + a sample of the 20 most recent rows
 * so we can confirm whether the rendered "0" comes from a DB-level zero
 * (scraper field-mapping is wrong) or from a UI-level coercion (DB has a
 * real number but the card renders 0).
 */
import { PrismaClient } from "@prisma/client";
import { boundedDatasourcesFromEnv } from "@/lib/prisma-pool-bound";

const prisma = new PrismaClient(boundedDatasourcesFromEnv());

async function main() {
  // ─── TrendVideo (Inspiration v2 — hashtag-driven) ──────────────────────────
  const trendTotal = await prisma.trendVideo.count();
  const trendZeroViews = await prisma.trendVideo.count({ where: { viewCount: 0 } });
  const trendZeroLikes = await prisma.trendVideo.count({ where: { likeCount: 0 } });
  const trendByPlatform = await prisma.trendVideo.groupBy({
    by: ["platform"],
    _count: { _all: true },
    _avg: { viewCount: true, likeCount: true },
    _max: { viewCount: true },
  });

  console.log("─── TrendVideo (Inspiration v2 — hashtag) ─────────────────────");
  console.log(
    `Total rows: ${trendTotal} | viewCount=0: ${trendZeroViews} ` +
      `(${trendTotal ? Math.round((trendZeroViews / trendTotal) * 100) : 0}%) | ` +
      `likeCount=0: ${trendZeroLikes}`,
  );
  console.log("By platform:");
  for (const row of trendByPlatform) {
    console.log(
      `  ${row.platform.padEnd(10)} count=${String(row._count._all).padStart(5)} ` +
        `avgViews=${Math.round(Number(row._avg.viewCount ?? 0)).toString().padStart(8)} ` +
        `maxViews=${Number(row._max.viewCount ?? 0).toString().padStart(10)} ` +
        `avgLikes=${Math.round(Number(row._avg.likeCount ?? 0)).toString().padStart(8)}`,
    );
  }
  const trendSample = await prisma.trendVideo.findMany({
    orderBy: { createdAt: "desc" },
    take: 15,
    select: {
      id: true,
      platform: true,
      creatorHandle: true,
      viewCount: true,
      likeCount: true,
      commentCount: true,
      createdAt: true,
      postedAt: true,
    },
  });
  console.log("Most recent rows:");
  for (const v of trendSample) {
    console.log(
      `  ${v.createdAt.toISOString().slice(0, 19)} ${v.platform.padEnd(10)} ` +
        `@${v.creatorHandle.padEnd(20).slice(0, 20)} views=${String(v.viewCount).padStart(9)} ` +
        `likes=${String(v.likeCount).padStart(7)} comments=${String(v.commentCount).padStart(5)} ` +
        `id=${v.id.slice(0, 8)}`,
    );
  }

  console.log();

  // ─── PublicCreatorVideo (Inspiration v1 — admin-curated creators) ──────────
  const pcvTotal = await prisma.publicCreatorVideo.count();
  const pcvZeroViews = await prisma.publicCreatorVideo.count({ where: { viewCount: 0 } });
  const pcvZeroLikes = await prisma.publicCreatorVideo.count({ where: { likeCount: 0 } });
  const pcvByPlatform = await prisma.publicCreatorVideo.groupBy({
    by: ["creatorId"],
    _count: { _all: true },
    _avg: { viewCount: true, likeCount: true },
    _max: { viewCount: true },
  });

  console.log("─── PublicCreatorVideo (Inspiration v1 — admin creators) ──────");
  console.log(
    `Total rows: ${pcvTotal} | viewCount=0: ${pcvZeroViews} ` +
      `(${pcvTotal ? Math.round((pcvZeroViews / pcvTotal) * 100) : 0}%) | ` +
      `likeCount=0: ${pcvZeroLikes}`,
  );

  // Join with PublicCreator to show platform breakdown
  const creators = await prisma.publicCreator.findMany({
    select: { id: true, username: true, platform: true },
  });
  const byCreator = new Map(creators.map((c) => [c.id, c]));

  console.log("\nTop 20 creators by row count:");
  const sortedByCount = pcvByPlatform
    .map((row) => ({
      ...row,
      creator: byCreator.get(row.creatorId),
    }))
    .sort((a, b) => b._count._all - a._count._all)
    .slice(0, 20);

  for (const row of sortedByCount) {
    const c = row.creator;
    console.log(
      `  ${(c?.platform ?? "?").padEnd(10)} @${(c?.username ?? "?").padEnd(22).slice(0, 22)} ` +
        `count=${String(row._count._all).padStart(4)} ` +
        `avgViews=${Math.round(Number(row._avg.viewCount ?? 0)).toString().padStart(8)} ` +
        `maxViews=${Number(row._max.viewCount ?? 0).toString().padStart(10)}`,
    );
  }

  const pcvSample = await prisma.publicCreatorVideo.findMany({
    orderBy: { createdAt: "desc" },
    take: 15,
    select: {
      id: true,
      creatorId: true,
      viewCount: true,
      likeCount: true,
      commentCount: true,
      createdAt: true,
      postedAt: true,
    },
  });
  console.log("\nMost recent PublicCreatorVideo rows:");
  for (const v of pcvSample) {
    const c = byCreator.get(v.creatorId);
    console.log(
      `  ${v.createdAt.toISOString().slice(0, 19)} ${(c?.platform ?? "?").padEnd(10)} ` +
        `@${(c?.username ?? "?").padEnd(20).slice(0, 20)} views=${String(v.viewCount).padStart(9)} ` +
        `likes=${String(v.likeCount).padStart(7)} comments=${String(v.commentCount).padStart(5)}`,
    );
  }
}

main()
  .catch((err) => {
    console.error(err);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
