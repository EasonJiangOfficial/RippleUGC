/**
 * The SINGLE source of truth for a member completing a roadmap step — called by
 * BOTH the manual check route AND the lesson auto-complete path, so completion
 * behaves identically however it's triggered.
 *
 * Guarantees (Codex review of the plan):
 *  - WRITE-ONCE: completedAt is set only if currently null, so the "completion
 *    event" is stable and emails never re-fire on a re-check / watch re-ping.
 *  - ATOMIC: the progress write AND all email enqueues happen in ONE transaction,
 *    so a crash can't persist the completion yet lose the notification.
 *  - PUBLISHED-gated: a draft roadmap has no member-visible progress, so no write.
 *
 * On a NEW completion it enqueues INSTANT emails: the member (encouragement) +
 * every manager recipient (the community owner is always alerted; team members
 * who opted in via roadmapAlertsEnabled). If it was the member's LAST remaining
 * step, it also enqueues the 100% celebration (member) + a manager 100% email.
 * messageKeys are recipient-suffixed (EmailOutbox.messageKey is globally unique).
 */
import { prisma } from "@/lib/prisma";
import { Prisma } from "@prisma/client";
import { normaliseEmail } from "@/lib/email/outbox";
import {
  buildStepCompletedClient,
  buildStepCompletedManager,
  buildRoadmapCompletedClient,
  buildRoadmapCompletedManager,
} from "@/lib/email/roadmap";

/** Bound the manager fan-out per completion (defensive — communities have few staff). */
const MAX_MANAGER_RECIPIENTS = 25;

export interface CompletionResult {
  /** True only when THIS call transitioned the step from not-done → done. */
  newlyCompleted: boolean;
  /** True when this completion finished the member's WHOLE roadmap. */
  is100: boolean;
}

/** Insert a PENDING outbox row within a tx; idempotent on messageKey. */
async function enqueueInTx(
  tx: Prisma.TransactionClient,
  input: { messageKey: string; to: string; subject: string; html: string },
): Promise<void> {
  const existing = await tx.emailOutbox.findUnique({
    where: { messageKey: input.messageKey },
    select: { id: true },
  });
  if (existing) return;
  await tx.emailOutbox.create({
    data: {
      messageKey: input.messageKey,
      to: input.to,
      subject: input.subject,
      htmlBody: input.html,
      status: "PENDING",
      attempts: [] as unknown as Prisma.InputJsonValue,
    },
  });
}

export async function recordRoadmapCompletion(
  stepId: string,
  memberId: string,
  now: Date = new Date(),
): Promise<CompletionResult> {
  return prisma.$transaction(async (tx) => {
    const step = await tx.roadmapStep.findUnique({
      where: { id: stepId },
      select: {
        id: true,
        title: true,
        roadmapId: true,
        roadmap: { select: { brandId: true, published: true } },
      },
    });
    if (!step || !step.roadmap.published) {
      return { newlyCompleted: false, is100: false };
    }

    // Write-once: a step already done never re-fires.
    const existing = await tx.roadmapStepProgress.findUnique({
      where: { stepId_userId: { stepId, userId: memberId } },
      select: { completedAt: true },
    });
    if (existing?.completedAt) return { newlyCompleted: false, is100: false };

    await tx.roadmapStepProgress.upsert({
      where: { stepId_userId: { stepId, userId: memberId } },
      update: { completedAt: now },
      create: { stepId, userId: memberId, completedAt: now },
    });

    // Did this finish the WHOLE roadmap for this member?
    const [totalSteps, doneSteps] = await Promise.all([
      tx.roadmapStep.count({ where: { roadmapId: step.roadmapId } }),
      tx.roadmapStepProgress.count({
        where: {
          step: { roadmapId: step.roadmapId },
          userId: memberId,
          completedAt: { not: null },
        },
      }),
    ]);
    const is100 = totalSteps > 0 && doneSteps >= totalSteps;

    const brandId = step.roadmap.brandId;
    const [member, owner, teamMembers] = await Promise.all([
      tx.user.findUnique({ where: { id: memberId }, select: { email: true, name: true } }),
      tx.user.findUnique({
        where: { id: brandId },
        select: { email: true, name: true, brandName: true },
      }),
      tx.brandTeamMember.findMany({
        where: { brandId, roadmapAlertsEnabled: true },
        select: { user: { select: { email: true } } },
        take: MAX_MANAGER_RECIPIENTS,
      }),
    ]);
    const communityName = owner?.brandName ?? owner?.name ?? "your community";
    const leaderName = owner?.name ?? null;

    // Manager recipients: the owner (always) + opted-in team members, deduped
    // + capped.
    const managerEmails = Array.from(
      new Set(
        [owner?.email, ...teamMembers.map((t) => t.user.email)]
          .filter((e): e is string => !!e)
          .map(normaliseEmail),
      ),
    ).slice(0, MAX_MANAGER_RECIPIENTS);

    const iso = now.toISOString();
    const memberName = member?.name ?? null;

    // ── Per-step completion ──────────────────────────────────────────────────
    if (member?.email) {
      const tpl = buildStepCompletedClient({ memberName, stepTitle: step.title, communityName });
      await enqueueInTx(tx, {
        messageKey: `roadmap-step-done:${stepId}:${memberId}:${iso}:${normaliseEmail(member.email)}`,
        to: member.email,
        subject: tpl.subject,
        html: tpl.html,
      });
    }
    for (const email of managerEmails) {
      const tpl = buildStepCompletedManager({ memberName, stepTitle: step.title, communityName, leaderName });
      await enqueueInTx(tx, {
        messageKey: `roadmap-step-done:${stepId}:${memberId}:${iso}:${email}`,
        to: email,
        subject: tpl.subject,
        html: tpl.html,
      });
    }

    // ── 100% celebration ─────────────────────────────────────────────────────
    if (is100) {
      if (member?.email) {
        const tpl = buildRoadmapCompletedClient({ memberName, communityName });
        await enqueueInTx(tx, {
          messageKey: `roadmap-complete:${brandId}:${memberId}:${iso}:${normaliseEmail(member.email)}`,
          to: member.email,
          subject: tpl.subject,
          html: tpl.html,
        });
      }
      for (const email of managerEmails) {
        const tpl = buildRoadmapCompletedManager({ memberName, communityName, leaderName });
        await enqueueInTx(tx, {
          messageKey: `roadmap-complete:${brandId}:${memberId}:${iso}:${email}`,
          to: email,
          subject: tpl.subject,
          html: tpl.html,
        });
      }
    }

    return { newlyCompleted: true, is100 };
  });
}
