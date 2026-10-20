/**
 * HAND_OFF stores the creator's note on ScheduledPost.editorHandOffNote
 * (named / non-pool rail). A blank or absent note clears a stale one; other
 * footage actions never touch it. Scaffold mirrors handoff-cross-org-assignment.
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

describe("PATCH /api/posts/[id] HAND_OFF — editorHandOffNote", () => {
  /** Every `data` the route wrote through update / updateMany. */
  const writes = () =>
    [
      ...prismaMock.scheduledPost.update.mock.calls,
      ...prismaMock.scheduledPost.updateMany.mock.calls,
    ].map((c) => (c[0] as { data?: Record<string, unknown> }).data ?? {});

  beforeEach(() => {
    prismaMock.scheduledPost.findFirst.mockResolvedValue(
      filmingPostInCampaign("campaign-a"),
    );
  });

  it("persists the trimmed note and passes it to the notifier", async () => {
    const res = await PATCH(
      makeReq({
        footageAction: "HAND_OFF",
        handOffEditorUserId: SAM,
        handOffNotes: "  keep the jump cuts  ",
      }),
      { params },
    );
    expect(res.status).toBe(200);
    expect(writes().some((d) => d.editorHandOffNote === "keep the jump cuts")).toBe(true);
    expect(notifyEditorsMock).toHaveBeenCalledWith(
      expect.objectContaining({ editorUserId: SAM, note: "keep the jump cuts" }),
    );
  });

  it.each([
    ["blank", { handOffNotes: "   " }],
    ["absent", {}],
  ])("a %s note CLEARS a stale one", async (_n, extra) => {
    const res = await PATCH(
      makeReq({ footageAction: "HAND_OFF", handOffEditorUserId: SAM, ...extra }),
      { params },
    );
    expect(res.status).toBe(200);
    expect(writes().some((d) => d.editorHandOffNote === null)).toBe(true);
    expect(notifyEditorsMock.mock.calls[0][0].note).toBeUndefined();
  });

  it("ignores the note on other footage actions and plain edits", async () => {
    prismaMock.scheduledPost.findFirst.mockResolvedValue({
      ...filmingPostInCampaign("campaign-a"),
      creativePhase: "FEEDBACK",
      editedVideoId: "vid-2",
    });
    const approve = await PATCH(
      makeReq({ footageAction: "APPROVE", handOffNotes: "should not land" }),
      { params },
    );
    const plain = await PATCH(makeReq({ description: "caption", handOffNotes: "nope" }), { params });
    // A refused request would make the check below vacuous.
    expect([approve.status, plain.status]).toEqual([200, 200]);
    expect(writes().some((d) => "editorHandOffNote" in d)).toBe(false);
  });
});
