/**
 * READ-ONLY production probe for the popular-creator review-queue design.
 * SELECT / findMany / groupBy only — writes nothing, ever.
 *
 * Run: DOTENV_CONFIG_PATH=.env.local npx tsx scripts/tmp-popular-review-probe.ts
 */
import "dotenv/config";
import { prisma } from "@/lib/prisma";
import { POPULAR_VIEW_THRESHOLD } from "@/lib/inspiration/popular-view-threshold";

async function main(): Promise<void> {
  const rows = await prisma.publicCreator.findMany({
    select: {
      id: true,
      platform: true,
      username: true,
      source: true,
      isPopular: true,
      promotedByAdmin: true,
      excludedByAdmin: true,
      autoActive: true,
      maxVideoViews: true,
      popularNicheId: true,
      createdAt: true,
    },
  });

  const grouped = await prisma.publicCreatorVideo.groupBy({
    by: ["creatorId"],
    _max: { viewCount: true },
  });
  const liveMax = new Map<string, number>(
    grouped.map((g) => [g.creatorId, g._max.viewCount ?? 0]),
  );

  const T = POPULAR_VIEW_THRESHOLD;
  const n = (p: (r: (typeof rows)[number]) => boolean) => rows.filter(p).length;

  console.log("=== CORPUS ===");
  console.log("total PublicCreator rows:", rows.length);
  console.log("  source=ADMIN:", n((r) => r.source === "ADMIN"));
  console.log("  source=PLATFORM:", n((r) => r.source === "PLATFORM"));
  console.log("  PLATFORM & autoActive=false (churned):", n((r) => r.source === "PLATFORM" && !r.autoActive));

  console.log("\n=== POPULAR RIGHT NOW (isPopular=true) ===");
  const pop = rows.filter((r) => r.isPopular);
  console.log("isPopular=true:", pop.length);
  console.log("  promotedByAdmin=true (real manual approval):", pop.filter((r) => r.promotedByAdmin).length);
  console.log("  pure-auto (both flags false):", pop.filter((r) => !r.promotedByAdmin && !r.excludedByAdmin).length);
  console.log("    ...of which source=ADMIN:", pop.filter((r) => !r.promotedByAdmin && !r.excludedByAdmin && r.source === "ADMIN").length);
  console.log("    ...of which source=PLATFORM:", pop.filter((r) => !r.promotedByAdmin && !r.excludedByAdmin && r.source === "PLATFORM").length);
  console.log("  anomaly isPopular && excludedByAdmin:", pop.filter((r) => r.excludedByAdmin).length);
  console.log("  pure-auto WITH a niche assigned:", pop.filter((r) => !r.promotedByAdmin && !r.excludedByAdmin && r.popularNicheId).length);
  console.log("  pure-auto stored views UNDER bar (stale/drift):", pop.filter((r) => !r.promotedByAdmin && !r.excludedByAdmin && r.maxVideoViews < T).length);

  console.log("\n=== ADMIN OVERRIDE FLAGS (whole corpus) ===");
  console.log("promotedByAdmin=true:", n((r) => r.promotedByAdmin));
  console.log("excludedByAdmin=true:", n((r) => r.excludedByAdmin));
  console.log("  excludedByAdmin && stored views >= bar:", n((r) => r.excludedByAdmin && r.maxVideoViews >= T));
  console.log("both flags true (invariant violation):", n((r) => r.promotedByAdmin && r.excludedByAdmin));

  console.log("\n=== REVIEW QUEUE SIZING (not popular, over the bar, not excluded) ===");
  const queueStored = rows.filter(
    (r) => !r.isPopular && !r.promotedByAdmin && !r.excludedByAdmin && r.maxVideoViews >= T,
  );
  const queueLive = rows.filter(
    (r) => !r.isPopular && !r.promotedByAdmin && !r.excludedByAdmin && (liveMax.get(r.id) ?? 0) >= T,
  );
  console.log("by STORED maxVideoViews:", queueStored.length);
  console.log("by LIVE MAX(viewCount):", queueLive.length);
  console.log("  live-queue source=ADMIN:", queueLive.filter((r) => r.source === "ADMIN").length);
  console.log("  live-queue source=PLATFORM:", queueLive.filter((r) => r.source === "PLATFORM").length);
  console.log("  live-queue PLATFORM & autoActive=false (would be filtered out):", queueLive.filter((r) => r.source === "PLATFORM" && !r.autoActive).length);

  console.log("\n=== DRIFT (stored vs live max) ===");
  const drift = rows.filter((r) => (liveMax.get(r.id) ?? 0) !== r.maxVideoViews);
  console.log("rows whose stored maxVideoViews != live MAX:", drift.length);
  console.log("  understated (live > stored):", drift.filter((r) => (liveMax.get(r.id) ?? 0) > r.maxVideoViews).length);

  console.log("\n=== IF AUTO-PROMOTION WERE REMOVED WITH NO GRANDFATHER ===");
  const wouldDemote = pop.filter((r) => !r.promotedByAdmin);
  console.log("rows that would be DEMOTED on the next reconcile tick:", wouldDemote.length);
  console.log("popular list would collapse to:", pop.length - wouldDemote.length);

  console.log("\n=== SAMPLE of pure-auto popular rows (top 25 by stored views) ===");
  for (const r of pop
    .filter((x) => !x.promotedByAdmin && !x.excludedByAdmin)
    .sort((a, b) => b.maxVideoViews - a.maxVideoViews)
    .slice(0, 25)) {
    console.log(
      `  @${r.username} (${r.platform}, ${r.source}) stored=${r.maxVideoViews} live=${liveMax.get(r.id) ?? 0} niche=${r.popularNicheId ? "yes" : "no"}`,
    );
  }

  console.log("\n=== SAMPLE of review-queue candidates (top 25 by live views) ===");
  for (const r of queueLive
    .sort((a, b) => (liveMax.get(b.id) ?? 0) - (liveMax.get(a.id) ?? 0))
    .slice(0, 25)) {
    console.log(
      `  @${r.username} (${r.platform}, ${r.source}) stored=${r.maxVideoViews} live=${liveMax.get(r.id) ?? 0}`,
    );
  }
}

main()
  .catch((e) => {
    console.error("PROBE FAILED:", e);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
