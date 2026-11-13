import { prisma } from "@/lib/prisma";
import type { PlanInput, PlanResult } from "./plan-groups";

export interface ApplyCounters {
  clustersApplied: number;
  skippedStale: number;
  groupsCreated: number;
  groupsDeleted: number;
  linksCreated: number;
  linksMoved: number;
  linksRemoved: number;
  capped: number;
}

const flags = {
  manualEarningsOverride: true,
  excludeFromEarnings: true,
  markedIrrelevantAt: true,
} as const;

function locked(post: {
  manualEarningsOverride: unknown;
  excludeFromEarnings: boolean;
  markedIrrelevantAt: Date | null;
}): boolean {
  return post.manualEarningsOverride !== null || post.excludeFromEarnings || post.markedIrrelevantAt !== null;
}

/** Apply independent targets with compare-and-swap checks under group locks. */
export async function applyPlan(
  userId: string,
  input: PlanInput,
  plan: PlanResult,
  opts: { maxClusters?: number } = {},
): Promise<ApplyCounters> {
  const counters: ApplyCounters = {
    clustersApplied: 0, skippedStale: 0, groupsCreated: 0, groupsDeleted: 0,
    linksCreated: 0, linksMoved: 0, linksRemoved: 0, capped: 0,
  };
  const posts = new Map(input.posts.map((p) => [p.id, p]));
  const groups = new Map(input.groups.map((g) => [g.id, g]));
  const changed = new Set(plan.changed);
  const clustered = new Set(plan.clusters.flat());
  const lost = new Set<string>();
  const reserved = new Set<string>();
  const maxClusters = Math.max(0, Math.floor(opts.maxClusters ?? 200));

  // A group can survive as only ONE target. Without reservation, two pieces
  // of a split would both select their original group and silently rejoin.
  const targets = plan.clusters.map((ids) => [...ids].sort())
    .sort((a, b) => a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0)
    .map((ids) => {
      const counts = new Map<string, number>();
      for (const id of ids) {
        const gid = posts.get(id)?.groupId;
        if (gid && !reserved.has(gid)) counts.set(gid, (counts.get(gid) ?? 0) + 1);
      }
      const destination = [...counts.keys()].sort((a, b) =>
        Number(!!groups.get(b)?.keepMembers) - Number(!!groups.get(a)?.keepMembers)
        || counts.get(b)! - counts.get(a)!
        || (a < b ? -1 : a > b ? 1 : 0),
      )[0] ?? null;
      if (destination) reserved.add(destination);
      return { ids, destination };
    });

  async function applyTarget(ids: string[], destination: string | null, standalone: boolean) {
    try {
      const result = await prisma.$transaction(async (tx) => {
        const expected = ids.map((id) => posts.get(id));
        if (expected.some((p) => !p || p.manual || p.locked || (p.groupId && groups.get(p.groupId)?.closed))) return null;
        const lockIds = [...new Set(expected.flatMap((p) => p?.groupId ? [p.groupId] : [])
          .concat(destination ? [destination] : []))].sort();
        const currentGroups = await tx.$queryRaw<{ id: string; userId: string }[]>`
          SELECT "id", "userId" FROM "UnifiedVideo"
          WHERE "id" = ANY(${lockIds}) ORDER BY "id" FOR UPDATE
        `;
        if (currentGroups.length !== lockIds.length || currentGroups.some((g) => g.userId !== userId)) return null;
        // The shared writer order is groups first, then posts. Post locks also
        // serialize two plans creating links for previously ungrouped posts.
        await tx.$queryRaw`
          SELECT "id" FROM "PlatformPost"
          WHERE "id" = ANY(${ids}) ORDER BY "id" FOR UPDATE
        `;
        const members = await tx.platformPost.findMany({
          where: { id: { in: ids }, connectedAccount: { userId } },
          select: { id: true, ...flags, unifiedVideoLink: true },
        });
        if (members.length !== ids.length || members.some((p) =>
          (p.unifiedVideoLink?.unifiedVideoId ?? null) !== posts.get(p.id)!.groupId
          || p.unifiedVideoLink?.manualOverride || locked(p),
        )) return null;
        const liveGroups = await tx.unifiedVideo.findMany({
          where: { id: { in: lockIds } },
          select: {
            id: true, label: true, videoId: true,
            links: { select: { manualOverride: true, platformPost: { select: flags } } },
          },
        });
        // A newly frozen partner pins the whole group, even outside this target.
        if (liveGroups.some((g) => g.label
          || !!g.videoId !== !!groups.get(g.id)?.keepMembers
          || g.links.some((l) => l.manualOverride || locked(l.platformPost)))) return null;

        let groupId = destination;
        let groupsCreated = 0, linksCreated = 0, linksMoved = 0, linksRemoved = 0;
        const lostGroups = new Set<string>();
        if (!standalone && !groupId) {
          groupId = (await tx.unifiedVideo.create({ data: { userId } })).id;
          groupsCreated++;
        }
        for (const member of members) {
          const link = member.unifiedVideoLink;
          if (standalone) {
            if (!link) continue;
            const deleted = await tx.unifiedVideoLink.deleteMany({
              where: { id: link.id, unifiedVideoId: link.unifiedVideoId, manualOverride: false },
            });
            if (deleted.count !== 1) throw new Error("Link changed during standalone CAS");
            lostGroups.add(link.unifiedVideoId);
            linksRemoved++;
          } else if (!link) {
            await tx.unifiedVideoLink.create({
              data: { platformPostId: member.id, unifiedVideoId: groupId!, manualOverride: false },
            });
            linksCreated++;
          } else if (link.unifiedVideoId !== groupId) {
            const moved = await tx.unifiedVideoLink.updateMany({
              where: { id: link.id, unifiedVideoId: link.unifiedVideoId, manualOverride: false },
              data: { unifiedVideoId: groupId!, manualOverride: false },
            });
            if (moved.count !== 1) throw new Error("Link changed during move CAS");
            lostGroups.add(link.unifiedVideoId);
            linksMoved++;
          }
        }
        return { groupsCreated, linksCreated, linksMoved, linksRemoved, lostGroups };
      });
      if (!result) {
        counters.skippedStale++;
        console.log(`[match-plan] user=${userId} stale=${ids[0]}`);
        return;
      }
      counters.clustersApplied++;
      counters.groupsCreated += result.groupsCreated;
      counters.linksCreated += result.linksCreated;
      counters.linksMoved += result.linksMoved;
      counters.linksRemoved += result.linksRemoved;
      for (const id of result.lostGroups) lost.add(id);
    } catch (error) {
      // Includes P2002: the entire transaction rolled back; retry next pass.
      counters.skippedStale++;
      console.error(`[match-plan] user=${userId} stale=${ids[0]}`, error);
    }
  }

  let attempted = 0;
  for (const { ids, destination } of targets) {
    if (!ids.some((id) => changed.has(id))) continue;
    if (attempted++ >= maxClusters) {
      counters.capped++;
      console.log(`[match-plan] user=${userId} capped=${ids[0]}`);
      continue;
    }
    await applyTarget(ids, destination, false);
  }
  for (const id of [...changed].filter((id) => !clustered.has(id)).sort()) {
    await applyTarget([id], null, true);
  }

  // Wait until all targets are written: an apparent singleton can still be
  // the destination of a later target. Count ALL DB links, including crossposts.
  for (const id of [...lost].sort()) {
    try {
      const removed = await prisma.$transaction(async (tx) => {
        const held = await tx.$queryRaw<{ id: string; userId: string }[]>`
          SELECT "id", "userId" FROM "UnifiedVideo" WHERE "id" = ${id} FOR UPDATE
        `;
        if (held.length !== 1 || held[0].userId !== userId) return null;
        const group = await tx.unifiedVideo.findUnique({
          where: { id },
          select: { label: true, videoId: true, links: { select: { manualOverride: true, platformPost: { select: flags } } } },
        });
        if (!group || group.label || group.videoId
          || group.links.some((l) => l.manualOverride || locked(l.platformPost))) return null;
        const count = await tx.unifiedVideoLink.count({ where: { unifiedVideoId: id } });
        if (count >= 2) return null;
        await tx.unifiedVideo.delete({ where: { id } });
        return count;
      });
      if (removed !== null) {
        counters.groupsDeleted++;
        counters.linksRemoved += removed;
      }
    } catch (error) {
      counters.skippedStale++;
      console.error(`[match-plan] user=${userId} cleanup-stale=${id}`, error);
    }
  }
  return counters;
}
