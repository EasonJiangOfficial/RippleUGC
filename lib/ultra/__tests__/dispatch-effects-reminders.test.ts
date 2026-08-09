/**
 * lib/ultra/__tests__/dispatch-effects-reminders.test.ts
 *
 * TOMBSTONE + INVERSION (2026-08-08).
 *
 * This file was the FIX 3 regression: `refireReminders` had to THREAD the
 * resolved profile warmup leads into `scheduleVaWarmupRemindersForUltraPost` so
 * the VA's pre reminder fired at exactly the PRE `VaWarmupTask` window start
 * (slot − warmupPreMin) rather than at the unrelated
 * `SiteSettings.prePostScrollMin` the helper would otherwise reload (the T−5 vs
 * [T−10, T] mismatch bug). It also asserted the immediate "warm up now"
 * `VA_WARMUP_REMINDER` fallback fired when that window had already opened.
 *
 * The in-app warmup product was deleted (see lib/posts/warmup-gate.ts), so BOTH
 * behaviours are gone and neither assertion could ever fail again. The suite is
 * INVERTED rather than dropped: it now pins the ONE thing `refireReminders`
 * still does — cancel-then-re-enqueue the CREATOR pre-publish reminder — and
 * asserts the warmup tail did not survive in any form.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { stripComments } from "../../../__tests__/design/strip-comments";

const h = vi.hoisted(() => ({
  enqueuePostReminder: vi.fn(),
  cancelPostReminderJob: vi.fn(),
  createNotification: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({ prisma: {} }));
vi.mock("@/lib/queue", () => ({
  enqueuePostReminder: (...a: unknown[]) => h.enqueuePostReminder(...a),
  cancelPostReminderJob: (...a: unknown[]) => h.cancelPostReminderJob(...a),
}));
vi.mock("@/lib/notification-service", () => ({
  createNotification: (...a: unknown[]) => h.createNotification(...a),
}));
vi.mock("@/lib/admin-recipients", () => ({ adminRecipients: vi.fn() }));
vi.mock("@/lib/email/outbox", () => ({ enqueueEmail: vi.fn() }));
vi.mock("@/lib/email/brand", () => ({ emailShell: (s: string) => s }));
vi.mock("@/lib/email/video-card", () => ({ escapeHtml: (s: string) => s }));

import { refireReminders } from "@/lib/ultra/dispatch-effects";

const POST_ID = "post-1";

beforeEach(() => {
  vi.clearAllMocks();
  h.enqueuePostReminder.mockResolvedValue(undefined);
  h.cancelPostReminderJob.mockResolvedValue(undefined);
  h.createNotification.mockResolvedValue({ ok: true });
});

describe("refireReminders — the creator pre-publish reminder, and nothing else", () => {
  it("cancels the old deterministic-jobId reminder BEFORE re-enqueueing (BullMQ dedups a duplicate jobId)", async () => {
    const now = new Date("2026-07-08T12:00:00.000Z");
    const slot = new Date("2026-07-08T15:00:00.000Z");

    await refireReminders(POST_ID, slot, now);

    expect(h.cancelPostReminderJob).toHaveBeenCalledWith(POST_ID);
    expect(h.enqueuePostReminder).toHaveBeenCalledWith(POST_ID, slot, now.getTime());
    expect(
      h.cancelPostReminderJob.mock.invocationCallOrder[0],
    ).toBeLessThan(h.enqueuePostReminder.mock.invocationCallOrder[0]);
  });

  it("fires NO notification, even when the slot is minutes away (the immediate 'warm up now' fallback is gone)", async () => {
    const slot = new Date("2026-07-08T15:00:00.000Z");
    const now = new Date(slot.getTime() - 4 * 60_000);

    await refireReminders(POST_ID, slot, now);

    expect(h.createNotification).not.toHaveBeenCalled();
  });
});

describe("dispatch-effects no longer carries the warmup tail (inverted guard)", () => {
  // Read the module's own source, comments stripped, so the tombstone prose
  // INSIDE dispatch-effects.ts (which names every deleted symbol) cannot
  // satisfy — or trip — this assertion. A hand-rolled stripper was proven to
  // eat real code, so this uses the shared helper.
  const source = stripComments(
    readFileSync(
      path.resolve(__dirname, "..", "dispatch-effects.ts"),
      "utf8",
    ),
  );

  it("the source is non-trivial after comment stripping (the guard is not scanning an empty string)", () => {
    expect(source.replace(/\s+/g, "").length).toBeGreaterThan(500);
  });

  it.each([
    "mintWarmupTasks",
    "vaWarmupTask",
    "warmup-reminder",
    "scheduleVaWarmupRemindersForUltraPost",
    "cancelVaWarmupReminderJobs",
    "VA_WARMUP_REMINDER",
    "warmupPreMin",
    "warmupPostMin",
  ])("does not reference %s in code", (needle) => {
    expect(source).not.toContain(needle);
  });
});
