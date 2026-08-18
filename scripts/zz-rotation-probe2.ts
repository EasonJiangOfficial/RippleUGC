/**
 * READ-ONLY production probe: is the #1102 NULLS-FIRST rotation actually
 * SCRAPING the never-scraped creators, or only selecting them?
 * SELECTs only.
 *
 *   DOTENV_CONFIG_PATH=.env.local npx tsx scripts/zz-rotation-probe2.ts
 */
import "dotenv/config";
import { PrismaClient } from "@prisma/client";

const prisma = new PrismaClient();

async function main() {
  // Who is never-scraped, on a scrapable platform?
  const never = await prisma.publicCreator.findMany({
    where: { lastScrapedAt: null, platform: { in: ["INSTAGRAM", "TIKTOK"] } },
    select: {
      id: true, platform: true, username: true, source: true, isPopular: true,
      autoActive: true, excludedByAdmin: true, scrapeError: true,
      createdAt: true, igUserId: true,
      _count: { select: { videos: true } },
    },
    orderBy: { createdAt: "asc" },
  });

  const byPlatform: Record<string, number> = {};
  const bySource: Record<string, number> = {};
  let withErr = 0, refStub = 0, withVideos = 0;
  for (const c of never) {
    byPlatform[c.platform] = (byPlatform[c.platform] ?? 0) + 1;
    bySource[c.source] = (bySource[c.source] ?? 0) + 1;
    if (c.scrapeError) withErr++;
    if (c.username.startsWith("ref:")) refStub++;
    if (c._count.videos > 0) withVideos++;
  }
  console.log(`\nNEVER-SCRAPED on INSTAGRAM/TIKTOK: ${never.length}`);
  console.log(`  by platform: ${JSON.stringify(byPlatform)}`);
  console.log(`  by source:   ${JSON.stringify(bySource)}`);
  console.log(`  ref: stubs:  ${refStub}`);
  console.log(`  with a scrapeError set: ${withErr}`);
  console.log(`  with >0 videos already: ${withVideos}`);
  console.log(`  oldest createdAt: ${never[0]?.createdAt.toISOString()}`);
  console.log(`  newest createdAt: ${never[never.length - 1]?.createdAt.toISOString()}`);

  console.log(`\n  --- full list (never truncate a completeness question) ---`);
  for (const c of never) {
    console.log(
      `    ${c.platform.padEnd(10)} ${c.source.padEnd(8)} pop=${c.isPopular ? "Y" : "n"} ` +
        `act=${c.autoActive ? "Y" : "n"} excl=${c.excludedByAdmin ? "Y" : "n"} ` +
        `vids=${String(c._count.videos).padStart(3)} igId=${c.igUserId ? "Y" : "-"} ` +
        `created=${c.createdAt.toISOString().slice(0, 10)} ${c.username}` +
        (c.scrapeError ? `  ERR=${c.scrapeError.slice(0, 80)}` : ""),
    );
  }

  // Is the rotation running at all? Freshness distribution.
  const now = Date.now();
  const buckets = [
    ["< 1h", 1], ["1-6h", 6], ["6-24h", 24], ["1-3d", 72], ["3-7d", 168], ["> 7d", Infinity],
  ] as const;
  for (const platform of ["INSTAGRAM", "TIKTOK", "YOUTUBE"] as const) {
    const rows = await prisma.publicCreator.findMany({
      where: { platform, lastScrapedAt: { not: null } },
      select: { lastScrapedAt: true },
    });
    const counts = buckets.map(() => 0);
    for (const r of rows) {
      const hrs = (now - r.lastScrapedAt!.getTime()) / 3_600_000;
      for (let i = 0; i < buckets.length; i++) {
        if (hrs < buckets[i][1]) { counts[i]++; break; }
      }
    }
    const newest = rows.reduce<Date | null>((a, r) => (!a || r.lastScrapedAt! > a ? r.lastScrapedAt! : a), null);
    console.log(
      `\n${platform} scraped rows=${rows.length}  newest=${newest ? newest.toISOString() : "-"}\n  ` +
        buckets.map(([label], i) => `${label}:${counts[i]}`).join("  "),
    );
  }

  // Recent scrape errors across the corpus — is the rotation burning on failures?
  const errs = await prisma.publicCreator.groupBy({
    by: ["scrapeError"],
    where: { scrapeError: { not: null } },
    _count: { _all: true },
    orderBy: { _count: { scrapeError: "desc" } },
    take: 15,
  });
  console.log(`\nTop scrapeError values (rows with a non-null error):`);
  for (const e of errs) {
    console.log(`  ${String(e._count._all).padStart(4)}  ${(e.scrapeError ?? "").slice(0, 110)}`);
  }
}

main()
  .catch((e) => { console.error(e); process.exitCode = 1; })
  .finally(() => prisma.$disconnect());
