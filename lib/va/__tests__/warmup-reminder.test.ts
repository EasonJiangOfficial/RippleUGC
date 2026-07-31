/**
 * VA warmup reminder enqueue — idempotency + ROSTER guard.
 *
 * ⚠️ Spec Q17 deleted the ULTRA tier. The gate here used to be a two-step
 * `plan === "ULTRA"` AND `VaAssignment exists`; it is now the roster lookup
 * ALONE (lib/va/managed-creator.ts). That is not a weakening — the assignment
 * was always the stricter of the two, because a reminder is addressed to a
 * SPECIFIC VA, so no assignment means there is nobody to remind. The cases below
 * pin both directions: an unrostered creator gets nothing regardless of plan, and
 * a rostered creator gets the reminder regardless of plan (including a paying
 * MAX — the population that must NOT be treated as staff-managed by default).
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
  enqueueVaPostWarmupReminderAfterPublish,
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
  // Separator is `-`, never `:` — BullMQ >= 5.58.7 rejects a custom jobId whose
  // colon count is anything but 0 or exactly 2. See lib/queue.ts.
  it("uses ultra-va-warmup-{kind}-{postId}, colon-free", () => {
    expect(vaWarmupReminderJobId("post-1", "pre")).toBe(
      "ultra-va-warmup-pre-post-1",
    );
    expect(vaWarmupReminderJobId("post-1", "post")).toBe(
      "ultra-va-warmup-post-post-1",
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
      { delay: 15 * 60_000, jobId: "ultra-va-warmup-pre-post-9" },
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
  it("no-ops for an UNROSTERED paying creator, and never reads their plan", async () => {
    vaAssignmentFindUnique.mockResolvedValue(null);
    await scheduleVaWarmupRemindersForUltraPost(
      "post-1",
      new Date("2026-07-06T15:00:00.000Z"),
      "creator-1",
      Date.parse("2026-07-06T12:00:00.000Z"),
    );
    expect(vaWarmupReminderQueueAdd).not.toHaveBeenCalled();
    // The plan is not consulted at all — membership is the whole gate.
    expect(userFindUnique).not.toHaveBeenCalled();
  });

  it("no-ops when no VA is assigned", async () => {
    vaAssignmentFindUnique.mockResolvedValue(null);
    await scheduleVaWarmupRemindersForUltraPost(
      "post-1",
      new Date("2026-07-06T15:00:00.000Z"),
      "creator-1",
      Date.parse("2026-07-06T12:00:00.000Z"),
    );
    expect(vaWarmupReminderQueueAdd).not.toHaveBeenCalled();
  });

  it("enqueues only the pre reminder for a ROSTERED creator with an assigned VA", async () => {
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
        jobId: "ultra-va-warmup-pre-post-1",
      },
    );
  });

  it("FIX 3 — an explicit preLeadMin fires the pre reminder at slot − preLeadMin (NOT the SiteSettings default), without reloading SiteSettings", async () => {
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
        jobId: "ultra-va-warmup-pre-post-1",
      },
    );
    // The explicit lead is used verbatim — SiteSettings is never consulted.
    expect(siteSettingsFindUnique).not.toHaveBeenCalled();
  });
});

describe("enqueueVaPostWarmupReminderAfterPublish — fires near the window START, decoupled from window length (refuter 1.3)", () => {
  const SETTLE_MS = 60_000; // the fixed post-publish settle delay

  it("enqueues the POST reminder at a small FIXED settle after publish — not SiteSettings.postPostScrollMin", async () => {
    vaAssignmentFindUnique.mockResolvedValue({ vaUserId: "va-1" });
    // postPostScrollMin is 5 (== the default POST window length). If the code
    // still sourced the delay from it the reminder would fire 5 min out; the fix
    // must ignore it and use the 60s settle.
    siteSettingsFindUnique.mockResolvedValue({
      prePostScrollMin: 5,
      postPostScrollMin: 5,
    });
    const now = Date.parse("2026-07-06T12:00:00.000Z");

    await enqueueVaPostWarmupReminderAfterPublish("post-1", "creator-1", now);

    expect(vaWarmupReminderQueueAdd).toHaveBeenCalledTimes(1);
    expect(vaWarmupReminderQueueAdd).toHaveBeenCalledWith(
      "va-warmup-reminder",
      { scheduledPostId: "post-1", kind: "post" },
      { delay: SETTLE_MS, jobId: "ultra-va-warmup-post-post-1" },
    );
    // The SiteSettings desync source is never even consulted for the delay.
    expect(siteSettingsFindUnique).not.toHaveBeenCalled();
  });

  it("the reminder lands STRICTLY BEFORE the POST window closes under equal 5/5 defaults (the core bug)", async () => {
    vaAssignmentFindUnique.mockResolvedValue({ vaUserId: "va-1" });

    // Model the window the sweep enforces: window = [slot, slot + warmupPostMin].
    // warmupPostMin default = 5 (VaProfile.workingHours.postPostScrollMin).
    const warmupPostMin = 5;
    const slot = Date.parse("2026-07-06T15:00:00.000Z");
    const windowEnd = slot + warmupPostMin * 60_000;
    // Published on time: publishInstant == slot, and the reminder is enqueued at
    // publish with now == publishInstant.
    const now = slot;

    await enqueueVaPostWarmupReminderAfterPublish("post-1", "creator-1", now);

    const { delay } = vaWarmupReminderQueueAdd.mock.calls[0][2] as {
      delay: number;
    };
    const runAt = now + delay;
    // FIXED: reminder fires 60s in, ~4 min before the window closes.
    expect(runAt).toBeLessThan(windowEnd);
    expect(windowEnd - runAt).toBe(4 * 60_000);
    // Regression guard: the OLD delay (== postPostScrollMin, 5 min) landed AT the
    // close, by which point the 60s sweep has already flipped the task to MISSED.
    const oldRunAt = now + warmupPostMin * 60_000;
    expect(oldRunAt).toBe(windowEnd);
    expect(runAt).not.toBe(oldRunAt);
  });

  it("no-ops for an UNROSTERED paying creator, and never reads their plan", async () => {
    vaAssignmentFindUnique.mockResolvedValue(null);
    await enqueueVaPostWarmupReminderAfterPublish(
      "post-1",
      "creator-1",
      Date.parse("2026-07-06T15:00:00.000Z"),
    );
    expect(vaWarmupReminderQueueAdd).not.toHaveBeenCalled();
    expect(userFindUnique).not.toHaveBeenCalled();
  });

  it("no-ops when no VA is assigned", async () => {
    vaAssignmentFindUnique.mockResolvedValue(null);
    await enqueueVaPostWarmupReminderAfterPublish(
      "post-1",
      "creator-1",
      Date.parse("2026-07-06T15:00:00.000Z"),
    );
    expect(vaWarmupReminderQueueAdd).not.toHaveBeenCalled();
  });

  it("Q17 REGRESSION — a ROSTERED creator on the paying MAX plan still gets the reminder", async () => {
    // The plan column is irrelevant now. Before Q17 this creator would have been
    // refused (plan !== ULTRA) even though a VA is assigned to them.
    vaAssignmentFindUnique.mockResolvedValue({ vaUserId: "va-1" });
    await enqueueVaPostWarmupReminderAfterPublish(
      "post-1",
      "creator-1",
      Date.parse("2026-07-06T15:00:00.000Z"),
    );
    expect(vaWarmupReminderQueueAdd).toHaveBeenCalledTimes(1);
  });
});

describe("cancelVaWarmupReminderJobs", () => {
  it("removes both pre and post jobs when present", async () => {
    const remove = vi.fn();
    vaWarmupReminderQueueGetJob.mockResolvedValue({ remove });
    await cancelVaWarmupReminderJobs("post-1");
    expect(vaWarmupReminderQueueGetJob).toHaveBeenCalledWith(
      "ultra-va-warmup-pre-post-1",
    );
    expect(vaWarmupReminderQueueGetJob).toHaveBeenCalledWith(
      "ultra-va-warmup-post-post-1",
    );
    expect(remove).toHaveBeenCalledTimes(2);
  });
});
