/**
 * Integration tests for editor/VA notification dispatch on PATCH /api/posts/[id].
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const {
  requireSessionMock,
  prismaMock,
  publishPostEventMock,
  notifyEditorsMock,
  notifyVaMock,
  postQueueMock,
} = vi.hoisted(() => ({
  requireSessionMock: vi.fn(),
  prismaMock: {
    scheduledPost: {
      findFirst: vi.fn(),
      update: vi.fn(),
      // The parent write is now a CAS (updateMany on id+status+publishJobId) plus
      // a findUnique refetch. Each test configures the written row via
      // `update.mockResolvedValue`; findUnique reuses it (see beforeEach).
      updateMany: vi.fn(),
      findUnique: vi.fn(),
    },
    postTarget: {
      findMany: vi.fn(),
      count: vi.fn(),
    },
    engagementSession: {
      findMany: vi.fn(),
      updateMany: vi.fn(),
    },
    postEditAsset: { count: vi.fn() },
    campaign: { findUnique: vi.fn() },
    user: { findUnique: vi.fn() },
    editorAssignment: { findMany: vi.fn(), findUnique: vi.fn() },
    // HAND_OFF re-reads its job under the post's row lock in a transaction.
    $transaction: vi.fn(async (fn: (tx: unknown) => unknown) => fn(prismaMock)),
    $queryRaw: vi.fn(async () => []),
  },
  publishPostEventMock: vi.fn(),
  notifyEditorsMock: vi.fn(),
  notifyVaMock: vi.fn(),
  postQueueMock: {
    add: vi.fn(),
    getJob: vi.fn(),
  },
}));

vi.mock("@/lib/session", () => ({ requireSession: requireSessionMock }));
vi.mock("@/lib/community", () => ({ resolveActingUserId: vi.fn() }));
vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));
vi.mock("@/lib/queue", () => ({
  postQueue: postQueueMock,
  engagementQueue: { add: vi.fn() },
  cancelWarmupJobs: vi.fn(),
  cancelPostReminderJob: vi.fn(),
  enqueuePostReminder: vi.fn(),
}));
vi.mock("@/lib/redis-pubsub", () => ({ publishPostEvent: publishPostEventMock }));
vi.mock("@/lib/storage", () => ({
  createSignedDownloadUrl: vi.fn(),
  deleteStorageObject: vi.fn(),
  getPublicUrl: vi.fn(),
}));
vi.mock("@/lib/plan", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/plan")>()),
  canCreatePost: vi.fn(),
}));
vi.mock("@/lib/notification-service", () => ({
  notifyEditorsVideoHandedOff: notifyEditorsMock,
  notifyVaVideoScheduled: notifyVaMock,
}));

import { PATCH } from "@/app/api/posts/[id]/route";

const USER_ID = "creator-1";
const POST_ID = "post-1";

function makeReq(body: unknown): NextRequest {
  return new NextRequest(`http://localhost/api/posts/${POST_ID}`, {
    method: "PATCH",
    body: JSON.stringify(body),
    headers: { "Content-Type": "application/json" },
  });
}

const params = Promise.resolve({ id: POST_ID });

function futureIso(msAhead = 120_000): string {
  return new Date(Date.now() + msAhead).toISOString();
}

beforeEach(() => {
  vi.clearAllMocks();
  requireSessionMock.mockResolvedValue({ userId: USER_ID, error: null });
  notifyEditorsMock.mockResolvedValue(undefined);
  notifyVaMock.mockResolvedValue(undefined);
  postQueueMock.getJob.mockResolvedValue(null);
  postQueueMock.add.mockResolvedValue(undefined);
  prismaMock.postTarget.findMany.mockResolvedValue([]);
  prismaMock.postTarget.count.mockResolvedValue(1);
  prismaMock.engagementSession.findMany.mockResolvedValue([]);
  prismaMock.postEditAsset.count.mockResolvedValue(0);
  prismaMock.campaign.findUnique.mockResolvedValue(null);
  prismaMock.user.findUnique.mockResolvedValue({
    // WAS "FREE". Owner, 2026-09-04: *"Editing is only included in the Pro
    // and Max plans."* `canUseEditing` now carries that plan FLOOR
    // (editing-intake-01: /editing bounced a LITE creator to /billing while
    // the HAND_OFF API accepted their clips), so a FREE fixture makes every
    // hand-off in this file a 403 and stops it testing its own subject. The
    // plan is scaffolding here; the subject is unchanged.
    plan: "PRO",
    trialEndsAt: null,
    stripeSubscriptionId: null,
    trialDecisionMade: true,
  });
  prismaMock.editorAssignment.findMany.mockResolvedValue([
    { editorUserId: "editor-sam", brandId: null, editor: { name: "Sam" } },
  ]);
  prismaMock.editorAssignment.findUnique.mockResolvedValue({ id: "a-1" });
  // Parent CAS: default a winning compare-and-set. The refetch returns the same
  // row each test configures via `scheduledPost.update.mockResolvedValue(...)`.
  prismaMock.scheduledPost.updateMany.mockResolvedValue({ count: 1 });
  prismaMock.scheduledPost.findUnique.mockImplementation((args: unknown) =>
    prismaMock.scheduledPost.update(args),
  );
});

describe("PATCH /api/posts/[id] — editor/VA notification wiring", () => {
  it("dispatches notifyEditorsVideoHandedOff on first transition to EDITING", async () => {
    prismaMock.scheduledPost.findFirst.mockResolvedValue({
      id: POST_ID,
      userId: USER_ID,
      status: "SCHEDULED",
      description: "Summer haul recap",
      script: null,
      creativePhase: "FILMING",
      scheduledAt: null,
      videoId: "vid-1",
      referenceVideoId: "reference-1",
      campaignId: null,
      publishJobId: null,
      warmupScheduled: false, publishTransport: null,
    });
    prismaMock.scheduledPost.update.mockResolvedValue({
      id: POST_ID,
      userId: USER_ID,
      status: "SCHEDULED",
      description: "Summer haul recap",
      script: null,
      creativePhase: "EDITING",
      scheduledAt: null,
      sortOrder: 0,
      referenceVideoId: "reference-1",
    });

    // The hand-off, NOT a phase-only PATCH. A planner label used to reach this
    // notifier too, so dragging a post you were cutting yourself into the
    // Editing column told your editor a video was ready (lib/posts/editor-hold.ts).
    const res = await PATCH(makeReq({ footageAction: "HAND_OFF" }), { params });

    expect(res.status).toBe(200);
    expect(notifyEditorsMock).toHaveBeenCalledTimes(1);
    expect(notifyEditorsMock).toHaveBeenCalledWith({
      creatorUserId: USER_ID,
      postId: POST_ID,
      // No editor named by this PATCH, so every assigned editor is told — the
      // pre-picker behaviour, kept for an older client.
      editorUserId: null,
      videoLabel: "Summer haul recap",
    });
    expect(notifyVaMock).not.toHaveBeenCalled();
  });

  it("does NOT re-dispatch editor handoff when creativePhase was already EDITING", async () => {
    prismaMock.scheduledPost.findFirst.mockResolvedValue({
      id: POST_ID,
      userId: USER_ID,
      status: "SCHEDULED",
      description: "Already editing",
      script: null,
      creativePhase: "EDITING",
      scheduledAt: null,
      videoId: "vid-1",
      campaignId: null,
      publishJobId: null,
      warmupScheduled: false, publishTransport: null,
    });
    prismaMock.scheduledPost.update.mockResolvedValue({
      id: POST_ID,
      userId: USER_ID,
      status: "SCHEDULED",
      description: "Already editing",
      script: null,
      creativePhase: "EDITING",
      scheduledAt: null,
      sortOrder: 1,
    });

    const res = await PATCH(makeReq({ sortOrder: 1 }), { params });

    expect(res.status).toBe(200);
    expect(notifyEditorsMock).not.toHaveBeenCalled();
  });

  it("dispatches notifyVaVideoScheduled on first-time schedule", async () => {
    const at = futureIso();
    prismaMock.scheduledPost.findFirst.mockResolvedValue({
      id: POST_ID,
      userId: USER_ID,
      status: "SCHEDULED",
      description: "Clip for Friday",
      script: null,
      creativePhase: "FILMING",
      scheduledAt: null,
      videoId: "vid-1",
      campaignId: null,
      publishJobId: null,
      warmupScheduled: false, publishTransport: null,
    });
    prismaMock.scheduledPost.update.mockResolvedValue({
      id: POST_ID,
      userId: USER_ID,
      status: "SCHEDULED",
      description: "Clip for Friday",
      script: null,
      creativePhase: "FILMING",
      scheduledAt: new Date(at),
      sortOrder: 0,
    });

    const res = await PATCH(makeReq({ scheduledAt: at }), { params });

    expect(res.status).toBe(200);
    expect(notifyVaMock).toHaveBeenCalledTimes(1);
    expect(notifyVaMock).toHaveBeenCalledWith({
      creatorUserId: USER_ID,
      postId: POST_ID,
      videoLabel: "Clip for Friday",
    });
    expect(notifyEditorsMock).not.toHaveBeenCalled();
  });

  it("does NOT re-dispatch VA notify when rescheduling an already-scheduled post", async () => {
    const existing = new Date(futureIso(300_000));
    const next = futureIso(600_000);
    prismaMock.scheduledPost.findFirst.mockResolvedValue({
      id: POST_ID,
      userId: USER_ID,
      status: "SCHEDULED",
      description: "Reschedule me",
      script: null,
      creativePhase: "FILMING",
      scheduledAt: existing,
      videoId: "vid-1",
      campaignId: null,
      publishJobId: "post-post-1-old",
      warmupScheduled: false, publishTransport: null,
    });
    prismaMock.scheduledPost.update.mockResolvedValue({
      id: POST_ID,
      userId: USER_ID,
      status: "SCHEDULED",
      description: "Reschedule me",
      script: null,
      creativePhase: "FILMING",
      scheduledAt: new Date(next),
      sortOrder: 0,
    });

    const res = await PATCH(makeReq({ scheduledAt: next }), { params });

    expect(res.status).toBe(200);
    expect(notifyVaMock).not.toHaveBeenCalled();
  });
});
