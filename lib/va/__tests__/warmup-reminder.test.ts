/**
 * VA warmup reminder enqueue — idempotency + ULTRA/VA guards.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const {
  vaWarmupReminderQueueAdd,
  vaWarmupReminderQueueGetJob,
  userFindUnique,
  vaAssignmentFindUnique,
  siteSettingsFindUnique,
} = vi.hoisted(() => ({
  vaWarmupReminderQueueAdd: vi.fn(),
  vaWarmupReminderQueueGetJob: vi.fn(),
  userFindUnique: vi.fn(),
  vaAssignmentFindUnique: vi.fn(),
  siteSettingsFindUnique: vi.fn(),
}));

vi.mock("@/lib/queue", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/queue")>();
  return {
    ...actual,
    vaWarmupReminderQueue: {
      add: (...args: unknown[]) => vaWarmupReminderQueueAdd(...args),
      getJob: (...args: unknown[]) => vaWarmupReminderQueueGetJob(...args),
    },
  };
});

vi.mock("@/lib/prisma", () => ({
  prisma: {
    user: { findUnique: (...a: unknown[]) => userFindUnique(...a) },
    vaAssignment: {
      findUnique: (...a: unknown[]) => vaAssignmentFindUnique(...a),
    },
    siteSettings: {
      findUnique: (...a: unknown[]) => siteSettingsFindUnique(...a),
    },
    scheduledPost: { findUnique: vi.fn() },
  },
}));

vi.mock("@/lib/notification-service", () => ({
  createNotification: vi.fn(async () => ({ ok: true, notificationId: "n1" })),
}));

vi.mock("@/lib/email/outbox", () => ({
  enqueueEmail: vi.fn(async () => ({ outboxId: "o1", deduped: false })),
}));

import {
  enqueueVaWarmupReminder,
  scheduleVaWarmupRemindersForUltraPost,
  cancelVaWarmupReminderJobs,
  vaWarmupReminderJobId,
} from "@/lib/va/warmup-reminder";

beforeEach(() => {
  vi.clearAllMocks();
  siteSettingsFindUnique.mockResolvedValue({
    prePostScrollMin: 10,
    postPostScrollMin: 5,
  });
  vaWarmupReminderQueueGetJob.mockResolvedValue(null);
});

describe("vaWarmupReminderJobId", () => {
  it("uses ultra-va-warmup-pre/post:{postId}", () => {
    expect(vaWarmupReminderJobId("post-1", "pre")).toBe(
      "ultra-va-warmup-pre:post-1",
    );
    expect(vaWarmupReminderJobId("post-1", "post")).toBe(
      "ultra-va-warmup-post:post-1",
    );
  });
});

describe("enqueueVaWarmupReminder", () => {
  it("enqueues with deterministic jobId and computed delay", async () => {
    const now = Date.parse("2026-07-06T12:00:00.000Z");
    const runAt = new Date(now + 15 * 60_000);
    await enqueueVaWarmupReminder("post-9", runAt, "pre", now);

    expect(vaWarmupReminderQueueAdd).toHaveBeenCalledWith(
      "va-warmup-reminder",
      { scheduledPostId: "post-9", kind: "pre" },
      { delay: 15 * 60_000, jobId: "ultra-va-warmup-pre:post-9" },
    );
  });

  it("no-ops when runAt is in the past", async () => {
    const now = Date.parse("2026-07-06T12:00:00.000Z");
    await enqueueVaWarmupReminder(
      "post-9",
      new Date(now - 1000),
      "pre",
      now,
    );
    expect(vaWarmupReminderQueueAdd).not.toHaveBeenCalled();
  });
});

describe("scheduleVaWarmupRemindersForUltraPost", () => {
  it("no-ops when creator is not ULTRA", async () => {
    userFindUnique.mockResolvedValue({
      plan: "MAX",
      trialEndsAt: null,
      stripeSubscriptionId: "sub_x",
      trialDecisionMade: true,
    });
    await scheduleVaWarmupRemindersForUltraPost(
      "post-1",
      new Date("2026-07-06T15:00:00.000Z"),
      "creator-1",
      Date.parse("2026-07-06T12:00:00.000Z"),
    );
    expect(vaWarmupReminderQueueAdd).not.toHaveBeenCalled();
  });

  it("no-ops when no VA is assigned", async () => {
    userFindUnique.mockResolvedValue({
      plan: "ULTRA",
      trialEndsAt: null,
      stripeSubscriptionId: null,
      trialDecisionMade: true,
    });
    vaAssignmentFindUnique.mockResolvedValue(null);
    await scheduleVaWarmupRemindersForUltraPost(
      "post-1",
      new Date("2026-07-06T15:00:00.000Z"),
      "creator-1",
      Date.parse("2026-07-06T12:00:00.000Z"),
    );
    expect(vaWarmupReminderQueueAdd).not.toHaveBeenCalled();
  });

  it("enqueues only the pre reminder for ULTRA + assigned VA", async () => {
    userFindUnique.mockResolvedValue({
      plan: "ULTRA",
      trialEndsAt: null,
      stripeSubscriptionId: null,
      trialDecisionMade: true,
    });
    vaAssignmentFindUnique.mockResolvedValue({ vaUserId: "va-1" });
    const now = Date.parse("2026-07-06T12:00:00.000Z");
    const scheduledAt = new Date("2026-07-06T15:00:00.000Z");

    await scheduleVaWarmupRemindersForUltraPost(
      "post-1",
      scheduledAt,
      "creator-1",
      now,
    );

    expect(vaWarmupReminderQueueAdd).toHaveBeenCalledTimes(1);
    expect(vaWarmupReminderQueueAdd).toHaveBeenCalledWith(
      "va-warmup-reminder",
      { scheduledPostId: "post-1", kind: "pre" },
      {
        delay: scheduledAt.getTime() - now - 10 * 60_000,
        jobId: "ultra-va-warmup-pre:post-1",
      },
    );
  });

  it("FIX 3 — an explicit preLeadMin fires the pre reminder at slot − preLeadMin (NOT the SiteSettings default), without reloading SiteSettings", async () => {
    userFindUnique.mockResolvedValue({
      plan: "ULTRA",
      trialEndsAt: null,
      stripeSubscriptionId: null,
      trialDecisionMade: true,
    });
    vaAssignmentFindUnique.mockResolvedValue({ vaUserId: "va-1" });
    // SiteSettings.prePostScrollMin is 5 here — the DIFFERENT (wrong) lead the
    // helper would use if it ignored the caller's resolved profile lead.
    siteSettingsFindUnique.mockResolvedValue({
      prePostScrollMin: 5,
      postPostScrollMin: 5,
    });
    const now = Date.parse("2026-07-06T12:00:00.000Z");
    const scheduledAt = new Date("2026-07-06T15:00:00.000Z");

    await scheduleVaWarmupRemindersForUltraPost(
      "post-1",
      scheduledAt,
      "creator-1",
      now,
      { preLeadMin: 10, postLeadMin: 5 },
    );

    // Fires at slot − 10min (the PRE task's windowStart) — NOT slot − 5min.
    expect(vaWarmupReminderQueueAdd).toHaveBeenCalledTimes(1);
    expect(vaWarmupReminderQueueAdd).toHaveBeenCalledWith(
      "va-warmup-reminder",
      { scheduledPostId: "post-1", kind: "pre" },
      {
        delay: scheduledAt.getTime() - now - 10 * 60_000,
        jobId: "ultra-va-warmup-pre:post-1",
      },
    );
    // The explicit lead is used verbatim — SiteSettings is never consulted.
    expect(siteSettingsFindUnique).not.toHaveBeenCalled();
  });
});

describe("cancelVaWarmupReminderJobs", () => {
  it("removes both pre and post jobs when present", async () => {
    const remove = vi.fn();
    vaWarmupReminderQueueGetJob.mockResolvedValue({ remove });
    await cancelVaWarmupReminderJobs("post-1");
    expect(vaWarmupReminderQueueGetJob).toHaveBeenCalledWith(
      "ultra-va-warmup-pre:post-1",
    );
    expect(vaWarmupReminderQueueGetJob).toHaveBeenCalledWith(
      "ultra-va-warmup-post:post-1",
    );
    expect(remove).toHaveBeenCalledTimes(2);
  });
});
