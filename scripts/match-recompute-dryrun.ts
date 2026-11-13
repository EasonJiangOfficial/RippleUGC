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
import { planGroups } from "@/lib/matching/plan-groups";
import { loadPlanInput } from "@/lib/matching/plan-input";

async function main() {
  const userId = process.argv[2];
  const asJson = process.argv.includes("--json");
  if (!userId) throw new Error("usage: match-recompute-dryrun.ts <userId> [--json]");
  const now = new Date();

  await prisma.$transaction(async (tx) => {
    await tx.$executeRawUnsafe("SET TRANSACTION READ ONLY");
    const { input, rows: byId, groupsNow } = await loadPlanInput(tx, userId, now);
    const plan = planGroups(input);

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
    console.log(`[match-recompute] user=${userId} mode=dry-run posts=${input.posts.length} groupsNow=${groupsNow} clustersPlanned=${plan.clusters.length} ` +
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
