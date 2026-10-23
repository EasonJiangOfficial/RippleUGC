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
 *
 * The bell holds at most ONE of these rows, and only while it is true: every
 * tick deletes a row once the creator has caught up, a row from an earlier
 * day, and the 2 PM row when the 7 PM one replaces it.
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
  parseDailyTargetKey,
} from "@/lib/targets/daily-target-reminders";

/** Same order as the other reminder sweeps' caps (weekly goals 500). */
export const DAILY_TARGET_SENDS_PER_RUN_CAP = 500;

const BELL_TYPE = "DAILY_TARGET_BEHIND";

export interface DailyTargetReminderSummary {
  due: number;
  emails: number;
  inApp: number;
  /** Due this tick but past the cap: they get the grace tick, then nothing. */
  deferred: number;
  /** Bell rows removed because they were no longer true. */
  cleared: number;
}

export async function runDailyTargetReminders(now: Date = new Date()): Promise<DailyTargetReminderSummary> {
  const creators = await loadCreatorDays(now);
  const due = creators.flatMap((c) => {
    const slot = dueSlot(c.hour);
    return slot ? [{ creator: c, slot, key: dailyTargetKey(c.userId, c.day, slot) }] : [];
  });
  const bellRows =
    creators.length === 0
      ? []
      : await prisma.notification.findMany({
          where: { type: BELL_TYPE, userId: { in: creators.map((c) => c.userId) } },
          select: { id: true, userId: true, dedupeKey: true },
        });
  if (due.length === 0 && bellRows.length === 0) return { due: 0, emails: 0, inApp: 0, deferred: 0, cleared: 0 };

  const sent = new Set(
    due.length === 0
      ? []
      : (
          await prisma.emailOutbox.findMany({
            where: { messageKey: { in: due.map((d) => d.key) } },
            select: { messageKey: true },
          })
        ).map((r) => r.messageKey),
  );
  const unsent = due.filter((d) => !sent.has(d.key));
  const todo = unsent.slice(0, DAILY_TARGET_SENDS_PER_RUN_CAP);
  const deferred = unsent.length - todo.length;
  if (deferred > 0) {
    console.warn(
      `[daily-target] per-run cap ${DAILY_TARGET_SENDS_PER_RUN_CAP} hit: ${deferred} creator(s) deferred to the next tick; past their grace hour they get nothing`,
    );
  }

  // Count for everyone being messaged AND everyone with a bell row to recheck.
  const withRow = new Set(bellRows.map((r) => r.userId));
  const inTodo = new Set(todo.map((d) => d.creator.userId));
  const lines = await dealLinesFor(
    creators.filter((c) => inTodo.has(c.userId) || withRow.has(c.userId)),
    now,
  );

  let emails = 0;
  let inApp = 0;
  const current = new Map<string, string>(); // userId -> the bell row to keep
  for (const { creator, slot, key } of todo) {
    const message = composeDailyTargetMessage(creator.userId, slot, lines.get(creator.userId) ?? [], now);
    if (!message) continue; // every deal done (morning) / none short (checks)
    if (message.inApp) {
      const row = await createInAppNotification({
        userId: creator.userId,
        type: BELL_TYPE,
        title: message.inApp.title,
        body: message.inApp.body,
        linkUrl: "/posts/create",
        dedupeKey: key,
      });
      if (row.ok) current.set(creator.userId, key);
      if (row.ok && !row.deduped) inApp++;
    }
    const email = await enqueueEmail({ messageKey: key, to: creator.email, subject: message.subject, html: message.html });
    if (!email.deduped) emails++;
  }

  const dayOf = new Map(creators.map((c) => [c.userId, c.day]));
  const stale = bellRows.filter((r) => {
    if (!lines.has(r.userId)) return true; // caught up: the nag is no longer true
    const keep = current.get(r.userId);
    if (keep) return r.dedupeKey !== keep; // a newer row replaced it
    return parseDailyTargetKey(r.dedupeKey ?? "")?.day !== dayOf.get(r.userId); // an earlier day's
  });
  if (stale.length > 0) {
    await prisma.notification.deleteMany({ where: { id: { in: stale.map((r) => r.id) } } });
  }
  return { due: due.length, emails, inApp, deferred, cleared: stale.length };
}
