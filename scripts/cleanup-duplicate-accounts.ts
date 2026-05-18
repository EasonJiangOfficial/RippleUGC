/**
 * Cleanup duplicate ConnectedAccount rows.
 *
 * Finds every (userId, platform, username) trio that has 2+ rows (same
 * handle, same platform, same user — true duplicates from a reconnect that
 * minted a new platformUserId), picks the row with the most recently
 * refreshed token as canonical, and merges the rest into it via
 * lib/connected-account/dedupe.ts.
 *
 * IMPORTANT: groups by username, so legitimate multi-account setups (a user
 * with @brand_a + @brand_b on the same platform) stay intact.
 *
 * Idempotent. Safe to re-run.
 *
 * Usage:
 *   npx dotenv -e .env.local -- npx tsx scripts/cleanup-duplicate-accounts.ts
 *   npx dotenv -e .env.local -- npx tsx scripts/cleanup-duplicate-accounts.ts --dry-run
 */
import { prisma } from "@/lib/prisma";
import { dedupeConnectedAccounts } from "@/lib/connected-account/dedupe";

async function main(): Promise<void> {
  const dryRun = process.argv.includes("--dry-run");

  // Group connected accounts by (userId, platform, username), keep groups
  // with >1 row. Same-handle dupes only — see helper docstring for why.
  const grouped = await prisma.connectedAccount.groupBy({
    by: ["userId", "platform", "username"],
    _count: { _all: true },
    having: { id: { _count: { gt: 1 } } },
  });

  if (grouped.length === 0) {
    console.log("[cleanup-duplicate-accounts] no same-handle duplicates found ✓");
    return;
  }

  console.log(
    `[cleanup-duplicate-accounts] ${grouped.length} (user, platform, username) trio${
      grouped.length === 1 ? "" : "s"
    } with duplicates${dryRun ? " (DRY RUN)" : ""}`,
  );

  for (const group of grouped) {
    const rows = await prisma.connectedAccount.findMany({
      where: {
        userId: group.userId,
        platform: group.platform,
        username: group.username,
      },
      // Canonical = row with the freshest token refresh (most useful one),
      // falling back to most-recently-updated.
      orderBy: [
        { tokenExpiresAt: { sort: "desc", nulls: "last" } },
        { updatedAt: "desc" },
      ],
      select: {
        id: true,
        username: true,
        platformUserId: true,
        tokenExpiresAt: true,
        updatedAt: true,
      },
    });

    const [canonical, ...stale] = rows;
    console.log(
      `\n→ user=${group.userId} platform=${group.platform} username=@${group.username}`,
    );
    console.log(
      `    canonical=${canonical.id} (platformUserId=${canonical.platformUserId}, tokenExpires=${canonical.tokenExpiresAt?.toISOString() ?? "null"})`,
    );
    for (const s of stale) {
      console.log(
        `    stale=${s.id}     (platformUserId=${s.platformUserId}, updated=${s.updatedAt.toISOString()})`,
      );
    }

    if (dryRun) continue;

    const result = await dedupeConnectedAccounts(
      group.userId,
      group.platform,
      canonical.id,
      group.username,
    );
    console.log(
      `  ✓ merged ${result.removedAccountIds.length} stale row${
        result.removedAccountIds.length === 1 ? "" : "s"
      } — rePointed:`,
      result.rePointed,
    );
  }

  console.log("\n[cleanup-duplicate-accounts] done");
}

main()
  .catch((err: unknown) => {
    console.error("[cleanup-duplicate-accounts] failed:", err);
    process.exit(1);
  })
  .finally(() => {
    void prisma.$disconnect();
  });
