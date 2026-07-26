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
 * ## DRY RUN IS THE DEFAULT
 *
 *   Dry run (reads the policy + counts rows; changes nothing):
 *     DOTENV_CONFIG_PATH=.env.local npx tsx scripts/lock-down-s3-public-read.ts
 *
 *   Apply:
 *     …same… --apply
 *
 * ## Reversible
 *
 * The pre-change policy is printed in full before any write. Re-adding the
 * public statement is a one-command `put-bucket-policy` with that document, so
 * this is recoverable in seconds if something unexpected still depends on
 * anonymous read.
 */
import "dotenv/config";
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

const APPLY = process.argv.includes("--apply");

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

type PolicyStatement = {
  Sid?: string;
  Effect: string;
  Principal: unknown;
  Action: unknown;
  Resource: unknown;
  Condition?: unknown;
};

/**
 * A statement grants anonymous read when its Principal is the wildcard — either
 * the bare string `"*"` or `{ AWS: "*" }`. A statement with a Condition is NOT
 * treated as anonymous here: the CloudFront grant is a Service principal and is
 * additionally ArnLike-conditioned, so it can never match this predicate.
 */
function isAnonymousReadStatement(s: PolicyStatement): boolean {
  if (s.Effect !== "Allow") return false;
  const p = s.Principal;
  const wildcard =
    p === "*" ||
    (typeof p === "object" &&
      p !== null &&
      "AWS" in p &&
      ((p as { AWS: unknown }).AWS === "*" ||
        (Array.isArray((p as { AWS: unknown }).AWS) &&
          (p as { AWS: unknown[] }).AWS.includes("*"))));
  return Boolean(wildcard);
}

/**
 * Count rows that still hold a bare-bucket URL FOR THIS BUCKET.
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
 */
async function countBareBucketRows(bucket: string): Promise<number> {
  // Validated, never a bare truthiness check — see resolveCdnOriginOrDefault.
  // A garbage value here would misclassify every row this precondition counts,
  // which is the number that decides whether public read may be removed.
  const cdnOrigin = resolveCdnOriginOrDefault(process.env.MEDIA_CDN_URL);
  let total = 0;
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
    if (n > 0) console.log(`    ${t.table}.${t.column}: ${n} still bare`);
    total += n;
  }
  return total;
}

async function main() {
  const bucket = process.env.S3_BUCKET_NAME?.trim();
  if (!bucket) throw new Error("S3_BUCKET_NAME is not set");
  const region = process.env.AWS_REGION?.trim() || "us-east-1";

  console.log(
    `[lock-down-s3-public-read] ${
      APPLY ? "APPLY — will modify the bucket policy" : "DRY RUN — read-only"
    }\n  bucket=${bucket}  region=${region}\n`,
  );

  // ── Precondition: the S3->CDN rewrite must be COMPLETE ────────────────────
  console.log("  Precondition — bare-bucket URLs still persisted:");
  const remaining = await countBareBucketRows(bucket);
  console.log(`    TOTAL still bare: ${remaining}\n`);

  if (remaining > 0) {
    console.error(
      `  REFUSING TO PROCEED.\n\n` +
        `  ${remaining} row(s) still store bare-bucket URLs. They resolve today ONLY\n` +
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
  console.log("  ✓ No bare-bucket URLs remain — safe to remove the grant.\n");

  const s3 = new S3Client({ region });
  const current = await s3.send(new GetBucketPolicyCommand({ Bucket: bucket }));
  const policy = JSON.parse(current.Policy ?? "{}") as {
    Version: string;
    Statement: PolicyStatement[];
  };

  console.log("  ── CURRENT POLICY (save this; it is the rollback) ──");
  console.log(JSON.stringify(policy, null, 2).replace(/^/gm, "  "));
  console.log("");

  const toRemove = policy.Statement.filter(isAnonymousReadStatement);
  const kept = policy.Statement.filter((s) => !isAnonymousReadStatement(s));

  console.log(`  anonymous-read statements to REMOVE: ${toRemove.length}`);
  console.log(`  statements to KEEP ................. ${kept.length}`);
  for (const s of kept) console.log(`    keep: ${s.Sid ?? "(no Sid)"}`);
  console.log("");

  if (toRemove.length === 0) {
    console.log("  Nothing to do — no anonymous-read grant present. Already locked down.\n");
    return;
  }
  if (kept.length === 0) {
    console.error(
      "  REFUSING: removing these would leave an EMPTY policy, cutting off\n" +
        "  CloudFront too. Expected the AllowCloudFrontServicePrincipal statement\n" +
        "  to survive. Inspect the policy above by hand.\n",
    );
    process.exitCode = 1;
    return;
  }

  if (!APPLY) {
    console.log("  DRY RUN — no write performed. Re-run with --apply.\n");
    return;
  }

  await s3.send(
    new PutBucketPolicyCommand({
      Bucket: bucket,
      Policy: JSON.stringify({ Version: policy.Version, Statement: kept }),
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
