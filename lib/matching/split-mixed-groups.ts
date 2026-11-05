/**
 * Keep every auto-matched UnifiedVideo inside ONE bucket.
 *
 * A bucket is a deal (the account's campaignId) or "no deal" (campaignId
 * NULL). Within one user the matchers only ever group posts that share a
 * bucket. But the bucket lives on the ConnectedAccount, not on the post, and
 * it changes AFTER grouping: the student or a coach assigns a deal, a join, an
 * admin bulk detach (2026-10-24). Then a group that was valid can span two
 * buckets, and nothing else ever splits it.
 *
 * What a mixed group does to money today (read 2026-11-04):
 *   - deal + no deal: every pay engine loads only accounts that are ON a deal,
 *     so the no-deal copy is invisible to pay. The deal copies pay exactly as
 *     they would after a split. Not a pay risk; it breaks video counts.
 *   - deal A + deal B: both copies load, the group collapses to ONE video and
 *     pays ONCE, on the best copy's deal. The other deal is under-paid.
 *
 * splitMixedBucketGroups runs at the start of matchByCaption, which the daily
 * view sync and every match job already call. It keeps the largest bucket and
 * unlinks the rest, so they regroup in their own bucket later in the same pass
 * (or the next). It writes NO MatchExclusion: this is not a user's unmatch,
 * and the posts must stay free to regroup.
 *
 * It never touches a group with a manualOverride link (a human curated it),
 * and never splits a group whose members carry a manual earnings override: the
 * override writers copy ONE amount onto every member, so a split would leave a
 * copy of that amount on each piece and pay it twice (the same reason the
 * manual unlink route refuses a brand-locked group). Those are logged.
 */
import { prisma } from "@/lib/prisma";
import { isBrandLockedOverride } from "@/lib/override-source";

/** A deal's campaignId, or null for "no deal". */
export type Bucket = string | null;

/**
 * The bucket a group keeps: the one with the most posts. On a tie a deal
 * outranks no deal (a deal's grouping is the one pay reads), then the smaller
 * campaignId wins. Deterministic, so every pass and every matcher agrees.
 * Returns undefined for an empty map.
 */
export function pickKeeperBucket(
  byBucket: ReadonlyMap<Bucket, readonly unknown[]>,
): Bucket | undefined {
  let best: Bucket | undefined;
  let bestSize = -1;
  for (const [bucket, members] of byBucket) {
    const size = members.length;
    const winsTie =
      size === bestSize &&
      bucket !== null &&
      (best === null || (best !== undefined && bucket < best));
    if (size > bestSize || winsTie) {
      best = bucket;
      bestSize = size;
    }
  }
  return best;
}

export interface SplitResult {
  /** Groups that kept ≥ 2 members and lost the rest. */
  groupsSplit: number;
  /** Groups whose kept bucket had < 2 members, so the group was deleted. */
  groupsDissolved: number;
  /** Links removed by splits and dissolves together. */
  linksRemoved: number;
  /** Mixed groups left alone: a manual link or an earnings override. */
  groupsSkipped: number;
}

interface MemberRow {
  id: string;
  manualOverride: boolean;
  manualEarningsOverride: unknown;
  overrideSource: string | null;
  campaignId: string | null;
}

type Outcome =
  | { kind: "split" | "dissolved"; removed: number }
  | { kind: "skipped" | "clean" };

/**
 * Split every auto group of `userId` whose members no longer share one bucket.
 * Idempotent: a second run finds nothing to do. One transaction per group, so
 * a crash mid-run leaves every group either fully split or untouched.
 */
export async function splitMixedBucketGroups(
  userId: string,
): Promise<SplitResult> {
  const result: SplitResult = {
    groupsSplit: 0,
    groupsDissolved: 0,
    linksRemoved: 0,
    groupsSkipped: 0,
  };

  // A HINT only: read with no lock, so each group is re-read under its row
  // lock below and every decision is made from that re-read. One SQL
  // statement on purpose — no Prisma relation round-trips, so an account
  // deleted mid-read cannot throw the "Inconsistent query result" race that
  // match.ts documents. Buckets = distinct non-null campaignIds + 1 if any null.
  const mixed = await prisma.$queryRaw<{ id: string }[]>`
    SELECT l."unifiedVideoId" AS "id"
    FROM "UnifiedVideoLink" l
    JOIN "UnifiedVideo" u ON u."id" = l."unifiedVideoId"
    JOIN "PlatformPost" p ON p."id" = l."platformPostId"
    JOIN "ConnectedAccount" a ON a."id" = p."connectedAccountId"
    WHERE u."userId" = ${userId}
    GROUP BY l."unifiedVideoId"
    HAVING COUNT(DISTINCT a."campaignId")
      + MAX(CASE WHEN a."campaignId" IS NULL THEN 1 ELSE 0 END) > 1
    ORDER BY l."unifiedVideoId"
  `;

  // Sorted ids, one row lock per transaction: the same discipline as the merge
  // path, and a transaction never waits on a second group, so no deadlock.
  for (const { id } of mixed) {
    try {
      const outcome = await splitOneGroup(userId, id);
      if (outcome.kind === "split") result.groupsSplit++;
      if (outcome.kind === "dissolved") result.groupsDissolved++;
      if (outcome.kind === "skipped") result.groupsSkipped++;
      if (outcome.kind === "split" || outcome.kind === "dissolved") {
        result.linksRemoved += outcome.removed;
      }
    } catch (err) {
      // One bad group must not block the rest; the next pass retries it.
      console.error(`[Matching] Mixed-bucket split failed for group ${id}:`, err);
    }
  }

  if (mixed.length > 0) {
    console.log(
      `[Matching] Mixed-bucket repair for ${userId}: ${result.groupsSplit} split, ` +
        `${result.groupsDissolved} dissolved, ${result.linksRemoved} links removed, ` +
        `${result.groupsSkipped} skipped`,
    );
  }
  return result;
}

async function splitOneGroup(userId: string, groupId: string): Promise<Outcome> {
  return prisma.$transaction(async (tx) => {
    // The lock every group writer takes: the merge path, the manual link and
    // unlink routes, and the brand-override write. While we hold it no link
    // can join or leave, and no override can land group-wide.
    const locked = await tx.$queryRaw<{ userId: string }[]>`
      SELECT "userId" FROM "UnifiedVideo" WHERE "id" = ${groupId} FOR UPDATE
    `;
    // Dissolved by a concurrent pass or an unmatch while we waited.
    if (locked.length === 0 || locked[0].userId !== userId) {
      return { kind: "clean" };
    }

    // Re-read membership AND buckets under the lock. The scan above is stale.
    const members = await tx.$queryRaw<MemberRow[]>`
      SELECT l."id", l."manualOverride", p."manualEarningsOverride",
             p."overrideSource", a."campaignId"
      FROM "UnifiedVideoLink" l
      JOIN "PlatformPost" p ON p."id" = l."platformPostId"
      JOIN "ConnectedAccount" a ON a."id" = p."connectedAccountId"
      WHERE l."unifiedVideoId" = ${groupId}
      ORDER BY l."id"
    `;
    const byBucket = new Map<Bucket, MemberRow[]>();
    for (const m of members) {
      const list = byBucket.get(m.campaignId);
      if (list) list.push(m);
      else byBucket.set(m.campaignId, [m]);
    }
    // Already one bucket: a concurrent pass split it, or the rebind reverted.
    if (byBucket.size < 2) return { kind: "clean" };

    if (members.some((m) => m.manualOverride)) {
      console.log(
        `[Matching] Mixed-bucket group ${groupId} left alone: it has a manual link`,
      );
      return { kind: "skipped" };
    }
    if (members.some((m) => m.manualEarningsOverride != null)) {
      const brand = members.some((m) => isBrandLockedOverride(m));
      console.log(
        `[Matching] Mixed-bucket group ${groupId} left alone: it carries a ` +
          `${brand ? "brand-locked" : "manual"} earnings override`,
      );
      return { kind: "skipped" };
    }

    const keep = pickKeeperBucket(byBucket);
    const kept = byBucket.get(keep as Bucket) ?? [];
    if (kept.length < 2) {
      // Nothing left to unify: delete the group (links cascade), exactly like
      // an unmatch that drops a group below 2. A 1-link group would pin its
      // last post as "already grouped" and keep it from ever regrouping.
      await tx.unifiedVideo.delete({ where: { id: groupId } });
      return { kind: "dissolved", removed: members.length };
    }
    const removeIds = members
      .filter((m) => m.campaignId !== keep)
      .map((m) => m.id);
    await tx.unifiedVideoLink.deleteMany({
      where: { id: { in: removeIds }, unifiedVideoId: groupId },
    });
    return { kind: "split", removed: removeIds.length };
  });
}
