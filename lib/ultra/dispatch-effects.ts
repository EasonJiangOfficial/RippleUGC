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
 * windows without a P2002 and without resetting an already-progressed task's
 * status. PRE = [slot − warmupPreMin, slot]; POST = [slot, slot + warmupPostMin].
 *
 * The upsert `update` DELIBERATELY never writes `status` — so a re-dispatch can
 * never demote a DONE (or in-flight) warmup back to PENDING. The ONE case that
 * needs a status change is a task previously swept MISSED (its old window
 * elapsed before the VA warmed up) that is now re-timed to a window still in the
 * FUTURE: it must become claimable again. That is handled by a SEPARATE,
 * MISSED-scoped reset (below), so DONE/PENDING are never touched by it. Without
 * it, the MISSED task stays unclaimable forever — the MISSED sweep only advances
 * PENDING → MISSED, and the VA UI hides MISSED, so a re-dispatched slot would
 * have no warmup coverage.
 *
 * `client` lets dispatch run this INSIDE its atomic $transaction (pass `tx`) so
 * the two rows commit together with the claim + target promotion, or not at all.
 * Defaults to the top-level `prisma` for standalone callers/tests. `now` gates
 * the MISSED reset on the NEW window still being in the future (injectable for
 * deterministic tests; defaults to the real clock).
 */
export async function mintWarmupTasks(
  scheduledPostId: string,
  vaUserId: string,
  slot: Date,
  profile: { warmupPreMin: number; warmupPostMin: number },
  client: Prisma.TransactionClient = prisma,
  now: Date = new Date(),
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

    // Re-dispatch reset: revive ONLY a MISSED task, and ONLY when its NEW window
    // is still ahead of `now`. Scoped to status=MISSED so a DONE stays DONE and a
    // PENDING stays PENDING; gated on `w.end > now` so a past-window re-mint never
    // resurrects a genuinely-missed task.
    if (w.end.getTime() > now.getTime()) {
      await client.vaWarmupTask.updateMany({
        where: { scheduledPostId, kind: w.kind, status: "MISSED" },
        data: { status: "PENDING" },
      });
    }
  }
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
      linkUrl: `/va/today#task-${postId}`,
      // Same key the delayed pre reminder uses → at most one pre notification.
      dedupeKey: `ultra-va-warmup-pre:${postId}`,
      skipEmail: false,
    });
  }
}

/**
 * Email the ops/admin recipients when a post could not be scheduled (or its
 * post-commit publish enqueue failed). NEVER throws — every failure mode is
 * swallowed + logged so a broken alert can never unwind a dispatch decision.
 * `cause` (optional) is the underlying error; it is logged server-side for
 * diagnostics but never surfaced to the recipient email.
 */
export async function alertAdminDispatchFailed(
  postId: string,
  detail: string,
  cause?: unknown,
): Promise<void> {
  try {
    if (cause !== undefined) {
      console.error(`[ultra/dispatch] ${detail} (post ${postId}):`, cause);
    }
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
