/**
 * One-time backfill: sync every creator-side brand campaign's `name` to match
 * the brand's current `brandName` (source of truth on /brand/settings).
 *
 * Run:
 *   npx dotenv -e .env.local -- npx tsx scripts/backfill-brand-campaign-names.ts
 */
import { prisma } from "../lib/prisma";

async function main() {
  const brands = await prisma.user.findMany({
    where: { role: "BRAND" },
    select: { id: true, brandName: true, name: true },
  });

  let updated = 0;
  let skipped = 0;
  let conflicts = 0;

  for (const brand of brands) {
    const desiredName = (brand.brandName ?? brand.name ?? "").trim();
    if (!desiredName) {
      skipped++;
      continue;
    }

    const creatorCopies = await prisma.campaign.findMany({
      where: {
        brandId: brand.id,
        NOT: { userId: brand.id },
      },
      select: { id: true, userId: true, name: true },
    });

    for (const copy of creatorCopies) {
      if (copy.name === desiredName) continue;
      try {
        await prisma.campaign.update({
          where: { id: copy.id },
          data: { name: desiredName },
        });
        updated++;
      } catch (err) {
        conflicts++;
        console.warn(
          `[skip] creator ${copy.userId} campaign ${copy.id}: ${err instanceof Error ? err.message : "unknown"}`,
        );
      }
    }

    // Also sync the brand's own campaign row name (covers brands who never hit save after renaming).
    await prisma.campaign
      .updateMany({
        where: { userId: brand.id, brandId: brand.id, NOT: { name: desiredName } },
        data: { name: desiredName },
      })
      .catch(() => null);
  }

  console.log(
    `Backfill complete. Updated: ${updated}, skipped (no brandName): ${skipped}, conflicts: ${conflicts}`,
  );
  await prisma.$disconnect();
}

main().catch(async (err) => {
  console.error(err);
  await prisma.$disconnect();
  process.exit(1);
});
