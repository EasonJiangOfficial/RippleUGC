/**
 * discord-notifications-07 — four unrelated daily reminder sweeps are chained
 * in one cron callback with no isolation, so ONE of them throwing costs the
 * other three a whole day of notifications.
 *
 * worker/index.ts:2645-2663 registers a single 14:00 UTC tick:
 *
 *     if (roles.has("housekeeping")) cron.schedule("0 14 * * *", () => {
 *       void safeWithCronLock("roadmap-reminder-emails", 10 * 60 * 1000, async () => {
 *         const summary = await runRoadmapReminderEmails();          // 1
 *         …
 *         const todoSummary = await runCreatorTodoReminders();       // 2
 *         …
 *         const weeklyGoalSummary = await runWeeklyGoalReminders();  // 3
 *         …
 *         const creatorReminderSummary = await runCreatorReminderEmails(); // 4
 *
 * Four `await`s, one try/catch (`safeWithCronLock`'s, which catches and logs at
 * the TICK level). If sweep 1 rejects — one malformed roadmap row, a pool
 * timeout, a transient Prisma error — sweeps 2, 3 and 4 never run. The lock is
 * released, the tick is logged as failed, and the next attempt is 24 hours
 * later, by which time each sweep's own per-day dedupe bucket has moved on:
 * `creatortodo-*:{todoId}:{dueDay}` and `weeklygoal-due:{goalId}:{dueDay}` are
 * keyed on the DUE day, so a to-do that was due yesterday and is nudged
 * tomorrow is nudged for the wrong bucket or, once `overdueSentAt` is stamped,
 * not at all.
 *
 * WHAT THE USER IS TOLD: nothing on any of the three innocent surfaces. The
 * creator's to-do stays silently un-nudged; the weekly goal likewise; the
 * community team gets no reminder mail. The single log line names only the
 * sweep that threw.
 *
 * Every sibling tick in this file wraps its sweep in its own lock precisely so
 * one failure cannot abort another — the daily digest was split out for exactly
 * this reason ("under its own Redis lock so a digest failure can't abort the
 * roadmap/to-do reminder tick", worker/daily-discord-digest.ts:2-4). These four
 * never got the same treatment.
 *
 * Repro (lane discord_notifications, db ripplev2_qa_discord_notifications,
 * WORKER_ROLES=housekeeping): worker/index.ts cannot be imported in a test —
 * its import-time cron/BullMQ/Redis side effects are documented at
 * worker/index.ts:301-308 — so the chain is asserted on the registration
 * source, which is the thing that decides the behaviour.
 *   export QA_LANE=discord_notifications QA_PORT=3101 QA_STUB_PORT=4101
 *   scripts/qa/infra/qa.sh vitest -c vitest.qa.config.ts \
 *     __tests__/qa/discord-notifications/dn-07-one-sweep-throwing-silences-three-others.test.ts
 *
 * Invariant broken: one sweep's failure must not stop an unrelated sweep — the
 * same per-member isolation `runDailyDiscordDigest` already applies internally
 * (worker/daily-discord-digest.ts:194-202, "Per-member isolation: one failure
 * never aborts the sweep").
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";

const source = readFileSync(
  path.join(process.cwd(), "worker/index.ts"),
  "utf8",
);

/** The body of the single 14:00 UTC `roadmap-reminder-emails` cron callback. */
function sharedTickBody(): string {
  const start = source.indexOf('safeWithCronLock("roadmap-reminder-emails"');
  expect(start).toBeGreaterThan(-1);
  // The registration is short; take the next ~2 KB, which covers the whole
  // callback and stops well before the next `cron.schedule`.
  const slice = source.slice(start, start + 2000);
  const nextSchedule = slice.indexOf("cron.schedule");
  return nextSchedule === -1 ? slice : slice.slice(0, nextSchedule);
}

const SWEEPS = [
  "runRoadmapReminderEmails",
  "runCreatorTodoReminders",
  "runWeeklyGoalReminders",
  "runCreatorReminderEmails",
] as const;

describe("discord-notifications-07 — the shared 14:00 reminder tick", () => {
  const body = sharedTickBody();

  it("runs all four sweeps in one callback", () => {
    // Precondition for the finding: they really are chained together.
    for (const sweep of SWEEPS) expect(body).toContain(sweep);
  });

  it("isolates each sweep so one failure cannot silence the others", () => {
    // Each `await run*()` must sit inside its own error boundary — a try/catch,
    // a `.catch(...)`, or its own `safeWithCronLock`. Today none of them do.
    const unisolated = SWEEPS.filter((sweep) => {
      const at = body.indexOf(sweep);
      const before = body.slice(0, at);
      const after = body.slice(at, at + 200);
      const hasOwnTry =
        before.lastIndexOf("try {") > before.lastIndexOf("}") &&
        before.lastIndexOf("try {") !== -1;
      const hasCatchChain = /\.catch\s*\(/.test(after);
      const hasOwnLock = /safeWithCronLock\(/.test(after);
      return !hasOwnTry && !hasCatchChain && !hasOwnLock;
    });
    expect(unisolated).toEqual([]);
  });
});
