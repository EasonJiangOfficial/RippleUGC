/**
 * A hand-off with STAGED CLIPS and no finished video must be accepted.
 *
 * ── The defect this pins ───────────────────────────────────────────────────
 * PR #1368 added the multi-file clips tray (`PostEditAsset`), and #1372 taught
 * `SendClipsToEditorButton` to enable on `hasVideo || panelHasAssets`. The
 * server kept reading only `Boolean(post.videoId)`, so a creator who dropped
 * five raw clips and no finished video got an ENABLED button that failed on
 * click.
 *
 * That is the third outing for this exact shape in this repo — a client that
 * offers more than the server accepts (the enabled-then-403 on cross-org
 * editors, the enabled-then-403 on the editor upload routes, and now this).
 * It is worth a dedicated test because the two halves live in different files
 * and nothing else makes them agree.
 *
 * Clips-only is not an edge case: it is the ENTIRE Plan flow. That path has no
 * video step by design (`PLAN_TAIL` has `clips` where `POST_TAIL` has `video`;
 * both carry `reference`), so every Plan-flow hand-off arrives with no
 * `videoId`.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const USER_ID = "creator-1";
const POST_ID = "post-1";
const SAM = "editor-sam";

const {
  requireSessionMock,
  prismaMock,
  notifyEditorsMock,
  notifyVaMock,
  postQueueMock,
} = vi.hoisted(() => ({
  requireSessionMock: vi.fn(),
  prismaMock: {
    scheduledPost: {
      findFirst: vi.fn(),
      update: vi.fn(),
      updateMany: vi.fn(),
      findUnique: vi.fn(),
    },
    postEditAsset: { count: vi.fn() },
    postTarget: { findMany: vi.fn(), count: vi.fn() },
    engagementSession: { findMany: vi.fn(), updateMany: vi.fn() },
    campaign: { findUnique: vi.fn() },
    user: { findUnique: vi.fn() },
    editorAssignment: { findMany: vi.fn(), findUnique: vi.fn() },
    // HAND_OFF re-reads its job under the post's row lock in a transaction.
    $transaction: vi.fn(async (fn: (tx: unknown) => unknown) => fn(prismaMock)),
    $queryRaw: vi.fn(async () => []),
  },
  notifyEditorsMock: vi.fn(),
  notifyVaMock: vi.fn(),
  postQueueMock: { add: vi.fn(), getJob: vi.fn() },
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
vi.mock("@/lib/redis-pubsub", () => ({ publishPostEvent: vi.fn() }));
vi.mock("@/lib/storage", () => ({
  createSignedDownloadUrl: vi.fn(),
  deleteStorageObject: vi.fn(),
  getPublicUrl: vi.fn(),
}));
vi.mock("@/lib/notification-service", () => ({
  notifyEditorsVideoHandedOff: notifyEditorsMock,
  notifyVaVideoScheduled: notifyVaMock,
}));

import { PATCH } from "@/app/api/posts/[id]/route";

function makeReq(body: unknown): NextRequest {
  return new NextRequest(`http://localhost/api/posts/${POST_ID}`, {
    method: "PATCH",
    body: JSON.stringify(body),
    headers: { "Content-Type": "application/json" },
  });
}

const params = Promise.resolve({ id: POST_ID });

/** A Plan-flow row: raw clips staged, no finished video, so `videoId` is null. */
function clipsOnlyPost() {
  return {
    id: POST_ID,
    userId: USER_ID,
    status: "SCHEDULED",
    description: "Plan row",
    script: null,
    creativePhase: "FILMING",
    editorState: "NOT_STARTED",
    footageApprovedAt: null,
    editRevisionCount: 0,
    scheduledAt: null,
    videoId: null,
    referenceVideoId: "ref-1",
    campaignId: null,
    publishJobId: null,
    warmupScheduled: false, publishTransport: null,
  };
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
  prismaMock.scheduledPost.updateMany.mockResolvedValue({ count: 1 });
  prismaMock.scheduledPost.findUnique.mockImplementation((args: unknown) =>
    prismaMock.scheduledPost.update(args),
  );
  prismaMock.scheduledPost.update.mockResolvedValue({
    ...clipsOnlyPost(),
    creativePhase: "EDITING",
    sortOrder: 0,
  });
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
    { editorUserId: SAM, brandId: "community-b", editor: { name: "Sam" } },
  ]);
  prismaMock.editorAssignment.findUnique.mockImplementation(
    (args: {
      where?: { editorUserId_creatorUserId?: { editorUserId?: string } };
    }) =>
      args?.where?.editorUserId_creatorUserId?.editorUserId === SAM
        ? { id: "assignment-1" }
        : null,
  );
  prismaMock.campaign.findUnique.mockResolvedValue(null);
  prismaMock.scheduledPost.findFirst.mockResolvedValue(clipsOnlyPost());
});

describe("PATCH /api/posts/[id] HAND_OFF — clips count as footage", () => {
  it("ACCEPTS a hand-off when clips are staged and there is no video", async () => {
    // The whole Plan flow lands here: no video step, so no `videoId`.
    prismaMock.postEditAsset.count.mockResolvedValue(3);

    const res = await PATCH(
      makeReq({ footageAction: "HAND_OFF", handOffEditorUserId: SAM }),
      { params },
    );

    // Reverting the fix makes this a 409 — the button was enabled, the send failed.
    expect(res.status).toBe(200);
    expect(prismaMock.postEditAsset.count).toHaveBeenCalled();
  });

  it("REFUSES a hand-off with neither a video nor any clips", async () => {
    // The refusal must survive: an empty post has nothing to hand over, and
    // widening `hasVideo` must not turn that into a silent success.
    prismaMock.postEditAsset.count.mockResolvedValue(0);

    const res = await PATCH(
      makeReq({ footageAction: "HAND_OFF", handOffEditorUserId: SAM }),
      { params },
    );

    expect(res.status).not.toBe(200);
  });

  it("does NOT query clips when the post already has a video", async () => {
    // The common path must not pay for an extra round trip.
    prismaMock.scheduledPost.findFirst.mockResolvedValue({
      ...clipsOnlyPost(),
      videoId: "vid-1",
    });

    await PATCH(
      makeReq({ footageAction: "HAND_OFF", handOffEditorUserId: SAM }),
      { params },
    );

    expect(prismaMock.postEditAsset.count).not.toHaveBeenCalled();
  });
});
