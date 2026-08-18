/** READ-ONLY: is the NULLS-FIRST rotation currently head-of-line blocked by un-stamped 402 rows? */
import "dotenv/config";
import { PrismaClient } from "@prisma/client";
const prisma = new PrismaClient();

async function main() {
  // Exact shape of the rotation window the tick would select right now.
  const win = await prisma.$queryRawUnsafe<Array<{ platform: string; nulls: bigint; n: bigint }>>(`
    WITH stray AS (
      SELECT * FROM "PublicCreator"
      WHERE platform NOT IN ('YOUTUBE','FACEBOOK')
    ), win AS (
      SELECT * FROM stray ORDER BY "lastScrapedAt" ASC NULLS FIRST LIMIT 150
    )
    SELECT platform, COUNT(*) FILTER (WHERE "lastScrapedAt" IS NULL) AS nulls, COUNT(*) AS n
    FROM win GROUP BY platform ORDER BY 3 DESC`);
  console.log(`\n=== Next rotation window (cap 150, NULLS FIRST), by platform ===`);
  for (const r of win) console.log(`  ${r.platform.padEnd(11)} total=${String(r.n).padStart(4)}  never-scraped=${r.nulls}`);

  const pool = await prisma.$queryRawUnsafe<Array<{ platform: string; nulls: bigint; n: bigint }>>(`
    SELECT platform, COUNT(*) FILTER (WHERE "lastScrapedAt" IS NULL) AS nulls, COUNT(*) AS n
    FROM "PublicCreator" WHERE platform NOT IN ('YOUTUBE','FACEBOOK') GROUP BY platform ORDER BY 3 DESC`);
  console.log(`\n=== Whole stray-eligible pool ===`);
  for (const r of pool) console.log(`  ${r.platform.padEnd(11)} total=${String(r.n).padStart(4)}  never-scraped=${r.nulls}`);

  // Are 402s still happening? Look at scrapeError text + recency.
  const errs = await prisma.$queryRawUnsafe<Array<{ bucket: string; n: bigint; newest: Date | null }>>(`
    SELECT CASE
             WHEN "scrapeError" ILIKE '%402%' OR "scrapeError" ILIKE '%payment%' THEN '402 / payment'
             WHEN "scrapeError" ILIKE '%all strategies failed%' THEN 'all strategies failed'
             WHEN "scrapeError" IS NULL THEN '(none)'
             ELSE 'other error' END AS bucket,
           COUNT(*) AS n, MAX("lastScrapedAt") AS newest
    FROM "PublicCreator" GROUP BY 1 ORDER BY 2 DESC`);
  console.log(`\n=== PublicCreator.scrapeError buckets ===`);
  for (const r of errs) console.log(`  ${r.bucket.padEnd(24)} ${String(r.n).padStart(4)}  newest lastScrapedAt=${r.newest ? r.newest.toISOString() : "-"}`);

  const errNoVideos = await prisma.$queryRawUnsafe<Array<{ n: bigint }>>(`
    SELECT COUNT(*) AS n FROM "PublicCreator" pc
    WHERE pc."scrapeError" IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM "PublicCreatorVideo" v WHERE v."creatorId" = pc.id)`);
  console.log(`\n  creators with a scrapeError AND zero videos: ${errNoVideos[0].n}`);

  // Recent scrape alert activity — did 402s stop?
  const alerts = await prisma.systemAlert.findMany({
    where: { code: { in: ["SCRAPE_RATE_LIMITED", "SCRAPE_PROVIDER_PAYMENT_REQUIRED", "SCRAPE_FAILED"] } },
    select: { code: true, resolvedAt: true, occurrenceCount: true, lastSeenAt: true, message: true },
    orderBy: { lastSeenAt: "desc" }, take: 10,
  });
  console.log(`\n=== Scrape alert rows (any state), newest first ===`);
  for (const a of alerts)
    console.log(`  ${a.code.padEnd(34)} occ=${String(a.occurrenceCount).padStart(4)} last=${a.lastSeenAt.toISOString()} ${a.resolvedAt ? "(resolved)" : "(OPEN)"}\n      ${(a.message||"").slice(0,140).replace(/\s+/g," ")}`);

  // Freshness: how stale is the most-recently-scraped IG vs TikTok creator?
  const fresh = await prisma.$queryRawUnsafe<Array<{ platform: string; newest: Date | null; oldest: Date | null }>>(`
    SELECT platform, MAX("lastScrapedAt") AS newest, MIN("lastScrapedAt") AS oldest
    FROM "PublicCreator" WHERE platform IN ('INSTAGRAM','TIKTOK') GROUP BY platform`);
  console.log(`\n=== Scrape freshness by platform ===`);
  for (const r of fresh) console.log(`  ${r.platform.padEnd(11)} newest=${r.newest?.toISOString() ?? "-"}  oldest=${r.oldest?.toISOString() ?? "-"}`);
}
main().catch((e) => { console.error(e); process.exitCode = 1; }).finally(() => prisma.$disconnect());
