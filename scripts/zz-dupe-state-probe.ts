/**
 * READ-ONLY production probe: current PublicCreator duplicate state.
 * SELECTs only. No writes, no updates, no deletes.
 *
 *   DOTENV_CONFIG_PATH=.env.local npx tsx <this file>
 */
import "dotenv/config";
import { PrismaClient } from "@prisma/client";

const prisma = new PrismaClient();

async function main() {
  const total = await prisma.publicCreator.count();
  console.log(`\nPublicCreator rows: ${total}`);

  // ── Class 1: identity duplicates — same (platform, igUserId), different username
  const identity = await prisma.$queryRawUnsafe<
    Array<{ platform: string; igUserId: string; n: bigint; usernames: string }>
  >(`
    SELECT "platform"::text AS platform, "igUserId", COUNT(*) AS n,
           string_agg("username", ' | ' ORDER BY "username") AS usernames
    FROM "PublicCreator"
    WHERE "igUserId" IS NOT NULL AND "igUserId" <> ''
    GROUP BY "platform", "igUserId"
    HAVING COUNT(*) > 1
    ORDER BY COUNT(*) DESC, "igUserId"
  `);
  console.log(`\n[1] IDENTITY dupes (same platform+igUserId): ${identity.length}`);
  for (const r of identity) {
    console.log(`    ${r.platform.padEnd(10)} igUserId=${r.igUserId}  n=${r.n}  ${r.usernames}`);
  }

  // ── Class 2: fold duplicates — same (platform, lower(btrim(username)))
  const fold = await prisma.$queryRawUnsafe<
    Array<{ platform: string; fold: string; n: bigint; usernames: string }>
  >(`
    SELECT "platform"::text AS platform, lower(btrim("username")) AS fold, COUNT(*) AS n,
           string_agg('[' || "username" || ']', ' | ' ORDER BY "username") AS usernames
    FROM "PublicCreator"
    GROUP BY "platform", lower(btrim("username"))
    HAVING COUNT(*) > 1
    ORDER BY COUNT(*) DESC, fold
  `);
  console.log(`\n[2] FOLD dupes (same platform+lower(btrim(username))): ${fold.length}`);
  for (const r of fold) {
    console.log(`    ${r.platform.padEnd(10)} n=${r.n}  ${r.usernames}`);
  }

  // ── Class 3: non-canonical usernames still present (recurrence surface)
  const noncanon = await prisma.$queryRawUnsafe<
    Array<{ platform: string; username: string; source: string; isPopular: boolean }>
  >(`
    SELECT "platform"::text AS platform, '[' || "username" || ']' AS username,
           "source"::text AS source, "isPopular"
    FROM "PublicCreator"
    WHERE "username" <> lower(btrim("username"))
    ORDER BY "platform", "username"
  `);
  console.log(`\n[3] Non-canonical usernames (username <> lower(btrim(username))): ${noncanon.length}`);
  for (const r of noncanon.slice(0, 40)) {
    console.log(`    ${r.platform.padEnd(10)} ${r.source.padEnd(8)} popular=${r.isPopular}  ${r.username}`);
  }
  if (noncanon.length > 40) console.log(`    ... and ${noncanon.length - 40} more`);

  // ── Class 4: how many of the dupes are actually surfaced as Popular
  const popularDupes = await prisma.$queryRawUnsafe<Array<{ n: bigint }>>(`
    WITH d AS (
      SELECT "id" FROM "PublicCreator" c
      WHERE EXISTS (
        SELECT 1 FROM "PublicCreator" o
        WHERE o."id" <> c."id" AND o."platform" = c."platform"
          AND ( lower(btrim(o."username")) = lower(btrim(c."username"))
             OR (c."igUserId" IS NOT NULL AND c."igUserId" <> '' AND o."igUserId" = c."igUserId") )
      )
    )
    SELECT COUNT(*) AS n FROM "PublicCreator" WHERE "id" IN (SELECT "id" FROM d) AND "isPopular" = true
  `);
  console.log(`\n[4] Rows involved in ANY duplicate pair that are currently isPopular=true: ${popularDupes[0].n}`);

  // ── Class 5: ref: placeholder rows (the broken-card class)
  const refRows = await prisma.publicCreator.count({
    where: { username: { startsWith: "ref:" } },
  });
  const refPopular = await prisma.publicCreator.count({
    where: { username: { startsWith: "ref:" }, isPopular: true },
  });
  console.log(`\n[5] ref: placeholder rows: ${refRows}  (isPopular=true: ${refPopular})`);

  // ── Class 6: rotation health — never-scraped rows
  const neverScraped = await prisma.publicCreator.count({ where: { lastScrapedAt: null } });
  const neverScrapedScrapable = await prisma.publicCreator.count({
    where: { lastScrapedAt: null, platform: { in: ["INSTAGRAM", "TIKTOK"] } },
  });
  console.log(`\n[6] lastScrapedAt IS NULL: ${neverScraped}  (on a scrapable platform: ${neverScrapedScrapable})`);
}

main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
