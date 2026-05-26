/**
 * Cleanup orphan ScheduledPost rows left behind by the pre-hotfix-#27
 * optimistic-draft path.
 *
 * An "orphan draft" is a ScheduledPost with:
 *   - description in (NULL, "", whitespace-only), AND
 *   - videoId IS NULL, AND
 *   - creativePhase = 'NOT_STARTED', AND
 *   - no PostTarget rows attached.
 *
 * The planner now hides these rows at the UI layer (see
 * lib/planner/orphan-filter.ts), but they linger in the DB and confuse
 * count queries / analytics. This script DELETEs them.
 *
 * Scoped to a single user via --user <userId> (or AUTO_POSTER_USER_ID env)
 * so it can be run per-account on demand. Prints a summary count; does
 * NOT prompt — invoke only when ready.
 *
 * Usage:
 *   npx dotenv -e .env.local -- npx tsx scripts/cleanup-orphan-drafts.ts --user <userId>
 *   npx dotenv -e .env.local -- npx tsx scripts/cleanup-orphan-drafts.ts --user <userId> --dry-run
 */
import { prisma } from "@/lib/prisma";

function parseUserId(): string {
  const idx = process.argv.indexOf("--user");
  if (idx >= 0 && process.argv[idx + 1]) {
    return process.argv[idx + 1];
  }
  const env = process.env.AUTO_POSTER_USER_ID;
  if (env && env.trim() !== "") return env.trim();
  throw new Error(
    "Missing --user <userId>. Pass via flag or AUTO_POSTER_USER_ID env.",
  );
}

async function main(): Promise<void> {
  const userId = parseUserId();
  const dryRun = process.argv.includes("--dry-run");

  // Find candidate orphan drafts. We can't combine "description is null
  // OR empty-string OR whitespace" in a single where filter cleanly
  // across Prisma backends, so we do the trim-check in JS after pulling
  // the (videoId IS NULL, NOT_STARTED, no targets) candidates.
  const candidates = await prisma.scheduledPost.findMany({
    where: {
      userId,
      videoId: null,
      creativePhase: "NOT_STARTED",
      targets: { none: {} },
    },
    select: { id: true, description: true, createdAt: true },
  });

  const toDelete = candidates.filter((row) => {
    const d = row.description;
    return d === null || d.trim() === "";
  });

  if (toDelete.length === 0) {
    console.log(
      `[cleanup-orphan-drafts] user=${userId} — no orphan drafts found ✓`,
    );
    return;
  }

  console.log(
    `[cleanup-orphan-drafts] user=${userId} — ${toDelete.length} orphan draft(s)${
      dryRun ? " (DRY RUN — nothing deleted)" : ""
    }`,
  );
  for (const row of toDelete) {
    console.log(`  - ${row.id}  createdAt=${row.createdAt.toISOString()}`);
  }

  if (dryRun) return;

  const ids = toDelete.map((r) => r.id);
  const result = await prisma.scheduledPost.deleteMany({
    where: { id: { in: ids }, userId },
  });
  console.log(
    `[cleanup-orphan-drafts] deleted ${result.count} row(s) for user=${userId} ✓`,
  );
}

main()
  .catch((err) => {
    console.error("[cleanup-orphan-drafts] FAILED:", err);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
