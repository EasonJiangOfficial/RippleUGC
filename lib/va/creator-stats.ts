/**
 * Per-creator stats for a VA's assigned creator page.
 * MONEY-FREE: warmup counts + account/post counts only.
 */
import { prisma } from "@/lib/prisma";
import { startOfDay } from "date-fns";
import { warmupDayIndex } from "@/lib/va/warmup-queue";

const COMPLETED_STATUSES = ["DONE", "QA_PASSED"] as const;
const UPCOMING_STATUSES = [
  "SCHEDULED",
  "PENDING_APPROVAL",
  "PUBLISHING",
] as const;

export interface VaCreatorStats {
  warmupTodayDone: number;
  warmupTodayTotal: number;
  connectedAccounts: number;
  upcomingPosts: number;
}

export async function getVaCreatorStats(
  vaUserId: string,
  creatorUserId: string,
): Promise<VaCreatorStats> {
  const day = warmupDayIndex();
  const todayStart = startOfDay(new Date());

  const [todayTasks, connectedAccounts, upcomingPosts] = await Promise.all([
    prisma.warmupTask.findMany({
      where: { vaUserId, day, creatorUserId },
      select: { status: true },
    }),
    prisma.connectedAccount.count({
      where: { userId: creatorUserId },
    }),
    prisma.scheduledPost.count({
      where: {
        userId: creatorUserId,
        scheduledAt: { gte: todayStart },
        status: { in: [...UPCOMING_STATUSES] },
      },
    }),
  ]);

  const warmupTodayDone = todayTasks.filter((t) =>
    (COMPLETED_STATUSES as readonly string[]).includes(t.status),
  ).length;

  return {
    warmupTodayDone,
    warmupTodayTotal: todayTasks.length,
    connectedAccounts,
    upcomingPosts,
  };
}
