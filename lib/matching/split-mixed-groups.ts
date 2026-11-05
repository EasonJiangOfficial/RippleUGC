/**
 * Keep every auto-matched UnifiedVideo on at most ONE deal (see deal-rule.ts).
 *
 * The deal lives on the ConnectedAccount, not on the post, and it changes
 * AFTER grouping: the student or a coach assigns a deal, a join, an admin bulk
 * detach (2026-10-24). An account moving from deal A to deal B can leave a
 * group holding posts of two different deals. In every earnings surface that
 * group collapses to ONE video paid on the best copy's deal, so the other deal
 * shows a video too few. Nothing else ever splits it.
 *
 * A group whose only "mix" is a no-deal member is NOT split. The matchers no
 * longer create such groups (exact buckets, deal-rule.ts) and never grow one,
 * but 1,148 already exist (production 2026-11-05, vs 94 multi-deal groups). A
 * no-deal copy never reaches pay, so splitting them would only turn one real
 * video into duplicate tiles. They stay as they are, by decision.
 *
 * splitMixedBucketGroups runs at the start of matchByCaption, which the daily
 * view sync and every match job already call. It keeps the largest deal's
 * members plus every no-deal member, and unlinks the other deals' members so
 * they regroup on their own deal later in the same pass (or the next). It
 * writes NO MatchExclusion: this is not a user's unmatch.
 *
 * It never touches a group with a manualOverride link (a human curated it),
 * and never splits a group whose members carry a manual earnings override: the
 * override writers copy ONE amount onto every member, so a split would leave a
 * copy of that amount on each piece and pay it twice (the same reason the
 * manual unlink route refuses a brand-locked group). Those are logged.
 */
import { prisma } from "@/lib/prisma";
import { isBrandLockedOverride } from "@/lib/override-source";
import { pickKeeperDeal } from "./deal-rule";

export interface SplitResult {
  /** Groups that kept ≥ 2 members and lost the other deals' members. */
  groupsSplit: number;
  /** Groups whose kept side had < 2 members, so the group was deleted. */
  groupsDissolved: number;
  /** Links removed by splits and dissolves together. */
  linksRemoved: number;
  /** Multi-deal groups left alone: a manual link or an earnings override. */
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
 * Split every auto group of `userId` whose members span two or more deals.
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
  // match.ts documents. COUNT(DISTINCT) ignores NULL: a no-deal member never
  // makes a group "mixed".
  const mixed = await prisma.$queryRaw<{ id: string }[]>`
    SELECT l."unifiedVideoId" AS "id"
    FROM "UnifiedVideoLink" l
    JOIN "UnifiedVideo" u ON u."id" = l."unifiedVideoId"
    JOIN "PlatformPost" p ON p."id" = l."platformPostId"
    JOIN "ConnectedAccount" a ON a."id" = p."connectedAccountId"
    WHERE u."userId" = ${userId}
    GROUP BY l."unifiedVideoId"
    HAVING COUNT(DISTINCT a."campaignId") > 1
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
      console.error(`[Matching] Multi-deal split failed for group ${id}:`, err);
    }
  }

  if (mixed.length > 0) {
    console.log(
      `[Matching] Multi-deal repair for ${userId}: ${result.groupsSplit} split, ` +
        `${result.groupsDissolved} dissolved, ${result.linksRemoved} links removed, ` +
        `${result.groupsSkipped} skipped`,
    );
  }
  return result;
}

async function splitOneGroup(userId: string, groupId: string): Promise<Outcome> {
  return prisma.$transaction(async (tx) => {
    // The UnifiedVideo row lock. THE LOCK ORDER for every group writer
    // (written down in app/api/brand/posts/_group-lock.ts): this row FIRST,
    // then PlatformPost rows ordered by id, then re-read and write. Taken by:
    // the hash merge, the creator link/unlink routes, the brand add-link
    // route, and every override and flag writer (the creator post-payment
    // route, the brand override / exclude / irrelevant / match routes and the
    // creator irrelevant route, via the two _group-lock.ts helpers). This
    // repair takes no PlatformPost lock at all. While we hold it none of those
    // can land an override or a flag on this group, so the override veto
    // below is reliable. NOT taken by the auto-matchers' plain link inserts
    // (caption / hash add / scheduled linker) or by the brand unmatch /
    // unlink routes, which delete one link by id in their own transaction.
    // Neither can make us wrong: our delete targets explicit link ids (a link
    // added meanwhile is never removed; one already removed is a no-op), and
    // the next pass re-reads the group.
    const locked = await tx.$queryRaw<{ userId: string }[]>`
      SELECT "userId" FROM "UnifiedVideo" WHERE "id" = ${groupId} FOR UPDATE
    `;
    // Dissolved by a concurrent pass or an unmatch while we waited.
    if (locked.length === 0 || locked[0].userId !== userId) {
      return { kind: "clean" };
    }

    // Re-read membership AND deals under the lock. The scan above is stale.
    const members = await tx.$queryRaw<MemberRow[]>`
      SELECT l."id", l."manualOverride", p."manualEarningsOverride",
             p."overrideSource", a."campaignId"
      FROM "UnifiedVideoLink" l
      JOIN "PlatformPost" p ON p."id" = l."platformPostId"
      JOIN "ConnectedAccount" a ON a."id" = p."connectedAccountId"
      WHERE l."unifiedVideoId" = ${groupId}
      ORDER BY l."id"
    `;
    const byDeal = new Map<string, MemberRow[]>();
    for (const m of members) {
      if (m.campaignId === null) continue; // no deal fits with any deal
      const list = byDeal.get(m.campaignId);
      if (list) list.push(m);
      else byDeal.set(m.campaignId, [m]);
    }
    // At most one deal: a concurrent pass split it, or the rebind reverted.
    if (byDeal.size < 2) return { kind: "clean" };

    if (members.some((m) => m.manualOverride)) {
      console.log(
        `[Matching] Multi-deal group ${groupId} left alone: it has a manual link`,
      );
      return { kind: "skipped" };
    }
    if (members.some((m) => m.manualEarningsOverride != null)) {
      const brand = members.some((m) => isBrandLockedOverride(m));
      console.log(
        `[Matching] Multi-deal group ${groupId} left alone: it carries a ` +
          `${brand ? "brand-locked" : "manual"} earnings override`,
      );
      return { kind: "skipped" };
    }

    // Keep the largest deal; every no-deal member stays with it.
    const keep = pickKeeperDeal(byDeal);
    const removeIds = members
      .filter((m) => m.campaignId !== null && m.campaignId !== keep)
      .map((m) => m.id);
    if (members.length - removeIds.length < 2) {
      // Nothing left to unify: delete the group (links cascade), exactly like
      // an unmatch that drops a group below 2. A 1-link group would pin its
      // last post as "already grouped" and keep it from ever regrouping.
      await tx.unifiedVideo.delete({ where: { id: groupId } });
      return { kind: "dissolved", removed: members.length };
    }
    await tx.unifiedVideoLink.deleteMany({
      where: { id: { in: removeIds }, unifiedVideoId: groupId },
    });
    return { kind: "split", removed: removeIds.length };
  });
}
