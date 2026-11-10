/**
 * scripts/match-recompute-dryrun.ts <userId> [--json]
 *
 * READ ONLY. Loads one creator's recent video posts and their current
 * same-video groups inside `SET TRANSACTION READ ONLY`, runs the evidence-ranked
 * planner (lib/matching/plan-groups.ts) and prints what it WOULD change. It
 * never writes: the transaction refuses any write, and nothing here calls one.
 *
 * Production use (the env comes from the worker service; nothing is printed
 * from it):
 *   railway run -p <project> -e production -s <service> -- \
 *     node_modules/.bin/tsx scripts/match-recompute-dryrun.ts <userId>
 */
import { prisma } from "@/lib/prisma";
import { PLAN_WINDOW_DAYS, planGroups, type PlanPost } from "@/lib/matching/plan-groups";

const VIDEO_TYPES = ["VIDEO", "REELS", "REEL"];

async function main() {
  const userId = process.argv[2];
  const asJson = process.argv.includes("--json");
  if (!userId) throw new Error("usage: match-recompute-dryrun.ts <userId> [--json]");
  const now = new Date();
  const since = new Date(now.getTime() - PLAN_WINDOW_DAYS * 24 * 60 * 60 * 1000);

  await prisma.$transaction(async (tx) => {
    await tx.$executeRawUnsafe("SET TRANSACTION READ ONLY");
    const select = {
      id: true,
      platform: true,
      platformPostId: true,
      caption: true,
      postedAt: true,
      createdAt: true,
      viewCount: true,
      mediaType: true,
      connectedAccountId: true,
      facebookCrosspostTargetId: true,
      scheduledPostTargetId: true,
      manualEarningsOverride: true,
      excludeFromEarnings: true,
      markedIrrelevantAt: true,
      connectedAccount: { select: { platform: true, campaignId: true, username: true } },
      hash: { select: { hashValue: true, hashFailed: true } },
      unifiedVideoLink: { select: { unifiedVideoId: true, manualOverride: true } },
    } as const;
    const recent = await tx.platformPost.findMany({
      where: {
        connectedAccount: { userId },
        mediaType: { in: VIDEO_TYPES },
        postedAt: { gte: since },
        scheduledPostTargetId: null,
        facebookCrosspostTargetId: null,
      },
      select,
    });
    // Every group touching the window is loaded whole.
    const groupIds = [...new Set(recent.map((p) => p.unifiedVideoLink?.unifiedVideoId).filter((id): id is string => !!id))];
    const outside = groupIds.length
      ? await tx.platformPost.findMany({
          where: { unifiedVideoLink: { unifiedVideoId: { in: groupIds } }, id: { notIn: recent.map((p) => p.id) } },
          select,
        })
      : [];
    const all = [...recent, ...outside].filter(
      (p) => !(p.platform === "FACEBOOK" && p.connectedAccount.platform === "INSTAGRAM"),
    );
    const groups = await tx.unifiedVideo.findMany({
      where: { id: { in: groupIds } },
      select: { id: true, label: true, videoId: true },
    });
    const exclusions = await tx.matchExclusion.findMany({
      where: { userId },
      select: { platformPostIdA: true, platformPostIdB: true },
    });

    const manualGroups = new Set(all.filter((p) => p.unifiedVideoLink?.manualOverride).map((p) => p.unifiedVideoLink!.unifiedVideoId));
    const posts: PlanPost[] = all.map((p) => ({
      id: p.id,
      platform: p.platform,
      platformPostId: p.platformPostId,
      accountId: p.connectedAccountId,
      bucket: p.connectedAccount.campaignId,
      caption: p.caption,
      hash: p.hash && !p.hash.hashFailed && p.hash.hashValue ? p.hash.hashValue : null,
      hashMissing: !p.hash && VIDEO_TYPES.includes(p.mediaType ?? ""),
      postedAt: p.postedAt.getTime(),
      createdAt: p.createdAt.getTime(),
      groupId: p.unifiedVideoLink?.unifiedVideoId ?? null,
      manual: !!p.unifiedVideoLink?.manualOverride,
      locked: p.manualEarningsOverride !== null || p.excludeFromEarnings || p.markedIrrelevantAt !== null,
    }));
    const plan = planGroups({
      posts,
      groups: groups.map((g) => ({ id: g.id, closed: !!g.label || manualGroups.has(g.id), keepMembers: !!g.videoId })),
      exclusions: exclusions.map((e) => [e.platformPostIdA, e.platformPostIdB] as const),
      now: now.getTime(),
    });

    const byId = new Map(all.map((p) => [p.id, p]));
    const label = (id: string) => {
      const p = byId.get(id)!;
      const when = p.postedAt.toISOString().slice(5, 16).replace("T", " ");
      const cap = (p.caption ?? "").replace(/\s+/g, " ").slice(0, 38);
      return `${p.platform.padEnd(9)} ${when} ${String(p.viewCount).padStart(7)}v @${p.connectedAccount.username} "${cap}" [${id}]`;
    };
    if (asJson) {
      console.log(JSON.stringify({ userId, counters: plan.counters, followUp: plan.followUp, clusters: plan.clusters, changed: plan.changed }));
      return;
    }
    console.log(`[match-recompute] user=${userId} mode=dry-run posts=${all.length} groupsNow=${groupIds.length} clustersPlanned=${plan.clusters.length} ` +
      Object.entries(plan.counters).map(([k, v]) => `${k}=${v}`).join(" ") + ` followUp=${plan.followUp}`);
    const changed = new Set(plan.changed);
    console.log("\n== Planned groups that differ from today (every member listed) ==");
    for (const cluster of plan.clusters) {
      if (!cluster.some((id) => changed.has(id))) continue;
      console.log("—");
      for (const id of [...cluster].sort((a, b) => byId.get(a)!.postedAt.getTime() - byId.get(b)!.postedAt.getTime())) {
        const was = byId.get(id)!.unifiedVideoLink?.unifiedVideoId ?? "none";
        console.log(`  ${label(id)}  was=${was}`);
      }
    }
    console.log("\n== Posts that would stand alone after being grouped today ==");
    for (const id of plan.changed) {
      if (plan.clusters.some((c) => c.includes(id))) continue;
      console.log(`  ${label(id)}  was=${byId.get(id)!.unifiedVideoLink?.unifiedVideoId ?? "none"}`);
    }
  }, { timeout: 120_000 });
}

main()
  .catch((err) => {
    console.error(String(err instanceof Error ? err.message : err).slice(0, 300));
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
