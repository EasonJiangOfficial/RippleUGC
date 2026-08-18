/** READ-ONLY follow-up probe. SELECT only. */
import "dotenv/config";
import { prisma } from "@/lib/prisma";

async function main(): Promise<void> {
  const byFlags = await prisma.publicCreator.groupBy({
    by: ["source", "autoActive", "isPopular"],
    _count: { _all: true },
  });
  console.log("=== source x autoActive x isPopular ===");
  for (const g of byFlags) {
    console.log(`  source=${g.source} autoActive=${g.autoActive} isPopular=${g.isPopular} -> ${g._count._all}`);
  }

  console.log("\n=== current override flag counts (may have moved since probe 1) ===");
  console.log("promotedByAdmin:", await prisma.publicCreator.count({ where: { promotedByAdmin: true } }));
  console.log("excludedByAdmin:", await prisma.publicCreator.count({ where: { excludedByAdmin: true } }));
  console.log("isPopular:", await prisma.publicCreator.count({ where: { isPopular: true } }));

  console.log("\n=== rows with ZERO videos ===");
  const zeroVid = await prisma.publicCreator.count({ where: { videos: { none: {} } } });
  console.log("creators with no video rows:", zeroVid);

  console.log("\n=== popular rows by platform ===");
  const byPlat = await prisma.publicCreator.groupBy({
    by: ["platform"],
    where: { isPopular: true },
    _count: { _all: true },
  });
  for (const g of byPlat) console.log(`  ${g.platform}: ${g._count._all}`);

  console.log("\n=== near-bar population (how fast will the queue fill?) ===");
  for (const [lo, hi] of [
    [5_000, 10_000],
    [10_000, 50_000],
    [50_000, 1_000_000],
  ] as const) {
    const c = await prisma.publicCreator.count({
      where: { maxVideoViews: { gte: lo, lt: hi } },
    });
    console.log(`  maxVideoViews in [${lo}, ${hi}): ${c}`);
  }
  console.log(
    "  maxVideoViews == 0:",
    await prisma.publicCreator.count({ where: { maxVideoViews: 0 } }),
  );
  console.log(
    "  0 < maxVideoViews < 10000:",
    await prisma.publicCreator.count({ where: { maxVideoViews: { gt: 0, lt: 10_000 } } }),
  );
}

main()
  .catch((e) => {
    console.error("PROBE FAILED:", e);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
