/**
 * Daily community-roadmap reminder cron.
 *
 * For every PUBLISHED roadmap × each member, derives each step's due date
 * (joinedAt + dueDayOffset) and sends:
 *  - member due-day reminder  (due today, not done, not yet reminded)
 *  - member overdue nudge     (past due, not done, not yet nudged) — ONE nudge
 *  - leader daily digest       (completions in the last day + newly-overdue)
 *
 * Idempotent twice over: the per-progress bookkeeping fields
 * (dueReminderSentAt/overdueSentAt) gate re-sends, and enqueueEmail dedupes on
 * messageKey — so a retry or an hourly cadence never double-sends. Registered in
 * worker/index.ts. Pure-logic decisions are extracted to lib/community/roadmap.
 */
import { prisma } from "@/lib/prisma";
import { enqueueEmail } from "@/lib/email/outbox";
import { dueDateFor, stepAbsDueOffset } from "@/lib/community/roadmap";
import {
  buildMemberDueReminder,
  buildMemberOverdue,
  buildLeaderDigest,
} from "@/lib/email/roadmap";

export const ROADMAP_EMAILS_PER_RUN_CAP = 500;

export interface RoadmapReminderSummary {
  memberEmails: number;
  leaderDigests: number;
}

const dayIndex = (d: Date): number => Math.floor(d.getTime() / 86_400_000);
const isoDate = (d: Date): string => d.toISOString().slice(0, 10);

export async function runRoadmapReminderEmails(
  now: Date = new Date(),
): Promise<RoadmapReminderSummary> {
  const todayDay = dayIndex(now);
  const oneDayAgo = now.getTime() - 86_400_000;
  let memberEmails = 0;
  let leaderDigests = 0;

  const roadmaps = await prisma.roadmap.findMany({
    where: { published: true },
    select: {
      brandId: true,
      steps: { select: { id: true, title: true, week: true, dueDayOffset: true } },
    },
  });

  for (const roadmap of roadmaps) {
    if (roadmap.steps.length === 0) continue;
    if (memberEmails >= ROADMAP_EMAILS_PER_RUN_CAP) break;

    const leader = await prisma.user.findUnique({
      where: { id: roadmap.brandId },
      select: { email: true, name: true, brandName: true },
    });
    if (!leader?.email) continue;
    const communityName = leader.brandName ?? leader.name ?? "your community";

    const members = await prisma.brandMembership.findMany({
      where: { brandId: roadmap.brandId },
      select: {
        creatorId: true,
        joinedAt: true,
        creator: { select: { email: true, name: true } },
      },
    });
    if (members.length === 0) continue;

    // Batch-load all progress for these steps × members.
    const stepIds = roadmap.steps.map((s) => s.id);
    const memberIds = members.map((m) => m.creatorId);
    const progressRows = await prisma.roadmapStepProgress.findMany({
      where: { stepId: { in: stepIds }, userId: { in: memberIds } },
    });
    const progress = new Map(progressRows.map((p) => [`${p.stepId}:${p.userId}`, p]));

    const completions: { memberName: string | null; stepTitle: string }[] = [];
    const overdue: { memberName: string | null; stepTitle: string; dueDate: Date }[] = [];

    for (const member of members) {
      const email = member.creator.email;
      if (!email) continue;

      for (const step of roadmap.steps) {
        if (memberEmails >= ROADMAP_EMAILS_PER_RUN_CAP) break;
        const prog = progress.get(`${step.id}:${member.creatorId}`);
        const due = dueDateFor(member.joinedAt, stepAbsDueOffset(step));
        const dueDay = dayIndex(due);

        if (prog?.completedAt) {
          if (prog.completedAt.getTime() >= oneDayAgo) {
            completions.push({ memberName: member.creator.name, stepTitle: step.title });
          }
          continue;
        }

        if (dueDay === todayDay && !prog?.dueReminderSentAt) {
          const { subject, html } = buildMemberDueReminder({
            memberName: member.creator.name,
            stepTitle: step.title,
            communityName,
            dueDate: due,
          });
          await enqueueEmail({
            messageKey: `roadmap-due:${step.id}:${member.creatorId}`,
            to: email,
            subject,
            html,
          });
          await stamp(step.id, member.creatorId, { dueReminderSentAt: now });
          memberEmails++;
        } else if (dueDay < todayDay && !prog?.overdueSentAt) {
          const { subject, html } = buildMemberOverdue({
            memberName: member.creator.name,
            stepTitle: step.title,
            communityName,
            dueDate: due,
          });
          await enqueueEmail({
            messageKey: `roadmap-overdue:${step.id}:${member.creatorId}`,
            to: email,
            subject,
            html,
          });
          await stamp(step.id, member.creatorId, {
            overdueSentAt: now,
            // Backfill the due reminder stamp if we skipped straight to overdue.
            dueReminderSentAt: prog?.dueReminderSentAt ?? now,
          });
          overdue.push({ memberName: member.creator.name, stepTitle: step.title, dueDate: due });
          memberEmails++;
        }
      }
    }

    if (completions.length || overdue.length) {
      const { subject, html } = buildLeaderDigest({
        leaderName: leader.name,
        communityName,
        completions,
        overdue,
      });
      await enqueueEmail({
        // One digest per community per day (idempotent on date).
        messageKey: `roadmap-digest:${roadmap.brandId}:${isoDate(now)}`,
        to: leader.email,
        subject,
        html,
      });
      leaderDigests++;
    }
  }

  return { memberEmails, leaderDigests };
}

/** Upsert the per-member-per-step notification bookkeeping. */
async function stamp(
  stepId: string,
  userId: string,
  data: { dueReminderSentAt?: Date; overdueSentAt?: Date },
): Promise<void> {
  await prisma.roadmapStepProgress.upsert({
    where: { stepId_userId: { stepId, userId } },
    update: data,
    create: { stepId, userId, ...data },
  });
}
