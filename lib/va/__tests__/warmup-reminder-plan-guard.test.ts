/**
 * VA-3 — the delayed warmup reminder re-asserts the ULTRA entitlement at FIRE
 * time (loadReminderContext), not only at enqueue. A creator who downgraded
 * between scheduling and firing must NOT receive the reminder (no notification,
 * no email), even though the post's status still passes the coarse gate.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const scheduledPostFindUnique = vi.hoisted(() => vi.fn());
const vaAssignmentFindUnique = vi.hoisted(() => vi.fn());
const createNotification = vi.hoisted(() =>
  vi.fn(async (..._a: unknown[]) => ({ ok: true, notificationId: "n1" })),
);
const enqueueEmail = vi.hoisted(() =>
  vi.fn(async (..._a: unknown[]) => ({ outboxId: "o1", deduped: false })),
);

vi.mock("@/lib/queue", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/queue")>();
  return {
    ...actual,
    vaWarmupReminderQueue: { add: vi.fn(), getJob: vi.fn() },
  };
});
vi.mock("@/lib/prisma", () => ({
  prisma: {
    scheduledPost: { findUnique: (...a: unknown[]) => scheduledPostFindUnique(...a) },
    vaAssignment: { findUnique: (...a: unknown[]) => vaAssignmentFindUnique(...a) },
  },
}));
vi.mock("@/lib/notification-service", () => ({
  createNotification: (...a: unknown[]) => createNotification(...a),
}));
vi.mock("@/lib/email/outbox", () => ({
  enqueueEmail: (...a: unknown[]) => enqueueEmail(...a),
}));

import { processVaWarmupReminderJob } from "@/lib/va/warmup-reminder";

const ULTRA_USER = {
  name: "Cleo",
  plan: "ULTRA",
  trialEndsAt: null,
  stripeSubscriptionId: null,
  trialDecisionMade: true,
};
const DOWNGRADED_USER = {
  name: "Cleo",
  plan: "FREE",
  trialEndsAt: null,
  stripeSubscriptionId: null,
  trialDecisionMade: true,
};

function fullPost(user: typeof ULTRA_USER) {
  return {
    userId: "creator-1",
    scheduledAt: new Date("2026-07-08T15:00:00.000Z"),
    campaign: { name: "Summer" },
    user,
    targets: [{ connectedAccount: { platform: "INSTAGRAM", username: "jake.ig" } }],
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vaAssignmentFindUnique.mockResolvedValue({
    vaUserId: "va-1",
    va: { email: "va@test.com", name: "VA" },
  });
});

describe("processVaWarmupReminderJob — VA-3 fire-time plan guard", () => {
  it("NO-OPS (no notification, no email) when the creator is no longer ULTRA at fire time", async () => {
    // (1) status gate passes: pre reminder + SCHEDULED post.
    scheduledPostFindUnique.mockResolvedValueOnce({ status: "SCHEDULED" });
    // (2) loadReminderContext: full post whose creator has since downgraded.
    scheduledPostFindUnique.mockResolvedValueOnce(fullPost(DOWNGRADED_USER));

    await processVaWarmupReminderJob("post-1", "pre");

    expect(createNotification).not.toHaveBeenCalled();
    expect(enqueueEmail).not.toHaveBeenCalled();
    // The VA-assignment lookup is never reached — we bail on the plan check.
    expect(vaAssignmentFindUnique).not.toHaveBeenCalled();
  });

  it("STILL FIRES (notification + email) for a creator who is genuinely ULTRA at fire time", async () => {
    scheduledPostFindUnique.mockResolvedValueOnce({ status: "SCHEDULED" });
    scheduledPostFindUnique.mockResolvedValueOnce(fullPost(ULTRA_USER));

    await processVaWarmupReminderJob("post-1", "pre");

    expect(createNotification).toHaveBeenCalledTimes(1);
    expect(enqueueEmail).toHaveBeenCalledTimes(1);
    expect(vaAssignmentFindUnique).toHaveBeenCalledTimes(1);
  });

  it("still bails on the coarse status gate BEFORE the plan check (unchanged behavior)", async () => {
    // A pre reminder for a non-SCHEDULED post returns immediately.
    scheduledPostFindUnique.mockResolvedValueOnce({ status: "PUBLISHED" });
    await processVaWarmupReminderJob("post-1", "pre");
    expect(scheduledPostFindUnique).toHaveBeenCalledTimes(1); // never loads context
    expect(createNotification).not.toHaveBeenCalled();
  });
});
