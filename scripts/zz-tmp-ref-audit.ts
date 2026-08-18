/** TEMP READ-ONLY audit of ref: placeholder creators. No writes, no API calls. */
import "dotenv/config";
import { prisma } from "@/lib/prisma";

async function main() {
  console.log("=== Q1: PublicCreator username startsWith 'ref:' (insensitive) ===");
  const stubs = await prisma.publicCreator.findMany({
    where: { username: { startsWith: "ref:", mode: "insensitive" } },
    select: {
      id: true,
      username: true,
      platform: true,
      isPopular: true,
      source: true,
      createdAt: true,
      updatedAt: true,
      displayName: true,
      igUserId: true,
      igUserIdResolvedAt: true,
      excludedByAdmin: true,
      promotedByAdmin: true,
      maxVideoViews: true,
      _count: { select: { videos: true } },
    },
    orderBy: { createdAt: "asc" },
  });
  console.log(`COUNT = ${stubs.length}`);
  for (const s of stubs) {
    console.log(
      `  ${s.id} | @${s.username} | ${s.platform} | videos=${s._count.videos} | isPopular=${s.isPopular} | source=${s.source} | excl=${s.excludedByAdmin} | promo=${s.promotedByAdmin} | maxViews=${s.maxVideoViews} | createdAt=${s.createdAt.toISOString()} | updatedAt=${s.updatedAt.toISOString()} | igUserId=${s.igUserId ?? "-"}`,
    );
  }

  console.log("\n=== Q2: usernames CONTAINING 'ref:' anywhere (catch non-prefix/whitespace) ===");
  const contains = await prisma.publicCreator.findMany({
    where: { username: { contains: "ref:", mode: "insensitive" } },
    select: { id: true, username: true, platform: true },
  });
  console.log(`COUNT = ${contains.length}`);
  for (const c of contains) console.log(`  ${c.id} | ${JSON.stringify(c.username)} | ${c.platform}`);

  console.log("\n=== Q2b: usernames containing 'ref' + '%3A' or 'ref_' shapes ===");
  const weird = await prisma.publicCreator.findMany({
    where: {
      OR: [
        { username: { contains: "%3a", mode: "insensitive" } },
        { username: { startsWith: "ref", mode: "insensitive" } },
      ],
    },
    select: { id: true, username: true, platform: true },
  });
  console.log(`COUNT = ${weird.length}`);
  for (const c of weird) console.log(`  ${c.id} | ${JSON.stringify(c.username)} | ${c.platform}`);

  console.log("\n=== Q3: total PublicCreator + breakdown by source/platform ===");
  console.log(`total = ${await prisma.publicCreator.count()}`);
  console.log(JSON.stringify(await prisma.publicCreator.groupBy({ by: ["source"], _count: true })));
  console.log(
    JSON.stringify(await prisma.publicCreator.groupBy({ by: ["platform"], _count: true })),
  );

  console.log("\n=== Q4: PublicCreator with igUserIdResolvedAt >= 2026-07-25 (API renames stamp this) ===");
  const cutoff = new Date("2026-07-25T00:00:00Z");
  const resolvedRecent = await prisma.publicCreator.findMany({
    where: { igUserIdResolvedAt: { gte: cutoff } },
    select: {
      id: true,
      username: true,
      platform: true,
      source: true,
      displayName: true,
      createdAt: true,
      updatedAt: true,
      igUserIdResolvedAt: true,
      isPopular: true,
      _count: { select: { videos: true } },
    },
    orderBy: { igUserIdResolvedAt: "asc" },
  });
  console.log(`COUNT = ${resolvedRecent.length}`);
  for (const r of resolvedRecent) {
    console.log(
      `  ${r.id} | @${r.username} | ${r.platform} | videos=${r._count.videos} | src=${r.source} | created=${r.createdAt.toISOString()} | updated=${r.updatedAt.toISOString()} | igResolved=${r.igUserIdResolvedAt?.toISOString()}`,
    );
  }

  console.log("\n=== Q5: PublicCreator rows UPDATED since 2026-07-26T00:00Z, grouped by day/hour ===");
  const updated = await prisma.publicCreator.findMany({
    where: { updatedAt: { gte: new Date("2026-07-26T00:00:00Z") } },
    select: { id: true, updatedAt: true, source: true },
  });
  console.log(`COUNT updated since 07-26 = ${updated.length}`);
  const byHour = new Map<string, number>();
  for (const u of updated) {
    const k = u.updatedAt.toISOString().slice(0, 13);
    byHour.set(k, (byHour.get(k) ?? 0) + 1);
  }
  for (const [k, v] of [...byHour.entries()].sort()) console.log(`  ${k}:00Z  ${v}`);

  await prisma.$disconnect();
}

main().catch(async (e) => {
  console.error(e);
  await prisma.$disconnect();
  process.exitCode = 1;
});
