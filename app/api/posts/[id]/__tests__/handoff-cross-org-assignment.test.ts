/**
 * SECURITY: a HAND_OFF must be gated by an editor assignment in the POST'S OWN
 * org, not by the oldest assignment the creator has anywhere.
 *
 * Live defect this pins: `resolveSendClipsAccess` queried EditorAssignment with
 * `{ creatorUserId }` and NO brandId. A FREE creator whose editor (Sam) was
 * assigned by Community B could PATCH a Brand A post with
 * `footageAction: "HAND_OFF"`; the gate opened, the post entered EDITING and
 * `notifyEditorsVideoHandedOff` pinged Sam — Brand A footage in front of
 * Community B's editor.
 *
 * These tests run the REAL gate (lib/editor/editing-access is NOT mocked) over
 * a prisma mock whose editorAssignment.findFirst honours the brandId filter.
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
    editorAssignment: { findFirst: vi.fn() },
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

/** The creator is on FREE — no plan-tier access of their own. */
function freeCreator() {
  return {
    plan: "FREE",
    trialEndsAt: null,
    stripeSubscriptionId: null,
    trialDecisionMade: true,
  };
}

/** Sam is assigned to this creator ONLY inside Community B. */
function assignmentOnlyInCommunityB(args: {
  where?: { brandId?: string };
}): unknown {
  const brandId = args?.where?.brandId;
  if (brandId && brandId !== COMMUNITY_B) return null;
  return { editor: { name: "Sam" } };
}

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
    campaignId,
    publishJobId: null,
    warmupScheduled: false,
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
  prismaMock.editorAssignment.findFirst.mockImplementation(
    assignmentOnlyInCommunityB,
  );
  // The post belongs to Brand A.
  prismaMock.campaign.findUnique.mockResolvedValue({ brandId: BRAND_A });
});

describe("PATCH /api/posts/[id] HAND_OFF — cross-org assignment", () => {
  it("REFUSES a Brand A hand-off when the only assignment is in Community B", async () => {
    prismaMock.scheduledPost.findFirst.mockResolvedValue(
      filmingPostInCampaign("campaign-a"),
    );

    const res = await PATCH(makeReq({ footageAction: "HAND_OFF" }), { params });

    expect(res.status).toBe(403);
    expect(notifyEditorsMock).not.toHaveBeenCalled();
    expect(prismaMock.scheduledPost.update).not.toHaveBeenCalled();
    expect(prismaMock.scheduledPost.updateMany).not.toHaveBeenCalled();
    // The gate must have asked the DB only about THIS post's org.
    expect(prismaMock.editorAssignment.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          creatorUserId: USER_ID,
          brandId: BRAND_A,
        }),
      }),
    );
  });

  it("ALLOWS the hand-off when the post belongs to the org that assigned the editor", async () => {
    prismaMock.campaign.findUnique.mockResolvedValue({ brandId: COMMUNITY_B });
    prismaMock.scheduledPost.findFirst.mockResolvedValue(
      filmingPostInCampaign("campaign-b"),
    );

    const res = await PATCH(makeReq({ footageAction: "HAND_OFF" }), { params });

    expect(res.status).toBe(200);
    expect(notifyEditorsMock).toHaveBeenCalledTimes(1);
  });
});
