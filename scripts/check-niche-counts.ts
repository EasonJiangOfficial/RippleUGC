/**
 * Diagnostic: print niche counts in three flavors so we can confirm the
 * Inspiration-page-pill fix.
 *
 *   PRE  — what the page currently shows (popularCreators + ANY tag kind)
 *   POST — what the page will show after the fix (popularCreators + CURRENT only)
 *
 * Usage: npx tsx scripts/check-niche-counts.ts
 */
import { prisma } from "@/lib/prisma";

async function main() {
  const niches = await prisma.niche.findMany({
    orderBy: [{ sortOrder: "asc" }, { name: "asc" }],
    include: {
      _count: { select: { popularCreators: true } },
      trendingFormatNiches: {
        where: { format: { isPublished: true } },
        select: { formatId: true, kind: true },
      },
    },
  });

  console.log("=== Niche counts (pre-fix vs post-fix) ===\n");
  for (const n of niches) {
    const eitherIds = new Set(n.trendingFormatNiches.map((t) => t.formatId));
    const currentOnlyIds = new Set(
      n.trendingFormatNiches
        .filter((t) => t.kind === "CURRENT")
        .map((t) => t.formatId),
    );
    const experimentalIds = new Set(
      n.trendingFormatNiches
        .filter((t) => t.kind === "EXPERIMENTAL")
        .map((t) => t.formatId),
    );
    const pc = n._count.popularCreators;
    console.log(
      `${n.name.padEnd(28)} | popCreators=${pc} | TF_current=${currentOnlyIds.size} | TF_experimental=${experimentalIds.size} | TF_either(PRE)=${eitherIds.size} | TF_currentOnly(POST)=${currentOnlyIds.size} | PRE_pill=${pc + eitherIds.size} | POST_pill=${pc + currentOnlyIds.size}`,
    );
  }

  await prisma.$disconnect();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
