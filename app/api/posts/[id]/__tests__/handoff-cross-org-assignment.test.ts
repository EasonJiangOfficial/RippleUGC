/**
 * SECURITY: a HAND_OFF is gated by a real EditorAssignment ROW for this creator
 * and this editor. Not a seat, not a team role, and (since 2026-08-19) not the
 * post's org either.
 *
 * ── WHAT CHANGED, AND WHY THIS FILE NO LONGER PINS THE ORG ────────────────
 *
 * The original defect: `resolveSendClipsAccess` queried EditorAssignment with
 * `{ creatorUserId }` and no brandId, so a FREE creator whose editor was
 * assigned by Community B could hand a Brand A post off and Community B's
 * editor was pinged about Brand A footage. The fix scoped BOTH sides to the
 * post's org.
 *
 * Owner, 2026-08-19, changed the product rule: *"creators can have eidtors in
 * more than one org at once and in that case all editors that theyre assigend
 * should show up in all surfaces where the creator sends raw clips to editors
 * to edit, the creator should be able to choose which editor its sending it
 * to"*. Offering every editor and refusing all but one org's is a contradiction,
 * so the org fence is gone from BOTH sides at once — that simultaneity is the
 * point, because a client that offers more than the server accepts is the
 * enabled-then-403 defect in a new costume.
 *
 * The leak the org fence was protecting against is closed a different and
 * tighter way: the hand-off names ONE editor, that name is checked against the
 * assignment row, and ONLY that editor is notified. Community B's editor no
 * longer hears about Brand A footage because nobody sent it to them, not
 * because the button was greyed out.
 *
 * These tests run the REAL gate (lib/editor/editing-access is NOT mocked) over
 * a prisma mock.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const BRAND_A = "brand-a";
const COMMUNITY_B = "community-b";
const USER_ID = "creator-1";
const POST_ID = "post-1";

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

/**
 * The creator's plan row.
 *
 * WAS FREE, with the comment *"no plan-tier access of their own"* - the point
 * being that the ASSIGNMENT, not the tier, opened the door. Owner, 2026-09-04:
 * *"Editing is only included in the Pro and Max plans."* `canUseEditing` now
 * carries that plan floor (editing-intake-01), so FREE is refused whatever the
 * assignment says and a FREE fixture would make every case below a 403 about
 * the PLAN rather than about the assignment.
 *
 * THE SUBJECT OF THIS FILE IS UNTOUCHED: the fence that decides WHICH editor
 * may receive a hand-off is still `isEditorAssignedToCreator` (an
 * EditorAssignment ROW, never a seat), and the refusal case below still proves
 * it - on PRO, where the plan floor is out of the way.
 */
function freeCreator() {
  return {
    plan: "PRO",
    trialEndsAt: null,
    stripeSubscriptionId: null,
    trialDecisionMade: true,
  };
}

/**
 * The ONE case that still needs a plan with no editing on it: "no assignment
 * anywhere is refused". On PRO that is no longer true and must not be - the
 * Ripple pool is a PRO creator's destination with no assignment at all (owner,
 * 2026-08-27) - so the refusal it asserts is a PLAN refusal, and the fixture
 * has to say so.
 */
function noEditingPlanCreator() {
  return {
    plan: "FREE",
    trialEndsAt: null,
    stripeSubscriptionId: null,
    trialDecisionMade: true,
  };
}

const SAM = "editor-sam";

/** Sam is assigned to this creator, and the assignment was made by Community B. */
const SAM_IN_COMMUNITY_B = [
  { editorUserId: SAM, brandId: COMMUNITY_B, editor: { name: "Sam" } },
];

function filmingPostInCampaign(campaignId: string | null) {
  return {
    id: POST_ID,
    userId: USER_ID,
    status: "SCHEDULED",
    description: "Brand A shoot",
    script: null,
    creativePhase: "FILMING",
    editorState: "NOT_STARTED",
    footageApprovedAt: null,
    editRevisionCount: 0,
    scheduledAt: null,
    videoId: "vid-1",
    referenceVideoId: "ref-1",
    campaignId,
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
    ...filmingPostInCampaign("campaign-a"),
    creativePhase: "EDITING",
    sortOrder: 0,
  });
  prismaMock.user.findUnique.mockResolvedValue(freeCreator());
  prismaMock.editorAssignment.findMany.mockResolvedValue(SAM_IN_COMMUNITY_B);
  // The assignment-row fence: only Sam is assigned to this creator.
  prismaMock.editorAssignment.findUnique.mockImplementation(
    (args: { where?: { editorUserId_creatorUserId?: { editorUserId?: string } } }) =>
      args?.where?.editorUserId_creatorUserId?.editorUserId === SAM
        ? { id: "assignment-1" }
        : null,
  );
  // The post belongs to Brand A.
  prismaMock.campaign.findUnique.mockResolvedValue({ brandId: BRAND_A });
});

describe("PATCH /api/posts/[id] HAND_OFF — assignment, not org", () => {
  it("ALLOWS a Brand A hand-off to an editor Community B assigned", async () => {
    // The rule the owner asked for. Before 2026-08-19 this was a 403.
    prismaMock.scheduledPost.findFirst.mockResolvedValue(
      filmingPostInCampaign("campaign-a"),
    );

    const res = await PATCH(
      makeReq({ footageAction: "HAND_OFF", handOffEditorUserId: SAM }),
      { params },
    );

    expect(res.status).toBe(200);
    // ONLY Sam is told, and the notifier is told to scope it to Sam. This is
    // what replaces the org fence: Brand A footage reaches exactly the editor
    // the creator chose, and no other assigned editor hears about it.
    expect(notifyEditorsMock).toHaveBeenCalledTimes(1);
    expect(notifyEditorsMock).toHaveBeenCalledWith(
      expect.objectContaining({ editorUserId: SAM }),
    );
  });

  it("REFUSES an editor this creator is NOT assigned to, in any org", async () => {
    prismaMock.scheduledPost.findFirst.mockResolvedValue(
      filmingPostInCampaign("campaign-a"),
    );

    const res = await PATCH(
      makeReq({ footageAction: "HAND_OFF", handOffEditorUserId: "editor-stranger" }),
      { params },
    );

    expect(res.status).toBe(403);
    expect(notifyEditorsMock).not.toHaveBeenCalled();
    expect(prismaMock.scheduledPost.update).not.toHaveBeenCalled();
    expect(prismaMock.scheduledPost.updateMany).not.toHaveBeenCalled();
    // The fence read the ASSIGNMENT ROW, keyed by the SESSION creator id — not
    // a seat flag, and not a client-supplied creator (PR #777).
    expect(prismaMock.editorAssignment.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          editorUserId_creatorUserId: {
            editorUserId: "editor-stranger",
            creatorUserId: USER_ID,
          },
        },
      }),
    );
  });

  it("REFUSES a creator with no assignment anywhere, whatever the org", async () => {
    prismaMock.editorAssignment.findMany.mockResolvedValue([]);
    // See `noEditingPlanCreator`: with NO assignment the only thing left to
    // refuse on is the plan, so this case names one that has no editing.
    prismaMock.user.findUnique.mockResolvedValue(noEditingPlanCreator());
    prismaMock.scheduledPost.findFirst.mockResolvedValue(
      filmingPostInCampaign("campaign-a"),
    );

    const res = await PATCH(makeReq({ footageAction: "HAND_OFF" }), { params });

    // No editing on the plan + no assignment anywhere = `canUseEditing` is
    // false on BOTH arms. Unchanged.
    expect(res.status).toBe(403);
    expect(notifyEditorsMock).not.toHaveBeenCalled();
  });

  it("asks the DB for EVERY assignment, so no editor can be hidden by org", async () => {
    prismaMock.scheduledPost.findFirst.mockResolvedValue(
      filmingPostInCampaign("campaign-a"),
    );

    await PATCH(makeReq({ footageAction: "HAND_OFF", handOffEditorUserId: SAM }), {
      params,
    });

    expect(prismaMock.editorAssignment.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { creatorUserId: USER_ID } }),
    );
  });
});

describe("HAND_OFF requires a real destination", () => {
  it("refuses omitted recipient for a pool-only creator before any post mutation", async () => {
    prismaMock.editorAssignment.findMany.mockResolvedValue([]);
    prismaMock.scheduledPost.findFirst.mockResolvedValue(
      filmingPostInCampaign("campaign-a"),
    );
    const res = await PATCH(makeReq({ footageAction: "HAND_OFF" }), { params });
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({
      reason: "EDITOR_DESTINATION_REQUIRED",
    });
    expect(prismaMock.scheduledPost.update).not.toHaveBeenCalled();
    expect(prismaMock.scheduledPost.updateMany).not.toHaveBeenCalled();
    expect(notifyEditorsMock).not.toHaveBeenCalled();
    expect(postQueueMock.add).not.toHaveBeenCalled();
  });

  it("preserves the legacy omitted recipient when an assigned editor exists", async () => {
    prismaMock.scheduledPost.findFirst.mockResolvedValue(
      filmingPostInCampaign("campaign-a"),
    );
    const res = await PATCH(makeReq({ footageAction: "HAND_OFF" }), { params });
    expect(res.status).toBe(200);
    expect(notifyEditorsMock).toHaveBeenCalledTimes(1);
  });
});
