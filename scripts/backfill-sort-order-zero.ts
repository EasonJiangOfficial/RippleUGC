/**
 * One-time backfill for the sortOrder=0 sentinel.
 *
 * Context: the sortOrder migration backfilled existing rows with
 * `EXTRACT(EPOCH FROM "createdAt")::int`, but rows created via the
 * regular POST /api/posts handler between the migration and this hotfix
 * inherited the column default of 0 (because the handler didn't set
 * sortOrder explicitly). Those rows render correctly in DESC sort but
 * fail DnD interactions: the prior `sectionRowsFor` filter excluded
 * sortOrder<=0 rows, and the rebalance math anchored at 0 sends fresh
 * drops below all rebalanced/epoch-second seeds.
 *
 * This script mirrors the migration's backfill expression to assign a
 * realistic, monotonic value to those rows. Safe to re-run — only
 * touches rows where sortOrder = 0.
 *
 * Run once with:
 *   npx dotenv -e .env.local -- npx tsx scripts/backfill-sort-order-zero.ts
 */
import "dotenv/config";
import { prisma } from "@/lib/prisma";

async function main(): Promise<void> {
  const before = await prisma.scheduledPost.count({ where: { sortOrder: 0 } });

  if (before === 0) {
    console.log("[backfill-sort-order-zero] No rows with sortOrder=0 — nothing to do.");
    return;
  }

  console.log(`[backfill-sort-order-zero] Found ${before} rows with sortOrder=0. Backfilling…`);

  // Mirror the migration's expression: EXTRACT(EPOCH FROM "createdAt")::int
  const updated = await prisma.$executeRawUnsafe<number>(
    `UPDATE "ScheduledPost"
     SET "sortOrder" = EXTRACT(EPOCH FROM "createdAt")::int
     WHERE "sortOrder" = 0`,
  );

  console.log(`[backfill-sort-order-zero] Updated ${updated} rows.`);

  const after = await prisma.scheduledPost.count({ where: { sortOrder: 0 } });
  console.log(`[backfill-sort-order-zero] Remaining sortOrder=0 rows: ${after}`);
}

main()
  .catch((err) => {
    console.error("[backfill-sort-order-zero] Failed:", err);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
