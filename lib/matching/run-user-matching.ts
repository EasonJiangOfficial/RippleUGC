import { prisma } from "@/lib/prisma";
import { linkFromScheduledPosts } from "./link-scheduled";
import { generateHashes } from "./hash";
import { matchByHash } from "./match";
import { matchByCaption } from "./caption-match";
import { splitMixedBucketGroups } from "./split-mixed-groups";
import { loadPlanInput } from "./plan-input";
import { planGroups } from "./plan-groups";
import { applyPlan, type ApplyCounters } from "./apply-plan";

/** Shared entry point; preserve each legacy lane until the planner is enabled. */
export async function runUserMatching(
  userId: string,
  opts: { force?: boolean; now?: Date; lane?: "job" | "nightly" } = {},
): Promise<{ mode: "planner" | "legacy"; counters?: ApplyCounters; followUp?: boolean }> {
  if (process.env.MATCH_PLANNER !== "on") {
    if (opts.lane === "nightly") {
      try {
        await generateHashes(userId);
      } catch (error) {
        console.error("[auto-refresh-views] Hash generation error:", error);
      }
      try {
        await matchByCaption(userId);
      } catch (error) {
        console.error("[auto-refresh-views] Caption match error:", error);
      }
      try {
        await linkFromScheduledPosts(userId);
      } catch (error) {
        console.error("[auto-refresh-views] Scheduled post linking error:", error);
      }
    } else {
      const scheduled = await linkFromScheduledPosts(userId);
      console.log(`[match-worker] Scheduled post groups: ${scheduled.groupsCreated}, links: ${scheduled.linksCreated}`);
      const hashes = await generateHashes(userId, { force: opts.force });
      console.log(`[match-worker] Hashed: ${hashes.hashed}, failed: ${hashes.failed}`);
      const hashMatch = await matchByHash(userId);
      console.log(`[match-worker] Groups: ${hashMatch.groupsCreated}, links: ${hashMatch.linksCreated}, merges: ${hashMatch.groupsMerged}`);
      const captions = await matchByCaption(userId);
      console.log(`[match-worker] Caption-match groups: ${captions.groupsCreated}, links: ${captions.linksCreated}`);
    }
    return { mode: "legacy" };
  }

  try {
    await linkFromScheduledPosts(userId);
  } catch (error) {
    console.error(`[match-plan] user=${userId} Scheduled post linking error:`, error);
  }
  try {
    await generateHashes(userId, { force: opts.force });
  } catch (error) {
    console.error(`[match-plan] user=${userId} Hash generation error:`, error);
  }
  try {
    await splitMixedBucketGroups(userId);
  } catch (error) {
    console.error(`[match-plan] user=${userId} Multi-deal split error:`, error);
  }

  const now = opts.now ?? new Date();
  const { input } = await loadPlanInput(prisma, userId, now);
  const plan = planGroups(input);
  // Persist recovery before any detach can commit. A process death between
  // phases cannot reach the post-apply follow-up decision.
  const changed = new Set(plan.changed);
  const recovery = input.posts.some((post) => post.groupId && changed.has(post.id));
  async function queueFollowUp() {
    const { matchQueue } = await import("@/lib/queue");
    await matchQueue.add("match-videos", { userId }, {
      delay: 10 * 60_000,
      jobId: `match-followup-${userId}-${Math.floor(now.getTime() / 600_000)}`,
    });
  }
  if (recovery) await queueFollowUp();
  const counters = await applyPlan(userId, input, plan);
  const followUp = recovery || plan.followUp || counters.capped > 0 || counters.skippedStale > 0;
  if (followUp && !recovery) await queueFollowUp();
  console.log(
    `[match-plan] user=${userId} mode=planner changed=${plan.changed.length} applied=${counters.clustersApplied}`
    + ` stale=${counters.skippedStale} created=${counters.linksCreated} moved=${counters.linksMoved}`
    + ` removed=${counters.linksRemoved} groupsCreated=${counters.groupsCreated} groupsDeleted=${counters.groupsDeleted}`
    + ` capped=${counters.capped} followUp=${followUp}`,
  );
  return { mode: "planner", counters, followUp };
}
