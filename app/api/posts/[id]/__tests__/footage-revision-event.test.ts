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
import {
  RIPPLE_POOL_TARGET,
  SEND_CLIPS_NO_DESTINATION_REASON,
} from "@/lib/editor/send-clips-copy";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const {
  requireSessionMock,
  prismaMock,
  publishPostEventMock,
  notifyEditorsMock,
  createEditRequestMock,
} =
  vi.hoisted(() => ({
    requireSessionMock: vi.fn(),
    createEditRequestMock: vi.fn(),
    prismaMock: {
      scheduledPost: {
        findFirst: vi.fn(),
        updateMany: vi.fn(),
        findUnique: vi.fn(),
        // Must stay uncalled: the pool branch's stale-note clear lives in
        // createEditRequest's link write, after the charge (see below).
        update: vi.fn(),
      },
      campaign: {
        findUnique: vi.fn(),
      },
      // `requestEffectivePlan` reads the row owner's plan. Only the POOL
      // hand-off branch reaches it.
      user: {
        findUnique: vi.fn().mockResolvedValue({ plan: "PRO" }),
      },
      postRevisionEvent: {
        create: vi.fn(),
      },
      // ⚠️ ADDED 2026-08-27 WITH THE CANCEL, NOT TO MAKE A TEST PASS.
      // The pool branch now counts this post's ALREADY-CANCELLED requests so
      // the deterministic `clientKey` can advance after a cancel (a permanent
      // key made a cancelled row un-re-sendable, which stranded the creator's
      // refunded credits). Zero here is the ordinary first send: same key, same
      // one-debit collapse this file's neighbouring case already covers.
      editRequest: {
        count: vi.fn().mockResolvedValue(0),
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
      // event create in ONE transaction for footageAction REQUEST_REVISION,
      // and HAND_OFF takes one for its row lock + fresh job re-read.
      $transaction: vi.fn(async (fn: (tx: unknown) => unknown) => fn(prismaMock)),
      $queryRaw: vi.fn(async () => []),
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
vi.mock("@/lib/plan", () => ({
  canCreatePost: vi.fn(),
  EFFECTIVE_PLAN_SELECT: { plan: true },
  effectivePlan: vi.fn(() => "PRO"),
}));
// The POOL rail (owner, 2026-08-27). Mocked at the boundary: this file is
// about the PATCH route's routing and its ledger, and `createEditRequest`'s
// own money, plan-gate and idempotency behaviour is proven in
// lib/editor/__tests__/marketplace-requests.ts.
vi.mock("@/lib/editor/requests", () => ({
  createEditRequest: createEditRequestMock,
  // The four-value lifecycle. The route reads `CANCELLED` for the attempt
  // count above; omitting it here made the module's export undefined and the
  // route 500'd on a property of undefined, which is a mock gap, not a bug.
  EDIT_REQUEST_STATUS: {
    AVAILABLE: "AVAILABLE",
    CLAIMED: "CLAIMED",
    DELIVERED: "DELIVERED",
    CANCELLED: "CANCELLED",
  },
  // `lib/editor/pool-eligibility.ts` re-exports this list and `isPoolEligiblePlan`
  // reads it. Leave it out and the plan gate throws instead of refusing.
  EDIT_REQUEST_ELIGIBLE_PLANS: ["PRO", "MAX", "ADMIN"],
}));
vi.mock("@/lib/editor/editing-access", () => ({
  resolveSendClipsAccess: vi.fn().mockResolvedValue({
    allowed: true,
    hasAssignedEditor: true,
    editorName: "Sam",
    label: "Send clips to Sam",
    editors: [],
    defaultEditorUserId: null,
    poolEligible: true,
  }),
  isEditorAssignedToCreator: vi.fn().mockResolvedValue(true),
}));
vi.mock("@/lib/notification-service", () => ({
  notifyEditorsVideoHandedOff: vi.fn().mockResolvedValue(undefined),
  notifyVaVideoScheduled: vi.fn().mockResolvedValue(undefined),
  notifyEditorsRevisionRequested: notifyEditorsMock,
}));

import { PATCH } from "@/app/api/posts/[id]/route";
import {
  isEditorAssignedToCreator,
  resolveSendClipsAccess,
} from "@/lib/editor/editing-access";
import { notifyEditorsVideoHandedOff } from "@/lib/notification-service";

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
    referenceVideoId: "ref-1",
    // The editor's delivered cut. The ledger row stamps it as
    // `supersededVideoId` so this round's cut stays identifiable once the next
    // delivery overwrites `editedVideoId`.
    editedVideoId: "edited-cut-1",
    campaignId: "camp-1",
    publishJobId: null,
    warmupScheduled: false,
    publishTransport: null,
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
    referenceVideoId: "ref-1",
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
        // THE ROUND: editRevisionCount was 1, so this row opens round 2 — the
        // same 2 the guarded write in this transaction bumped the column to.
        revisionNumber: 2,
        // THE CUT IT REJECTS, so the next delivery overwriting `editedVideoId`
        // no longer destroys the history.
        supersededVideoId: "edited-cut-1",
      },
    });
  });

  it("the round number is editRevisionCount AFTER the bump, not a running row count", async () => {
    // `editRevisionCount` pre-dates the ledger table and already counted rounds
    // nobody wrote a row for, so a post can sit at 4 with zero ledger rows. The
    // next round is 5.
    prismaMock.scheduledPost.findFirst.mockResolvedValue(
      feedbackPost({ editRevisionCount: 4 }),
    );

    await PATCH(makeReq({ footageAction: "REQUEST_REVISION" }), { params });

    expect(prismaMock.postRevisionEvent.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ revisionNumber: 5 }),
    });
  });

  it("no delivered cut → supersededVideoId is null, never a placeholder", async () => {
    prismaMock.scheduledPost.findFirst.mockResolvedValue(
      feedbackPost({ editedVideoId: null }),
    );

    await PATCH(makeReq({ footageAction: "REQUEST_REVISION" }), { params });

    expect(prismaMock.postRevisionEvent.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ supersededVideoId: null }),
    });
  });

  it("THE REMAKE UNHOOK: REQUEST_REVISION clears the rejected cut off the row", async () => {
    // Without this, the editor's next FINISH may carry NO file (a Drive
    // hand-off), the phase flips back to FEEDBACK with the OLD `editedVideoId`
    // still set, and — because the creator had already pressed "Use this
    // video" so `videoId === editedVideoId` — `hasUnacceptedEdit` is false,
    // nothing holds the row, and Ripple publishes the exact cut the creator
    // rejected.
    prismaMock.scheduledPost.findFirst.mockResolvedValue(
      feedbackPost({ videoId: "edited-cut-1" }),
    );

    await PATCH(makeReq({ footageAction: "REQUEST_REVISION" }), { params });

    expect(prismaMock.scheduledPost.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          editedVideoId: null,
          editorDeliveredAt: null,
          videoId: null,
        }),
      }),
    );
    // The ledger still names the cut it rejected — the clear reads the
    // pre-read row, so the history survives it.
    expect(prismaMock.postRevisionEvent.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ supersededVideoId: "edited-cut-1" }),
    });
  });

  it("the creator's OWN raw clips are never cleared — only the rejected cut is", async () => {
    // `videoId` still holds the footage the creator filmed (it never equalled
    // `editedVideoId`), so the unhook must leave it alone.
    prismaMock.scheduledPost.findFirst.mockResolvedValue(feedbackPost());

    await PATCH(makeReq({ footageAction: "REQUEST_REVISION" }), { params });

    const call = prismaMock.scheduledPost.updateMany.mock.calls[0][0];
    expect(call.data).toMatchObject({ editedVideoId: null, editorDeliveredAt: null });
    expect(call.data).not.toHaveProperty("videoId");
  });

  it("DOUBLE SUBMIT: the unique index rejects the second round → 409, never a 500", async () => {
    prismaMock.scheduledPost.findFirst.mockResolvedValue(feedbackPost());
    prismaMock.postRevisionEvent.create.mockRejectedValue(
      Object.assign(new Error("Unique constraint failed"), {
        code: "P2002",
        meta: { target: ["scheduledPostId", "revisionNumber"] },
      }),
    );

    const res = await PATCH(makeReq({ footageAction: "REQUEST_REVISION" }), { params });

    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ reason: "revision-already-sent" });
  });

  it("a NON-P2002 failure inside the revision transaction still propagates (never a fake 409)", async () => {
    prismaMock.scheduledPost.findFirst.mockResolvedValue(feedbackPost());
    prismaMock.postRevisionEvent.create.mockRejectedValue(new Error("DB down"));

    // withJsonErrorBoundary turns it into a 500 — the point is that a real
    // failure is NOT laundered into "this revision was already sent".
    const res = await PATCH(makeReq({ footageAction: "REQUEST_REVISION" }), { params });

    expect(res.status).toBe(500);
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
      feedbackPost({ creativePhase: "FILMING", editorState: "NOT_STARTED", editedVideoId: null }),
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
      referenceVideoId: "ref-1",
    });

    const res = await PATCH(makeReq({ footageAction: "HAND_OFF" }), { params });

    expect(res.status).toBe(200);
    // MOVED (2026-10-13): HAND_OFF now runs in ONE transaction for its row
    // lock + fresh job re-read; it still writes no revision event.
    expect(prismaMock.$transaction).toHaveBeenCalledTimes(1);
    expect(prismaMock.postRevisionEvent.create).not.toHaveBeenCalled();
  });

  // ═══ RE-EXPRESSED, NOT DELETED (2026-08-27) ══════════════════════════════
  //
  // This case used to read "403 HAND_OFF when there is no assigned editor,
  // WHATEVER THE PLAN", and it was the guard on the owner's 2026-08-21 rule:
  // *"make sure if theres no editors assigned to creators htey dont see a
  // place to submit clips"*, under which `canUseEditing` admitted no plan tier
  // at all and the 403 body was `SEND_CLIPS_NO_EDITOR_REASON`.
  //
  // Owner, 2026-08-27, SUPERSEDES that: *"it doesnt matter if you have an
  // assigned editor vs not, you as the creator should be able to submit videos
  // to either your assigned editor or to Ripple editors"*. "Whatever the plan"
  // is therefore no longer true, and asserting it would pin the OLD contract.
  //
  // The PROPERTY that survives is the one worth keeping: a creator with NO
  // destination is still refused server-side, and the sentence still names the
  // real blocker rather than selling them something that would not help. Only
  // the definition of "no destination" moved — from "no assignment" to "no
  // assignment AND not pool-eligible".
  it("403 HAND_OFF when there is no destination at all (no editor, plan not pool-eligible)", async () => {
    vi.mocked(resolveSendClipsAccess).mockResolvedValueOnce({
      allowed: false,
      hasAssignedEditor: false,
      editorName: null,
      label: "Upload clips to your editor",
      editors: [],
      defaultEditorUserId: null,
      poolEligible: false,
    });
    prismaMock.scheduledPost.findFirst.mockResolvedValue(
      feedbackPost({ creativePhase: "FILMING", editorState: "NOT_STARTED", editedVideoId: null }),
    );

    const res = await PATCH(makeReq({ footageAction: "HAND_OFF" }), { params });

    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({
      error: SEND_CLIPS_NO_DESTINATION_REASON,
      // 2026-09-04, owner: "Editing is only included in the Pro and Max
      // plans" — a plan refusal is actionable, so the 403 now carries the
      // upsell the editing-request route already sends.
      reason: "PLAN_NOT_ELIGIBLE",
      upgradeRequired: true,
    });
    expect(prismaMock.scheduledPost.updateMany).not.toHaveBeenCalled();
  });

  // ═══ THE COUNTERPART THE OLD CASE COULD NOT EXPRESS ══════════════════════
  // The other half of the 2026-08-27 rule: no assigned editor, but a
  // pool-eligible plan, IS a destination — and it takes the EditRequest rail,
  // which is where the 4 credits are charged. It must NOT flip the row through
  // the free HAND_OFF workflow.
  it("a pool hand-off with no assigned editor is accepted and raises a CHARGED EditRequest", async () => {
    vi.mocked(resolveSendClipsAccess).mockResolvedValueOnce({
      allowed: true,
      hasAssignedEditor: false,
      editorName: null,
      label: "Upload clips to your editor",
      editors: [],
      defaultEditorUserId: null,
      poolEligible: true,
    });
    createEditRequestMock.mockResolvedValueOnce({
      ok: true,
      editRequestId: "req_1",
      creditsCharged: 4,
      duplicate: false,
    });
    prismaMock.scheduledPost.findFirst.mockResolvedValue(
      feedbackPost({ creativePhase: "FILMING", editorState: "NOT_STARTED", editedVideoId: null }),
    );

    const res = await PATCH(
      makeReq({
        footageAction: "HAND_OFF",
        handOffEditorUserId: RIPPLE_POOL_TARGET,
        handOffNotes: "  Keep the opening shot.\nCut at 00:12.  ",
      }),
      { params },
    );

    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      poolRequest: true,
      editRequestId: "req_1",
      creditsCharged: 4,
    });
    // ⛔ THE MONEY INVARIANT. The pool rail charges; the row must not ALSO be
    // walked through the free assigned-editor hand-off.
    expect(createEditRequestMock).toHaveBeenCalledTimes(1);
    expect(createEditRequestMock).toHaveBeenCalledWith(expect.objectContaining({
      notes: "Keep the opening shot.\nCut at 00:12.",
    }));
    expect(prismaMock.scheduledPost.updateMany).not.toHaveBeenCalled();
    expect(prismaMock.postRevisionEvent.create).not.toHaveBeenCalled();
  });

  it("a pool send after a named send with a note CLEARS the stale editorHandOffNote", async () => {
    createEditRequestMock.mockResolvedValueOnce({
      ok: true,
      editRequestId: "req_2",
      creditsCharged: 4,
      duplicate: false,
    });
    // The row as the earlier NAMED send left it: note X, editor named.
    prismaMock.scheduledPost.findFirst.mockResolvedValue(
      feedbackPost({
        creativePhase: "FILMING",
        editorState: "NOT_STARTED",
        // No delivered cut is waiting: HAND_OFF refuses that job state
        // (owner, 2026-10-13 — the job, not the column, gates a send).
        editedVideoId: null,
        editedByUserId: "ed-riley",
        editorHandOffNote: "X",
      }),
    );
    prismaMock.scheduledPost.update.mockResolvedValue({});

    const res = await PATCH(
      makeReq({ footageAction: "HAND_OFF", handOffEditorUserId: RIPPLE_POOL_TARGET }),
      { params },
    );

    expect(res.status).toBe(200);
    // The clear is the post-link write INSIDE createEditRequest's transaction
    // (asserted in lib/editor/__tests__/create-edit-request-intake-gates.test.ts),
    // so the route hands it the row and writes no ScheduledPost itself: a
    // write here would precede the promotion charge
    // (lib/scheduling/__tests__/promotion-seam-call-site.test.ts).
    expect(createEditRequestMock).toHaveBeenCalledWith(
      expect.objectContaining({ scheduledPostId: POST_ID }),
    );
    expect(prismaMock.scheduledPost.update).not.toHaveBeenCalled();
    // Still the pool rail: no free hand-off write.
    expect(prismaMock.scheduledPost.updateMany).not.toHaveBeenCalled();
  });

  it("rejects an oversized handoff brief before creating a request", async () => {
    const response = await PATCH(makeReq({
      footageAction: "HAND_OFF",
      handOffEditorUserId: RIPPLE_POOL_TARGET,
      handOffNotes: "x".repeat(5001),
    }), { params });
    expect(response.status).toBe(400);
    expect(createEditRequestMock).not.toHaveBeenCalled();
  });

  // FAILS CLOSED. `allowed` can be true on the ASSIGNMENT arm alone, so the
  // pool branch re-asks the plan question on its own rather than trusting the
  // OR — otherwise an assigned FREE creator could pick "Ripple editors".
  it("refuses a pool hand-off when the plan is not pool-eligible, even with allowed: true", async () => {
    const { effectivePlan } = await import("@/lib/plan");
    vi.mocked(effectivePlan).mockReturnValueOnce("FREE" as never);
    vi.mocked(resolveSendClipsAccess).mockResolvedValueOnce({
      allowed: true,
      hasAssignedEditor: true,
      editorName: "Sam",
      label: "Send clips to Sam",
      editors: [],
      defaultEditorUserId: null,
      poolEligible: false,
    });
    prismaMock.scheduledPost.findFirst.mockResolvedValue(
      feedbackPost({ creativePhase: "FILMING", editorState: "NOT_STARTED", editedVideoId: null }),
    );

    const res = await PATCH(
      makeReq({
        footageAction: "HAND_OFF",
        handOffEditorUserId: RIPPLE_POOL_TARGET,
      }),
      { params },
    );

    expect(res.status).toBe(403);
    expect(createEditRequestMock).not.toHaveBeenCalled();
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
      referenceVideoId: "ref-1",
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
      referenceVideoId: "ref-1",
    });

    const res = await PATCH(makeReq({ description: "Updated caption" }), { params });

    expect(res.status).toBe(200);
    expect(prismaMock.$transaction).not.toHaveBeenCalled();
    expect(prismaMock.postRevisionEvent.create).not.toHaveBeenCalled();
  });
});

/**
 * ── Handing off to a CHOSEN editor ────────────────────────────────────────
 *
 * A creator can hold assignments in several orgs at once and now picks which
 * editor receives the clips. The client offers all of them, so the server had
 * to widen the same way — and it widens on the SAME fact the client does: an
 * EditorAssignment ROW for this creator and this editor. A seat or team-role
 * flag is never what opens the door (PR #777).
 */
describe("PATCH /api/posts/[id] — HAND_OFF names the editor", () => {
  function filmingPost() {
    return feedbackPost({
      creativePhase: "FILMING",
      editorState: "NOT_STARTED",
      editRevisionCount: 0,
      editedVideoId: null,
    });
  }

  beforeEach(() => {
    prismaMock.scheduledPost.findFirst.mockResolvedValue(filmingPost());
    prismaMock.scheduledPost.findUnique.mockResolvedValue({
      id: POST_ID,
      userId: USER_ID,
      status: "SCHEDULED",
      description: "Nike spring cut",
      script: null,
      creativePhase: "EDITING",
      editorState: "NOT_STARTED",
      editRevisionCount: 0,
      scheduledAt: null,
      sortOrder: 0,
      referenceVideoId: "ref-1",
    });
  });

  it("accepts an editor assigned in ANOTHER org, and notifies ONLY that editor", async () => {
    vi.mocked(isEditorAssignedToCreator).mockResolvedValueOnce(true);

    const res = await PATCH(
      makeReq({ footageAction: "HAND_OFF", handOffEditorUserId: "ed-riley" }),
      { params },
    );

    expect(res.status).toBe(200);
    // Fenced on the ASSIGNMENT ROW, keyed by the SESSION creator id.
    expect(isEditorAssignedToCreator).toHaveBeenCalledWith(USER_ID, "ed-riley");
    expect(notifyEditorsVideoHandedOff).toHaveBeenCalledWith(
      expect.objectContaining({
        creatorUserId: USER_ID,
        postId: POST_ID,
        editorUserId: "ed-riley",
      }),
    );
  });

  it("REFUSES an editor this creator is not assigned to, and tells nobody", async () => {
    vi.mocked(isEditorAssignedToCreator).mockResolvedValueOnce(false);

    const res = await PATCH(
      makeReq({ footageAction: "HAND_OFF", handOffEditorUserId: "ed-stranger" }),
      { params },
    );

    expect(res.status).toBe(403);
    expect(prismaMock.scheduledPost.updateMany).not.toHaveBeenCalled();
    expect(notifyEditorsVideoHandedOff).not.toHaveBeenCalled();
  });

  it("an older client that names no editor still works (every assigned editor told)", async () => {
    const res = await PATCH(makeReq({ footageAction: "HAND_OFF" }), { params });

    expect(res.status).toBe(200);
    expect(isEditorAssignedToCreator).not.toHaveBeenCalled();
    expect(notifyEditorsVideoHandedOff).toHaveBeenCalledWith(
      expect.objectContaining({ editorUserId: null }),
    );
  });
});
