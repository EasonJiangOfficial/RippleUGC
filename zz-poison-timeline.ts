/**
 * TEMP (not committed) — is the [SENSITIVE] poisoning still RECURRING?
 *
 * #1062 hardened getMediaCdnOrigin() to reject a malformed MEDIA_CDN_URL and
 * fall back to the bucket URL; the Railway Inspiration-Scraper deployed it at
 * 2026-07-25T08:35:17Z. If the fix works, NO row written after that instant
 * should carry the literal placeholder prefix. This checks that rather than
 * assuming it.
 *
 * Also buckets poisoned rows by age so the user-visible blast radius (the
 * recency-ranked Trending feed) is separated from the table-wide percentage.
 *
 * READ-ONLY.
 *   DOTENV_CONFIG_PATH=.env.local npx tsx zz-poison-timeline.ts
 */
import "dotenv/config";
import { PrismaClient } from "@prisma/client";

const prisma = new PrismaClient();

/** Railway Inspiration-Scraper deployed the #1062 hardening at this instant. */
const FIX_1062_DEPLOYED_AT = new Date("2026-07-25T08:35:17Z");

async function main() {
  const poisoned = await prisma.publicCreatorVideo.findMany({
    where: { thumbnailUrl: { startsWith: "[SENSITIVE]" } },
    select: { createdAt: true, updatedAt: true, postedAt: true },
  });

  console.log(`\nPoisoned PublicCreatorVideo rows: ${poisoned.length}`);

  const createdAfter = poisoned.filter((r) => r.createdAt > FIX_1062_DEPLOYED_AT);
  const updatedAfter = poisoned.filter((r) => r.updatedAt > FIX_1062_DEPLOYED_AT);
  console.log(`  created  AFTER the #1062 deploy: ${createdAfter.length}`);
  console.log(`  updated  AFTER the #1062 deploy: ${updatedAfter.length}`);
  if (poisoned.length) {
    const newest = poisoned.reduce((a, b) => (a.createdAt > b.createdAt ? a : b));
    console.log(`  newest poisoned row createdAt: ${newest.createdAt.toISOString()}`);
    console.log(`  #1062 deployed at            : ${FIX_1062_DEPLOYED_AT.toISOString()}`);
    console.log(
      `  VERDICT: ${
        createdAfter.length === 0
          ? "PASS — no NEW poisoned rows since the fix deployed"
          : `FAIL — scraper is STILL minting poisoned URLs (${createdAfter.length})`
      }`,
    );
  }

  // ─── Blast radius by recency: what the Trending feed actually ranks ───────
  console.log(`\nShare of POISONED rows within each recency window`);
  console.log(`(the Trending Now feed ranks by velocity inside these windows):`);
  for (const days of [1, 7, 14, 30, 3650]) {
    const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000);
    const total = await prisma.publicCreatorVideo.count({
      where: { postedAt: { gte: since }, thumbnailUrl: { not: null } },
    });
    const bad = await prisma.publicCreatorVideo.count({
      where: {
        postedAt: { gte: since },
        thumbnailUrl: { startsWith: "[SENSITIVE]" },
      },
    });
    const label = days === 3650 ? "all time" : `last ${days}d`;
    const pct = total ? ((bad / total) * 100).toFixed(1) : "—";
    console.log(
      `  ${label.padEnd(10)} ${String(bad).padStart(5)} / ${String(total).padStart(6)}  = ${String(pct).padStart(5)}% poisoned`,
    );
  }
  console.log();
}

main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
