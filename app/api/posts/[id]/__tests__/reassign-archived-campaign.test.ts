/**
 * Security regression test for PATCH /api/posts/[id] campaign reassignment.
 *
 * Finding (Bugbot/Codex): the post-PATCH reassignment validated nextCampaignId
 * with only `{ id, userId }` — NO `archivedAt: null` — so a post could be
 * reassigned INTO a soft-archived campaign. Archived campaigns are excluded
 * from the plan count, so this let a downgraded user schedule outside their
 * plan limit.
 *
 * These tests drive the real PATCH handler (heavy deps mocked) and assert:
 *   - the campaign ownership lookup is scoped with `archivedAt: null`;
 *   - reassigning to an ARCHIVED campaign is rejected (404, no write);
 *   - reassigning to an ACTIVE campaign still succeeds.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const {
  requireSessionMock,
  prismaMock,
  publishPostEventMock,
} = vi.hoisted(() => ({
  requireSessionMock: vi.fn(),
  prismaMock: {
    scheduledPost: {
      findFirst: vi.fn(),
      update: vi.fn(),
      // The parent write is now a CAS (updateMany on id+status+publishJobId)
      // followed by a findUnique refetch.
      updateMany: vi.fn(),
      findUnique: vi.fn(),
    },
    campaign: {
      findFirst: vi.fn(),
      // The Auto-Feedback re-hold gate (added with the approval foundation)
      // re-evaluates approval on EVERY campaign move of a holdable post — it
      // loads the destination campaign by id to decide whether to re-hold.
      findUnique: vi.fn(),
    },
    // D1: the reschedule/campaign-move path loads the creator's effective plan
    // to decide VA-grid-managed snapping.
    user: { findUnique: vi.fn() },
    connectedAccount: { findMany: vi.fn() },
    postTarget: { findMany: vi.fn() },
  },
  publishPostEventMock: vi.fn(),
}));

vi.mock("@/lib/session", () => ({ requireSession: requireSessionMock }));
vi.mock("@/lib/community", () => ({ resolveActingUserId: vi.fn() }));
vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));
vi.mock("@/lib/queue", () => ({
  postQueue: { add: vi.fn(), remove: vi.fn() },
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
vi.mock("@/lib/plan", () => ({ canCreatePost: vi.fn(), EFFECTIVE_PLAN_SELECT: {} }));
// D1: this suite is about archived-campaign scoping, not VA-grid snapping — keep
// the row NON-managed so the reassignment behaves exactly as before.
vi.mock("@/lib/ultra/snap-schedule", () => ({
  isVaGridManaged: vi.fn(() => false),
  rescheduleManagedUltraPost: vi.fn(),
}));

import { PATCH } from "@/app/api/posts/[id]/route";

const USER_ID = "user-1";
const POST_ID = "post-1";

function makeReq(body: unknown): NextRequest {
  return new NextRequest(`http://localhost/api/posts/${POST_ID}`, {
    method: "PATCH",
    body: JSON.stringify(body),
    headers: { "Content-Type": "application/json" },
  });
}

const params = Promise.resolve({ id: POST_ID });

// A fixture campaign store the mock findFirst honors — so passing
// `archivedAt: null` actually filters out the archived row, exactly like the DB.
const CAMPAIGNS = [
  { id: "active-camp", userId: USER_ID, archivedAt: null },
  { id: "archived-camp", userId: USER_ID, archivedAt: new Date("2026-01-01") },
];

beforeEach(() => {
  vi.clearAllMocks();
  requireSessionMock.mockResolvedValue({ userId: USER_ID, error: null });

  // A normal SCHEDULED, owned post with a video already attached (so the
  // draft→real quota gate is skipped and we reach the campaign check).
  prismaMock.scheduledPost.findFirst.mockResolvedValue({
    publishTransport: null,
    id: POST_ID,
    userId: USER_ID,
    status: "SCHEDULED",
    description: "a real post",
    videoId: "vid-1",
    campaignId: null,
  });

  // findFirst honors the where clause the route passes (id, userId, archivedAt).
  prismaMock.campaign.findFirst.mockImplementation(
    async ({ where }: { where: Record<string, unknown> }) => {
      return (
        CAMPAIGNS.find(
          (c) =>
            c.id === where.id &&
            c.userId === where.userId &&
            // when the route passes archivedAt: null it must match only active
            (where.archivedAt === undefined ||
              (where.archivedAt === null && c.archivedAt === null)),
        ) ?? null
      );
    },
  );

  // The re-hold gate loads the destination campaign by id. Return a
  // creator-OWNED (non-brand) campaign so the real `postNeedsApproval` gate
  // fails closed to false — no approval, no re-hold — and the reassignment
  // behaves exactly as before the approval foundation: a plain campaign move.
  prismaMock.campaign.findUnique.mockImplementation(
    async ({ where }: { where: { id: string } }) => ({
      id: where.id,
      brandId: null,
      requireApproval: false,
      approvalMode: "NONE",
      brand: null,
    }),
  );

  // Non-ULTRA creator → isVaGridManaged short-circuits to false regardless.
  prismaMock.user.findUnique.mockResolvedValue({ id: USER_ID, plan: "FREE" });

  prismaMock.scheduledPost.update.mockResolvedValue({
    id: POST_ID,
    userId: USER_ID,
    status: "SCHEDULED",
    campaignId: "active-camp",
  });
  // Parent CAS defaults: a winning compare-and-set + the refetched row.
  prismaMock.scheduledPost.updateMany.mockResolvedValue({ count: 1 });
  prismaMock.scheduledPost.findUnique.mockResolvedValue({
    id: POST_ID,
    userId: USER_ID,
    status: "SCHEDULED",
    description: "a real post",
    videoId: "vid-1",
    campaignId: "active-camp",
  });
  prismaMock.postTarget.findMany.mockResolvedValue([]);
});

describe("PATCH /api/posts/[id] — reassign to archived campaign", () => {
  it("scopes the campaign lookup with archivedAt: null", async () => {
    await PATCH(makeReq({ campaignId: "active-camp" }), { params });
    expect(prismaMock.campaign.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          id: "active-camp",
          userId: USER_ID,
          archivedAt: null,
        }),
      }),
    );
  });

  it("rejects reassigning a post INTO an archived campaign (404, no write)", async () => {
    const res = await PATCH(makeReq({ campaignId: "archived-camp" }), { params });
    expect(res.status).toBe(404);
    const body = await res.json();
    expect(body.error).toMatch(/UGC Deal not found/i);
    // The archived campaign must never be persisted onto the post.
    expect(prismaMock.scheduledPost.updateMany).not.toHaveBeenCalled();
    expect(prismaMock.scheduledPost.update).not.toHaveBeenCalled();
  });

  it("still allows reassigning to an ACTIVE campaign", async () => {
    const res = await PATCH(makeReq({ campaignId: "active-camp" }), { params });
    expect(res.status).toBe(200);
    // The parent write is now a CAS on the (id, status, publishJobId) tuple.
    expect(prismaMock.scheduledPost.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ id: POST_ID }),
        data: expect.objectContaining({ campaignId: "active-camp" }),
      }),
    );
  });
});
