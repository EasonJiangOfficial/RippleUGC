/**
 * Resolve the stale DRIVE_TOKEN_AUTH_FAILED alerts.
 *
 * Root cause was GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET unset on the Railway
 * service running the `scrape` role; they were set at 2026-07-26T18:50:00Z and
 * there have been zero recurrences since. These rows are stale display, not a
 * live failure.
 *
 * GUARD: only resolves rows whose lastSeenAt is strictly BEFORE the fix time, so
 * a genuinely new failure can never be swept away by this script.
 *
 *   DOTENV_CONFIG_PATH=.env.local npx tsx scripts/zz-resolve-drive-alerts.ts          # dry run
 *   DOTENV_CONFIG_PATH=.env.local npx tsx scripts/zz-resolve-drive-alerts.ts --apply
 */
import "dotenv/config";
import { PrismaClient } from "@prisma/client";

const prisma = new PrismaClient();
const APPLY = process.argv.includes("--apply");
const FIX_TIME = new Date("2026-07-26T18:50:00.000Z");

async function main() {
  const candidates = await prisma.systemAlert.findMany({
    where: {
      code: "DRIVE_TOKEN_AUTH_FAILED",
      resolvedAt: null,
      lastSeenAt: { lt: FIX_TIME },
    },
    orderBy: { lastSeenAt: "asc" },
    select: { id: true, source: true, occurrenceCount: true, firstSeenAt: true, lastSeenAt: true },
  });

  // Anything at/after the fix time would be a REAL new failure — surface loudly.
  const post = await prisma.systemAlert.count({
    where: { code: "DRIVE_TOKEN_AUTH_FAILED", resolvedAt: null, lastSeenAt: { gte: FIX_TIME } },
  });

  console.log(`\n${APPLY ? "APPLY" : "DRY RUN"} — credential fix at ${FIX_TIME.toISOString()}`);
  console.log(`  stale rows (lastSeenAt < fix) ... ${candidates.length}`);
  console.log(`  rows AT/AFTER the fix .......... ${post}  ${post > 0 ? "<-- REAL new failures, NOT touched" : "(good — none)"}`);

  if (candidates.length === 0) {
    console.log(`\nNothing to resolve.\n`);
    return;
  }

  console.log(`\n  oldest=${candidates[0].lastSeenAt.toISOString()}  newest=${candidates[candidates.length - 1].lastSeenAt.toISOString()}`);

  if (!APPLY) {
    console.log(`\nRe-run with --apply to resolve ${candidates.length} row(s).\n`);
    return;
  }

  const res = await prisma.systemAlert.updateMany({
    where: { id: { in: candidates.map((c) => c.id) } },
    data: { resolvedAt: new Date() },
  });
  console.log(`\n  resolved: ${res.count}`);

  // Independent re-read, not the updateMany return value.
  const remaining = await prisma.systemAlert.count({
    where: { code: "DRIVE_TOKEN_AUTH_FAILED", resolvedAt: null },
  });
  console.log(`  VERIFY — unresolved DRIVE_TOKEN_AUTH_FAILED remaining: ${remaining}\n`);
}

main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
