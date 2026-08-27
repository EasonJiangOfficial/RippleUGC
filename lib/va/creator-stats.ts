/**
 * Per-creator stats for a VA's assigned creator page.
 *
 * MONEY-FREE: account/post counts only.
 *
 * TOMBSTONE (2026-08-26): this also returned `warmupTodayDone` /
 * `warmupTodayTotal`, counted off `prisma.warmupTask` for the current
 * `warmupDayIndex()`. Both were the in-app warmup product's daily VA checklist
 * and went with it; what is left — how many accounts the creator has connected
 * and how many posts they have coming up — is ROSTER data the VA seat needs to
 * manage its assigned creators, and is unrelated to warming.
 * See lib/posts/warmup-gate.ts.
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
  _vaUserId: string,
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
