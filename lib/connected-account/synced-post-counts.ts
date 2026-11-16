import { prisma } from "@/lib/prisma";

/**
 * How many synced `PlatformPost` rows each of these accounts has.
 *
 * Use this, not `_count: { select: { platformPosts: true } }` inside a
 * `connectedAccount.findMany`. Prisma compiles that relation count to
 * `LEFT JOIN (SELECT ..., COUNT(*) FROM "PlatformPost" GROUP BY
 * "connectedAccountId")`: a count over EVERY user's posts, on every call. In
 * production that was a sequential scan of 53,604 rows (5,089 buffers, 165 ms
 * mean over 18,013 calls), and it grows with all users' history
 * (docs/perf/DATA-ARCHITECTURE-AUDIT-2026-11-16.md, finding R1).
 *
 * This counts only the accounts asked for, through the
 * `[connectedAccountId, ...]` index. An account with no posts has no entry:
 * read it with `counts.get(id) ?? 0`.
 */
export async function countSyncedPosts(
  accountIds: readonly string[],
): Promise<Map<string, number>> {
  if (accountIds.length === 0) return new Map();
  const rows = await prisma.platformPost.groupBy({
    by: ["connectedAccountId"],
    where: { connectedAccountId: { in: [...accountIds] } },
    _count: { _all: true },
  });
  return new Map(rows.map((r) => [r.connectedAccountId, r._count._all]));
}
