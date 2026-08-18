/**
 * READ-ONLY: prove whether the stray rotation's cap + NULLS LAST ordering is
 * what starves the never-scraped creators. SELECTs only.
 *
 *   DOTENV_CONFIG_PATH=.env.local npx tsx scripts/zz-stray-cap-probe.ts
 */
import "dotenv/config";
import { PrismaClient } from "@prisma/client";
import { STRAY_ROTATION_WHERE } from "../worker/refresh-orchestrator-tick";

const prisma = new PrismaClient();

async function main() {
  const settings = await prisma.siteSettings.findFirst({
    select: { inspirationMaxScrapePerRun: true },
  });
  const cap = settings?.inspirationMaxScrapePerRun ?? 0;
  console.log(`\nSiteSettings.inspirationMaxScrapePerRun (the rotation cap) = ${cap}`);

  const strayTotal = await prisma.publicCreator.count({ where: STRAY_ROTATION_WHERE });
  const strayNull = await prisma.publicCreator.count({
    where: { AND: [STRAY_ROTATION_WHERE, { lastScrapedAt: null }] },
  });
  console.log(`stray pool (STRAY_ROTATION_WHERE) total = ${strayTotal}`);
  console.log(`  of which never-scraped (lastScrapedAt NULL) = ${strayNull}`);
  console.log(`  cap covers ${cap}/${strayTotal} per tick`);

  // What the CURRENT (buggy, NULLS LAST) query actually selects.
  const buggy = await prisma.publicCreator.findMany({
    where: STRAY_ROTATION_WHERE,
    orderBy: { lastScrapedAt: "asc" },
    take: cap,
    select: { username: true, lastScrapedAt: true },
  });
  const buggyNulls = buggy.filter((c) => c.lastScrapedAt === null).length;
  console.log(
    `\nCURRENT query (orderBy asc, NULLS LAST) selects ${buggy.length} rows; ` +
      `${buggyNulls} of them are never-scraped.`,
  );
  console.log(
    `  oldest selected: ${buggy[0]?.lastScrapedAt?.toISOString() ?? "null"} (${buggy[0]?.username})`,
  );
  console.log(
    `  newest selected: ${buggy[buggy.length - 1]?.lastScrapedAt?.toISOString() ?? "null"} (${buggy[buggy.length - 1]?.username})`,
  );

  // What the FIXED (NULLS FIRST) query would select.
  const fixed = await prisma.publicCreator.findMany({
    where: STRAY_ROTATION_WHERE,
    orderBy: { lastScrapedAt: { sort: "asc", nulls: "first" } },
    take: cap,
    select: { username: true, lastScrapedAt: true },
  });
  const fixedNulls = fixed.filter((c) => c.lastScrapedAt === null).length;
  console.log(
    `\nFIXED query (orderBy asc NULLS FIRST) would select ${fixed.length} rows; ` +
      `${fixedNulls} of them are never-scraped.`,
  );

  // Where do the nulls actually sort under the buggy ordering?
  const allStray = await prisma.publicCreator.findMany({
    where: STRAY_ROTATION_WHERE,
    orderBy: { lastScrapedAt: "asc" },
    select: { lastScrapedAt: true },
  });
  const firstNullIdx = allStray.findIndex((c) => c.lastScrapedAt === null);
  console.log(
    `\nUnder NULLS LAST, the first never-scraped stray sits at position ` +
      `${firstNullIdx + 1} of ${allStray.length}. Cap is ${cap}. ` +
      `Reachable: ${firstNullIdx >= 0 && firstNullIdx < cap ? "YES" : "NO — starved"}`,
  );
}

main()
  .catch((e) => { console.error(e); process.exitCode = 1; })
  .finally(() => prisma.$disconnect());
