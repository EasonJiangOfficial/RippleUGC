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
  opts: { force?: boolean; now?: Date; lane?: "job" | "nightly"; followUpAttempt?: number } = {},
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

  const { matchQueue } = await import("@/lib/queue");
  const redis = await matchQueue.client;
  // BullMQ exposes its adapter API, rather than raw ioredis varargs.
  redis.defineCommand("acquireMatchPlanLock", {
    numberOfKeys: 1,
    lua: 'return redis.call("set", KEYS[1], ARGV[1], "NX", "PX", 600000)',
  });
  redis.defineCommand("releaseMatchPlanLock", {
    numberOfKeys: 1,
    lua: 'if redis.call("get", KEYS[1]) == ARGV[1] then return redis.call("del", KEYS[1]) else return 0 end',
  });
  const token = (await import("node:crypto")).randomUUID();
  const lockKey = `match-plan-lock:${userId}`;
  const attempt = Number.isFinite(opts.followUpAttempt)
    ? Math.max(0, Math.floor(opts.followUpAttempt!)) : 0;
  async function queueFollowUp(now: Date) {
    await matchQueue.add("match-videos", { userId, followUpAttempt: attempt + 1 }, {
      delay: 10 * 60_000,
      jobId: `match-followup-${userId}-${Math.floor(now.getTime() / 600_000)}`,
    });
  }
  await waitForMatchPlanLock(userId, () => redis.runCommand("acquireMatchPlanLock", [lockKey, token]));
  try {
    const now = opts.now ?? new Date();
    const { input } = await loadPlanInput(prisma, userId, now);
    const plan = planGroups(input);
    // Persist recovery before any detach can commit. A process death between
    // phases cannot reach the post-apply follow-up decision.
    const changed = new Set(plan.changed);
    const recovery = input.posts.some((post) => post.groupId && changed.has(post.id));
    let followUp = recovery && (attempt < 3 || plan.followUp);
    if (followUp) await queueFollowUp(now);
    const counters = await applyPlan(userId, input, plan);
    const shouldFollowUp = plan.followUp || counters.capped > 0
      || (attempt < 3 && (recovery || counters.skippedStale > 0));
    if (shouldFollowUp && !followUp) await queueFollowUp(now);
    followUp = shouldFollowUp;
    console.log(
      `[match-plan] user=${userId} mode=planner changed=${plan.changed.length} applied=${counters.clustersApplied}`
      + ` stale=${counters.skippedStale} created=${counters.linksCreated} moved=${counters.linksMoved}`
      + ` removed=${counters.linksRemoved} groupsCreated=${counters.groupsCreated} groupsDeleted=${counters.groupsDeleted}`
      + ` capped=${counters.capped} followUp=${followUp}`,
    );
    return { mode: "planner", counters, followUp };
  } finally {
    try {
      await redis.runCommand("releaseMatchPlanLock", [lockKey, token]);
    } catch (error) {
      console.error(`[match-plan] user=${userId} Lock release error:`, error);
    }
  }
}

export class MatchPlanLockedError extends Error {
  constructor(userId: string) {
    super(`Match plan lock held for user ${userId}`);
    this.name = "MatchPlanLockedError";
  }
}

/** Wait only for the planner lock; expensive preparation is already complete. */
export async function waitForMatchPlanLock(
  userId: string,
  acquire: () => Promise<unknown>,
  {
    sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)),
    clock = () => performance.now(),
  }: { sleep?: (ms: number) => Promise<void>; clock?: () => number } = {},
): Promise<void> {
  const deadline = clock() + 60_000;
  while (await acquire() !== "OK") {
    const remaining = deadline - clock();
    if (remaining <= 0) {
      console.log(`[match-plan] user=${userId} locked`);
      throw new MatchPlanLockedError(userId);
    }
    await sleep(Math.min(2_000, remaining));
  }
}
