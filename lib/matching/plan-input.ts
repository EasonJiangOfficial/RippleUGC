import type { Prisma, PrismaClient } from "@prisma/client";
import { PLAN_WINDOW_DAYS, type PlanInput, type PlanPost } from "./plan-groups";

const VIDEO_TYPES = ["VIDEO", "REELS", "REEL"];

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

export type LoadedRow = Prisma.PlatformPostGetPayload<{ select: typeof select }>;

/** Shared read-only snapshot for the dry run and the runtime writer. */
export async function loadPlanInput(
  db: Prisma.TransactionClient | PrismaClient,
  userId: string,
  now: Date,
): Promise<{ input: PlanInput; rows: Map<string, LoadedRow>; groupsNow: number }> {
  const since = new Date(now.getTime() - PLAN_WINDOW_DAYS * 24 * 60 * 60 * 1000);
  const recent = await db.platformPost.findMany({
    where: {
      connectedAccount: { userId },
      mediaType: { in: VIDEO_TYPES },
      postedAt: { gte: since },
      scheduledPostTargetId: null,
      facebookCrosspostTargetId: null,
    },
    orderBy: { id: "asc" },
    select,
  });
  // Every group touching the window is loaded whole.
  const groupIds = [...new Set(recent.map((p) => p.unifiedVideoLink?.unifiedVideoId).filter((id): id is string => !!id))];
  const outside = groupIds.length
    ? await db.platformPost.findMany({
        where: { unifiedVideoLink: { unifiedVideoId: { in: groupIds } }, id: { notIn: recent.map((p) => p.id) } },
        orderBy: { id: "asc" },
        select,
      })
    : [];
  const all = [...recent, ...outside].filter(
    (p) => !(p.platform === "FACEBOOK" && p.connectedAccount.platform === "INSTAGRAM"),
  );
  const groups = await db.unifiedVideo.findMany({
    where: { id: { in: groupIds } },
    orderBy: { id: "asc" },
    select: { id: true, label: true, videoId: true },
  });
  const exclusions = await db.matchExclusion.findMany({
    where: { userId },
    orderBy: { id: "asc" },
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
    locked: p.scheduledPostTargetId !== null || p.manualEarningsOverride !== null || p.excludeFromEarnings || p.markedIrrelevantAt !== null,
  }));
  return {
    input: {
      posts,
      groups: groups.map((g) => ({ id: g.id, closed: !!g.label || manualGroups.has(g.id), keepMembers: !!g.videoId })),
      exclusions: exclusions.map((e) => [e.platformPostIdA, e.platformPostIdB] as const),
      now: now.getTime(),
    },
    groupsNow: groupIds.length,
    rows: new Map(all.map((p) => [p.id, p])),
  };
}
