import { prisma } from "@/lib/prisma";
import { linkFromScheduledPosts } from "./link-scheduled";
import { generateHashes } from "./hash";
import { matchByHash } from "./match";
import { matchByCaption } from "./caption-match";
import { loadPlanInput } from "./plan-input";
import { planGroups } from "./plan-groups";
import { applyPlan, type ApplyCounters } from "./apply-plan";

/**
 * The same matcher for queued refreshes and the nightly refresh lane.
 *
 * The evidence-ranked planner is OPT-IN (`MATCH_PLANNER=on`). A production dry
 * run (2026-11-12, 53 creators) would regroup 26% of recent posts, and it split
 * real YouTube + TikTok twins: plan-groups.ts collapses provider twin rows into
 * one node with the FIRST row's deal bucket, so a twin row on a second account
 * with no deal makes the pair look cross-deal. Until that is fixed and
 * re-measured, every lane runs the legacy matchers.
 */
export async function runUserMatching(
  userId: string,
  opts: { force?: boolean; now?: Date } = {},
): Promise<{ mode: "planner" | "legacy"; counters?: ApplyCounters; followUp?: boolean }> {
  await linkFromScheduledPosts(userId);
  await generateHashes(userId, { force: opts.force });
  if (process.env.MATCH_PLANNER !== "on") {
    await matchByHash(userId);
    await matchByCaption(userId);
    return { mode: "legacy" };
  }

  const now = opts.now ?? new Date();
  const { input } = await loadPlanInput(prisma, userId, now);
  const plan = planGroups(input);
  const counters = await applyPlan(userId, input, plan);
  if (plan.followUp) {
    const { matchQueue } = await import("@/lib/queue");
    await matchQueue.add("match-videos", { userId }, {
      delay: 10 * 60_000,
      jobId: `match-followup-${userId}-${Math.floor(now.getTime() / 600_000)}`,
    });
  }
  console.log(
    `[match-plan] user=${userId} mode=planner changed=${plan.changed.length} applied=${counters.clustersApplied}`
    + ` stale=${counters.skippedStale} created=${counters.linksCreated} moved=${counters.linksMoved}`
    + ` removed=${counters.linksRemoved} groupsCreated=${counters.groupsCreated} groupsDeleted=${counters.groupsDeleted}`
    + ` capped=${counters.capped} followUp=${plan.followUp}`,
  );
  return { mode: "planner", counters, followUp: plan.followUp };
}
