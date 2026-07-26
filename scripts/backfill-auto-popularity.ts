/**
 * One-shot popularity reconcile — applies the 2026-07-26 external-creator
 * ruling immediately instead of waiting for the next daily-sync tick.
 *
 * WHAT IT DOES
 * ────────────
 * Calls `reconcileAutoPopularity()` (lib/inspiration/auto-popularity-reconcile.ts),
 * the same DB-only pass the daily-sync worker now runs on every tick:
 *   - rewrites `PublicCreator.maxVideoViews` from a live MAX(viewCount)
 *   - re-derives `isPopular` through `deriveAutoIsPopular`, so ADMIN-sourced
 *     ("External creators") rows over the >=10k bar finally promote
 *
 * WHY A SCRIPT RATHER THAN THE ADMIN "Sync popular creators" BUTTON
 * ────────────────────────────────────────────────────────────────
 * That button queues an UNSCOPED daily-sync job, which does run this
 * reconcile first — but then proceeds to SCRAPE every popular/campaign-linked
 * creator, burning RapidAPI budget. This script is the reconcile alone: zero
 * external API calls, two SELECTs and one UPDATE per genuinely-changed row.
 *
 * SAFETY
 * ──────
 * Idempotent — a second run writes nothing, because every row already agrees
 * with its own derivation. It respects both admin overrides
 * (`promotedByAdmin`, `excludedByAdmin`) and never resurrects a churned
 * PLATFORM row. It writes ONLY `maxVideoViews` and `isPopular`; niches,
 * ranks, campaign provenance and video rows are untouched.
 *
 * `--dry-run` prints the projected effect without writing anything.
 *
 * PREREQUISITE: the `promotedByAdmin` migration
 * (prisma/migrations/20260726000002_public_creator_promoted_by_admin) must
 * already be applied — Vercel's build runs `prisma migrate deploy`, so simply
 * merging this branch and letting it deploy is enough.
 *
 * Run with:
 *   npx dotenv -e .env.local -- npx tsx scripts/backfill-auto-popularity.ts --dry-run
 *   npx dotenv -e .env.local -- npx tsx scripts/backfill-auto-popularity.ts
 */
import "dotenv/config";
import { prisma } from "@/lib/prisma";
import { reconcileAutoPopularity } from "@/lib/inspiration/auto-popularity-reconcile";
import { deriveAutoIsPopular } from "@/lib/inspiration/popular-view-threshold";

const TAG = "[backfill-auto-popularity]";

/**
 * Compute exactly what the reconcile WOULD do, without writing. Deliberately
 * duplicates the pass's read shape rather than adding a `dryRun` flag to the
 * production function — the hot path stays free of a branch that only a
 * one-off script needs.
 */
async function dryRun(): Promise<void> {
  const grouped = await prisma.publicCreatorVideo.groupBy({
    by: ["creatorId"],
    _max: { viewCount: true },
  });
  const liveMax = new Map(grouped.map((g) => [g.creatorId, g._max.viewCount ?? 0]));

  const creators = await prisma.publicCreator.findMany({
    select: {
      id: true,
      username: true,
      platform: true,
      source: true,
      isPopular: true,
      promotedByAdmin: true,
      excludedByAdmin: true,
      autoActive: true,
      maxVideoViews: true,
    },
  });

  const promotions: typeof creators = [];
  const demotions: typeof creators = [];
  let viewsCorrected = 0;

  for (const c of creators) {
    const maxVideoViews = liveMax.get(c.id) ?? 0;
    if (maxVideoViews !== c.maxVideoViews) viewsCorrected += 1;
    const isPopular = deriveAutoIsPopular({ ...c, maxVideoViews });
    if (isPopular === c.isPopular) continue;
    (isPopular ? promotions : demotions).push(c);
  }

  console.log(`${TAG} DRY RUN — nothing written.`);
  console.log(`${TAG} scanned=${creators.length} views_would_correct=${viewsCorrected}`);
  console.log(`${TAG} would PROMOTE ${promotions.length}, would DEMOTE ${demotions.length}`);
  console.log(
    `${TAG} popular now=${creators.filter((c) => c.isPopular).length} → after=${
      creators.filter((c) => c.isPopular).length +
      promotions.length -
      demotions.length
    }`,
  );

  const sample = (rows: typeof creators) =>
    rows
      .slice(0, 15)
      .map(
        (c) =>
          `    @${c.username} (${c.platform}, ${c.source}) stored=${c.maxVideoViews} live=${liveMax.get(c.id) ?? 0}`,
      )
      .join("\n");
  if (promotions.length) console.log(`${TAG} promotions (first 15):\n${sample(promotions)}`);
  if (demotions.length) console.log(`${TAG} demotions (first 15):\n${sample(demotions)}`);
}

async function main(): Promise<void> {
  if (process.argv.includes("--dry-run")) {
    await dryRun();
    return;
  }

  console.log(`${TAG} Running the DB-only popularity reconcile (no external API calls)…`);
  const r = await reconcileAutoPopularity();
  console.log(
    `${TAG} scanned=${r.scanned} updated=${r.updated} views_corrected=${r.viewsCorrected} ` +
      `promoted=${r.promoted} demoted=${r.demoted}`,
  );

  const popular = await prisma.publicCreator.count({ where: { isPopular: true } });
  console.log(`${TAG} Popular creators now: ${popular}`);
}

main()
  .catch((err) => {
    console.error(`${TAG} FAILED:`, err);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
