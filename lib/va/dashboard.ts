/**
 * VA workspace dashboard — warmup overview, trends, per-creator breakdown,
 * today's queue, and recent activity.
 *
 * MONEY-FREE: warmup task counts/timestamps only.
 */
import { prisma } from "@/lib/prisma";
import { startOfDay } from "date-fns";
import {
  getVaSelfPerformance,
  type VaSelfPerformance,
} from "@/lib/va/analytics";
import { warmupDayIndex } from "@/lib/va/warmup-queue";
import { dayKeysInWindow, toDateKey } from "@/lib/workspace/date-keys";
import type { WorkspacePeriod } from "@/lib/workspace/period";

const COMPLETED_STATUSES = ["DONE", "QA_PASSED"] as const;
const UPCOMING_STATUSES = [
  "SCHEDULED",
  "PENDING_APPROVAL",
  "PUBLISHING",
] as const;

export interface VaDashboardOpts {
  since: Date;
  period: WorkspacePeriod;
}

export interface VaTrendPoint {
  date: string;
  count: number;
}

export interface VaCreatorStats {
  userId: string;
  name: string | null;
  email: string;
  warmupsDone: number;
  todayPending: number;
}

export interface VaTodayQueue {
  pending: number;
  claimed: number;
  total: number;
}

export interface VaRecentActivity {
  id: string;
  status: string;
  completedAt: Date;
  creatorName: string | null;
  platform: string;
  username: string;
}

export interface VaDashboard {
  period: WorkspacePeriod;
  overview: VaSelfPerformance;
  trend: VaTrendPoint[];
  byCreator: VaCreatorStats[];
  todayQueue: VaTodayQueue;
  upcomingPosts: number;
  recentActivity: VaRecentActivity[];
}

/** Pure daily bucketing for warmup completions — testable without Prisma. */
export function groupWarmupCompletionsByDay(
  rows: readonly { completedAt: Date | null }[],
  dayKeys: readonly string[],
): VaTrendPoint[] {
  const counts = new Map<string, number>();
  for (const key of dayKeys) counts.set(key, 0);
  for (const row of rows) {
    if (!row.completedAt) continue;
    const key = toDateKey(row.completedAt);
    if (!counts.has(key)) continue;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return dayKeys.map((date) => ({ date, count: counts.get(date) ?? 0 }));
}

export async function getVaDashboard(
  vaUserId: string,
  creatorUserIds: string[],
  opts: VaDashboardOpts,
): Promise<VaDashboard> {
  const { since, period } = opts;

  if (creatorUserIds.length === 0) {
    return {
      period,
      overview: await getVaSelfPerformance(vaUserId, [], { since }),
      trend: [],
      byCreator: [],
      todayQueue: { pending: 0, claimed: 0, total: 0 },
      upcomingPosts: 0,
      recentActivity: [],
    };
  }

  const day = warmupDayIndex();
  const sinceDay = warmupDayIndex(since);
  const dayKeys = dayKeysInWindow(since);
  const todayStart = startOfDay(new Date());

  const [
    overview,
    completedForTrend,
    completedInPeriod,
    todayTasks,
    upcomingPosts,
    recentRows,
    creators,
  ] = await Promise.all([
    getVaSelfPerformance(vaUserId, creatorUserIds, { since }),
    prisma.warmupTask.findMany({
      where: {
        vaUserId,
        creatorUserId: { in: creatorUserIds },
        status: { in: [...COMPLETED_STATUSES] },
        completedAt: { gte: since },
      },
      select: { completedAt: true },
    }),
    prisma.warmupTask.findMany({
      where: {
        vaUserId,
        creatorUserId: { in: creatorUserIds },
        status: { in: [...COMPLETED_STATUSES] },
        day: { gte: sinceDay },
      },
      select: { creatorUserId: true },
    }),
    prisma.warmupTask.findMany({
      where: {
        vaUserId,
        day,
        creatorUserId: { in: creatorUserIds },
      },
      select: { status: true, creatorUserId: true },
    }),
    prisma.scheduledPost.count({
      where: {
        userId: { in: creatorUserIds },
        scheduledAt: { gte: todayStart },
        status: { in: [...UPCOMING_STATUSES] },
      },
    }),
    prisma.warmupTask.findMany({
      where: {
        vaUserId,
        creatorUserId: { in: creatorUserIds },
        status: { in: [...COMPLETED_STATUSES] },
        completedAt: { not: null },
      },
      select: {
        id: true,
        status: true,
        completedAt: true,
        creator: { select: { name: true } },
        connectedAccount: { select: { platform: true, username: true } },
      },
      orderBy: { completedAt: "desc" },
      take: 10,
    }),
    prisma.user.findMany({
      where: { id: { in: creatorUserIds } },
      select: { id: true, name: true, email: true },
      orderBy: [{ name: "asc" }, { email: "asc" }],
    }),
  ]);

  const trend = groupWarmupCompletionsByDay(completedForTrend, dayKeys);

  const doneByCreator = new Map<string, number>();
  for (const task of completedInPeriod) {
    doneByCreator.set(
      task.creatorUserId,
      (doneByCreator.get(task.creatorUserId) ?? 0) + 1,
    );
  }

  const pendingByCreator = new Map<string, number>();
  for (const task of todayTasks) {
    if (task.status !== "PENDING" && task.status !== "CLAIMED") continue;
    pendingByCreator.set(
      task.creatorUserId,
      (pendingByCreator.get(task.creatorUserId) ?? 0) + 1,
    );
  }

  const byCreator: VaCreatorStats[] = creators.map((creator) => ({
    userId: creator.id,
    name: creator.name,
    email: creator.email,
    warmupsDone: doneByCreator.get(creator.id) ?? 0,
    todayPending: pendingByCreator.get(creator.id) ?? 0,
  }));

  const todayQueue: VaTodayQueue = {
    pending: todayTasks.filter((t) => t.status === "PENDING").length,
    claimed: todayTasks.filter((t) => t.status === "CLAIMED").length,
    total: todayTasks.length,
  };

  const recentActivity: VaRecentActivity[] = recentRows
    .filter(
      (r): r is typeof r & { completedAt: Date } => r.completedAt != null,
    )
    .map((r) => ({
      id: r.id,
      status: r.status,
      completedAt: r.completedAt,
      creatorName: r.creator.name,
      platform: r.connectedAccount.platform,
      username: r.connectedAccount.username,
    }));

  return {
    period,
    overview,
    trend,
    byCreator,
    todayQueue,
    upcomingPosts,
    recentActivity,
  };
}
