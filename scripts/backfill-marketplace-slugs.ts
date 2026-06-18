/**
 * One-off backfill: give every CREATOR-role user a unique marketplaceSlug so
 * they appear in the public marketplace with a stable /creators/<slug> URL.
 * Idempotent — skips users that already have a slug. Sequential on purpose so
 * uniqueness checks can't race.
 *
 * Usage: tsx scripts/backfill-marketplace-slugs.ts   (needs DATABASE_URL)
 */
import { prisma } from "@/lib/prisma";
import { generateUniqueMarketplaceSlug } from "@/lib/marketplace/slug";

async function main(): Promise<void> {
  const users = await prisma.user.findMany({
    where: { role: "CREATOR", marketplaceSlug: null },
    select: { id: true, name: true, email: true },
    orderBy: { createdAt: "asc" },
  });
  console.log(`[backfill-slugs] ${users.length} creators missing a marketplace slug`);

  let ok = 0;
  let failed = 0;
  for (const u of users) {
    const base = u.name?.trim() || u.email.split("@")[0] || "creator";
    try {
      const slug = await generateUniqueMarketplaceSlug(base, u.id);
      await prisma.user.update({
        where: { id: u.id },
        data: { marketplaceSlug: slug },
      });
      ok++;
      if (ok % 100 === 0) console.log(`[backfill-slugs] …${ok} done`);
    } catch (e) {
      failed++;
      console.error(
        `[backfill-slugs] failed for ${u.id}:`,
        e instanceof Error ? e.message : e,
      );
    }
  }

  console.log(`[backfill-slugs] done — ${ok} slugged, ${failed} failed`);
  await prisma.$disconnect();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
