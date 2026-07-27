/**
 * Remove the unconditional public-read grant from the media bucket, leaving
 * ONLY the CloudFront Origin Access Control path. (#56)
 *
 * ## The current policy
 *
 * The bucket carries TWO statements:
 *
 *   1. `Allow` / `Principal: "*"` / `s3:GetObject` on `<bucket>/*`
 *      — anonymous read of every object, bucket-wide. This is the problem.
 *   2. `AllowCloudFrontServicePrincipal` — `s3:GetObject` for
 *      `cloudfront.amazonaws.com`, conditioned on the distribution ARN.
 *      This is correct and MUST survive.
 *
 * This script deletes statement 1 and preserves statement 2 verbatim.
 *
 * ## WHY THIS IS ORDERING-SENSITIVE, AND WHY THAT IS ENFORCED HERE
 *
 * Thousands of rows across five columns still store BARE-BUCKET urls
 * (`<bucket>.s3.<region>.amazonaws.com/...`). Those resolve today ONLY because
 * of statement 1. Remove it first and every one of them 403s — broken images
 * across the inspiration feed, trend videos, and post media, all at once.
 *
 * `scripts/rewrite-bare-s3-urls-to-cdn.ts` is what migrates those rows to the
 * CDN host. It MUST have been run to completion first. That ordering has been
 * a comment in a doc until now, which is exactly the kind of constraint that
 * gets forgotten at 2am — so this script CHECKS it and refuses to proceed
 * otherwise. The precondition is not advisory.
 *
 * ## WHY A COUNT ALONE IS NOT ENOUGH (the TOCTOU, and the deeper problem)
 *
 * The precondition used to be a single count taken ~60 lines before the
 * `PutBucketPolicy`, with an S3 round trip in between. Two things were wrong
 * with that:
 *
 *   1. TIME OF CHECK / TIME OF USE. Any row written in that gap was invisible
 *      to the check and 403'd the instant the grant was removed.
 *   2. IT PROVED THE WRONG THING. A count validates STORED STATE AT ONE
 *      INSTANT. The invariant that makes the lockdown safe is "no producer can
 *      still emit a bare-bucket URL". If one can, the lockdown breaks new media
 *      CONTINUOUSLY — not just in a narrow window — and a zero count would have
 *      been a green light for an ongoing outage.
 *
 * So the gate is now a STABILITY WINDOW: count, wait, count again, and require
 * both counts to be zero AND that media URLs demonstrably landed on the CDN
 * while we waited. See `evaluateStabilityWindow` in `./s3-lockdown-plan` for
 * the full argument, including why a window with no writes in it FAILS CLOSED.
 *
 * ## DRY RUN IS THE DEFAULT
 *
 *   Dry run (reads the policy + counts rows; changes nothing, no wait):
 *     DOTENV_CONFIG_PATH=.env.local npx tsx scripts/lock-down-s3-public-read.ts
 *
 *   Apply:
 *     …same… --apply
 *
 *   Flags:
 *     --window-seconds=N     stability window length (default 300, min 60)
 *     --allow-quiet-window   proceed when the window observed no writes at all
 *
 * ## Reversible
 *
 * On `--apply` the pre-change policy is WRITTEN TO A TIMESTAMPED FILE before
 * anything is mutated, and the path is printed. It used to be printed to stdout
 * only, which is not a rollback: a rollback that exists solely in a scrollback
 * buffer is gone the moment the terminal is closed, and that is exactly the
 * terminal someone closes at 2am. If the artifact cannot be written, the script
 * refuses to mutate.
 */
import "dotenv/config";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import {
  GetBucketPolicyCommand,
  PutBucketPolicyCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import { prisma } from "@/lib/prisma";
import {
  BARE_CANDIDATE_LIKE,
  BARE_CANDIDATE_LIKE_OPERATOR,
  classifyMediaUrl,
  resolveCdnOriginOrDefault,
} from "./s3-cdn-rewrite-plan";
import {
  type PolicyStatement,
  type TargetSample,
  evaluateStabilityWindow,
  parseWindowSeconds,
  planPolicyChange,
  rollbackArtifactPath,
} from "./s3-lockdown-plan";

const APPLY = process.argv.includes("--apply");
const ALLOW_QUIET_WINDOW = process.argv.includes("--allow-quiet-window");

/** Same (table, column) set the rewrite script migrates. Keep these in sync. */
const TARGETS: { table: string; column: string }[] = [
  { table: "PublicCreatorVideo", column: "thumbnailUrl" },
  { table: "TrendVideo", column: "thumbnailUrl" },
  { table: "PlatformPost", column: "mediaUrl" },
  { table: "TrendingFormatExampleVideo", column: "thumbnailUrl" },
  { table: "SapientScan", column: "videoUrl" },
  // ADDED 2026-07-26 — mirrored creator avatars. Was absent from BOTH this list
  // and the rewrite script's, so 84 bare-bucket rows were invisible to the
  // rewrite AND counted as zero by this precondition. Found by
  // scripts/audit-s3-url-shapes.ts, which re-derives the column set from
  // information_schema instead of trusting a hand-maintained list.
  { table: "PublicCreator", column: "profilePicUrl" },
];

/**
 * Sleep, so the stability window is a real interval rather than two counts run
 * back to back. `unref` is deliberately NOT used: the process must stay alive
 * for the whole window.
 */
function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Take ONE observation of every rewrite-target column.
 *
 * Returns three numbers rather than the single count this used to return —
 * see `TargetSample` and `evaluateStabilityWindow` for why the extra two are
 * what turn an observation into evidence.
 *
 * ## `bare`: rows that still hold a bare-bucket URL FOR THIS BUCKET.
 *
 * The precondition and the rewrite MUST use the same definition of "bare",
 * otherwise this script can report a clean precondition for rows the rewrite
 * never touched — two scripts agreeing with each other and both being wrong.
 * So the row set comes from `BARE_CANDIDATE_LIKE` (deliberately wide) and the
 * decision comes from `classifyMediaUrl` — the same unit-tested predicate
 * `scripts/rewrite-bare-s3-urls-to-cdn.ts` uses.
 *
 * The previous implementation hand-rolled `LIKE '%<bucket>.s3.%'`, which could
 * not match the legacy dash-region host (`<bucket>.s3-us-west-2.amazonaws.com`)
 * that the shared host predicate accepts. Such a row would have been counted as
 * zero here — a green precondition for a URL that 403s the moment the grant is
 * removed.
 *
 * Still scoped to THIS bucket: a bare URL for some other bucket is not made
 * unreadable by the policy change this script performs, so it must not block.
 *
 * ## `cdn`: rows whose target column is on the CDN host.
 *
 * Matched with the same `ILIKE` operator and a bound parameter (never string
 * interpolation) against `<cdnHost>/`, which is exactly the prefix
 * `getPublicUrl` emits. This is the number whose RISE proves producers are
 * writing and writing correctly.
 *
 * ## `total`: plain row counts.
 *
 * Rises on INSERT only, so it is the weak liveness signal. Reported for
 * context; never sufficient on its own.
 *
 * @param verbose print the per-column bare breakdown (the opening sample only —
 *   the closing sample would otherwise duplicate every line).
 */
/**
 * A sample plus the per-column CDN breakdown.
 *
 * WHY THE BREAKDOWN IS NOT OPTIONAL, learned from the 2026-07-26 audit: the
 * aggregate `cdn` delta can be driven ENTIRELY by one healthy producer while
 * the actually-suspect one sits idle. On that date `TrendVideo.thumbnailUrl`
 * was adding CDN rows every few minutes (its producer is fine and has never
 * written a bare row) while `PublicCreatorVideo.thumbnailUrl` — which had
 * written 841 BARE rows in the preceding 24h — had not been touched for 13
 * hours. An aggregate-only window would have shown a healthy `cdn +180` and
 * called that proof about a producer it never observed.
 *
 * The verdict deliberately stays aggregate (requiring EVERY column to advance
 * would deadlock: `PublicCreator.profilePicUrl` legitimately goes days between
 * writes). Instead the per-column deltas are PRINTED, so the operator can see
 * which producers the window actually exercised and which it said nothing
 * about.
 */
type DetailedSample = TargetSample & { cdnByTarget: Record<string, number> };

async function sampleTargets(bucket: string, verbose: boolean): Promise<DetailedSample> {
  // Validated, never a bare truthiness check — see resolveCdnOriginOrDefault.
  // A garbage value here would misclassify every row this precondition counts,
  // which is the number that decides whether public read may be removed.
  const cdnOrigin = resolveCdnOriginOrDefault(process.env.MEDIA_CDN_URL);
  const cdnHost = new URL(cdnOrigin).hostname.toLowerCase();
  const sample: DetailedSample = { bare: 0, cdn: 0, total: 0, cdnByTarget: {} };

  for (const t of TARGETS) {
    // Table/column come from the closed list above, never from argv or the DB.
    const rows = await prisma.$queryRawUnsafe<{ value: string; n: bigint }[]>(
      `SELECT "${t.column}" AS value, COUNT(*)::bigint AS n FROM "${t.table}"
        WHERE "${t.column}" IS NOT NULL
          AND "${t.column}" ${BARE_CANDIDATE_LIKE_OPERATOR} $1
        GROUP BY 1`,
      BARE_CANDIDATE_LIKE,
    );
    let n = 0;
    for (const r of rows) {
      if (classifyMediaUrl(r.value, cdnOrigin).kind !== "rewritable") continue;
      // `new URL` cannot throw here: `rewritable` implies it already parsed.
      if (!new URL(r.value.trim()).hostname.toLowerCase().startsWith(`${bucket.toLowerCase()}.`)) {
        continue;
      }
      n += Number(r.n);
    }
    if (n > 0 && verbose) console.log(`    ${t.table}.${t.column}: ${n} still bare`);
    sample.bare += n;

    const [cdnRow] = await prisma.$queryRawUnsafe<{ n: bigint }[]>(
      `SELECT COUNT(*)::bigint AS n FROM "${t.table}"
        WHERE "${t.column}" IS NOT NULL
          AND "${t.column}" ${BARE_CANDIDATE_LIKE_OPERATOR} $1`,
      `%://${cdnHost}/%`,
    );
    const cdnCount = Number(cdnRow?.n ?? 0);
    sample.cdn += cdnCount;
    sample.cdnByTarget[`${t.table}.${t.column}`] = cdnCount;

    const [totalRow] = await prisma.$queryRawUnsafe<{ n: bigint }[]>(
      `SELECT COUNT(*)::bigint AS n FROM "${t.table}"`,
    );
    sample.total += Number(totalRow?.n ?? 0);
  }
  return sample;
}

async function main() {
  const bucket = process.env.S3_BUCKET_NAME?.trim();
  if (!bucket) throw new Error("S3_BUCKET_NAME is not set");
  const region = process.env.AWS_REGION?.trim() || "us-east-1";
  // Throws on a malformed value rather than clamping — see parseWindowSeconds.
  const windowSeconds = parseWindowSeconds(process.argv);

  console.log(
    `[lock-down-s3-public-read] ${
      APPLY ? "APPLY — will modify the bucket policy" : "DRY RUN — read-only"
    }\n  bucket=${bucket}  region=${region}\n`,
  );

  // ── Window OPEN: the S3->CDN rewrite must be COMPLETE ─────────────────────
  console.log("  Precondition — bare-bucket URLs still persisted:");
  const openedAt = Date.now();
  const before = await sampleTargets(bucket, true);
  console.log(`    TOTAL still bare: ${before.bare}`);
  console.log(`    on the CDN: ${before.cdn}   rows in target tables: ${before.total}\n`);

  if (before.bare > 0) {
    console.error(
      `  REFUSING TO PROCEED.\n\n` +
        `  ${before.bare} row(s) still store bare-bucket URLs. They resolve today ONLY\n` +
        `  because of the public-read grant this script removes. Removing it now\n` +
        `  would 403 every one of them.\n\n` +
        `  Run this first, to completion:\n` +
        `    MEDIA_CDN_URL="https://media.rippleugc.com" DOTENV_CONFIG_PATH=.env.local \\\n` +
        `      npx tsx scripts/rewrite-bare-s3-urls-to-cdn.ts --apply\n\n` +
        `  Also run, for the non-URL stragglers that script cannot see:\n` +
        `    …npx tsx scripts/repair-malformed-platformpost-mediaurls.ts --apply\n`,
    );
    process.exitCode = 1;
    return;
  }
  console.log("  ✓ No bare-bucket URLs at window open.\n");

  const s3 = new S3Client({ region });
  const current = await s3.send(new GetBucketPolicyCommand({ Bucket: bucket }));
  const policy = JSON.parse(current.Policy ?? "{}") as {
    Version: string;
    Statement: PolicyStatement[];
  };

  console.log("  ── CURRENT POLICY (this is the rollback) ──");
  console.log(JSON.stringify(policy, null, 2).replace(/^/gm, "  "));
  console.log("");

  const plan = planPolicyChange(policy.Statement);
  console.log(`  anonymous-read statements to REMOVE: ${plan.toRemove.length}`);
  console.log(`  statements to KEEP ................. ${plan.kept.length}`);
  for (const s of plan.kept) console.log(`    keep: ${s.Sid ?? "(no Sid)"}`);
  console.log("");

  if (plan.kind === "already-locked-down") {
    console.log("  Nothing to do — no anonymous-read grant present. Already locked down.\n");
    return;
  }
  if (plan.kind === "would-empty-policy") {
    console.error(
      "  REFUSING: removing these would leave an EMPTY policy, cutting off\n" +
        "  CloudFront too. Expected the AllowCloudFrontServicePrincipal statement\n" +
        "  to survive. Inspect the policy above by hand.\n",
    );
    process.exitCode = 1;
    return;
  }

  if (!APPLY) {
    // The stability window deliberately does NOT run on a dry run. Its purpose
    // is to bracket the MUTATION, and a mandatory multi-minute wait on the
    // read-only preview is how you train an operator to stop running the
    // preview at all.
    console.log(
      `  DRY RUN — no write performed. Re-run with --apply, which will enforce a\n` +
        `  ${windowSeconds}s stability window before touching the policy.\n`,
    );
    return;
  }

  // ── The rollback must exist ON DISK before anything is mutated ────────────
  const rollbackPath = path.resolve(process.cwd(), rollbackArtifactPath(bucket, new Date()));
  try {
    mkdirSync(path.dirname(rollbackPath), { recursive: true });
    writeFileSync(rollbackPath, `${JSON.stringify(policy, null, 2)}\n`, "utf8");
  } catch (e) {
    console.error(
      `  REFUSING: could not write the rollback artifact to\n    ${rollbackPath}\n` +
        `  ${e instanceof Error ? e.message : String(e)}\n\n` +
        `  Not mutating a bucket policy whose rollback exists only in scrollback.\n`,
    );
    process.exitCode = 1;
    return;
  }
  console.log(`  ✓ rollback saved: ${rollbackPath}`);
  console.log(
    `    restore with:  aws s3api put-bucket-policy --bucket ${bucket} \\\n` +
      `                     --policy file://${rollbackPath}\n`,
  );

  // ── Window CLOSE: re-count immediately before the write ───────────────────
  const remainingMs = Math.max(0, openedAt + windowSeconds * 1000 - Date.now());
  console.log(
    `  Stability window — waiting ${Math.round(remainingMs / 1000)}s, then re-counting.\n` +
      `    (a count taken ~60 lines before the write is a TOCTOU; a window in which\n` +
      `     writes happened and none were bare is evidence the producers are clean)\n`,
  );
  await sleep(remainingMs);

  const after = await sampleTargets(bucket, true);
  console.log(`    TOTAL still bare: ${after.bare}`);
  console.log(`    on the CDN: ${after.cdn}   rows in target tables: ${after.total}\n`);

  // Per-column evidence. A column showing +0 was NOT observed by this window —
  // the aggregate verdict says nothing about its producer. Printed before the
  // verdict so it is on screen even when the run aborts.
  console.log("  CDN writes observed per column during the window:");
  for (const key of Object.keys(before.cdnByTarget)) {
    const delta = (after.cdnByTarget[key] ?? 0) - before.cdnByTarget[key];
    const note = delta > 0 ? "observed" : "NOT EXERCISED — window proves nothing here";
    console.log(`    ${key}: ${delta >= 0 ? "+" : ""}${delta}  (${note})`);
  }
  console.log("");

  const verdict = evaluateStabilityWindow(before, after, {
    allowQuietWindow: ALLOW_QUIET_WINDOW,
  });
  console.log(
    `  window verdict: ${verdict.kind}  (cdn ${verdict.cdnDelta >= 0 ? "+" : ""}${
      verdict.cdnDelta
    }, rows ${verdict.totalDelta >= 0 ? "+" : ""}${verdict.totalDelta})`,
  );
  if (!verdict.ok) {
    console.error(`\n  REFUSING TO PROCEED — ${verdict.reason}\n`);
    console.error(`  Nothing was mutated. The saved rollback is unused: ${rollbackPath}\n`);
    process.exitCode = 1;
    return;
  }
  console.log(`  ✓ ${verdict.reason}\n`);

  await s3.send(
    new PutBucketPolicyCommand({
      Bucket: bucket,
      Policy: JSON.stringify({ Version: policy.Version, Statement: plan.kept }),
    }),
  );
  console.log("  ✓ Policy updated — anonymous read removed, CloudFront OAC preserved.\n");

  // ── Post-check: bare host must now 403; the CDN must still 200 ────────────
  const probeKey = "inspiration/example-videos/platformpost-pfm-17881319385668017.jpg";
  const bareUrl = `https://${bucket}.s3.${region}.amazonaws.com/${probeKey}`;
  const cdnUrl = `https://media.rippleugc.com/${probeKey}`;
  const [bare, cdn] = await Promise.all([
    fetch(bareUrl, { method: "HEAD" }).then((r) => r.status).catch(() => 0),
    fetch(cdnUrl, { method: "HEAD" }).then((r) => r.status).catch(() => 0),
  ]);
  console.log(`  post-check  bare-bucket -> HTTP ${bare}  (expect 403)`);
  console.log(`  post-check  CDN ........ -> HTTP ${cdn}  (expect 200)`);
  if (bare === 200) {
    console.error(
      "\n  WARNING: the bare host still serves. S3 policy changes are eventually\n" +
        "  consistent — re-check in a minute before concluding anything.\n",
    );
  }
  if (cdn !== 200) {
    console.error(
      "\n  ALERT: the CDN is NOT serving. Roll back immediately with the policy\n" +
        "  printed above:  aws s3api put-bucket-policy --bucket <bucket> --policy file://<saved>.json\n",
    );
    process.exitCode = 1;
  }
  console.log("");
}

main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
