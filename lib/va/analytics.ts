import { prisma } from "@/lib/prisma";
import { warmupDayIndex } from "@/lib/va/warmup-queue";

const COMPLETED_STATUSES = ["DONE", "QA_PASSED"] as const;

export interface VaSelfPerformance {
  warmupCompleted: number;
  warmupTodayTotal: number;
  warmupTodayDone: number;
  assignedCreators: number;
}

export async function getVaSelfPerformance(
  vaUserId: string,
  creatorIds: string[],
  opts: { since?: Date } = {},
): Promise<VaSelfPerformance> {
  if (creatorIds.length === 0) {
    return {
      warmupCompleted: 0,
      warmupTodayTotal: 0,
      warmupTodayDone: 0,
      assignedCreators: 0,
    };
  }

  const day = warmupDayIndex();
  const sinceDay = opts.since ? warmupDayIndex(opts.since) : undefined;

  const [completedCount, todayTasks] = await Promise.all([
    prisma.warmupTask.count({
      where: {
        vaUserId,
        creatorUserId: { in: creatorIds },
        status: { in: [...COMPLETED_STATUSES] },
        ...(sinceDay != null ? { day: { gte: sinceDay } } : {}),
      },
    }),
    prisma.warmupTask.findMany({
      where: {
        vaUserId,
        day,
        creatorUserId: { in: creatorIds },
      },
      select: { status: true },
    }),
  ]);

  const warmupTodayDone = todayTasks.filter((t) =>
    (COMPLETED_STATUSES as readonly string[]).includes(t.status),
  ).length;

  return {
    warmupCompleted: completedCount,
    warmupTodayTotal: todayTasks.length,
    warmupTodayDone,
    assignedCreators: creatorIds.length,
  };
}
