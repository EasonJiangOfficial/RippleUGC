/**
 * Daily weekly-goal reminder sweep — runs in the SAME 14:00 UTC cron tick as
 * roadmap + creator-todo sweeps.
 */
import { prisma } from "@/lib/prisma";
import { enqueueEmail } from "@/lib/email/outbox";
import { notifyWeeklyGoalReminder } from "@/lib/notification-service";
import { buildWeeklyGoalDueReminder, buildWeeklyGoalOverdue } from "@/lib/email/weekly-goals";

export const WEEKLY_GOAL_EMAILS_PER_RUN_CAP = 500;

export interface WeeklyGoalReminderSummary {
  memberEmails: number;
}

const DAY_MS = 86_400_000;
const dayIndex = (d: Date): number => Math.floor(d.getTime() / DAY_MS);

export async function runWeeklyGoalReminders(
  now: Date = new Date(),
): Promise<WeeklyGoalReminderSummary> {
  const todayDay = dayIndex(now);
  const startOfTomorrow = new Date((todayDay + 1) * DAY_MS);
  let memberEmails = 0;

  // Skip goals whose ASSIGNING org switched the To-Dos + Weekly Goals MASTER
  // toggle off (owner, 2026-08-09) — "out of effect" includes sending, the same
  // way alertsEnabled stops the trend crons. A creator's OWN personal goals
  // (`brandId = null`) always keep their reminders: they belong to the creator,
  // not to any org. `{ not: false }` = fail open on a NULL/absent column.
  const goals = await prisma.weeklyGoal.findMany({
    where: {
      completedAt: null,
      dueDate: { lt: startOfTomorrow },
      OR: [
        { brandId: null },
        { brand: { todosAndWeeklyGoalsEnabled: { not: false } } },
      ],
    },
    select: {
      id: true,
      creatorId: true,
      // The ASSIGNING org — threaded to `notifyWeeklyGoalReminder` as `orgId`
      // so the Discord auto-ping can resolve which org's connection to use.
      // Without it `autoPingCreatorAlert` fail-safes to 0 on its first line and
      // the leader's "ping weekly goals" toggle can never fire, while every
      // sibling alert type (to-do, roadmap, campaign changes) works. `null` for
      // a creator's OWN personal goal, which belongs to no org.
      brandId: true,
      title: true,
      dueDate: true,
      dueReminderSentAt: true,
      overdueSentAt: true,
      creator: { select: { email: true, name: true } },
    },
  });
  if (goals.length === 0) return { memberEmails: 0 };

  for (const goal of goals) {
    if (memberEmails >= WEEKLY_GOAL_EMAILS_PER_RUN_CAP) break;
    const email = goal.creator.email;
    if (!email) continue;
    const dueDay = dayIndex(goal.dueDate);

    if (dueDay === todayDay && !goal.dueReminderSentAt) {
      const { subject, html } = buildWeeklyGoalDueReminder({
        memberName: goal.creator.name,
        title: goal.title,
        dueDate: goal.dueDate,
      });
      await enqueueEmail({ messageKey: `weeklygoal-due:${goal.id}:${dueDay}`, to: email, subject, html });
      await prisma.weeklyGoal.update({ where: { id: goal.id }, data: { dueReminderSentAt: now } });
      await notifyWeeklyGoalReminder({ userId: goal.creatorId, goalId: goal.id, dueDay, title: goal.title, overdue: false, orgId: goal.brandId ?? undefined });
      memberEmails++;
    } else if (dueDay < todayDay && !goal.overdueSentAt) {
      const { subject, html } = buildWeeklyGoalOverdue({
        memberName: goal.creator.name,
        title: goal.title,
        dueDate: goal.dueDate,
      });
      await enqueueEmail({ messageKey: `weeklygoal-overdue:${goal.id}:${dueDay}`, to: email, subject, html });
      await prisma.weeklyGoal.update({
        where: { id: goal.id },
        data: { overdueSentAt: now, dueReminderSentAt: goal.dueReminderSentAt ?? now },
      });
      await notifyWeeklyGoalReminder({ userId: goal.creatorId, goalId: goal.id, dueDay, title: goal.title, overdue: true, orgId: goal.brandId ?? undefined });
      memberEmails++;
    }
  }

  return { memberEmails };
}
