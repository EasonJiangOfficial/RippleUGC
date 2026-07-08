/**
 * lib/ultra/dispatch-effects.ts — the best-effort side effects of a successful
 * ULTRA dispatch, split out of dispatch.ts to keep each file focused/small.
 *
 * These run AFTER the publish job is committed, so a failure here must never
 * unwind the schedule (dispatch.ts wraps the calls in a try/catch).
 */

import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { enqueuePostReminder, cancelPostReminderJob } from "@/lib/queue";
import { createNotification } from "@/lib/notification-service";
import {
  cancelVaWarmupReminderJobs,
  scheduleVaWarmupRemindersForUltraPost,
} from "@/lib/va/warmup-reminder";
import { adminRecipients } from "@/lib/admin-recipients";
import { enqueueEmail } from "@/lib/email/outbox";
import { emailShell } from "@/lib/email/brand";
import { escapeHtml } from "@/lib/email/video-card";

const MS_PER_MIN = 60_000;

/**
 * Idempotently mint the PRE/POST warmup tasks. Upsert (not create) keyed on the
 * unique [scheduledPostId, kind] so a re-dispatch/reschedule re-times the
 * windows without a P2002 and without resetting an already-DONE task's status.
 * PRE = [slot − warmupPreMin, slot]; POST = [slot, slot + warmupPostMin].
 *
 * `client` lets dispatch run this INSIDE its atomic $transaction (pass `tx`) so
 * the two rows commit together with the claim + target promotion, or not at all.
 * Defaults to the top-level `prisma` for standalone callers/tests.
 */
export async function mintWarmupTasks(
  scheduledPostId: string,
  vaUserId: string,
  slot: Date,
  profile: { warmupPreMin: number; warmupPostMin: number },
  client: Prisma.TransactionClient = prisma,
): Promise<void> {
  const preStart = new Date(slot.getTime() - profile.warmupPreMin * MS_PER_MIN);
  const postEnd = new Date(slot.getTime() + profile.warmupPostMin * MS_PER_MIN);
  const windows: { kind: "PRE" | "POST"; start: Date; end: Date }[] = [
    { kind: "PRE", start: preStart, end: slot },
    { kind: "POST", start: slot, end: postEnd },
  ];
  for (const w of windows) {
    await client.vaWarmupTask.upsert({
      where: { scheduledPostId_kind: { scheduledPostId, kind: w.kind } },
      create: {
        scheduledPostId,
        vaUserId,
        kind: w.kind,
        windowStart: w.start,
        windowEnd: w.end,
        status: "PENDING",
      },
      update: { windowStart: w.start, windowEnd: w.end, vaUserId },
    });
  }
}

/**
 * Compensating unwind for a COMMITTED dispatch whose post-commit publish enqueue
 * failed. The transaction already persisted {SCHEDULED, promoted targets, minted
 * PRE/POST tasks}; without a live publish job that schedule is a lie, so revert
 * it to a clean PENDING_APPROVAL (fully retryable):
 *   1. CAS-revert the post (scoped by the exact publishJobId so a concurrent
 *      re-dispatch that already re-claimed the row is never clobbered),
 *   2. only if WE still owned it, revert the promoted targets, and
 *   3. delete the two warmup tasks (the eventual retry re-mints them).
 */
export async function compensateDispatch(
  postId: string,
  publishJobId: string,
): Promise<void> {
  const reverted = await prisma.scheduledPost.updateMany({
    where: { id: postId, status: "SCHEDULED", publishJobId },
    data: { status: "PENDING_APPROVAL", publishJobId: null, vaDecidedAt: null },
  });
  // A concurrent dispatch re-owns this post (different publishJobId) — leave its
  // targets/tasks alone; unwinding them would corrupt the winner's schedule.
  if (reverted.count === 0) return;

  await prisma.postTarget.updateMany({
    where: { scheduledPostId: postId, status: "SCHEDULED" },
    data: { status: "PENDING_APPROVAL" },
  });
  await prisma.vaWarmupTask.deleteMany({ where: { scheduledPostId: postId } });
}

/**
 * (Re)create the creator pre-publish reminder + the VA pre-warmup reminder.
 * Cancels the deterministic-jobId reminders first (BullMQ dedups a duplicate
 * jobId, so a reschedule must cancel-then-re-add). Fires an IMMEDIATE "warm up
 * now" notification when the pre-window has already opened — the delayed pre
 * reminder silently no-ops when its runAt is already past (TRAP C1/C2), so the
 * delayed job alone would send nothing; the shared dedupeKey collapses it with
 * the eventual delayed reminder to exactly one notification.
 */
export async function refireReminders(
  postId: string,
  creatorUserId: string,
  vaUserId: string,
  slot: Date,
  now: Date,
  warmupPreMin: number,
  warmupPostMin: number,
): Promise<void> {
  const nowMs = now.getTime();

  await cancelPostReminderJob(postId);
  await enqueuePostReminder(postId, slot, nowMs);

  await cancelVaWarmupReminderJobs(postId);
  // Thread the RESOLVED profile leads so the VA pre reminder fires at exactly the
  // PRE task's windowStart (slot − warmupPreMin) — NOT at the unrelated
  // SiteSettings.prePostScrollMin default the helper would otherwise reload.
  await scheduleVaWarmupRemindersForUltraPost(postId, slot, creatorUserId, nowMs, {
    preLeadMin: warmupPreMin,
    postLeadMin: warmupPostMin,
  });

  const preWindowOpenMs = slot.getTime() - warmupPreMin * MS_PER_MIN;
  if (preWindowOpenMs <= nowMs) {
    await createNotification({
      userId: vaUserId,
      type: "VA_WARMUP_REMINDER",
      title: "Warm up now — post publishing shortly",
      body: "A brand-approved video is about to publish. Open the creator's Instagram/TikTok accounts and scroll now.",
      linkUrl: "/va/dashboard",
      // Same key the delayed pre reminder uses → at most one pre notification.
      dedupeKey: `ultra-va-warmup-pre:${postId}`,
      skipEmail: false,
    });
  }
}

/** Email the ops/admin recipients when a post could not be scheduled. */
export async function alertAdminDispatchFailed(
  postId: string,
  detail: string,
): Promise<void> {
  try {
    const recipients = await adminRecipients();
    if (recipients.length === 0) return;
    const html = emailShell(
      `<p>Ultra dispatch could not assign a posting slot for post <strong>${escapeHtml(
        postId,
      )}</strong>.</p>` +
        `<p style="color:#6b7280;margin:0;">${escapeHtml(detail)}</p>`,
    );
    for (const to of recipients) {
      await enqueueEmail({
        // One alert per post per recipient (dedup) — avoids retry spam.
        messageKey: `ultra-dispatch-failed:${postId}:${to}`,
        to,
        subject: "Ultra dispatch — no posting slot",
        html,
      });
    }
  } catch (err) {
    console.error(`[ultra/dispatch] admin alert failed for ${postId}:`, err);
  }
}
