/**
 * EDITING IS A COLUMN. A HAND-OFF IS A JOB.
 *
 * Owner, 2026-10-13, verbatim: *"this error should not be a thing I should be
 * able to drag whatever I want to editing, it's just a stage doesnt mean I need
 * to send clips to editor to do it, if I send clips to editor it should drag to
 * editing so you have it backwards"*.
 *
 * This file used to pin the opposite ruling (a 409 on a drag into Editing,
 * and a phase-only row counted as "out at the editor"). It now pins:
 *   - a drag into Editing is a plain column write: 200, no job clock, no
 *     editor notification, no publish hold;
 *   - a drag OUT of a plain Editing card mints no fake job;
 *   - HAND_OFF works from any column, Editing included, and is refused only
 *     on job state (clock set, open paid request, unaccepted cut);
 *   - two simultaneous HAND_OFFs on one Editing card: exactly one wins and
 *     exactly one notification goes out.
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
    $transaction: vi.fn(),
    $queryRaw: vi.fn(),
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
import {
  editorHoldReason,
  isOutAtEditor,
  OUT_AT_EDITOR_WHERE,
} from "@/lib/posts/editor-hold";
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

/** A creator's own scheduled post: video attached, no editor job anywhere. */
function selfEditedPost(overrides: Record<string, unknown> = {}) {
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
    referenceVideoId: "ref-1",
    editedVideoId: null,
    editorDeliveredAt: null,
    editClaimDueAt: null,
    editDeliveryDueAt: null,
    plannedEditRequests: [],
    batchEditRequest: null,
    campaignId: null,
    publishJobId: null,
    warmupScheduled: false,
    publishTransport: null,
    ...overrides,
  };
}

type Write = { where: Record<string, unknown>; data: Record<string, unknown> };
const writes = (): Write[] =>
  prismaMock.scheduledPost.updateMany.mock.calls.map(([w]) => w as Write);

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
  // One client: a transaction callback runs against the same mocks.
  prismaMock.$transaction.mockImplementation(async (fn: (tx: unknown) => unknown) => fn(prismaMock));
  prismaMock.$queryRaw.mockResolvedValue([]);
  prismaMock.user.findUnique.mockResolvedValue({
    // PRO: editing is a Pro/Max feature (owner, 2026-09-04), so a HAND_OFF
    // from a FREE fixture would 403 before reaching its subject.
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

describe("PATCH /api/posts/[id] — Editing is an ordinary column", () => {
  it("ACCEPTS a drag into EDITING: stored EDITING, no clock, no editor told", async () => {
    const res = await PATCH(makeReq({ creativePhase: "EDITING" }), { params });

    expect(res.status).toBe(200);
    const [write] = writes();
    expect(write.data.creativePhase).toBe("EDITING");
    expect(write.data).not.toHaveProperty("editClaimDueAt");
    expect(write.data).not.toHaveProperty("editDeliveryDueAt");
    // No job guard on a plain column write.
    expect(write.where).not.toHaveProperty("editClaimDueAt");
    expect(notifyEditorsMock).not.toHaveBeenCalled();
  });

  it("still accepts every other phase", async () => {
    for (const phase of ["NOT_STARTED", "FILMING", "FEEDBACK", "POSTED"]) {
      vi.clearAllMocks();
      prismaMock.scheduledPost.findFirst.mockResolvedValue(selfEditedPost());
      prismaMock.scheduledPost.updateMany.mockResolvedValue({ count: 1 });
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

  it("accepts a reorder inside the Editing group", async () => {
    prismaMock.scheduledPost.findFirst.mockResolvedValue(
      selfEditedPost({ creativePhase: "EDITING" }),
    );
    const res = await PATCH(
      makeReq({ creativePhase: "EDITING", sortOrder: 500 }),
      { params },
    );
    expect(res.status).toBe(200);
  });

  it("moving a plain Editing card OUT mints no fake job (both clocks stay null)", async () => {
    prismaMock.scheduledPost.findFirst.mockResolvedValue(
      selfEditedPost({ creativePhase: "EDITING" }),
    );
    prismaMock.scheduledPost.update.mockResolvedValue({
      ...selfEditedPost(),
      creativePhase: "FILMING",
    });
    const res = await PATCH(makeReq({ creativePhase: "FILMING" }), { params });

    expect(res.status).toBe(200);
    for (const write of writes()) {
      expect(write.data).not.toHaveProperty("editClaimDueAt");
      expect(write.data).not.toHaveProperty("editDeliveryDueAt");
    }
    expect(notifyEditorsMock).not.toHaveBeenCalled();
  });

  it("does not recreate a cancelled pool job when moving its column", async () => {
    prismaMock.scheduledPost.findFirst.mockResolvedValue(selfEditedPost({
      creativePhase: "EDITING",
      plannedEditRequests: [{ status: "CANCELLED" }],
    }));
    const res = await PATCH(makeReq({ creativePhase: "FILMING" }), { params });
    expect(res.status).toBe(200);
    const [write] = writes();
    expect(write.data).not.toHaveProperty("editClaimDueAt");
    expect(write.data).not.toHaveProperty("editDeliveryDueAt");
  });

  it.each([
    { editClaimDueAt: new Date() },
    { plannedEditRequests: [{ status: "CLAIMED" }] },
  ])("lets a real job's card move into Editing too", async (job) => {
    prismaMock.scheduledPost.findFirst.mockResolvedValue(selfEditedPost(job));
    const res = await PATCH(makeReq({ creativePhase: "EDITING" }), { params });
    expect(res.status).toBe(200);
    expect(notifyEditorsMock).not.toHaveBeenCalled();
  });
});

describe("PATCH /api/posts/[id] — HAND_OFF is gated on the job, never the column", () => {
  it.each([null, "", "  "])("refuses a named send without a reference (%s), with no write or notification", async (referenceVideoId) => {
    prismaMock.scheduledPost.findFirst.mockResolvedValue(selfEditedPost({ referenceVideoId }));
    const res = await PATCH(makeReq({ footageAction: "HAND_OFF", handOffEditorUserId: SAM }), { params });
    expect(res.status).toBe(409);
    expect((await res.json()).error).toMatch(/reference video/i);
    expect(writes()).toHaveLength(0);
    expect(notifyEditorsMock).not.toHaveBeenCalled();
  });

  it("refuses a reference detached after the first read but before the locked write", async () => {
    prismaMock.scheduledPost.findUnique.mockImplementation(async (args: { select?: Record<string, unknown> }) =>
      args?.select?.plannedEditRequests
        ? selfEditedPost({ referenceVideoId: null })
        : prismaMock.scheduledPost.update(args),
    );
    const res = await PATCH(makeReq({ footageAction: "HAND_OFF", handOffEditorUserId: SAM }), { params });
    expect(res.status).toBe(409);
    expect(writes()).toHaveLength(0);
    expect(notifyEditorsMock).not.toHaveBeenCalled();
  });
  it.each(["FILMING", "EDITING"])(
    "sends from a plain %s card: 200, moves to EDITING, stamps the claim clock, notifies once",
    async (column) => {
      prismaMock.scheduledPost.findFirst.mockResolvedValue(
        selfEditedPost({ creativePhase: column }),
      );
      const res = await PATCH(
        makeReq({ footageAction: "HAND_OFF", handOffEditorUserId: SAM }),
        { params },
      );

      expect(res.status).toBe(200);
      const [write] = writes();
      expect(write.data.creativePhase).toBe("EDITING");
      expect(write.data.editClaimDueAt).toBeInstanceOf(Date);
      // The CAS that separates two simultaneous sends.
      expect(write.where).toMatchObject({ editClaimDueAt: null, editDeliveryDueAt: null });
      expect(notifyEditorsMock).toHaveBeenCalledTimes(1);
    },
  );

  it.each([
    ["a named job is already out (clock set)", { editClaimDueAt: new Date() }],
    ["the delivery clock is running", { editDeliveryDueAt: new Date() }],
    ["a paid pool request is open", { plannedEditRequests: [{ id: "er-1", status: "AVAILABLE" }] }],
    ["a delivered cut awaits the creator's choice", { editedVideoId: "cut-1" }],
    // F2: an editor already finished a round (the cut was accepted). A fresh
    // send would restart the round numbering and collide on revision keys.
    ["the editor already finished the round (DONE)", { editorState: "DONE", videoId: "cut-1", editedVideoId: "cut-1" }],
  ])("REFUSES with 409 when %s, and writes and tells nothing", async (_label, job) => {
    prismaMock.scheduledPost.findFirst.mockResolvedValue(
      selfEditedPost({ creativePhase: "EDITING", ...job }),
    );
    const res = await PATCH(
      makeReq({ footageAction: "HAND_OFF", handOffEditorUserId: SAM }),
      { params },
    );
    expect(res.status).toBe(409);
    expect(prismaMock.scheduledPost.updateMany).not.toHaveBeenCalled();
    expect(notifyEditorsMock).not.toHaveBeenCalled();
  });

  it("a pool request committed while the send waited for the row lock: the post-lock re-read refuses it (409, no clock, no notify)", async () => {
    // The pre-read (findFirst) saw no job. Then a pool intake committed. The
    // guarded UPDATE alone would still match in Postgres (EvalPlanQual runs
    // its NOT EXISTS subquery on the old snapshot) — this mock models exactly
    // that by accepting the write. Only the fresh read AFTER the row lock,
    // a new statement and so a new snapshot, sees the committed request.
    const lockOrder: string[] = [];
    prismaMock.$queryRaw.mockImplementation(async () => { lockOrder.push("lock"); return []; });
    prismaMock.scheduledPost.findUnique.mockImplementation(async (args: { select?: Record<string, unknown> }) => {
      if (args?.select?.plannedEditRequests) {
        lockOrder.push("re-read");
        return { ...selfEditedPost({ creativePhase: "EDITING" }), plannedEditRequests: [{ id: "er-pool", status: "AVAILABLE" }] };
      }
      return prismaMock.scheduledPost.update(args);
    });
    prismaMock.scheduledPost.findFirst.mockResolvedValue(selfEditedPost({ creativePhase: "EDITING" }));

    const res = await PATCH(
      makeReq({ footageAction: "HAND_OFF", handOffEditorUserId: SAM }),
      { params },
    );

    expect(res.status).toBe(409);
    expect((await res.json()).error).toBe("These clips are already with Ripple editors.");
    expect(lockOrder).toEqual(["lock", "re-read"]);
    for (const write of writes()) expect(write.data).not.toHaveProperty("editClaimDueAt");
    expect(notifyEditorsMock).not.toHaveBeenCalled();
  });

  it("only a HAND_OFF takes the row lock — a plain column move does not", async () => {
    const res = await PATCH(makeReq({ creativePhase: "EDITING" }), { params });
    expect(res.status).toBe(200);
    expect(prismaMock.$queryRaw).not.toHaveBeenCalled();
  });

  it("TWO AT ONCE on one Editing card: exactly one send wins, exactly one notification", async () => {
    // Both requests read the same pre-send row (the race), then the database
    // decides: the write is conditional on "no clock", so the second matches
    // zero rows. This mock applies that WHERE the way Postgres would.
    let row = selfEditedPost({ creativePhase: "EDITING" }) as Record<string, unknown>;
    prismaMock.scheduledPost.findFirst.mockResolvedValue(selfEditedPost({ creativePhase: "EDITING" }));
    prismaMock.scheduledPost.updateMany.mockImplementation(async ({ where, data }: Write) => {
      const guarded = "editClaimDueAt" in where && where.editClaimDueAt === null;
      if (guarded && (row.editClaimDueAt || row.editDeliveryDueAt)) return { count: 0 };
      row = { ...row, ...data };
      return { count: 1 };
    });

    const [a, b] = await Promise.all([
      PATCH(makeReq({ footageAction: "HAND_OFF", handOffEditorUserId: SAM }), { params }),
      PATCH(makeReq({ footageAction: "HAND_OFF", handOffEditorUserId: SAM }), { params }),
    ]);

    expect([a.status, b.status].sort()).toEqual([200, 409]);
    expect(notifyEditorsMock).toHaveBeenCalledTimes(1);
  });
});

describe("the hold reads the job, never the column", () => {
  it("a plain Editing card with a video is NOT held — it publishes", () => {
    const label = { creativePhase: "EDITING", videoId: "vid-1", editedVideoId: null };
    expect(isOutAtEditor(label)).toBe(false);
    expect(editorHoldReason(label)).toBeNull();
  });

  it("HOLDS a post whose raw clips are genuinely at an editor (clock set)", () => {
    const handedOff = {
      creativePhase: "EDITING",
      editClaimDueAt: new Date(),
      videoId: "raw-clips",
      editedVideoId: null,
    };
    expect(isOutAtEditor(handedOff)).toBe(true);
    expect(editorHoldReason(handedOff)).toContain("with your editor");
  });

  it("the Prisma mirror has no column arm", () => {
    expect(JSON.stringify(OUT_AT_EDITOR_WHERE)).not.toContain("creativePhase");
    expect(OUT_AT_EDITOR_WHERE.OR).toHaveLength(2);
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

  it("does NOT list a plain Editing card, and offers no Pull it back", () => {
    const state = resolveEditingState({
      ...base,
      creativePhase: "EDITING",
      editAssetCount: 0,
    });
    expect(state).toBeNull();
    expect(canWithdraw(state)).toBe(false);
  });

  it("DOES list a real hand-off, with Pull it back", () => {
    const state = resolveEditingState({
      ...base,
      creativePhase: "EDITING",
      editClaimDueAt: new Date(),
      editAssetCount: 2,
    });
    expect(state).toBe("AWAITING_EDITOR");
    expect(canWithdraw(state)).toBe(true);
  });
});
