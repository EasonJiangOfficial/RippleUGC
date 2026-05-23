/**
 * Diagnostic: print niche counts in three flavors so we can confirm the
 * Inspiration-page-pill fix.
 *
 *   PRE  — what the page currently shows (popularCreators + ANY tag kind)
 *   POST — what the page will show after the fix (popularCreators + CURRENT only)
 *
 * Routes through the production `listNiches()` so the values are sourced
 * from the exact code path the API uses.
 *
 * Usage: node --env-file=.env.local node_modules/.bin/tsx scripts/check-niche-counts.ts
 */
import { listNiches } from "@/lib/inspiration/niches";
import { prisma } from "@/lib/prisma";

async function main() {
  const niches = await listNiches();

  console.log("=== Niche counts (pre-fix vs post-fix) ===\n");
  for (const n of niches) {
    const pc = n.popularCreatorCount;
    const before = pc + n.trendingFormatCount; // combined (PRE behavior)
    const after = pc + n.currentTrendingFormatCount; // CURRENT-only (POST)
    console.log(
      `${n.name.padEnd(28)} | popCreators=${pc} | trendingFormat(all)=${n.trendingFormatCount} | trendingFormat(current)=${n.currentTrendingFormatCount} | PRE_pill=${before} | POST_pill=${after}`,
    );
  }

  await prisma.$disconnect();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
