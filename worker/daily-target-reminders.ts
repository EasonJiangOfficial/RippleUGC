/**
 * Hourly daily-video-target sweep (cron "daily-target-reminders", minute 0
 * UTC). For each in-scope creator it reads their LOCAL hour and runs the slot
 * that hour owns: 08 → MORNING (one plan email), 14 → CHECK_1, 19 → CHECK_2
 * (an inbox row + an email when a UGC deal is still short). The hour after a
 * slot is a one-tick grace; later than that nothing is sent late.
 *
 * Idempotent per (creator, local day, slot): the outbox messageKey and the
 * inbox dedupeKey are the same `daily-target:{userId}:{day}:{slot}`, and keys
 * already in the outbox are skipped before any counting. The inbox row is
 * written BEFORE the email so a crash between the two is healed by the grace
 * tick (the row dedupes, the email is still missing and goes out).
 * The email is re-checked at send time (lib/email/outbox.ts).
 */
import { prisma } from "@/lib/prisma";
import { enqueueEmail } from "@/lib/email/outbox";
import { createInAppNotification } from "@/lib/notification-service";
import {
  composeDailyTargetMessage,
  dailyTargetKey,
  dealLinesFor,
  dueSlot,
  loadCreatorDays,
} from "@/lib/targets/daily-target-reminders";

/** Same order as the other reminder sweeps' caps (weekly goals 500). */
export const DAILY_TARGET_SENDS_PER_RUN_CAP = 500;

export interface DailyTargetReminderSummary {
  due: number;
  emails: number;
  inApp: number;
}

export async function runDailyTargetReminders(now: Date = new Date()): Promise<DailyTargetReminderSummary> {
  const due = (await loadCreatorDays(now)).flatMap((c) => {
    const slot = dueSlot(c.hour);
    return slot ? [{ creator: c, slot, key: dailyTargetKey(c.userId, c.day, slot) }] : [];
  });
  if (due.length === 0) return { due: 0, emails: 0, inApp: 0 };

  const sent = new Set(
    (
      await prisma.emailOutbox.findMany({
        where: { messageKey: { in: due.map((d) => d.key) } },
        select: { messageKey: true },
      })
    ).map((r) => r.messageKey),
  );
  const todo = due.filter((d) => !sent.has(d.key)).slice(0, DAILY_TARGET_SENDS_PER_RUN_CAP);
  const lines = await dealLinesFor(
    todo.map((d) => d.creator),
    now,
  );

  let emails = 0;
  let inApp = 0;
  for (const { creator, slot, key } of todo) {
    const message = composeDailyTargetMessage(creator.userId, slot, lines.get(creator.userId) ?? [], now);
    if (!message) continue; // every deal done (morning) / none short (checks)
    if (message.inApp) {
      const row = await createInAppNotification({
        userId: creator.userId,
        type: "DAILY_TARGET_BEHIND",
        title: message.inApp.title,
        body: message.inApp.body,
        linkUrl: "/posts/create",
        dedupeKey: key,
      });
      if (row.ok && !row.deduped) inApp++;
    }
    const email = await enqueueEmail({ messageKey: key, to: creator.email, subject: message.subject, html: message.html });
    if (!email.deduped) emails++;
  }
  return { due: due.length, emails, inApp };
}
