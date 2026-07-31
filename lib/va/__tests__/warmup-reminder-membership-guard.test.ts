/**
 * VA-3 — the delayed warmup reminder re-asserts MEMBERSHIP at FIRE time
 * (loadReminderContext), not only at enqueue. A creator who came OFF the VA
 * roster between scheduling and firing must NOT produce a reminder (no
 * notification, no email), even though the post's status still passes the
 * coarse gate.
 *
 * This used to re-assert the ULTRA PLAN. Spec Q17 deleted that tier and the
 * managed chain is keyed on the roster instead (lib/va/managed-creator.ts), so
 * the fire-time re-check is now the roster lookup itself. The GUARANTEE is
 * unchanged and is what these tests pin: a reminder addressed to a VA who is no
 * longer assigned must not go out.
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

const CREATOR = { name: "Cleo" };

function fullPost(user: typeof CREATOR) {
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

describe("processVaWarmupReminderJob — VA-3 fire-time membership guard", () => {
  it("NO-OPS (no notification, no email) when the creator left the roster before fire time", async () => {
    // (1) status gate passes: pre reminder + SCHEDULED post.
    scheduledPostFindUnique.mockResolvedValueOnce({ status: "SCHEDULED" });
    // (2) loadReminderContext: full post, but the assignment is gone.
    scheduledPostFindUnique.mockResolvedValueOnce(fullPost(CREATOR));
    vaAssignmentFindUnique.mockResolvedValueOnce(null);

    await processVaWarmupReminderJob("post-1", "pre");

    expect(createNotification).not.toHaveBeenCalled();
    expect(enqueueEmail).not.toHaveBeenCalled();
    // The roster IS the gate now, so it is read exactly once and then bails.
    expect(vaAssignmentFindUnique).toHaveBeenCalledTimes(1);
  });

  it("STILL FIRES (notification + email) for a creator still on the roster at fire time", async () => {
    scheduledPostFindUnique.mockResolvedValueOnce({ status: "SCHEDULED" });
    scheduledPostFindUnique.mockResolvedValueOnce(fullPost(CREATOR));

    await processVaWarmupReminderJob("post-1", "pre");

    expect(createNotification).toHaveBeenCalledTimes(1);
    expect(enqueueEmail).toHaveBeenCalledTimes(1);
    expect(vaAssignmentFindUnique).toHaveBeenCalledTimes(1);
  });

  it("does NOT gate on the creator's PLAN — a lapsed MAX trial still gets its VA reminder", async () => {
    // ⛔ THE REGRESSION THIS EXISTS TO CATCH. Re-adding a plan check here (the
    // "obvious" reading of Q17: plan ∈ PRO|MAX) would silently drop reminders
    // for a rostered creator whose trial lapsed — the VA would stop being told
    // to warm accounts, with no error anywhere. Membership is the gate.
    scheduledPostFindUnique.mockResolvedValueOnce({ status: "SCHEDULED" });
    scheduledPostFindUnique.mockResolvedValueOnce(fullPost(CREATOR));

    await processVaWarmupReminderJob("post-1", "pre");

    expect(createNotification).toHaveBeenCalledTimes(1);
    expect(enqueueEmail).toHaveBeenCalledTimes(1);
  });

  it("still bails on the coarse status gate BEFORE loading context (unchanged behavior)", async () => {
    // A pre reminder for a non-SCHEDULED post returns immediately.
    scheduledPostFindUnique.mockResolvedValueOnce({ status: "PUBLISHED" });
    await processVaWarmupReminderJob("post-1", "pre");
    expect(scheduledPostFindUnique).toHaveBeenCalledTimes(1); // never loads context
    expect(createNotification).not.toHaveBeenCalled();
  });
});
