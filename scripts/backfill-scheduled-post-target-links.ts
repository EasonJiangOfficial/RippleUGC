/**
 * One-shot legacy `scheduledPostTargetId` backfill — §3 / CP-B of the
 * data-integrity program. Reconstructs the scheduled-post identity edge for
 * pre-2026-05-21 PlatformPosts where it is UNIQUELY recoverable; leaves every
 * other row at `p:` identity and reports it.
 *
 * REPORT-ONLY by default (zero writes). Run report first, read the counts, then
 * re-run with --apply to write the recoverable set:
 *
 *   Report (default, no writes):
 *     npx dotenv -e .env.local -- npx tsx scripts/backfill-scheduled-post-target-links.ts
 *
 *   Apply (writes the recoverable set only):
 *     npx dotenv -e .env.local -- npx tsx scripts/backfill-scheduled-post-target-links.ts --apply
 */
import "dotenv/config";
import { prisma } from "@/lib/prisma";
import { runScheduledPostTargetBackfill } from "@/lib/backfill/scheduled-post-target-links";

async function main(): Promise<void> {
  const apply = process.argv.includes("--apply");
  console.log(
    `[backfill-scheduled-post-target-links] ${
      apply ? "APPLY (writing recoverable set)" : "REPORT-ONLY (no writes)"
    }…`,
  );

  const report = await runScheduledPostTargetBackfill(prisma, { apply });

  console.log("[backfill-scheduled-post-target-links] done:");
  console.log(
    JSON.stringify(
      {
        ...report,
        // Trim the samples in the summary line; full lists are above the cap.
        unrecoverableSample: report.unrecoverableSample.slice(0, 20),
        corruptOwnershipSample: report.corruptOwnershipSample.slice(0, 20),
        unrecoverableTotal:
          report.unrecoverableNoMatch +
          report.unrecoverableTargetClaimed +
          report.unrecoverableAmbiguous +
          report.corruptOwnership,
      },
      null,
      2,
    ),
  );
  if (!apply && report.recoverable > 0) {
    console.log(
      `\n${report.recoverable} row(s) are recoverable. Re-run with --apply to write them.`,
    );
  }
}

main()
  .catch((err) => {
    console.error("[backfill-scheduled-post-target-links] failed:", err);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
