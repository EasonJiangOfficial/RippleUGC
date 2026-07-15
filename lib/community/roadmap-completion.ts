/**
 * The SINGLE source of truth for a member completing a roadmap step — called by
 * BOTH the manual check route AND the lesson auto-complete path, so completion
 * behaves identically however it's triggered.
 *
 * Design (Codex + adversarial review of Phase C):
 *  - WRITE-ONCE: completedAt is set only if currently null, so the "completion
 *    event" is stable and emails never re-fire on a re-check / watch re-ping.
 *  - Progress is recorded EVEN for a draft roadmap (members can't see a draft,
 *    so it's invisible — but it's preserved for when the leader publishes).
 *    Emails are gated on `published`. (Without this, watching a lesson while its
 *    roadmap is a draft would PERMANENTLY lose that step's progress, because the
 *    watch-ping fires once and never retries after publish.)
 *  - ANY progress CLEARS the member's `roadmapInactiveAlertedAt` so the daily
 *    sweep can alert again on a future inactivity episode (D7). Fires from both
 *    completion paths because both funnel through here.
 *  - The progress write AND the email enqueues happen in ONE short transaction,
 *    but the emails go in via a SINGLE `emailOutbox.createMany({ skipDuplicates:
 *    true })` — i.e. `INSERT … ON CONFLICT DO NOTHING`. That is:
 *      • atomic + durable: emails commit WITH completedAt, so there's no
 *        commit-then-crash window where the completion lands but the email is
 *        lost;
 *      • race-safe: a parallel completion inserting the same recipient-suffixed
 *        messageKey is silently skipped at the DB level — NO unique-violation
 *        exception to abort the whole transaction (the trap of per-row creates);
 *      • one round-trip, not ~100, so the tx stays well under the 5s timeout
 *        even at the manager cap.
 *  - messageKeys are STABLE (no completedAt timestamp) + recipient-suffixed
 *    (EmailOutbox.messageKey is globally unique), so a re-check after an uncheck,
 *    or two parallel completions, notify a given recipient at most once per step
 *    (and once per 100%).
 *
 * On a NEW completion of a PUBLISHED roadmap it enqueues INSTANT emails: the
 * member (encouragement) + every manager (community OWNER always; team members
 * who opted in via BrandTeamMember.roadmapAlertsEnabled). On the member's LAST
 * step, also the 100% celebration (member) + a manager 100% email.
 *
 * Known edge (accepted, low-impact): if the member completes the FINAL TWO steps
 * in two separate requests within the same DB-commit window, each transaction's
 * count can read N-1 and neither emits the 100% celebration email (the member
 * still sees 100% in-app; only the congratulatory email is missed). The serial
 * lesson auto-complete path cannot cause this; only two near-simultaneous manual
 * checks of the last two TODO steps can. Phase D's daily sweep is the backstop.
 */
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { normaliseEmail } from "@/lib/email/outbox";
import { resolveRoadmapManagers, resolveRoadmapTeamMembers } from "./roadmap-managers";
import {
  buildStepCompletedClient,
  buildStepCompletedManager,
  buildRoadmapCompletedClient,
  buildRoadmapCompletedManager,
} from "@/lib/email/roadmap";

export interface CompletionResult {
  /** True only when THIS call transitioned the step from not-done → done. */
  newlyCompleted: boolean;
  /** True when this completion finished the member's WHOLE roadmap (published only). */
  is100: boolean;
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
        notifyTeamOnComplete: true,
        roadmap: { select: { brandId: true, published: true } },
      },
    });
    if (!step) return { newlyCompleted: false, is100: false };

    // Write-once: a step already done never re-fires.
    const existing = await tx.roadmapStepProgress.findUnique({
      where: { stepId_userId: { stepId, userId: memberId } },
      select: { completedAt: true },
    });
    if (existing?.completedAt) return { newlyCompleted: false, is100: false };

    // Record progress ALWAYS (even on a draft — preserved for publish time).
    await tx.roadmapStepProgress.upsert({
      where: { stepId_userId: { stepId, userId: memberId } },
      update: { completedAt: now },
      create: { stepId, userId: memberId, completedAt: now },
    });

    const brandId = step.roadmap.brandId;

    // Progress = activity → clear any pending "inactive" alert gate so the sweep
    // can alert again on a future episode. No-op when not set (no write).
    await tx.brandMembership.updateMany({
      where: { brandId, creatorId: memberId, roadmapInactiveAlertedAt: { not: null } },
      data: { roadmapInactiveAlertedAt: null },
    });

    // Emails only for a PUBLISHED roadmap AND when the org's Roadmap MASTER
    // toggle (Settings → Features, User.roadmapEnabled) is currently on.
    // NOTE: the RoadmapStepProgress write above ALWAYS happens regardless —
    // same "record but don't notify" contract the `published` gate already
    // used (reversible, no data loss if the org disables/re-enables
    // Roadmap later); only the notification/email side effects below are
    // gated here, at the same place the published gate has always lived.
    const org = await tx.user.findUnique({
      where: { id: brandId },
      select: { roadmapEnabled: true },
    });
    if (!step.roadmap.published || !org?.roadmapEnabled) {
      return { newlyCompleted: true, is100: false };
    }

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

    const [member, { communityName, managers }] = await Promise.all([
      tx.user.findUnique({ where: { id: memberId }, select: { email: true, name: true } }),
      resolveRoadmapManagers(tx, brandId),
    ]);

    // Build the outbox rows. First-write-wins on messageKey (the member's own
    // client row is added before any manager row, so a member who is also a
    // manager gets the client copy, not a manager copy).
    const rowByKey = new Map<string, Prisma.EmailOutboxCreateManyInput>();
    const addRow = (
      messageKey: string,
      to: string,
      tpl: { subject: string; html: string },
    ) => {
      if (rowByKey.has(messageKey)) return;
      rowByKey.set(messageKey, {
        messageKey,
        to,
        subject: tpl.subject,
        htmlBody: tpl.html,
        status: "PENDING",
        attempts: [] as unknown as Prisma.InputJsonValue,
      });
    };

    const memberEmail = member?.email ?? null;
    const memberName = member?.name ?? null;

    if (memberEmail) {
      addRow(
        `roadmap-step-done:${stepId}:${memberId}:${normaliseEmail(memberEmail)}`,
        memberEmail,
        buildStepCompletedClient({ memberName, stepTitle: step.title, communityName }),
      );
    }
    // For a leader-flagged "notify team" step, the step-completion email reaches
    // the WHOLE team (owner + every team member), even those who never opted into
    // global roadmap alerts — that's the point of the per-step flag. Otherwise
    // just the opted-in managers, exactly as before. The messageKey is the same
    // recipient-suffixed key either way, so a recipient in both sets is deduped
    // (no double email) and a re-check never re-notifies.
    const stepRecipients = step.notifyTeamOnComplete
      ? await resolveRoadmapTeamMembers(tx, brandId)
      : managers;
    for (const m of stepRecipients) {
      addRow(
        `roadmap-step-done:${stepId}:${memberId}:${m.norm}`,
        m.email,
        buildStepCompletedManager({
          memberName,
          stepTitle: step.title,
          communityName,
          recipientName: m.name,
        }),
      );
    }

    if (is100) {
      if (memberEmail) {
        addRow(
          `roadmap-complete:${brandId}:${memberId}:${normaliseEmail(memberEmail)}`,
          memberEmail,
          buildRoadmapCompletedClient({ memberName, communityName }),
        );
      }
      for (const m of managers) {
        addRow(
          `roadmap-complete:${brandId}:${memberId}:${m.norm}`,
          m.email,
          buildRoadmapCompletedManager({ memberName, communityName, recipientName: m.name }),
        );
      }
    }

    if (rowByKey.size > 0) {
      // ON CONFLICT DO NOTHING — durable, atomic, and race-safe on messageKey.
      await tx.emailOutbox.createMany({
        data: [...rowByKey.values()],
        skipDuplicates: true,
      });
    }

    return { newlyCompleted: true, is100 };
  });
}
