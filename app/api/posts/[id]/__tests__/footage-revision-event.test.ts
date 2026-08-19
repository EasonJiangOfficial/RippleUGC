/**
 * PATCH /api/posts/[id] with footageAction: "REQUEST_REVISION" — the CREATOR
 * self-revision path (owner directive 2026-07-10: "iterations per brand
 * should be tracked"). This is the OTHER caller of lib/footage/workflow.ts's
 * REQUEST_REVISION transition besides the VA brand-decision path
 * (lib/va/brand-decision.ts) — a creator sending their OWN feedback cut back
 * to the editor.
 *
 * The parent write + the durable PostRevisionEvent (source CREATOR) must
 * commit in ONE transaction: a crash between the two can never orphan the
 * editRevisionCount bump without its event, or vice versa.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const { requireSessionMock, prismaMock, publishPostEventMock, notifyEditorsMock } =
  vi.hoisted(() => ({
    requireSessionMock: vi.fn(),
    prismaMock: {
      scheduledPost: {
        findFirst: vi.fn(),
        updateMany: vi.fn(),
        findUnique: vi.fn(),
      },
      campaign: {
        findUnique: vi.fn(),
      },
      postRevisionEvent: {
        create: vi.fn(),
      },
      postTarget: {
        findMany: vi.fn(),
        count: vi.fn(),
      },
      engagementSession: {
        findMany: vi.fn(),
        updateMany: vi.fn(),
      },
      // The plain (non-managed, non-retarget) write branch wraps the CAS +
      // event create in ONE transaction ONLY for footageAction
      // REQUEST_REVISION. Every other PATCH path in this file never calls it.
      $transaction: vi.fn(async (fn: (tx: unknown) => unknown) => fn(prismaMock)),
    },
    publishPostEventMock: vi.fn(),
    notifyEditorsMock: vi.fn(),
  }));

vi.mock("@/lib/session", () => ({ requireSession: requireSessionMock }));
vi.mock("@/lib/community", () => ({ resolveActingUserId: vi.fn() }));
vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));
vi.mock("@/lib/queue", () => ({
  postQueue: { add: vi.fn(), getJob: vi.fn().mockResolvedValue(null) },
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
vi.mock("@/lib/plan", () => ({ canCreatePost: vi.fn() }));
vi.mock("@/lib/editor/editing-access", () => ({
  resolveSendClipsAccess: vi.fn().mockResolvedValue({
    allowed: true,
    hasAssignedEditor: true,
    editorName: "Sam",
    label: "Send clips to Sam",
  }),
}));
vi.mock("@/lib/notification-service", () => ({
  notifyEditorsVideoHandedOff: vi.fn().mockResolvedValue(undefined),
  notifyVaVideoScheduled: vi.fn().mockResolvedValue(undefined),
  notifyEditorsRevisionRequested: notifyEditorsMock,
}));

import { PATCH } from "@/app/api/posts/[id]/route";
import { resolveSendClipsAccess } from "@/lib/editor/editing-access";

const USER_ID = "creator-1";
const POST_ID = "post-1";
const params = Promise.resolve({ id: POST_ID });

function makeReq(body: unknown): NextRequest {
  return new NextRequest(`http://localhost/api/posts/${POST_ID}`, {
    method: "PATCH",
    body: JSON.stringify(body),
    headers: { "Content-Type": "application/json" },
  });
}

/** A FEEDBACK/DONE post ready for the creator to send back for revision. */
function feedbackPost(overrides: Record<string, unknown> = {}) {
  return {
    id: POST_ID,
    userId: USER_ID,
    status: "SCHEDULED",
    description: "Nike spring cut",
    script: null,
    creativePhase: "FEEDBACK",
    editorState: "DONE",
    editRevisionCount: 1,
    footageApprovedAt: null,
    scheduledAt: null,
    videoId: "vid-1",
    campaignId: "camp-1",
    publishJobId: null,
    warmupScheduled: false,
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  requireSessionMock.mockResolvedValue({ userId: USER_ID, error: null });
  notifyEditorsMock.mockResolvedValue(undefined);
  prismaMock.postTarget.findMany.mockResolvedValue([]);
  prismaMock.postTarget.count.mockResolvedValue(1);
  prismaMock.engagementSession.findMany.mockResolvedValue([]);
  prismaMock.scheduledPost.updateMany.mockResolvedValue({ count: 1 });
  prismaMock.postRevisionEvent.create.mockResolvedValue({});
  prismaMock.campaign.findUnique.mockResolvedValue({ brandId: "brand-1" });
  prismaMock.scheduledPost.findUnique.mockResolvedValue({
    id: POST_ID,
    userId: USER_ID,
    status: "SCHEDULED",
    description: "Nike spring cut",
    script: null,
    creativePhase: "EDITING",
    editorState: "NOT_STARTED",
    editRevisionCount: 2,
    scheduledAt: null,
    sortOrder: 0,
  });
});

describe("PATCH /api/posts/[id] — CREATOR self-revision PostRevisionEvent", () => {
  it("commits the parent write AND the event in ONE transaction: source CREATOR, note null, brandId resolved, requestedByUserId", async () => {
    prismaMock.scheduledPost.findFirst.mockResolvedValue(feedbackPost());

    const res = await PATCH(makeReq({ footageAction: "REQUEST_REVISION" }), { params });

    expect(res.status).toBe(200);
    expect(prismaMock.$transaction).toHaveBeenCalledTimes(1);
    expect(prismaMock.postRevisionEvent.create).toHaveBeenCalledTimes(1);
    expect(prismaMock.postRevisionEvent.create).toHaveBeenCalledWith({
      data: {
        scheduledPostId: POST_ID,
        source: "CREATOR",
        note: null,
        requestedByUserId: USER_ID,
        brandId: "brand-1",
      },
    });
  });

  it("brandId is null when the post's campaign has no sponsoring brand", async () => {
    prismaMock.scheduledPost.findFirst.mockResolvedValue(feedbackPost());
    prismaMock.campaign.findUnique.mockResolvedValue({ brandId: null });

    await PATCH(makeReq({ footageAction: "REQUEST_REVISION" }), { params });

    expect(prismaMock.postRevisionEvent.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ brandId: null }),
    });
  });

  it("brandId is null when the post has no campaign at all (never queries Campaign)", async () => {
    prismaMock.scheduledPost.findFirst.mockResolvedValue(
      feedbackPost({ campaignId: null }),
    );

    await PATCH(makeReq({ footageAction: "REQUEST_REVISION" }), { params });

    expect(prismaMock.campaign.findUnique).not.toHaveBeenCalled();
    expect(prismaMock.postRevisionEvent.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ brandId: null }),
    });
  });

  it("workflow precondition fails (editor not DONE) → 409, NO parent write, NO event, NO transaction", async () => {
    prismaMock.scheduledPost.findFirst.mockResolvedValue(
      feedbackPost({ editorState: "IN_PROGRESS" }),
    );

    const res = await PATCH(makeReq({ footageAction: "REQUEST_REVISION" }), { params });

    expect(res.status).toBe(409);
    expect(prismaMock.$transaction).not.toHaveBeenCalled();
    expect(prismaMock.scheduledPost.updateMany).not.toHaveBeenCalled();
    expect(prismaMock.postRevisionEvent.create).not.toHaveBeenCalled();
  });

  it("guarded write loses the race (concurrent publish moved the row) → 409, NO event survives", async () => {
    prismaMock.scheduledPost.findFirst.mockResolvedValue(feedbackPost());
    prismaMock.scheduledPost.updateMany.mockResolvedValue({ count: 0 });

    const res = await PATCH(makeReq({ footageAction: "REQUEST_REVISION" }), { params });

    expect(res.status).toBe(409);
    // The event create is only called INSIDE the branch guarded on count===1;
    // proving it wasn't called at all is the observable "rolled back" signal
    // for this mock shape (unlike the VA path's snapshot-rollback store).
    expect(prismaMock.postRevisionEvent.create).not.toHaveBeenCalled();
  });

  it("HAND_OFF never writes a PostRevisionEvent (only REQUEST_REVISION bumps editRevisionCount)", async () => {
    prismaMock.scheduledPost.findFirst.mockResolvedValue(
      feedbackPost({ creativePhase: "FILMING", editorState: "NOT_STARTED" }),
    );
    prismaMock.scheduledPost.findUnique.mockResolvedValue({
      id: POST_ID,
      userId: USER_ID,
      status: "SCHEDULED",
      description: "Nike spring cut",
      script: null,
      creativePhase: "EDITING",
      editorState: "NOT_STARTED",
      scheduledAt: null,
      sortOrder: 0,
    });

    const res = await PATCH(makeReq({ footageAction: "HAND_OFF" }), { params });

    expect(res.status).toBe(200);
    expect(prismaMock.$transaction).not.toHaveBeenCalled();
    expect(prismaMock.postRevisionEvent.create).not.toHaveBeenCalled();
  });

  it("403 HAND_OFF when Lite has no assigned editor", async () => {
    vi.mocked(resolveSendClipsAccess).mockResolvedValueOnce({
      allowed: false,
      hasAssignedEditor: false,
      editorName: null,
      label: "Upload clips to your editor",
    });
    prismaMock.scheduledPost.findFirst.mockResolvedValue(
      feedbackPost({ creativePhase: "FILMING", editorState: "NOT_STARTED" }),
    );

    const res = await PATCH(makeReq({ footageAction: "HAND_OFF" }), { params });

    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: "Upgrade to Pro or Max" });
    expect(prismaMock.scheduledPost.updateMany).not.toHaveBeenCalled();
  });

  it("APPROVE never writes a PostRevisionEvent", async () => {
    prismaMock.scheduledPost.findFirst.mockResolvedValue(feedbackPost());
    prismaMock.scheduledPost.findUnique.mockResolvedValue({
      id: POST_ID,
      userId: USER_ID,
      status: "SCHEDULED",
      description: "Nike spring cut",
      script: null,
      creativePhase: "FEEDBACK",
      editorState: "DONE",
      footageApprovedAt: new Date(),
      scheduledAt: null,
      sortOrder: 0,
    });

    const res = await PATCH(makeReq({ footageAction: "APPROVE" }), { params });

    expect(res.status).toBe(200);
    expect(prismaMock.$transaction).not.toHaveBeenCalled();
    expect(prismaMock.postRevisionEvent.create).not.toHaveBeenCalled();
  });

  it("a plain content edit (no footageAction) never touches the transaction or the ledger", async () => {
    prismaMock.scheduledPost.findFirst.mockResolvedValue(feedbackPost());
    prismaMock.scheduledPost.findUnique.mockResolvedValue({
      id: POST_ID,
      userId: USER_ID,
      status: "SCHEDULED",
      description: "Updated caption",
      script: null,
      creativePhase: "FEEDBACK",
      scheduledAt: null,
      sortOrder: 0,
    });

    const res = await PATCH(makeReq({ description: "Updated caption" }), { params });

    expect(res.status).toBe(200);
    expect(prismaMock.$transaction).not.toHaveBeenCalled();
    expect(prismaMock.postRevisionEvent.create).not.toHaveBeenCalled();
  });
});

/**
 * THE REMAKE UNHOOK.
 *
 * Before this, REQUEST_REVISION wrote only the phase/editor stamps. The
 * delivered cut stayed on `editedVideoId`, and if the creator had already
 * pressed "Use this video" it was also `videoId` — which is what the publish
 * path posts. The phase flip to EDITING holds the row (reason 1 of
 * lib/posts/editor-hold.ts) ONLY until the editor finishes the next round, and
 * FINISH takes no file (the cut may go over by Drive). On that path the phase
 * returns to FEEDBACK with the OLD cut still attached, `hasUnacceptedEdit` is
 * false because `videoId === editedVideoId`, nothing holds the row, and Ripple
 * publishes the exact video the creator asked to be remade.
 */
describe("PATCH /api/posts/[id] — REQUEST_REVISION unhooks the rejected cut", () => {
  /** The written patch, as it reached the database. */
  function writtenPatch(): Record<string, unknown> {
    const call = prismaMock.scheduledPost.updateMany.mock.calls.at(-1);
    return (call?.[0] as { data: Record<string, unknown> }).data;
  }

  it("clears editedVideoId AND videoId when the creator had accepted the cut", async () => {
    prismaMock.scheduledPost.findFirst.mockResolvedValue(
      feedbackPost({ videoId: "cut-1", editedVideoId: "cut-1" }),
    );

    const res = await PATCH(makeReq({ footageAction: "REQUEST_REVISION" }), { params });

    expect(res.status).toBe(200);
    const data = writtenPatch();
    expect(data.editedVideoId).toBeNull();
    expect(data.videoId).toBeNull();
    // And the row is out at the editor again, which is the documented way out
    // of the delivered-but-not-accepted hold.
    expect(data.creativePhase).toBe("EDITING");
  });

  it("NEVER clears the creator's own raw footage", async () => {
    // A composer-raised row: `videoId` holds the clips the creator filmed and
    // `editedVideoId` holds the editor's cut. Only the cut may be unhooked.
    prismaMock.scheduledPost.findFirst.mockResolvedValue(
      feedbackPost({ videoId: "raw-1", editedVideoId: "cut-1" }),
    );

    await PATCH(makeReq({ footageAction: "REQUEST_REVISION" }), { params });

    const data = writtenPatch();
    expect(data.editedVideoId).toBeNull();
    // NOT cleared, and not even mentioned in the patch.
    expect(data.videoId ?? undefined).toBeUndefined();
  });

  it("does nothing extra on a post that never had a delivered cut", async () => {
    prismaMock.scheduledPost.findFirst.mockResolvedValue(
      feedbackPost({ videoId: "raw-1", editedVideoId: null }),
    );

    await PATCH(makeReq({ footageAction: "REQUEST_REVISION" }), { params });

    const data = writtenPatch();
    expect(data.videoId ?? undefined).toBeUndefined();
    expect(data.editedVideoId).toBeNull();
  });
});
