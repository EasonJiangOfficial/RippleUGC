/**
 * lib/ultra/__tests__/dispatch-effects-reminders.test.ts — FIX 3 regression.
 *
 * refireReminders must THREAD the resolved profile warmup leads into
 * scheduleVaWarmupRemindersForUltraPost so the VA pre reminder fires at exactly
 * the PRE warmup task's windowStart (slot − warmupPreMin) — NOT at the unrelated
 * SiteSettings.prePostScrollMin the helper would otherwise reload (the T-5 vs
 * [T-10, T] mismatch bug).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const h = vi.hoisted(() => ({
  enqueuePostReminder: vi.fn(),
  cancelPostReminderJob: vi.fn(),
  cancelVaWarmupReminderJobs: vi.fn(),
  scheduleVaWarmupRemindersForUltraPost: vi.fn(),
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
vi.mock("@/lib/va/warmup-reminder", () => ({
  cancelVaWarmupReminderJobs: (...a: unknown[]) => h.cancelVaWarmupReminderJobs(...a),
  scheduleVaWarmupRemindersForUltraPost: (...a: unknown[]) =>
    h.scheduleVaWarmupRemindersForUltraPost(...a),
}));
vi.mock("@/lib/admin-recipients", () => ({ adminRecipients: vi.fn() }));
vi.mock("@/lib/email/outbox", () => ({ enqueueEmail: vi.fn() }));
vi.mock("@/lib/email/brand", () => ({ emailShell: (s: string) => s }));
vi.mock("@/lib/email/video-card", () => ({ escapeHtml: (s: string) => s }));

import { refireReminders } from "@/lib/ultra/dispatch-effects";

const POST_ID = "post-1";
const CREATOR = "creator-1";
const VA = "va-1";

beforeEach(() => {
  vi.clearAllMocks();
  h.enqueuePostReminder.mockResolvedValue(undefined);
  h.cancelPostReminderJob.mockResolvedValue(undefined);
  h.cancelVaWarmupReminderJobs.mockResolvedValue(undefined);
  h.scheduleVaWarmupRemindersForUltraPost.mockResolvedValue(undefined);
  h.createNotification.mockResolvedValue({ ok: true });
});

describe("refireReminders — threads the profile warmup leads into the VA helper", () => {
  it("passes { preLeadMin: warmupPreMin, postLeadMin: warmupPostMin } so the pre reminder matches the PRE task window", async () => {
    const now = new Date("2026-07-08T12:00:00.000Z");
    // Slot 3h out → the pre window has NOT opened, so no immediate fallback fires.
    const slot = new Date("2026-07-08T15:00:00.000Z");

    await refireReminders(POST_ID, CREATOR, VA, slot, now, 10, 5);

    expect(h.scheduleVaWarmupRemindersForUltraPost).toHaveBeenCalledTimes(1);
    const args = h.scheduleVaWarmupRemindersForUltraPost.mock.calls[0];
    // (postId, slot, creatorUserId, nowMs, opts)
    expect(args[0]).toBe(POST_ID);
    expect(args[1]).toBe(slot);
    expect(args[2]).toBe(CREATOR);
    expect(args[3]).toBe(now.getTime());
    expect(args[4]).toEqual({ preLeadMin: 10, postLeadMin: 5 });

    // Future pre-window → NO immediate "warm up now" notification.
    expect(h.createNotification).not.toHaveBeenCalled();
    // Creator reminder still (re)fired.
    expect(h.cancelPostReminderJob).toHaveBeenCalledWith(POST_ID);
    expect(h.enqueuePostReminder).toHaveBeenCalledWith(POST_ID, slot, now.getTime());
  });

  it("still fires the immediate fallback when the pre-window (slot − warmupPreMin) has already opened", async () => {
    // now is only 4 min before the slot, but warmupPreMin is 10 → pre window
    // opened 6 min ago, so the delayed reminder alone would no-op.
    const slot = new Date("2026-07-08T15:00:00.000Z");
    const now = new Date(slot.getTime() - 4 * 60_000);

    await refireReminders(POST_ID, CREATOR, VA, slot, now, 10, 5);

    // Lead still threaded through…
    expect(h.scheduleVaWarmupRemindersForUltraPost.mock.calls[0][4]).toEqual({
      preLeadMin: 10,
      postLeadMin: 5,
    });
    // …and the immediate fallback notification is sent to the VA.
    expect(h.createNotification).toHaveBeenCalledTimes(1);
    const notif = h.createNotification.mock.calls[0][0] as {
      userId: string;
      dedupeKey: string;
    };
    expect(notif.userId).toBe(VA);
    expect(notif.dedupeKey).toBe(`ultra-va-warmup-pre:${POST_ID}`);
  });
});
