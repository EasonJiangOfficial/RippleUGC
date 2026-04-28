/**
 * Backfill `paymentPerVideoSnapshot` (and related snapshot fields) for every
 * existing PlatformPost where it is currently NULL.
 *
 * For each post:
 *   1. Look up the linked ConnectedAccount → its Campaign
 *   2. Copy Campaign.paymentPerVideo / basePayMinViews / viewBonuses /
 *      viewBonusMode into the PlatformPost's snapshot fields
 *   3. Skip orphan posts (no campaign linked)
 *
 * Run once: npx dotenv -e .env.local -- npx tsx scripts/backfill-platform-post-pay-snapshots.ts
 */
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";

interface ViewBonus {
  views: number;
  bonus: number;
}

async function main(): Promise<void> {
  console.log("[backfill] Loading PlatformPosts where paymentPerVideoSnapshot IS NULL...");

  const posts = await prisma.platformPost.findMany({
    where: { paymentPerVideoSnapshot: null },
    select: {
      id: true,
      connectedAccountId: true,
      connectedAccount: {
        select: {
          campaign: {
            select: {
              paymentPerVideo: true,
              basePayMinViews: true,
              viewBonuses: true,
              viewBonusMode: true,
            },
          },
        },
      },
    },
  });

  console.log(`[backfill] Found ${posts.length} posts needing backfill.`);

  let updated = 0;
  let skipped = 0;

  for (const [index, post] of posts.entries()) {
    const campaign = post.connectedAccount.campaign;

    if (!campaign) {
      skipped++;
      continue;
    }

    const viewBonuses = (campaign.viewBonuses as ViewBonus[] | null) ?? null;

    await prisma.platformPost.update({
      where: { id: post.id },
      data: {
        paymentPerVideoSnapshot: campaign.paymentPerVideo,
        basePayMinViewsSnapshot: campaign.basePayMinViews,
        viewBonusesSnapshot:
          viewBonuses === null
            ? Prisma.JsonNull
            : (viewBonuses as unknown as Prisma.InputJsonValue),
        viewBonusModeSnapshot: campaign.viewBonusMode,
      },
    });
    updated++;

    if ((index + 1) % 100 === 0) {
      console.log(`[backfill] Progress: ${index + 1}/${posts.length} (updated ${updated}, skipped ${skipped})`);
    }
  }

  console.log(`[backfill] DONE. Updated ${updated} rows, skipped ${skipped} orphaned posts.`);
}

main()
  .catch((err: unknown) => {
    const msg = err instanceof Error ? err.message : String(err);
    console.error("[backfill] Failed:", msg);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
