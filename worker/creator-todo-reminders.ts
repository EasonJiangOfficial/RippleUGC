/**
 * Daily personal-to-do reminder sweep — runs in the SAME 14:00 UTC cron tick as
 * the roadmap sweep (worker/index.ts), right after it.
 *
 * For every INCOMPLETE to-do that is due today or overdue, and whose creator is
 * still a member of the community:
 *   CLIENT (the creator, always on):
 *     - due-day reminder (due today, not yet reminded)
 *     - overdue nudge    (past due, not yet nudged) — ONE nudge
 *   MANAGER (owner always + BrandTeamMember.roadmapAlertsEnabled opt-ins):
 *     - overdue alert    (per to-do, deterministic recipient-suffixed key)
 *
 * Idempotency: client nudges gate on the to-do's own dueReminderSentAt /
 * overdueSentAt; the manager alert has no stamp — its deterministic key
 * (`creatortodo-mgr-overdue:{todoId}:{dueDay}:{email}`) makes the outbox row the
 * once-ever gate. All keys are suffixed with the to-do's dueDay so that MOVING a
 * to-do's deadline (the leader edits dueDate, which clears the client stamps)
 * produces fresh keys and re-fires reminders for the new date. Retro-spam: a
 * to-do CREATED already past its due date (the leader back-dated it) does NOT
 * alert managers — only to-dos that crossed their deadline AFTER creation
 * (dueDay >= createdAtDay) do.
 */
import { prisma } from "@/lib/prisma";
import { enqueueEmail } from "@/lib/email/outbox";
import { notifyTodoReminder } from "@/lib/notification-service";
import { resolveRoadmapManagers, type RoadmapManager } from "@/lib/community/roadmap-managers";
import {
  buildTodoDueReminder,
  buildTodoOverdue,
  buildTodoManagerOverdue,
} from "@/lib/email/creator-todos";

export const TODO_EMAILS_PER_RUN_CAP = 500;
export const TODO_MANAGER_EMAILS_PER_RUN_CAP = 500;
export const TODO_MANAGER_EMAILS_PER_COMMUNITY_CAP = 100;

export interface CreatorTodoReminderSummary {
  memberEmails: number;
  managerEmails: number;
}

const DAY_MS = 86_400_000;
const dayIndex = (d: Date): number => Math.floor(d.getTime() / DAY_MS);

export async function runCreatorTodoReminders(
  now: Date = new Date(),
): Promise<CreatorTodoReminderSummary> {
  const todayDay = dayIndex(now);
  const startOfTomorrow = new Date((todayDay + 1) * DAY_MS);
  let memberEmails = 0;
  let managerEmails = 0;

  // Incomplete to-dos due today or earlier, from orgs that still have the
  // To-Dos + Weekly Goals feature switched ON (owner, 2026-08-09 — the org-wide
  // MASTER toggle `User.todosAndWeeklyGoalsEnabled`). "Out of effect" has to
  // include SENDING, the same way `alertsEnabled` stops the trend crons and
  // `roadmapEnabled` stops the roadmap sweep: a member of a disabled org must
  // not keep getting nudges for a list they can no longer open, and their
  // manager must not keep getting overdue alerts about it. `{ not: false }` so
  // a NULL/absent column still sends (fail open, matching every other read of
  // this flag). No row is mutated for a skipped org, so re-enabling resumes the
  // sweep exactly where it left off.
  const todos = await prisma.creatorTodo.findMany({
    where: {
      completedAt: null,
      dueDate: { lt: startOfTomorrow },
      brand: { todosAndWeeklyGoalsEnabled: { not: false } },
    },
    select: {
      id: true,
      brandId: true,
      creatorId: true,
      title: true,
      dueDate: true,
      createdAt: true,
      dueReminderSentAt: true,
      overdueSentAt: true,
      creator: { select: { email: true, name: true } },
    },
  });
  if (todos.length === 0) return { memberEmails: 0, managerEmails: 0 };

  // Group by community so manager recipients resolve once per brand.
  const byBrand = new Map<string, typeof todos>();
  for (const t of todos) {
    const list = byBrand.get(t.brandId) ?? [];
    list.push(t);
    byBrand.set(t.brandId, list);
  }

  for (const [brandId, list] of byBrand) {
    if (
      memberEmails >= TODO_EMAILS_PER_RUN_CAP &&
      managerEmails >= TODO_MANAGER_EMAILS_PER_RUN_CAP
    ) {
      break;
    }

    // Only remind to-dos whose creator is STILL a member of this community.
    const memberRows = await prisma.brandMembership.findMany({
      where: { brandId, creatorId: { in: list.map((t) => t.creatorId) } },
      select: { creatorId: true },
    });
    const memberIds = new Set(memberRows.map((m) => m.creatorId));

    const { communityName, managers } = await resolveRoadmapManagers(prisma, brandId);
    let managerEmailsThisCommunity = 0;
    const managerBudgetLeft = () =>
      managers.length > 0 &&
      managerEmails < TODO_MANAGER_EMAILS_PER_RUN_CAP &&
      managerEmailsThisCommunity < TODO_MANAGER_EMAILS_PER_COMMUNITY_CAP;

    const fanOutManagerOverdue = async (todo: (typeof list)[number]) => {
      for (const m of managers as RoadmapManager[]) {
        if (!managerBudgetLeft()) break;
        const { subject, html } = buildTodoManagerOverdue({
          recipientName: m.name,
          memberName: todo.creator.name,
          title: todo.title,
          communityName,
          dueDate: todo.dueDate,
        });
        try {
          const { deduped } = await enqueueEmail({
            messageKey: `creatortodo-mgr-overdue:${todo.id}:${dayIndex(todo.dueDate)}:${m.norm}`,
            to: m.email,
            subject,
            html,
          });
          if (!deduped) {
            managerEmails++;
            managerEmailsThisCommunity++;
          }
        } catch (err) {
          console.error(
            `[creator-todo-sweep] manager enqueue failed (${todo.id}:${m.norm}):`,
            err instanceof Error ? err.message : err,
          );
        }
      }
    };

    for (const todo of list) {
      if (!memberIds.has(todo.creatorId)) continue;
      const email = todo.creator.email;
      const dueDay = dayIndex(todo.dueDate);

      // CLIENT nudges.
      if (email && memberEmails < TODO_EMAILS_PER_RUN_CAP) {
        if (dueDay === todayDay && !todo.dueReminderSentAt) {
          const { subject, html } = buildTodoDueReminder({
            memberName: todo.creator.name,
            title: todo.title,
            communityName,
            dueDate: todo.dueDate,
          });
          await enqueueEmail({ messageKey: `creatortodo-due:${todo.id}:${dueDay}`, to: email, subject, html });
          await prisma.creatorTodo.update({
            where: { id: todo.id },
            data: { dueReminderSentAt: now },
          });
          // Matching in-app inbox row (email already sent above → skipEmail).
          await notifyTodoReminder({
            userId: todo.creatorId,
            todoId: todo.id,
            dueDay,
            title: todo.title,
            overdue: false,
            orgId: brandId,
          });
          memberEmails++;
        } else if (dueDay < todayDay && !todo.overdueSentAt) {
          const { subject, html } = buildTodoOverdue({
            memberName: todo.creator.name,
            title: todo.title,
            communityName,
            dueDate: todo.dueDate,
          });
          await enqueueEmail({ messageKey: `creatortodo-overdue:${todo.id}:${dueDay}`, to: email, subject, html });
          await prisma.creatorTodo.update({
            where: { id: todo.id },
            data: { overdueSentAt: now, dueReminderSentAt: todo.dueReminderSentAt ?? now },
          });
          await notifyTodoReminder({
            userId: todo.creatorId,
            todoId: todo.id,
            dueDay,
            title: todo.title,
            overdue: true,
            orgId: brandId,
          });
          memberEmails++;
        }
      }

      // MANAGER overdue — only for to-dos that crossed due AFTER creation (no
      // back-dated retro-spam), one per (to-do, manager) via the deterministic key.
      if (dueDay < todayDay && dueDay >= dayIndex(todo.createdAt) && managerBudgetLeft()) {
        await fanOutManagerOverdue(todo);
      }
    }
  }

  return { memberEmails, managerEmails };
}
