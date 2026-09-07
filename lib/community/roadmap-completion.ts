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
 * ATTRIBUTION (`completedByUserId`, leader check-off, 2026-08-15): every one
 * of those four email templates BRANCHES on whether this completion was the
 * member's own click or a leader's on their behalf (Codex stop-gate finding —
 * they used to fire identically either way, so the team and the member were
 * told the creator finished something a coach actually did). Self-completion
 * keeps the ORIGINAL copy byte-identical; a leader completion never sends the
 * self-congratulation copy and never claims the member acted — it names the
 * leader instead, to both the member and the team.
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
import {
  gateFieldResponses,
  type FieldResponseInput,
  type RoadmapStepFieldType,
} from "./roadmap-step-fields";

export interface CompletionResult {
  /** True only when THIS call transitioned the step from not-done → done. */
  newlyCompleted: boolean;
  /** True when this completion finished the member's WHOLE roadmap (published only). */
  is100: boolean;
}

/**
 * Thrown (INSIDE the $transaction, which rolls it back atomically) when a
 * step's required input fields aren't all present + valid. Route layers catch
 * this and map it to a 400 with per-field error messages.
 */
export class RoadmapFieldValidationError extends Error {
  fieldErrors: Record<string, string>;
  constructor(fieldErrors: Record<string, string>) {
    super("Required roadmap step fields are missing or invalid");
    this.name = "RoadmapFieldValidationError";
    this.fieldErrors = fieldErrors;
  }
}

export async function recordRoadmapCompletion(
  stepId: string,
  memberId: string,
  now: Date = new Date(),
  fieldResponses: FieldResponseInput[] = [],
  // ATTRIBUTION only (RoadmapStepProgress.completedByUserId) — null means
  // the member completed it themselves. Leader check-off passes the acting
  // leader's id. skipFieldGate lets a coach mark a step done without the
  // member's required-field answers (#1324).
  completedByUserId: string | null = null,
  opts?: { skipFieldGate?: boolean },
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
        fields: {
          select: { id: true, type: true, required: true, mapping: true },
        },
      },
    });
    if (!step) return { newlyCompleted: false, is100: false };

    // Write-once: a step already done never re-fires. This ALSO means a
    // resubmission of field values while still completed is a no-op (by
    // design — re-submission only takes effect after an uncheck, which clears
    // completedAt and lets this path run again for the re-check).
    const existing = await tx.roadmapStepProgress.findUnique({
      where: { stepId_userId: { stepId, userId: memberId } },
      select: { completedAt: true },
    });
    if (existing?.completedAt) return { newlyCompleted: false, is100: false };

    // Required-field gate — runs BEFORE any write, so a rejected completion
    // leaves NO trace (no progress row, no response row, no mapping write).
    // Defends BOTH the manual check route AND the lesson auto-complete path
    // (LESSON steps can never carry fields — enforced at the CRUD boundary —
    // so `step.fields` is always empty there and this is a no-op).
    // Leader check-off skips this: the coach is allowed to mark the step
    // done without the member's answers (product: do not require the creator
    // to do it themselves).
    let validatedResponses: { fieldId: string; value: string }[] = [];
    if (step.fields.length > 0 && !opts?.skipFieldGate) {
      const gate = gateFieldResponses(
        step.fields.map((f) => ({
          id: f.id,
          type: f.type as RoadmapStepFieldType,
          required: f.required,
        })),
        fieldResponses,
      );
      if (!gate.ok) throw new RoadmapFieldValidationError(gate.fieldErrors);
      validatedResponses = gate.validated;
    }

    // Record progress ALWAYS (even on a draft — preserved for publish time).
    await tx.roadmapStepProgress.upsert({
      where: { stepId_userId: { stepId, userId: memberId } },
      update: { completedAt: now, completedByUserId },
      create: { stepId, userId: memberId, completedAt: now, completedByUserId },
    });

    const brandId = step.roadmap.brandId;

    // Persist field responses (upsert — idempotent on [fieldId, userId], so a
    // double-submit or a re-check overwrites rather than accumulates) and
    // apply the auto-fill mapping, in the SAME transaction as completion.
    // OVERWRITE semantics: a fresh submission is authoritative over any prior
    // leader-typed BrandMembership value (owner-locked default).
    for (const r of validatedResponses) {
      await tx.roadmapStepFieldResponse.upsert({
        where: { fieldId_userId: { fieldId: r.fieldId, userId: memberId } },
        update: { value: r.value },
        create: { fieldId: r.fieldId, userId: memberId, value: r.value },
      });
    }
    for (const f of step.fields) {
      if (f.mapping === "NONE") continue;
      const value = validatedResponses.find((r) => r.fieldId === f.id)?.value;
      if (value === undefined) continue; // optional field left blank — no auto-fill
      // Mapping targets are BrandMembership columns ONLY — NEVER User.email.
      // There is no "EMAIL" branch here at all, by construction (see
      // ROADMAP_FIELD_MAPPINGS in roadmap-step-fields.ts): an EMAIL-typed
      // field can never carry a mapping other than NONE, so this loop can
      // never reach a User.email write.
      //
      // updateMany (not update): a Ripple EDITOR completing a mapped field on
      // the platform org's roadmap (editor roadmap, owner ask) has no
      // BrandMembership row at all — a single `.update()` on a missing unique
      // row THROWS (P2025) and would 500 the whole completion. `updateMany`
      // silently affects zero rows instead, which is exactly the D5-style
      // "no strand" contract every other gate in this file already uses (see
      // `roadmapInactiveAlertedAt` below) — a real member's single row is
      // still updated identically either way.
      if (f.mapping === "PORTFOLIO_URL") {
        await tx.brandMembership.updateMany({
          where: { brandId, creatorId: memberId },
          data: { portfolioUrl: value },
        });
      } else if (f.mapping === "PHONE") {
        await tx.brandMembership.updateMany({
          where: { brandId, creatorId: memberId },
          data: { phone: value },
        });
      }
    }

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

    const [member, { communityName, managers }, completedByUser] = await Promise.all([
      tx.user.findUnique({ where: { id: memberId }, select: { email: true, name: true } }),
      resolveRoadmapManagers(tx, brandId),
      completedByUserId
        ? tx.user.findUnique({ where: { id: completedByUserId }, select: { name: true } })
        : null,
    ]);
    // Attribution for the notification COPY (never the audience — see the
    // email builders): null means self-completion, keeping the original
    // copy byte-identical. A missing name (deleted account) still must not
    // read as self-completion, so it falls back to a generic "Your coach"
    // rather than silently reverting to the self-completed message.
    const completedByName = completedByUserId ? (completedByUser?.name ?? "Your coach") : null;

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
        buildStepCompletedClient({ memberName, stepTitle: step.title, communityName, completedByName }),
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
          completedByName,
        }),
      );
    }

    if (is100) {
      if (memberEmail) {
        addRow(
          `roadmap-complete:${brandId}:${memberId}:${normaliseEmail(memberEmail)}`,
          memberEmail,
          buildRoadmapCompletedClient({ memberName, communityName, completedByName }),
        );
      }
      for (const m of managers) {
        addRow(
          `roadmap-complete:${brandId}:${memberId}:${m.norm}`,
          m.email,
          buildRoadmapCompletedManager({
            memberName,
            communityName,
            recipientName: m.name,
            completedByName,
          }),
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
