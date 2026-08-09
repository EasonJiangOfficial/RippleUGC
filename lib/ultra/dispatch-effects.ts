/**
 * lib/ultra/dispatch-effects.ts — the best-effort side effects of a successful
 * ULTRA dispatch, split out of dispatch.ts to keep each file focused/small.
 *
 * These run AFTER the publish job is committed, so a failure here must never
 * unwind the schedule (dispatch.ts wraps the calls in a try/catch).
 */

import { enqueuePostReminder, cancelPostReminderJob } from "@/lib/queue";
import { adminRecipients } from "@/lib/admin-recipients";
import { enqueueEmail } from "@/lib/email/outbox";
import { emailShell } from "@/lib/email/brand";
import { escapeHtml } from "@/lib/email/video-card";

/**
 * TOMBSTONE (2026-08-08) — `mintWarmupTasks` LIVED HERE AND IS DELIBERATELY GONE.
 *
 * It idempotently upserted the two `VaWarmupTask` rows (PRE `[slot − warmupPreMin,
 * slot]`, POST `[slot, slot + warmupPostMin]`) that a VA worked off the
 * `/va/today` runsheet, keyed `@@unique([scheduledPostId, kind])`, plus a
 * re-dispatch reset that reopened a re-timed MISSED/CLAIMED task without ever
 * demoting a DONE one. The whole in-app warmup product was removed on 2026-08-08
 * with ZERO production rows in `WarmupTask` / `VaWarmupTask` /
 * `WarmupEntitlement` / and zero paid add-ons — see the tombstone in
 * `lib/posts/warmup-gate.ts` for what "warmup" means now.
 *
 * Do NOT reinstate this to "restore the runsheet". Warming an account is now the
 * partner's PHONE FARM, fulfilled OUTSIDE the app and billed on the premium rail
 * as one action with the post. There is nothing in-app to mint.
 *
 * `ctx.profile.warmupPreMin` / `warmupPostMin` survive on the VA SCHEDULE profile
 * (lib/va/schedule/types.ts) because they still shape the posting grid's slot
 * spacing/capacity — that is scheduling, not the deleted warmup product.
 */

/**
 * (Re)create the creator pre-publish reminder.
 *
 * Cancels the deterministic-jobId reminder first (BullMQ dedups a duplicate
 * jobId, so a reschedule must cancel-then-re-add).
 *
 * TOMBSTONE (2026-08-08): this also used to cancel + re-enqueue the delayed VA
 * warmup reminders and, when the PRE window had already opened, fire an immediate
 * "warm up now" `VA_WARMUP_REMINDER` notification deep-linked to
 * `/va/today#task-<postId>`. All three went with the warmup product.
 */
export async function refireReminders(
  postId: string,
  slot: Date,
  now: Date,
): Promise<void> {
  const nowMs = now.getTime();

  await cancelPostReminderJob(postId);
  await enqueuePostReminder(postId, slot, nowMs);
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
