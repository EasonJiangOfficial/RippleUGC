/**
 * P0 REGRESSION: the creator could not accept their editor's delivered cut.
 *
 * The delivered `Video` row belongs to the EDITOR (app/api/editor/videos/[id]
 * 403s unless `delivered.userId === editorUserId`), but "Use this video"
 * (components/posts/EditorDeliveryCard.tsx) is an ordinary
 * `PATCH /api/posts/[id] { videoId }` whose ownership check matched
 * `userId: <creator>`. So the accept always 404'd. Combined with the publish
 * hold from #1352 (a post is held until `videoId === editedVideoId`), every
 * post with a delivered cut became unpublishable.
 *
 * The exception is scoped to THIS post's `editedVideoId`, so the three
 * refusals below must stay refusals.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const {
  requireSessionMock,
  prismaMock,
  txQueryRawMock,
  txLockedFindUniqueMock,
  txUpdateMock,
  txLiveFindManyMock,
  deleteManyMock,
  createManyMock,
  postQueueAddMock,
  postQueueGetJobMock,
} = vi.hoisted(() => ({
  requireSessionMock: vi.fn(),
  txQueryRawMock: vi.fn(),
  txLockedFindUniqueMock: vi.fn(),
  txUpdateMock: vi.fn(),
  txLiveFindManyMock: vi.fn(),
  deleteManyMock: vi.fn(),
  createManyMock: vi.fn(),
  postQueueAddMock: vi.fn(),
  postQueueGetJobMock: vi.fn(),
  prismaMock: {
    scheduledPost: { findFirst: vi.fn(), update: vi.fn(), updateMany: vi.fn(), findUnique: vi.fn() },
    campaign: { findFirst: vi.fn(), findUnique: vi.fn() },
    connectedAccount: { findMany: vi.fn() },
    user: { findUnique: vi.fn() },
    video: { findFirst: vi.fn(), delete: vi.fn() },
    postTarget: { findMany: vi.fn(), count: vi.fn() },
    engagementSession: { findMany: vi.fn(), updateMany: vi.fn() },
    $transaction: vi.fn(),
  },
}));

vi.mock("@/lib/session", () => ({ requireSession: requireSessionMock }));
vi.mock("@/lib/community", () => ({ resolveActingUserId: vi.fn() }));
vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));
vi.mock("@/lib/queue", () => ({
  postQueue: { add: postQueueAddMock, getJob: postQueueGetJobMock },
  engagementQueue: { add: vi.fn() },
  cancelWarmupJobs: vi.fn(),
  cancelPostReminderJob: vi.fn(),
  enqueuePostReminder: vi.fn(),
}));
vi.mock("@/lib/va/warmup-reminder", () => ({
  scheduleVaWarmupRemindersForUltraPost: vi.fn(),
}));
vi.mock("@/lib/redis-pubsub", () => ({ publishPostEvent: vi.fn() }));
vi.mock("@/lib/storage", () => ({
  createSignedDownloadUrl: vi.fn(),
  deleteStorageObject: vi.fn(),
  getPublicUrl: vi.fn(),
}));
vi.mock("@/lib/plan", () => ({ canCreatePost: vi.fn(), EFFECTIVE_PLAN_SELECT: {} }));
vi.mock("@/lib/approval/gate", () => ({ postNeedsApproval: vi.fn(() => false) }));
vi.mock("@/lib/messaging", () => ({
  notifyApprovalRequest: vi.fn(async () => ({ sent: [], skipped: [], failed: [] })),
}));
vi.mock("@/lib/notification-service", () => ({
  notifyEditorsRevisionRequested: vi.fn(),
  notifyEditorsVideoHandedOff: vi.fn(),
  notifyVaVideoScheduled: vi.fn(),
}));
vi.mock("@/lib/alerts/record", async () =>
  (await import("@/__tests__/helpers/alerts-record-mock")).alertsRecordMock({
    recordAlert: vi.fn(),
  }),
);

import { PATCH } from "@/app/api/posts/[id]/route";
import { hasUnacceptedEdit } from "@/lib/posts/editor-hold";

const CREATOR = "user-creator";
const EDITOR = "user-editor";
const STRANGER = "user-stranger";
const POST_ID = "post-1";
const IG_ID = "acct-ig";
const OLD_JOB = "post-post-1-1000000000000";
const RAW_CLIPS = "vid-raw-clips";
const EDITED_CUT = "vid-edited-cut";
/** The cut delivered on a DIFFERENT post, owned by the same editor. */
const OTHER_POSTS_CUT = "vid-other-posts-cut";
const STRANGERS_VIDEO = "vid-stranger";
const CREATORS_OTHER_VIDEO = "vid-own-2";

const params = Promise.resolve({ id: POST_ID });
const FUTURE_AT = new Date(Date.now() + 6 * 60 * 60 * 1000);

/** The real ownership table the route queries against. */
const VIDEO_OWNER: Record<string, string> = {
  [RAW_CLIPS]: CREATOR,
  [EDITED_CUT]: EDITOR,
  [OTHER_POSTS_CUT]: EDITOR,
  [STRANGERS_VIDEO]: STRANGER,
  [CREATORS_OTHER_VIDEO]: CREATOR,
};

function makeReq(body: unknown): NextRequest {
  return new NextRequest(`http://localhost/api/posts/${POST_ID}`, {
    method: "PATCH",
    body: JSON.stringify(body),
    headers: { "Content-Type": "application/json" },
  });
}

/** A post whose editor has DELIVERED: the cut is on editedVideoId, not videoId. */
function makePost(overrides: Record<string, unknown> = {}) {
  return {
    id: POST_ID,
    userId: CREATOR,
    status: "SCHEDULED",
    description: "a real post",
    videoId: RAW_CLIPS,
    campaignId: null,
    publishJobId: OLD_JOB,
    scheduledAt: FUTURE_AT,
    creativePhase: "FEEDBACK",
    editorState: "DONE",
    editedVideoId: EDITED_CUT,
    footageApprovedAt: null,
    editRevisionCount: 0,
    warmupScheduled: false,
    sortOrder: 0,
    manualPostUrls: null,
    creatorRequireApproval: false,
    vaGridManaged: false,
    publishTransport: null,
    ...overrides,
  };
}

function makeUpdated(overrides: Record<string, unknown> = {}) {
  return {
    id: POST_ID,
    userId: CREATOR,
    status: "SCHEDULED",
    videoId: RAW_CLIPS,
    editedVideoId: EDITED_CUT,
    scheduledAt: FUTURE_AT,
    campaignId: null,
    warmupScheduled: false,
    creativePhase: "FEEDBACK",
    sortOrder: 0,
    footageApprovedAt: null,
    description: "a real post",
    script: null,
    ...overrides,
  };
}

/** Whichever update path the request took carried the write. */
function writtenData(): Record<string, unknown> {
  const calls = [
    ...txUpdateMock.mock.calls,
    ...prismaMock.scheduledPost.update.mock.calls,
    ...prismaMock.scheduledPost.updateMany.mock.calls,
  ];
  const hit = calls.find(
    (c) => (c?.[0] as { data?: Record<string, unknown> } | undefined)?.data?.videoId !== undefined,
  );
  return (hit?.[0] as { data: Record<string, unknown> } | undefined)?.data ?? {};
}

/** No write of any kind reached the post row. */
function noWrite(): boolean {
  return (
    txUpdateMock.mock.calls.length === 0 &&
    prismaMock.scheduledPost.update.mock.calls.length === 0 &&
    prismaMock.scheduledPost.updateMany.mock.calls.length === 0
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  requireSessionMock.mockResolvedValue({ userId: CREATOR, error: null });
  prismaMock.scheduledPost.findFirst.mockResolvedValue(makePost());
  prismaMock.scheduledPost.update.mockResolvedValue(makeUpdated());
  prismaMock.scheduledPost.findUnique.mockResolvedValue(makeUpdated());
  prismaMock.scheduledPost.updateMany.mockResolvedValue({ count: 1 });
  txUpdateMock.mockResolvedValue(makeUpdated());
  prismaMock.connectedAccount.findMany.mockResolvedValue([
    { id: IG_ID, platform: "INSTAGRAM", username: "creator" },
  ]);
  prismaMock.postTarget.findMany.mockResolvedValue([{ id: "t1", connectedAccountId: IG_ID }]);
  prismaMock.user.findUnique.mockResolvedValue({ id: CREATOR, plan: "PRO" });
  // REAL ownership: the row comes back only when the owner matches the query.
  prismaMock.video.findFirst.mockImplementation(
    async ({ where }: { where: { id: string; userId: string } }) =>
      VIDEO_OWNER[where.id] === where.userId
        ? { id: where.id, userId: where.userId, filename: "clip.mp4" }
        : null,
  );
  prismaMock.postTarget.count.mockResolvedValue(1);
  prismaMock.engagementSession.findMany.mockResolvedValue([]);
  postQueueGetJobMock.mockResolvedValue({ remove: vi.fn() });
  postQueueAddMock.mockResolvedValue(undefined);
  txLockedFindUniqueMock.mockResolvedValue({ status: "SCHEDULED", publishJobId: OLD_JOB });
  txLiveFindManyMock.mockResolvedValue([{ id: "t1", connectedAccountId: IG_ID }]);
  prismaMock.$transaction.mockImplementation(
    async (fn: (tx: unknown) => Promise<unknown>) =>
      fn({
        $queryRaw: txQueryRawMock,
        scheduledPost: { findUnique: txLockedFindUniqueMock, update: txUpdateMock },
        postTarget: {
          findMany: txLiveFindManyMock,
          deleteMany: deleteManyMock,
          createMany: createManyMock,
        },
      }),
  );
});

describe('PATCH /api/posts/[id] — the creator accepts their editor\'s delivered cut', () => {
  it("OWNER PATH: \"Use this video\" succeeds, writes videoId = editedVideoId, and releases the #1352 hold", async () => {
    const res = await PATCH(makeReq({ videoId: EDITED_CUT }), { params });

    expect(res.status).toBe(200);
    expect(writtenData().videoId).toBe(EDITED_CUT);
    // The hold is "delivered cut is not the video we publish". Accepting ends it.
    expect(
      hasUnacceptedEdit({ videoId: EDITED_CUT, editedVideoId: EDITED_CUT }),
    ).toBe(false);
  });

  it("REFUSES a video that is neither the creator's nor this post's delivered cut", async () => {
    const res = await PATCH(makeReq({ videoId: STRANGERS_VIDEO }), { params });

    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "Video not found" });
    expect(noWrite()).toBe(true);
  });

  it("REFUSES another post's editedVideoId — the exception is scoped to THIS post", async () => {
    const res = await PATCH(makeReq({ videoId: OTHER_POSTS_CUT }), { params });

    expect(res.status).toBe(404);
    expect(noWrite()).toBe(true);
  });

  it("REFUSES the delivered cut on a post that has NO delivery (editedVideoId null)", async () => {
    prismaMock.scheduledPost.findFirst.mockResolvedValue(makePost({ editedVideoId: null }));

    const res = await PATCH(makeReq({ videoId: EDITED_CUT }), { params });

    expect(res.status).toBe(404);
  });

  it("UNAFFECTED: attaching the creator's own video still succeeds", async () => {
    prismaMock.scheduledPost.findFirst.mockResolvedValue(
      makePost({ editedVideoId: null, creativePhase: "FILMING", editorState: "NOT_STARTED" }),
    );
    const res = await PATCH(makeReq({ videoId: CREATORS_OTHER_VIDEO }), { params });

    expect(res.status).toBe(200);
    expect(writtenData().videoId).toBe(CREATORS_OTHER_VIDEO);
  });
});
