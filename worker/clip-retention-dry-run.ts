/**
 * worker/clip-retention-dry-run.ts — ask the retention sweeps what they WOULD
 * delete, without deleting anything.
 *
 * ⛔ THERE IS NO DEV BUCKET. `S3_BUCKET_NAME` resolves to the production bucket
 * from every checkout on every machine, with real credentials, while the
 * database may well be a local one. So a sweep run "just to see" from a dev
 * tree deletes real customer footage against a database that does not describe
 * it. That asymmetry is the whole reason this file exists.
 *
 * DRY IS THE DEFAULT AND IT CANNOT BE MISSED BY ACCIDENT: deletion needs BOTH
 * `--delete` on the command line AND `CLIP_RETENTION_ALLOW_DELETE=1` in the
 * environment. Neither alone does anything. Typing one of them because it was
 * in your shell history is not enough.
 *
 *   npx tsx worker/clip-retention-dry-run.ts            # safe, reports only
 *   CLIP_RETENTION_ALLOW_DELETE=1 npx tsx worker/clip-retention-dry-run.ts --delete
 *
 * The hourly cron is the ordinary way these run for real; it calls the sweeps
 * directly and never goes through this file.
 */
import {
  runClipRetentionSweep,
  runEditAssetRetentionSweep,
  CLIP_RETENTION_GRACE_DAYS,
} from "@/worker/clip-retention-sweep";

function mib(bytes: number): string {
  return `${(bytes / (1024 * 1024)).toFixed(1)} MiB`;
}

function printReasons(reasons: Record<string, number>): void {
  const rows = Object.entries(reasons).sort((a, b) => b[1] - a[1]);
  if (rows.length === 0) {
    console.log("    (nothing kept)");
    return;
  }
  for (const [reason, count] of rows) console.log(`    ${count}\t${reason}`);
}

async function main(): Promise<void> {
  const armed =
    process.argv.includes("--delete") &&
    process.env.CLIP_RETENTION_ALLOW_DELETE === "1";
  const dryRun = !armed;

  console.log(
    dryRun
      ? "DRY RUN — nothing will be deleted or stamped."
      : "⚠️  ARMED — objects WILL be deleted from the production bucket.",
  );
  console.log(`grace: ${CLIP_RETENTION_GRACE_DAYS} days\n`);

  const now = new Date();

  const videos = await runClipRetentionSweep(now, { dryRun });
  console.log("finished cuts (Video.storagePath)");
  console.log(`  scanned:    ${videos.scanned}`);
  console.log(`  candidates: ${videos.deleted}  (${mib(videos.bytes)})`);
  console.log(`  kept:       ${videos.kept}`);
  printReasons(videos.keptReasons);

  const assets = await runEditAssetRetentionSweep(now, { dryRun });
  console.log("\nraw clips (EditRequestAsset.storagePath)");
  console.log(`  requests:   ${assets.requestsScanned}`);
  console.log(`  scanned:    ${assets.scanned}`);
  console.log(`  candidates: ${assets.deleted}  (${mib(assets.bytes)})`);
  console.log(`  kept:       ${assets.kept}`);
  printReasons(assets.keptReasons);

  console.log(
    `\ntotal freed: ${mib(videos.bytes + assets.bytes)} (originals only; the` +
      ` Instagram-compat siblings are deleted too but their sizes are not stored)`,
  );
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error(err);
    process.exit(1);
  });
