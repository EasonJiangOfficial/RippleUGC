/**
 * app/api/videos/from-drive-batch/__tests__/scheduling-enqueue-parity.test.ts
 *
 * CHARACTERISATION TEST for the shared-scheduling-layer refactor.
 *
 * `POST /api/videos/from-drive-batch` used to inline the five-line
 * mint/persist/enqueue/remind sequence; it now calls
 * `lib/scheduling/enqueue.ts`. This pins the observable effects of the real
 * route so the refactor is provably behaviour-preserving — the existing
 * `route.test.ts` only asserted CALL COUNTS (`postQueueAdd` called once), never
 * the jobId format, the delay, or the ordering, which are exactly the
 * properties a bad refactor would break silently.
 *
 * IT PASSES AGAINST BOTH THE PRE-REFACTOR AND POST-REFACTOR SOURCE — it only
 * touches the route's public entry point and the mocked boundaries.
 *
 * Harness mirrors the sibling route.test.ts (same mocks, same fake Drive fetch).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { NextRequest } from "next/server";

const order = vi.hoisted(() => ({ calls: [] as string[] }));

const requireSessionMock = vi.fn();
const requireProUserMock = vi.fn();
const checkRateLimitMock = vi.fn();
const canCreatePostMock = vi.fn();
const incrementPostUsageMock = vi.fn();
const uploadBufferMock = vi.fn();
const deleteStorageObjectMock = vi.fn();
const connectedAccountFindManyMock = vi.fn();
// Backs the accounts-gate (lib/posts/require-linked-account-campaign.ts).
const connectedAccountCountMock = vi.fn();
const campaignFindFirstMock = vi.fn();
const videoCreateMock = vi.fn();
const scheduledPostCreateMock = vi.fn();
const scheduledPostUpdateMock = vi.fn();
const postQueueAddMock = vi.fn();
const enqueuePostReminderMock = vi.fn();
const warmupReminderMock = vi.fn();
const mintWarmupTasksMock = vi.fn();
const postNeedsApprovalMock = vi.fn();
const isVaGridManagedMock = vi.fn();
const syncReviewLinkMock = vi.fn();

vi.mock("@/lib/session", () => ({ requireSession: () => requireSessionMock() }));
vi.mock("@/lib/rate-limit", () => ({
  checkRateLimit: (...a: unknown[]) => checkRateLimitMock(...a),
}));
vi.mock("@/lib/plan", () => ({
  canCreatePost: (...a: unknown[]) => canCreatePostMock(...a),
  incrementPostUsage: (...a: unknown[]) => incrementPostUsageMock(...a),
  requireSoftwareFeatureUser: (...a: unknown[]) => requireProUserMock(...a),
  EFFECTIVE_PLAN_SELECT: {},
  effectivePlan: (u: { plan: string }) => u.plan,
}));
vi.mock("@/lib/storage", () => ({
  uploadBuffer: (...a: unknown[]) => uploadBufferMock(...a),
  deleteStorageObject: (...a: unknown[]) => deleteStorageObjectMock(...a),
}));
vi.mock("@/lib/prisma", () => {
  const prismaStub: Record<string, unknown> = {
    connectedAccount: {
      findMany: (a: unknown) => connectedAccountFindManyMock(a),
      count: (a: unknown) => connectedAccountCountMock(a),
    },
    campaign: {
      findFirst: (a: unknown) => campaignFindFirstMock(a),
      findUnique: (a: unknown) => campaignFindFirstMock(a),
    },
    video: { create: (a: unknown) => videoCreateMock(a), delete: vi.fn() },
    scheduledPost: {
      create: (a: unknown) => scheduledPostCreateMock(a),
      update: (a: unknown) => scheduledPostUpdateMock(a),
    },
    // ADMIN, not PRO: this suite is about download integrity, storage cleanup and
    // enqueue ordering, and ADMIN is a real `requireSoftwareFeatureUser`-passing tier that is
    // NOT credit-metered (lib/credits/plans.ts) — so the schedule-time credit
    // debit returns before any balance read and cannot make these assertions
    // depend on a seeded balance. The charge itself is covered by
    // lib/scheduling/__tests__/credit-charge.test.ts and its call-site sweep.
    user: { findUnique: vi.fn(async () => ({ plan: "ADMIN" })) },
    /**
     * The credit debit joins the insert's transaction (lib/scheduling/hooks.ts),
     * so the non-managed create path now opens one. The callback runs inline
     * against this same stub, preserving the exact call sequence this suite was
     * written against.
     */
    $transaction: async (fn: (tx: unknown) => unknown) => fn(prismaStub),
  };
  return { prisma: prismaStub };
});
vi.mock("@/lib/queue", () => ({
  postQueue: { add: (...a: unknown[]) => postQueueAddMock(...a) },
  enqueuePostReminder: (...a: unknown[]) => enqueuePostReminderMock(...a),
}));
// TOMBSTONE (2026-08-08): `vi.mock("@/lib/va/warmup-reminder", …)` lived here.
// The module was deleted with the in-app warmup product; `warmupReminderMock`
// survives ONLY as the tripwire for the `not.toHaveBeenCalled()` assertions
// below.
vi.mock("@/lib/ultra/dispatch-effects", () => ({
  mintWarmupTasks: (...a: unknown[]) => mintWarmupTasksMock(...a),
}));
vi.mock("@/lib/approval/gate", () => ({
  postNeedsApproval: (...a: unknown[]) => postNeedsApprovalMock(...a),
}));
vi.mock("@/lib/ultra/snap-schedule", () => ({
  isVaGridManaged: (...a: unknown[]) => isVaGridManagedMock(...a),
  createManagedUltraPost: vi.fn(),
}));
vi.mock("@/lib/review-link/auto-mint", () => ({
  syncReviewLinkForPostSafe: (...a: unknown[]) => syncReviewLinkMock(...a),
}));
vi.mock("@/lib/youtube/categories", () => ({ isValidYouTubeCategoryId: () => true }));

import { POST } from "../route";

const USER_ID = "user-1";
const ACCOUNT_ID = "acct-instagram-1";

/** Fixed clock so the minted jobId is exactly predictable. */
const NOW = new Date("2026-08-01T12:00:00.000Z").getTime();
const SCHEDULED_ISO = "2026-08-01T14:00:00.000Z"; // NOW + 2h
const TWO_HOURS = 2 * 60 * 60 * 1000;

function fakeMp4(totalBytes = 4096): Buffer {
  const head = Buffer.from([
    0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x6d, 0x70, 0x34, 0x32,
  ]);
  return Buffer.concat([head, Buffer.alloc(Math.max(0, totalBytes - head.length))]);
}

function stubDriveFetch(): void {
  const mp4 = fakeMp4();
  vi.stubGlobal(
    "fetch",
    vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      headers: {
        get: (k: string) =>
          ({ "content-type": "video/mp4", "content-length": String(mp4.length) })[
            k.toLowerCase()
          ] ?? null,
      },
      arrayBuffer: async () =>
        mp4.buffer.slice(mp4.byteOffset, mp4.byteOffset + mp4.byteLength),
    } as unknown as Response),
  );
}

function makeRequest(): NextRequest {
  return new NextRequest("http://localhost/api/videos/from-drive-batch", {
    method: "POST",
    body: JSON.stringify({
      files: [
        {
          driveFileId: "abcdef1234567890",
          filename: "clip.mp4",
          description: "",
          scheduledAt: SCHEDULED_ISO,
          campaignId: "camp-1",
          accountIds: [ACCOUNT_ID],
        },
      ],
    }),
    headers: { "content-type": "application/json" },
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  order.calls.length = 0;
  vi.spyOn(Date, "now").mockReturnValue(NOW);

  requireSessionMock.mockResolvedValue({ userId: USER_ID, error: null });
  requireProUserMock.mockResolvedValue({ userId: USER_ID, error: null });
  checkRateLimitMock.mockResolvedValue({ allowed: true });
  canCreatePostMock.mockResolvedValue({ allowed: true });
  incrementPostUsageMock.mockResolvedValue(undefined);
  connectedAccountFindManyMock.mockResolvedValue([
    { id: ACCOUNT_ID, userId: USER_ID, platform: "INSTAGRAM", username: "ig_user" },
  ]);
  connectedAccountCountMock.mockResolvedValue(1);
  campaignFindFirstMock.mockResolvedValue({ id: "camp-1", userId: USER_ID });
  uploadBufferMock.mockResolvedValue(undefined);
  deleteStorageObjectMock.mockResolvedValue(undefined);
  videoCreateMock.mockResolvedValue({ id: "vid-1" });
  syncReviewLinkMock.mockResolvedValue(undefined);
  postNeedsApprovalMock.mockReturnValue(false);
  isVaGridManagedMock.mockReturnValue(false);

  scheduledPostCreateMock.mockImplementation(async () => {
    order.calls.push("create");
    return { id: "post-1", userId: USER_ID, description: "", scheduledAt: new Date(SCHEDULED_ISO), videoId: "vid-1", status: "SCHEDULED" };
  });
  scheduledPostUpdateMock.mockImplementation(async () => {
    order.calls.push("update");
    return { id: "post-1" };
  });
  postQueueAddMock.mockImplementation(async () => {
    order.calls.push("queue.add");
  });
  enqueuePostReminderMock.mockImplementation(async () => {
    order.calls.push("reminder");
  });
  warmupReminderMock.mockImplementation(async () => {
    order.calls.push("vaWarmupReminder");
  });
  mintWarmupTasksMock.mockImplementation(async () => {
    order.calls.push("mintWarmupTasks");
  });

  stubDriveFetch();
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("POST /api/videos/from-drive-batch — publish-enqueue sequence", () => {
  it("stamps publishJobId = post-<id>-<now> and queues that same jobId with the right delay", async () => {
    const res = await POST(makeRequest());
    const json = await res.json();
    expect(json.results[0].status).toBe("success");

    const expectedJobId = `post-post-1-${NOW}`;

    expect(scheduledPostUpdateMock).toHaveBeenCalledTimes(1);
    expect(scheduledPostUpdateMock.mock.calls[0][0]).toEqual({
      where: { id: "post-1" },
      data: { publishJobId: expectedJobId },
    });

    expect(postQueueAddMock).toHaveBeenCalledTimes(1);
    expect(postQueueAddMock.mock.calls[0]).toEqual([
      "publish-post",
      { scheduledPostId: "post-1" },
      { delay: TWO_HOURS, jobId: expectedJobId },
    ]);
  });

  // TOMBSTONE + INVERSION (2026-08-08): the tail used to end in
  // "vaWarmupReminder", and the case below pinned that the reminder got the
  // SESSION user id. Both went with the in-app warmup product.
  it("orders create -> update -> queue.add -> reminder", async () => {
    await POST(makeRequest());
    expect(order.calls).toEqual(["create", "update", "queue.add", "reminder"]);
  });

  it("reminds with the scheduled date and fires NO VA warmup reminder", async () => {
    await POST(makeRequest());

    const [remindId, remindAt] = enqueuePostReminderMock.mock.calls[0];
    expect(remindId).toBe("post-1");
    expect((remindAt as Date).toISOString()).toBe(SCHEDULED_ISO);

    expect(warmupReminderMock).not.toHaveBeenCalled();
  });

  it("does NOT mint VaWarmupTask rows for a non-managed import", async () => {
    await POST(makeRequest());
    expect(mintWarmupTasksMock).not.toHaveBeenCalled();
  });

  it("a HELD (PENDING_APPROVAL) import enqueues nothing", async () => {
    postNeedsApprovalMock.mockReturnValue(true);

    const res = await POST(makeRequest());
    const json = await res.json();
    expect(json.results[0].status).toBe("success");

    expect(scheduledPostCreateMock).toHaveBeenCalledTimes(1);
    expect(scheduledPostUpdateMock).not.toHaveBeenCalled();
    expect(postQueueAddMock).not.toHaveBeenCalled();
    expect(enqueuePostReminderMock).not.toHaveBeenCalled();
    expect(warmupReminderMock).not.toHaveBeenCalled();
  });
});
