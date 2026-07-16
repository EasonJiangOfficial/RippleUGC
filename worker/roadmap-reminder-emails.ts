/**
 * Daily community-roadmap reminder cron.
 *
 * For every PUBLISHED roadmap × each member, derives each step's due date
 * (joinedAt + absolute week/day offset) and sends:
 *
 *  CLIENT (member-facing — always on):
 *   - due-day reminder  (due today, not done, not yet reminded)
 *   - overdue nudge     (past due, not done, not yet nudged) — ONE nudge
 *
 *  MANAGER (owner always + BrandTeamMember.roadmapAlertsEnabled opt-ins):
 *   - overdue alert     (a member is past due on a step) — one per step/manager
 *   - inactive alert    (a member made no progress ≥3d but still has steps left)
 *
 * The legacy leader "daily digest" of routine completions is GONE — completions
 * now fire instant per-step manager emails (lib/community/roadmap-completion.ts).
 * This sweep covers only the TIME-BASED states a click can't trigger.
 *
 * Idempotency:
 *  - Client nudges gate on per-progress bookkeeping (dueReminderSentAt /
 *    overdueSentAt) — these are CLIENT-only stamps, never reused for managers.
 *  - Manager OVERDUE has no stamp: a deterministic recipient-suffixed messageKey
 *    (`roadmap-mgr-overdue:{stepId}:{memberId}:{email}`) makes the outbox row
 *    itself the once-ever gate (enqueueEmail dedupes).
 *  - Manager INACTIVE gates re-detection on BrandMembership.roadmapInactiveAlertedAt
 *    (set only AFTER a clean fan-out; CLEARED on any progress by
 *    recordRoadmapCompletion) and uses a window-start-keyed messageKey so a
 *    partial enqueue failure self-heals on the next sweep.
 *
 * Retro-spam suppression: publishing a roadmap over already-late members must not
 * blast a historical backlog. Manager alerts fire only for states that arose
 * AFTER `Roadmap.publishedAt` (overdue: due ≥ publishedAt; inactive: the
 * inactivity clock starts no earlier than publishedAt). The migration backfills
 * publishedAt = now for existing published roadmaps so the first sweep is quiet.
 *
 * Registered in worker/index.ts (14:00 UTC, distributed lock). Pure-logic helpers
 * live in lib/community/roadmap; manager recipients in lib/community/roadmap-managers.
 */
import { prisma } from "@/lib/prisma";
import { enqueueEmail } from "@/lib/email/outbox";
import { notifyRoadmapStepReminder } from "@/lib/notification-service";
import { dueDateFor, stepAbsDueOffset } from "@/lib/community/roadmap";
import { resolveRoadmapManagers, type RoadmapManager } from "@/lib/community/roadmap-managers";
import {
  buildMemberDueReminder,
  buildMemberOverdue,
  buildManagerOverdue,
  buildManagerInactive,
} from "@/lib/email/roadmap";

/** Client-facing emails per run (member reminders + overdue nudges). */
export const ROADMAP_EMAILS_PER_RUN_CAP = 500;
/** Manager-facing emails per run — a separate ceiling so a manager fan-out can't
 *  starve client reminders (and vice-versa). */
export const ROADMAP_MANAGER_EMAILS_PER_RUN_CAP = 500;
/** Per-community manager ceiling per run — bounds a single pathological community. */
export const ROADMAP_MANAGER_EMAILS_PER_COMMUNITY_CAP = 100;
/** No roadmap progress for this many days (with steps left) ⇒ "inactive". */
export const INACTIVE_DAYS = 3;

export interface RoadmapReminderSummary {
  memberEmails: number;
  managerEmails: number;
}

const DAY_MS = 86_400_000;
const dayIndex = (d: Date): number => Math.floor(d.getTime() / DAY_MS);

export async function runRoadmapReminderEmails(
  now: Date = new Date(),
): Promise<RoadmapReminderSummary> {
  const todayDay = dayIndex(now);
  let memberEmails = 0;
  let managerEmails = 0;

  const roadmaps = await prisma.roadmap.findMany({
    where: { published: true },
    select: {
      brandId: true,
      publishedAt: true,
      steps: { select: { id: true, title: true, week: true, dueDayOffset: true } },
    },
  });

  // Roadmap has no Prisma relation to its org User row (brandId is a plain
  // scalar FK), so the org's MASTER toggle (Settings → Features,
  // User.roadmapEnabled) can't be filtered in the `where` above — batch-load
  // it here instead and skip disabled orgs in the loop below.
  const enabledOrgIds =
    roadmaps.length > 0
      ? new Set(
          (
            await prisma.user.findMany({
              where: {
                id: { in: roadmaps.map((r) => r.brandId) },
                roadmapEnabled: true,
              },
              select: { id: true },
            })
          ).map((u) => u.id),
        )
      : new Set<string>();

  for (const roadmap of roadmaps) {
    if (!enabledOrgIds.has(roadmap.brandId)) continue;
    if (roadmap.steps.length === 0) continue;
    // Stop only when BOTH budgets are exhausted (one full doesn't block the other).
    if (memberEmails >= ROADMAP_EMAILS_PER_RUN_CAP && managerEmails >= ROADMAP_MANAGER_EMAILS_PER_RUN_CAP) {
      break;
    }

    const members = await prisma.brandMembership.findMany({
      where: { brandId: roadmap.brandId },
      select: {
        creatorId: true,
        joinedAt: true,
        roadmapInactiveAlertedAt: true,
        creator: { select: { email: true, name: true } },
      },
    });
    if (members.length === 0) continue;

    // Manager recipients (owner + opted-in team) resolved ONCE per community.
    const { communityName, managers } = await resolveRoadmapManagers(prisma, roadmap.brandId);
    // Manager alerts need a publish cutoff; without one (shouldn't happen post-
    // backfill) skip manager alerts entirely — never risk a retro blast. The
    // cutoff is DAY-aligned to match the rest of the module (overdue/inactive all
    // reason in calendar days, not raw instants).
    const managerCutoffDay = roadmap.publishedAt ? dayIndex(roadmap.publishedAt) : null;
    const canAlertManagers = managers.length > 0 && managerCutoffDay !== null;

    // Batch-load all progress for these steps × members.
    const stepIds = roadmap.steps.map((s) => s.id);
    const memberIds = members.map((m) => m.creatorId);
    const progressRows = await prisma.roadmapStepProgress.findMany({
      where: { stepId: { in: stepIds }, userId: { in: memberIds } },
    });
    const progress = new Map(progressRows.map((p) => [`${p.stepId}:${p.userId}`, p]));

    let managerEmailsThisCommunity = 0;
    const managerBudgetLeft = () =>
      managerEmails < ROADMAP_MANAGER_EMAILS_PER_RUN_CAP &&
      managerEmailsThisCommunity < ROADMAP_MANAGER_EMAILS_PER_COMMUNITY_CAP;

    /** Fan a single alert out to every manager. Fail-soft per recipient; returns
     *  whether the full set was enqueued (no failure, no cap truncation). */
    const fanOut = async (
      build: (m: RoadmapManager) => { subject: string; html: string },
      keyFor: (m: RoadmapManager) => string,
    ): Promise<boolean> => {
      let complete = true;
      for (const m of managers) {
        if (!managerBudgetLeft()) {
          complete = false;
          break;
        }
        const { subject, html } = build(m);
        try {
          const { deduped } = await enqueueEmail({ messageKey: keyFor(m), to: m.email, subject, html });
          // Count only NEW rows against the caps. A re-run re-walks already-sent
          // (deduped) keys; counting those would let a community with many
          // long-standing overdue steps exhaust the cap every run and permanently
          // starve newer alerts (Codex). Deduped = already delivered → free.
          if (!deduped) {
            managerEmails++;
            managerEmailsThisCommunity++;
          }
        } catch (err) {
          // One bad recipient must not abort the sweep; leave it to retry.
          complete = false;
          console.error(
            `[roadmap-sweep] manager enqueue failed (${keyFor(m)}):`,
            err instanceof Error ? err.message : err,
          );
        }
      }
      return complete;
    };

    for (const member of members) {
      const email = member.creator.email;

      // ── Per-step states (client nudges + manager overdue) ──────────────────
      let doneCount = 0;
      let lastProgressMs = member.joinedAt.getTime();

      for (const step of roadmap.steps) {
        const prog = progress.get(`${step.id}:${member.creatorId}`);
        const due = dueDateFor(member.joinedAt, stepAbsDueOffset(step));
        const dueDay = dayIndex(due);

        if (prog?.completedAt) {
          doneCount++;
          lastProgressMs = Math.max(lastProgressMs, prog.completedAt.getTime());
          continue;
        }

        // CLIENT nudges (unchanged behaviour) — only if the member has an email.
        if (email && memberEmails < ROADMAP_EMAILS_PER_RUN_CAP) {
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
            // Matching in-app inbox row (email already sent above → skipEmail).
            await notifyRoadmapStepReminder({
              userId: member.creatorId,
              stepId: step.id,
              stepTitle: step.title,
              overdue: false,
              orgId: roadmap.brandId,
            });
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
              dueReminderSentAt: prog?.dueReminderSentAt ?? now,
            });
            await notifyRoadmapStepReminder({
              userId: member.creatorId,
              stepId: step.id,
              stepTitle: step.title,
              overdue: true,
              orgId: roadmap.brandId,
            });
            memberEmails++;
          }
        }

        // MANAGER overdue — one per (step, member, manager), retro-suppressed.
        if (
          canAlertManagers &&
          dueDay < todayDay &&
          managerCutoffDay !== null &&
          dueDay >= managerCutoffDay && // step's due DAY is on/after the publish day
          managerBudgetLeft()
        ) {
          await fanOut(
            (m) =>
              buildManagerOverdue({
                recipientName: m.name,
                memberName: member.creator.name,
                stepTitle: step.title,
                communityName,
                dueDate: due,
              }),
            (m) => `roadmap-mgr-overdue:${step.id}:${member.creatorId}:${m.norm}`,
          );
        }
      }

      // ── Inactivity (per member) ────────────────────────────────────────────
      const hasPending = doneCount < roadmap.steps.length;
      if (
        canAlertManagers &&
        hasPending &&
        member.roadmapInactiveAlertedAt === null &&
        managerCutoffDay !== null &&
        managerBudgetLeft()
      ) {
        // The inactivity clock starts no earlier than publish (retro-suppression),
        // measured in CALENDAR days to match the overdue model (no rolling-24h skew).
        const windowStartDay = Math.max(Math.floor(lastProgressMs / DAY_MS), managerCutoffDay);
        const daysInactive = todayDay - windowStartDay;
        if (daysInactive >= INACTIVE_DAYS) {
          const complete = await fanOut(
            (m) =>
              buildManagerInactive({
                recipientName: m.name,
                memberName: member.creator.name,
                communityName,
                daysInactive,
              }),
            (m) =>
              `roadmap-inactive:${roadmap.brandId}:${member.creatorId}:${windowStartDay}:${m.norm}`,
          );
          // Stamp ONLY after a clean fan-out, so a partial failure re-detects and
          // the window-keyed messageKeys dedupe the recipients who already got it.
          // Accepted rare race (Codex): if the member completes a step in the
          // narrow window between this sweep's snapshot and this stamp, the stamp
          // can suppress one later inactivity episode until their next completion
          // clears it. The sweep is once-daily + lock-guarded and the member just
          // showed activity, so the impact is one delayed nudge that self-heals —
          // not worth a per-membership progress-version column.
          if (complete) {
            await prisma.brandMembership.update({
              where: { brandId_creatorId: { brandId: roadmap.brandId, creatorId: member.creatorId } },
              data: { roadmapInactiveAlertedAt: now },
            });
          }
        }
      }
    }
  }

  return { memberEmails, managerEmails };
}

/** Upsert the per-member-per-step CLIENT notification bookkeeping. */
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
