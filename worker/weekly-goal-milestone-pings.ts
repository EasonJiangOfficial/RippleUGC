import { prisma } from "@/lib/prisma";
import { planMilestonePing, type GoalMilestone } from "@/lib/community/goal-milestones";
import { notifyWeeklyGoalMilestone } from "@/lib/notification-service";

const PING_COLUMNS = {
  start: "startPingSentAt",
  halfway: "halfwayPingSentAt",
  "day-before": "dayBeforePingSentAt",
} as const satisfies Record<GoalMilestone, string>;

export async function runWeeklyGoalMilestonePings(
  now: Date = new Date(),
  { cap = 1000 }: { cap?: number } = {},
): Promise<{ sent: number }> {
  // ponytail: one 1000-row page per run, ordered by dueDate; page by id if live assigned goals ever exceed it.
  const goals = await prisma.weeklyGoal.findMany({
    where: {
      completedAt: null,
      brandId: { not: null },
      brand: { todosAndWeeklyGoalsEnabled: { not: false } },
      dueDate: { gte: new Date(now.getTime() - 86_400_000) },
      OR: [{ startPingSentAt: null }, { halfwayPingSentAt: null }, { dayBeforePingSentAt: null }],
    },
    select: {
      id: true, creatorId: true, brandId: true, title: true,
      brand: { select: { brandName: true, name: true } },
      createdAt: true, weekStartDate: true, dueDate: true,
      startPingSentAt: true, halfwayPingSentAt: true, dayBeforePingSentAt: true,
    },
    take: cap,
    orderBy: { dueDate: "asc" },
  });

  const memberships = await prisma.brandMembership.findMany({
    where: {
      brandId: { in: [...new Set(goals.flatMap(goal => goal.brandId ? [goal.brandId] : []))] },
      creatorId: { in: [...new Set(goals.map(goal => goal.creatorId))] },
    },
    select: { brandId: true, creatorId: true },
  });
  const memberPairs = new Set(memberships.map(m => JSON.stringify([m.brandId, m.creatorId])));

  let sent = 0;
  for (const goal of goals) {
    if (!memberPairs.has(JSON.stringify([goal.brandId, goal.creatorId]))) continue;
    try {
      const plan = planMilestonePing(goal, {
        start: goal.startPingSentAt,
        halfway: goal.halfwayPingSentAt,
        dayBefore: goal.dayBeforePingSentAt,
      }, now);
      if (plan.stamp.length === 0) continue;
      const unclaimed: Partial<Record<(typeof PING_COLUMNS)[GoalMilestone], null>> = {};
      const stamps: Partial<Record<(typeof PING_COLUMNS)[GoalMilestone], Date>> = {};
      for (const milestone of plan.stamp) {
        unclaimed[PING_COLUMNS[milestone]] = null;
        stamps[PING_COLUMNS[milestone]] = now;
      }
      // Claim before sending for at-most-once delivery under concurrent sweeps.
      // A crash after this claim and before delivery loses this ping; no retry.
      // The read dates guard the plan: a goal moved since the read matches 0 rows.
      const claim = await prisma.weeklyGoal.updateMany({
        where: {
          id: goal.id, completedAt: null,
          weekStartDate: goal.weekStartDate, dueDate: goal.dueDate,
          ...unclaimed,
        },
        data: stamps,
      });
      if (claim.count !== 1 || !plan.send) continue;
      const result = await notifyWeeklyGoalMilestone({
        userId: goal.creatorId,
        goalId: goal.id,
        milestone: plan.send,
        title: goal.title,
        dueDate: goal.dueDate,
        orgId: goal.brandId ?? undefined,
        orgName: goal.brand?.brandName ?? goal.brand?.name ?? "your team",
      });
      if (result.ok && !result.deduped) sent++;
    } catch (error) {
      console.error(`[weekly-goal-milestone-pings] goal=${goal.id} failed:`, error);
    }
  }
  return { sent };
}
