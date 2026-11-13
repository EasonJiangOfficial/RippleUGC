import { prisma } from "@/lib/prisma";
import type { PlanInput, PlanResult } from "./plan-groups";
import { oneBucket } from "./deal-rule";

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
  scheduledPostTargetId: true,
  manualEarningsOverride: true,
  excludeFromEarnings: true,
  markedIrrelevantAt: true,
} as const;

function locked(post: {
  scheduledPostTargetId: string | null;
  manualEarningsOverride: unknown;
  excludeFromEarnings: boolean;
  markedIrrelevantAt: Date | null;
}): boolean {
  return post.scheduledPostTargetId !== null || post.manualEarningsOverride !== null || post.excludeFromEarnings || post.markedIrrelevantAt !== null;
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
  const losses = new Map<string, Set<string>>();
  const appliedPosts = new Set<string>();
  // Only successful phase-one removals change this run's CAS expectation.
  const expectedGroups = new Map(input.posts.map((p) => [p.id, p.groupId]));
  const removedPosts = new Set<string>();
  const failedRemovals = new Set<string>();
  const frozenGroups = new Set(input.posts.filter((p) => p.manual || p.locked)
    .flatMap((p) => p.groupId ? [p.groupId] : []));
  const frozen = (ids: string[]) => ids.some((id) => {
    const p = posts.get(id);
    return p && (p.manual || p.locked || (p.groupId &&
      (groups.get(p.groupId)?.closed || frozenGroups.has(p.groupId))));
  });
  const reserved = new Set<string>();
  const maxClusters = Math.max(0, Math.floor(opts.maxClusters ?? 200));

  // Crossposts are omitted from PlanInput. Reuse their group only when this
  // target keeps an Instagram member already linked there; otherwise leave
  // the crosspost behind and create a fresh destination.
  const destinationGroups = await prisma.unifiedVideo.findMany({
    where: { id: { in: [...groups.keys()] }, userId },
    select: { id: true, links: { select: {
      platformPostId: true,
      platformPost: { select: { platform: true, connectedAccount: { select: { platform: true } } } },
    } } },
  });
  const crosspostGroups = new Map(destinationGroups.filter((g) => g.links.some((l) =>
    l.platformPost.platform === "FACEBOOK" && l.platformPost.connectedAccount.platform === "INSTAGRAM",
  )).map((g) => [g.id, new Set(g.links.filter((l) => l.platformPost.platform === "INSTAGRAM").map((l) => l.platformPostId))]));

  // A group can survive as only ONE target. Without reservation, two pieces
  // of a split would both select their original group and silently rejoin.
  const targets = plan.clusters.map((ids) => [...ids].sort())
    .sort((a, b) => a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0)
    .map((ids) => {
      const counts = new Map<string, number>();
      for (const id of ids) {
        const gid = posts.get(id)?.groupId;
        if (gid && !reserved.has(gid)
          && (!crosspostGroups.has(gid) || ids.some((memberId) => crosspostGroups.get(gid)!.has(memberId)))) {
          counts.set(gid, (counts.get(gid) ?? 0) + 1);
        }
      }
      const destination = [...counts.keys()].sort((a, b) =>
        Number(!!groups.get(b)?.keepMembers) - Number(!!groups.get(a)?.keepMembers)
        || counts.get(b)! - counts.get(a)!
        || (a < b ? -1 : a > b ? 1 : 0),
      )[0] ?? null;
      if (destination) reserved.add(destination);
      return { ids, destination };
    });

  async function writeTarget(ids: string[], destination: string | null, remove: boolean) {
    return prisma.$transaction(async (tx) => {
        const expected = ids.map((id) => posts.get(id));
        if (expected.some((p) => !p || p.manual || p.locked || (p.groupId && groups.get(p.groupId)?.closed))) return null;
        const lockIds = [...new Set(ids.flatMap((id) => expectedGroups.get(id) ? [expectedGroups.get(id)!] : [])
          .concat(destination ? [destination] : []))].sort();
        const currentGroups = lockIds.length ? await tx.$queryRaw<{ id: string; userId: string }[]>`
          SELECT "id", "userId" FROM "UnifiedVideo"
          WHERE "id" = ANY(${lockIds}) ORDER BY "id" FOR UPDATE
        ` : [];
        if (currentGroups.length !== lockIds.length || currentGroups.some((g) => g.userId !== userId)) return null;
        // The shared writer order is groups first, then posts. Post locks also
        // serialize two plans creating links for previously ungrouped posts.
        await tx.$queryRaw`
          SELECT "id" FROM "PlatformPost"
          WHERE "id" = ANY(${ids}) ORDER BY "id" FOR NO KEY UPDATE
        `;
        const members = await tx.platformPost.findMany({
          where: { id: { in: ids }, connectedAccount: { userId } },
          select: { id: true, platform: true, ...flags, unifiedVideoLink: true, connectedAccount: { select: { campaignId: true } } },
        });
        if (members.length !== ids.length || members.some((p) =>
          (p.unifiedVideoLink?.unifiedVideoId ?? null) !== expectedGroups.get(p.id)
          || p.unifiedVideoLink?.manualOverride || locked(p),
        )) return null;
        if (!oneBucket(members.map((p) => p.connectedAccount.campaignId))) return null;
        const exclusions = await tx.matchExclusion.findMany({
          where: { userId, platformPostIdA: { in: ids }, platformPostIdB: { in: ids } },
          select: { platformPostIdA: true, platformPostIdB: true },
        });
        if (exclusions.length) return null;
        const liveGroups = await tx.unifiedVideo.findMany({
          where: { id: { in: lockIds } },
          select: {
            id: true, label: true, videoId: true,
            links: { select: {
              platformPostId: true, manualOverride: true,
              platformPost: { select: { ...flags, platform: true, connectedAccount: { select: { platform: true } } } },
            } },
          },
        });
        // A newly frozen partner pins the whole group, even outside this target.
        if (liveGroups.some((g) => g.label
          || !!g.videoId !== !!groups.get(g.id)?.keepMembers
          || g.links.some((l) => l.manualOverride || locked(l.platformPost)))) return null;

        // A published group may gain members, but never lose one, even when
        // the snapshot already knew it was published. Check before ANY write.
        if (members.some((p) => p.unifiedVideoLink
          && (p.unifiedVideoLink.unifiedVideoId !== destination)
          && liveGroups.find((g) => g.id === p.unifiedVideoLink!.unifiedVideoId)?.videoId)) return null;
        // A crosspost has no reliable parent relation: any leaving Instagram
        // member could be its parent, even if another Instagram member stays.
        if (members.some((p) => p.platform === "INSTAGRAM" && p.unifiedVideoLink
          && p.unifiedVideoLink.unifiedVideoId !== destination
          && liveGroups.find((g) => g.id === p.unifiedVideoLink!.unifiedVideoId)?.links.some((l) =>
            l.platformPost.platform === "FACEBOOK" && l.platformPost.connectedAccount.platform === "INSTAGRAM"))) return null;
        const liveDestination = liveGroups.find((g) => g.id === destination);
        const idsSet = new Set(ids);
        // Recheck the crosspost rule under the destination lock before either
        // phase writes; a newly changed group must not absorb a foreign video.
        if (liveDestination?.links.some((l) => l.platformPost.platform === "FACEBOOK"
          && l.platformPost.connectedAccount.platform === "INSTAGRAM")
          && !liveDestination.links.some((l) => l.platformPost.platform === "INSTAGRAM"
            && idsSet.has(l.platformPostId))) return null;
        if (!remove) {
          if (liveDestination?.links.some((l) =>
            !(l.platformPost.platform === "FACEBOOK" && l.platformPost.connectedAccount.platform === "INSTAGRAM")
            && !idsSet.has(l.platformPostId))) return null;
          // Phase one must have removed every link that needs to move.
          if (members.some((p) => p.unifiedVideoLink && p.unifiedVideoLink.unifiedVideoId !== destination)) return null;
        }

        let groupId = destination;
        let groupsCreated = 0, linksCreated = 0, linksMoved = 0, linksRemoved = 0;
        const lostGroups = new Set<string>();
        if (!remove && !groupId) {
          groupId = (await tx.unifiedVideo.create({ data: { userId } })).id;
          groupsCreated++;
        }
        for (const member of members) {
          const link = member.unifiedVideoLink;
          if (remove) {
            if (!link || link.unifiedVideoId === destination) continue;
            const deleted = await tx.unifiedVideoLink.deleteMany({
              where: { id: link.id, unifiedVideoId: link.unifiedVideoId, manualOverride: false },
            });
            if (deleted.count !== 1) throw new Error("Link changed during removal CAS");
            lostGroups.add(link.unifiedVideoId);
            linksRemoved++;
          } else if (!link) {
            await tx.unifiedVideoLink.create({
              data: { platformPostId: member.id, unifiedVideoId: groupId!, manualOverride: false },
            });
            if (removedPosts.has(member.id)) {
              linksMoved++;
              linksRemoved--; // Completed move, rather than a post left unlinked.
            } else linksCreated++;
          }
        }
        return { groupsCreated, linksCreated, linksMoved, linksRemoved, lostGroups };
      });
  }

  function record(result: NonNullable<Awaited<ReturnType<typeof writeTarget>>>) {
    counters.groupsCreated += result.groupsCreated;
    counters.linksCreated += result.linksCreated;
    counters.linksMoved += result.linksMoved;
    counters.linksRemoved += result.linksRemoved;
    for (const id of result.lostGroups) lost.add(id);
  }
  function stale(id: string) {
    counters.skippedStale++;
    console.log(`[match-plan] user=${userId} stale=${id}`);
  }

  const work = targets.filter(({ ids }) => ids.some((id) => changed.has(id)) && !frozen(ids))
    .sort((a, b) => Math.max(...b.ids.map((id) => posts.get(id)?.postedAt ?? 0))
      - Math.max(...a.ids.map((id) => posts.get(id)?.postedAt ?? 0))
      || (a.ids[0] < b.ids[0] ? -1 : a.ids[0] > b.ids[0] ? 1 : 0));
  const standalone = [...changed].filter((id) => !clustered.has(id) && !frozen([id])).sort();
  // Select the cap before phase one: a capped cluster keeps every link.
  const active = work.slice(0, maxClusters);
  for (const { ids } of work.slice(maxClusters)) {
    counters.capped++;
    console.log(`[match-plan] user=${userId} capped=${ids[0]}`);
  }

  async function detach(ids: string[], destination: string | null) {
    const leaving = ids.filter((id) => {
      const current = posts.get(id)?.groupId;
      return current && current !== destination;
    });
    if (!leaving.length) return;
    try {
      // Validate the whole cluster, then detach all its leaving members in
      // one transaction. A sibling's failed CAS rolls every removal back.
      const result = await writeTarget(ids, destination, true);
      if (!result) { for (const id of ids) failedRemovals.add(id); return; }
      record(result);
      for (const id of leaving) {
        const original = posts.get(id)!.groupId!;
        const members = losses.get(original) ?? new Set<string>();
        members.add(id);
        losses.set(original, members);
        expectedGroups.set(id, null);
        removedPosts.add(id);
      }
    } catch (error) {
      for (const id of ids) failedRemovals.add(id);
      console.error(`[match-plan] user=${userId} removal-stale=${ids[0]}`, error);
    }
  }

  async function compensate(ids: string[]) {
    for (const id of ids.filter((id) => removedPosts.has(id)).sort()) {
      const original = posts.get(id)!.groupId!;
      try {
        // Each restore commits independently. A P2002 for one member must not
        // abort its siblings, and each sibling rechecks the latest membership.
        const restored = await prisma.$transaction(async (tx) => {
          const held = await tx.$queryRaw<{ id: string; userId: string }[]>`
            SELECT "id", "userId" FROM "UnifiedVideo"
            WHERE "id" = ${original} ORDER BY "id" FOR UPDATE
          `;
          if (held.length !== 1 || held[0].userId !== userId) return false;
          await tx.$queryRaw`
            SELECT "id" FROM "PlatformPost"
            WHERE "id" = ANY(${[id]}) ORDER BY "id" FOR NO KEY UPDATE
          `;
          const group = await tx.unifiedVideo.findUnique({
            where: { id: original },
            select: { label: true, videoId: true, links: { select: {
              platformPostId: true, manualOverride: true,
              platformPost: { select: { ...flags, platform: true,
                connectedAccount: { select: { platform: true, campaignId: true } },
              } },
            } } },
          });
          if (!group || group.label
            || group.links.some((l) => l.manualOverride || locked(l.platformPost))) return false;
          const expected = new Set(input.posts.filter((p) => p.groupId === original && !removedPosts.has(p.id)).map((p) => p.id));
          const live = group.links.filter((l) => !(l.platformPost.platform === "FACEBOOK"
            && l.platformPost.connectedAccount.platform === "INSTAGRAM"));
          if (live.length !== expected.size || live.some((l) => !expected.has(l.platformPostId))) return false;
          const [member] = await tx.platformPost.findMany({
            where: { id: { in: [id] }, connectedAccount: { userId } },
            select: { id: true, ...flags, unifiedVideoLink: true, connectedAccount: { select: { campaignId: true } } },
          });
          // CAS: never overwrite a concurrent relink or a newly protected post.
          if (!member || member.unifiedVideoLink || locked(member)) return false;
          if (!oneBucket([member.connectedAccount.campaignId,
            ...group.links.map((l) => l.platformPost.connectedAccount.campaignId)])) return false;
          const restoredIds = [id, ...group.links.map((l) => l.platformPostId)];
          const exclusions = await tx.matchExclusion.findMany({
            where: { userId, platformPostIdA: { in: restoredIds }, platformPostIdB: { in: restoredIds } },
            select: { platformPostIdA: true, platformPostIdB: true },
          });
          if (exclusions.length) return false;
          await tx.unifiedVideoLink.create({ data: {
            platformPostId: id, unifiedVideoId: original, manualOverride: false,
          } });
          return true;
        });
        if (restored) {
          expectedGroups.set(id, original);
          removedPosts.delete(id);
          counters.linksRemoved--;
        }
      } catch (error) {
        console.error(`[match-plan] user=${userId} compensation-stale=${id}`, error);
        if (typeof error === "object" && error !== null && "code" in error && error.code === "P2002") {
          // A competing restore can win the unique link. Read after rollback:
          // a uniqueness error alone does not prove the post is linked.
          try {
            const [member] = await prisma.platformPost.findMany({
              where: { id: { in: [id] }, connectedAccount: { userId } },
              select: { unifiedVideoLink: { select: { unifiedVideoId: true } } },
            });
            const current = member?.unifiedVideoLink?.unifiedVideoId;
            if (current) {
              counters.linksRemoved--;
              expectedGroups.set(id, current);
              if (current === original) removedPosts.delete(id);
            }
          } catch (readError) {
            console.error(`[match-plan] user=${userId} compensation-read-error=${id}`, readError);
          }
        }
      }
    }
  }

  for (const { ids, destination } of active) await detach(ids, destination);
  for (const id of standalone) await detach([id], null);

  // Phase two: no target may absorb leftovers from a skipped sibling.
  for (const { ids, destination } of active) {
    if (ids.some((id) => failedRemovals.has(id))) {
      stale(ids[0]);
      await compensate(ids);
      continue;
    }
    try {
      const result = await writeTarget(ids, destination, false);
      if (!result) {
        stale(ids[0]);
        await compensate(ids);
        continue;
      }
      record(result);
      counters.clustersApplied++;
      for (const id of ids) appliedPosts.add(id);
    } catch (error) {
      // Includes P2002: the whole attach rolled back; restore original links.
      counters.skippedStale++;
      console.error(`[match-plan] user=${userId} stale=${ids[0]}`, error);
      await compensate(ids);
    }
  }
  for (const id of standalone) {
    if (failedRemovals.has(id)) stale(id);
    else if (removedPosts.has(id)) {
      counters.clustersApplied++;
      appliedPosts.add(id);
    }
  }

  // Wait until all targets are written: an apparent singleton can still be
  // the destination of a later target. Count ALL DB links, including crossposts.
  // Include leftovers from earlier interrupted runs, even outside the window.
  const leftovers = await prisma.unifiedVideo.findMany({
    where: {
      userId, label: null, videoId: null,
      links: { none: { OR: [
        { manualOverride: true },
        { platformPost: { OR: [
          { scheduledPostTargetId: { not: null } },
          { manualEarningsOverride: { not: null } },
          { excludeFromEarnings: true },
          { markedIrrelevantAt: { not: null } },
        ] } },
      ] } },
    },
    select: { id: true, _count: { select: { links: true } } },
  });
  for (const group of leftovers) if (group._count.links < 2 && !losses.has(group.id)) lost.add(group.id);
  for (const id of [...lost].sort()) {
    if ([...(losses.get(id) ?? [])].some((postId) => !appliedPosts.has(postId))) continue;
    try {
      const removed = await prisma.$transaction(async (tx) => {
        const held = await tx.$queryRaw<{ id: string; userId: string }[]>`
          SELECT "id", "userId" FROM "UnifiedVideo" WHERE "id" = ${id} FOR UPDATE
        `;
        if (held.length !== 1 || held[0].userId !== userId) return null;
        const group = await tx.unifiedVideo.findUnique({
          where: { id },
          select: { label: true, videoId: true, links: { select: { manualOverride: true, platformPost: { select: { ...flags, platform: true, connectedAccount: { select: { platform: true } } } } } } },
        });
        if (!group || group.label || group.videoId
          || group.links.some((l) => l.manualOverride || locked(l.platformPost)
            // Unscheduled crossposts have no reliable IG parent relation.
            // Preserve them rather than cascade-delete an orphaned partner.
            || (l.platformPost.platform === "FACEBOOK" && l.platformPost.connectedAccount.platform === "INSTAGRAM"))) return null;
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
