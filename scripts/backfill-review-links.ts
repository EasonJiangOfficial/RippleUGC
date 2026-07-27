/**
 * Mint a brand review link for every ScheduledPost that already has a video
 * and has never had a token.
 *
 * This is the deploy-time half of the owner's 2026-07-26 ruling — "the link
 * itself should be just on all posts, on all Ripple rows if a Creator has a
 * video attached to the row". The app mints on every ATTACH path already
 * (`lib/review-link/auto-mint.ts`); this closes the rows that were attached
 * BEFORE that shipped, which is the ~2,125 the owner was shown and accepted.
 *
 * Read `lib/review-link/backfill.ts` before running: it documents what the
 * candidate set deliberately EXCLUDES (revoked and expired links are left
 * alone) and why the mint goes through `syncReviewLinkForPost` rather than a
 * write of its own.
 *
 * ── DRY RUN IS THE DEFAULT AND IS GENUINELY READ-ONLY ─────────────────────
 * Without `--apply` this process issues SELECTs only. It never calls the mint,
 * so it writes nothing, and it makes no external or billable API calls.
 *
 *   Dry run (default, zero writes):
 *     npx tsx scripts/backfill-review-links.ts
 *
 *   Apply:
 *     npx tsx scripts/backfill-review-links.ts --apply
 *
 *   Options:
 *     --limit=N    Cap the rows considered. Useful for a first small apply.
 *     --batch=N    Rows per query (default 200).
 */
import "dotenv/config";
import { prisma } from "@/lib/prisma";
import {
  runReviewLinkBackfill,
  REVIEW_LINK_BACKFILL_BATCH,
} from "@/lib/review-link/backfill";

function numericArg(name: string): number | undefined {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`));
  if (!hit) return undefined;
  const raw = hit.slice(name.length + 3);
  const n = Number.parseInt(raw, 10);
  if (!Number.isFinite(n) || n <= 0) {
    throw new Error(`--${name} must be a positive integer, got "${raw}"`);
  }
  return n;
}

async function main(): Promise<void> {
  const apply = process.argv.includes("--apply");
  const limit = numericArg("limit");
  const batchSize = numericArg("batch") ?? REVIEW_LINK_BACKFILL_BATCH;

  console.log(
    `[backfill-review-links] ${apply ? "APPLY" : "DRY RUN"} — batch=${batchSize}${
      limit ? `, limit=${limit}` : ""
    }`,
  );

  const report = await runReviewLinkBackfill({
    apply,
    limit,
    batchSize,
    onBatch: (scanned) =>
      console.log(`[backfill-review-links]   scanned ${scanned}...`),
  });

  console.log(
    `\n[backfill-review-links] candidates (video attached, no token ever): ${report.candidates}`,
  );

  if (!apply) {
    console.log(
      "[backfill-review-links] DRY RUN — nothing written. Re-run with --apply to mint.",
    );
    return;
  }

  for (const [outcome, count] of Object.entries(report.outcomes)) {
    console.log(`[backfill-review-links]   ${outcome}: ${count}`);
  }
  if (report.failures.length > 0) {
    console.log(`\nfailures (first 20 of ${report.failures.length}):`);
    for (const f of report.failures.slice(0, 20)) {
      console.log(`  ${f.postId}  ${f.error}`);
    }
    process.exitCode = 1;
  }
}

main()
  .catch((err) => {
    console.error("[backfill-review-links] failed:", err);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
