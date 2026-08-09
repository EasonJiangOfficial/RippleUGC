/**
 * Per-creator stats for a VA's assigned creator page.
 * MONEY-FREE: account/post counts only.
 *
 * TOMBSTONE (2026-08-08): this also returned `warmupTodayDone` /
 * `warmupTodayTotal`, counted from that creator's daily `WarmupTask` rows for
 * the current UTC day index. The in-app warmup product was deleted.
 */
import { prisma } from "@/lib/prisma";
import { startOfDay } from "date-fns";

const UPCOMING_STATUSES = [
  "SCHEDULED",
  "PENDING_APPROVAL",
  "PUBLISHING",
] as const;

export interface VaCreatorStats {
  connectedAccounts: number;
  upcomingPosts: number;
}

export async function getVaCreatorStats(
  creatorUserId: string,
): Promise<VaCreatorStats> {
  const todayStart = startOfDay(new Date());

  const [connectedAccounts, upcomingPosts] = await Promise.all([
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

  return { connectedAccounts, upcomingPosts };
}
