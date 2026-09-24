/**
 * A PLANNER LABEL MUST NOT BECOME A HAND-OFF.
 *
 * ── The defect this pins ───────────────────────────────────────────────────
 * Owner, 2026-08-20: *"for the vids that are in there I havent sent them to an
 * editor"*. `EDITING` is BOTH an ordinary planner phase
 * (lib/planner/creative-phase.ts) and the editor hold
 * (lib/posts/editor-hold.ts). A plain `PATCH { creativePhase: "EDITING" }`
 * therefore produced, with nothing sent to anybody:
 *
 *   - `/editing` listing the post as "Sent to your editor" with a "Pull it
 *     back" button;
 *   - the org's editor seeing it in their queue (lib/editor/videos.ts keys on
 *     the same column) plus a "Video ready for editing" notification;
 *   - and the publish worker holding the post FOREVER (worker/index.ts, the
 *     `editorHoldReason` return) — status stays SCHEDULED, the
 *     overdue-SCHEDULED cron re-enqueues it, and it hits the same hold again.
 *
 * The fix narrows the way IN, never the hold itself: `isOutAtEditor` is
 * untouched, so a post whose clips really ARE at an editor is still held
 * exactly as PR #1351 requires. The third test below is what pins that.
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
import { editorHoldReason, isOutAtEditor } from "@/lib/posts/editor-hold";
import { resolveEditingState } from "@/components/creator-editing/editing-queue-format";
import { canWithdraw } from "@/components/creator-editing/editing-queue-format";

function makeReq(body: unknown): NextRequest {
  return new NextRequest(`http://localhost/api/posts/${POST_ID}`, {
    method: "PATCH",
    body: JSON.stringify(body),
    headers: { "Content-Type": "application/json" },
  });
}

const params = Promise.resolve({ id: POST_ID });

/** A creator's own scheduled post: video attached, no editor anywhere near it. */
function selfEditedPost() {
  return {
    id: POST_ID,
    userId: USER_ID,
    status: "SCHEDULED",
    description: "My own cut",
    script: null,
    creativePhase: "FILMING",
    editorState: "NOT_STARTED",
    footageApprovedAt: null,
    editRevisionCount: 0,
    scheduledAt: null,
    videoId: "vid-1",
    editedVideoId: null,
    editorDeliveredAt: null,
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
  prismaMock.postEditAsset.count.mockResolvedValue(0);
  prismaMock.engagementSession.findMany.mockResolvedValue([]);
  prismaMock.scheduledPost.updateMany.mockResolvedValue({ count: 1 });
  prismaMock.scheduledPost.findUnique.mockImplementation((args: unknown) =>
    prismaMock.scheduledPost.update(args),
  );
  prismaMock.scheduledPost.update.mockResolvedValue({
    ...selfEditedPost(),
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
    { editorUserId: SAM, brandId: null, editor: { name: "Sam" } },
  ]);
  prismaMock.editorAssignment.findUnique.mockResolvedValue({ id: "a-1" });
  prismaMock.campaign.findUnique.mockResolvedValue(null);
  prismaMock.scheduledPost.findFirst.mockResolvedValue(selfEditedPost());
});

describe("PATCH /api/posts/[id] — creativePhase cannot enter the editor hold", () => {
  it("REFUSES a phase-only move into EDITING and writes nothing", async () => {
    const res = await PATCH(makeReq({ creativePhase: "EDITING" }), { params });

    expect(res.status).toBe(409);
    expect(prismaMock.scheduledPost.update).not.toHaveBeenCalled();
    // The editor must not be told about a hand-off that did not happen.
    expect(notifyEditorsMock).not.toHaveBeenCalled();
  });

  it("still accepts every other phase", async () => {
    for (const phase of ["NOT_STARTED", "FILMING", "FEEDBACK", "POSTED"]) {
      vi.clearAllMocks();
      prismaMock.scheduledPost.findFirst.mockResolvedValue(selfEditedPost());
      prismaMock.scheduledPost.update.mockResolvedValue({
        ...selfEditedPost(),
        creativePhase: phase,
      });
      prismaMock.scheduledPost.findUnique.mockImplementation((args: unknown) =>
        prismaMock.scheduledPost.update(args),
      );
      const res = await PATCH(makeReq({ creativePhase: phase }), { params });
      expect(res.status).toBe(200);
    }
  });

  it("still accepts a reorder INSIDE the Editing group of a real hand-off", async () => {
    // A cross-phase drag sends creativePhase + sortOrder together; a row that is
    // ALREADY at an editor re-asserts EDITING and must not 409.
    prismaMock.scheduledPost.findFirst.mockResolvedValue({
      ...selfEditedPost(),
      creativePhase: "EDITING",
    });

    const res = await PATCH(
      makeReq({ creativePhase: "EDITING", sortOrder: 500 }),
      { params },
    );

    expect(res.status).toBe(200);
  });

  it("ACCEPTS the real hand-off, which is the only way into EDITING", async () => {
    const res = await PATCH(
      makeReq({ footageAction: "HAND_OFF", handOffEditorUserId: SAM }),
      { params },
    );

    expect(res.status).toBe(200);
    // The parent write is a CAS: updateMany on id + status + publishJobId.
    const phases = prismaMock.scheduledPost.updateMany.mock.calls.map(
      (c) => (c[0] as { data?: Record<string, unknown> })?.data?.creativePhase,
    );
    expect(phases).toContain("EDITING");
  });
});

describe("the protection PR #1351 added is unchanged", () => {
  it("HOLDS a post whose raw clips are genuinely at an editor", () => {
    const handedOff = {
      creativePhase: "EDITING",
      videoId: "raw-clips",
      editedVideoId: null,
    };
    expect(isOutAtEditor(handedOff)).toBe(true);
    expect(editorHoldReason(handedOff)).toContain("with your editor");
  });

  it("PUBLISHES a creator's own post that never went to an editor", () => {
    // With the fix, this row can no longer be phase-EDITING at all, so nothing
    // holds it. That is the second half of the reported bug: a planner label
    // used to strand a post at SCHEDULED forever.
    const selfEdited = {
      creativePhase: "FILMING",
      videoId: "vid-1",
      editedVideoId: null,
    };
    expect(editorHoldReason(selfEdited)).toBeNull();
  });
});

describe("/editing lists only real hand-offs", () => {
  const base = {
    status: "SCHEDULED",
    editorState: "NOT_STARTED",
    editRevisionCount: 0,
    editedVideoId: null,
    editorDeliveredAt: null,
    videoId: "vid-1",
  };

  it("does NOT list a creator's own post, and offers no Pull it back", () => {
    const state = resolveEditingState({
      ...base,
      creativePhase: "FILMING",
      editAssetCount: 0,
    });
    expect(state).toBeNull();
    expect(canWithdraw(state)).toBe(false);
  });

  it("DOES list a real hand-off, with Pull it back", () => {
    const state = resolveEditingState({
      ...base,
      creativePhase: "EDITING",
      editAssetCount: 2,
    });
    expect(state).toBe("AWAITING_EDITOR");
    expect(canWithdraw(state)).toBe(true);
  });
});


describe("manual columns preserve existing editor work", () => {
  it("does not mint a named editor deadline when a batch sibling leaves Editing", async () => {
    prismaMock.scheduledPost.findFirst.mockResolvedValue({
      ...selfEditedPost(), creativePhase: "EDITING", editorState: "NOT_STARTED",
      editClaimDueAt: null, editDeliveryDueAt: null, plannedEditRequests: [],
      batchEditRequest: { id: "batch-1", status: "DELIVERED" },
    });
    const res = await PATCH(makeReq({ creativePhase: "FILMING" }), { params });
    expect(res.status).toBe(200);
    const writes = prismaMock.scheduledPost.updateMany.mock.calls.map(([call]) => call);
    expect(writes.some((write) => write.data?.editClaimDueAt || write.data?.editDeliveryDueAt)).toBe(false);
  });

  it.each(["NOT_STARTED", "IN_PROGRESS"])("keeps a legacy %s job when moved out of Editing", async (editorState) => {
    prismaMock.scheduledPost.findFirst.mockResolvedValue({
      ...selfEditedPost(), creativePhase: "EDITING", editorState,
      editClaimDueAt: null, editDeliveryDueAt: null, plannedEditRequests: [],
    });
    const res = await PATCH(makeReq({ creativePhase: "FILMING" }), { params });
    expect(res.status).toBe(200);
    expect(prismaMock.scheduledPost.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({creativePhase: "EDITING", editorState,
        editClaimDueAt: null, editDeliveryDueAt: null, plannedEditRequests: { none: {} }, batchEditRequest: null}),
      data: expect.objectContaining(editorState === "IN_PROGRESS"
        ? {creativePhase: "FILMING", editDeliveryDueAt: expect.any(Date), editClaimDueAt: null}
        : {creativePhase: "FILMING", editClaimDueAt: expect.any(Date), editDeliveryDueAt: null}),
    }));
    expect(notifyEditorsMock).not.toHaveBeenCalled();
  });

  it.each([
    {editClaimDueAt: new Date(), plannedEditRequests: []},
    {plannedEditRequests: [{status: "CLAIMED"}]},
  ])("lets a real job return to Editing", async (job) => {
    prismaMock.scheduledPost.findFirst.mockResolvedValue({...selfEditedPost(), ...job});
    const res = await PATCH(makeReq({creativePhase: "EDITING"}), {params});
    expect(res.status).toBe(200);
  });

  it("does not recreate a cancelled pool job when moving its column", async () => {
    prismaMock.scheduledPost.findFirst.mockResolvedValue({...selfEditedPost(),
      creativePhase: "EDITING", plannedEditRequests: [{status: "CANCELLED"}]});
    const res = await PATCH(makeReq({creativePhase: "FILMING"}), {params});
    expect(res.status).toBe(200);
    const write = prismaMock.scheduledPost.updateMany.mock.calls[0][0];
    expect(write.data).not.toHaveProperty("editClaimDueAt");
    expect(write.data).not.toHaveProperty("editDeliveryDueAt");
  });

  it("refuses a stale legacy move if the editor finished since the read", async () => {
    prismaMock.scheduledPost.findFirst.mockResolvedValue({...selfEditedPost(),
      creativePhase: "EDITING", plannedEditRequests: []});
    prismaMock.scheduledPost.updateMany.mockResolvedValueOnce({count: 0});
    const res = await PATCH(makeReq({creativePhase: "FILMING"}), {params});
    expect(res.status).toBe(409);
  });
});
