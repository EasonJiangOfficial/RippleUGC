/**
 * Leader weekly-goal completion (owner: "I should be able to change the
 * completion status of all these weekly goals ... on the team side, not
 * only creator side"). End-to-end cover for the COMMUNITY leader route: the
 * real route file + the real lib/community/weekly-goals.ts functions behind
 * it, with only prisma, the leader guard, and the org-wide feature toggle
 * mocked — same philosophy as app/api/community/creators/[id]/info/__tests__.
 *
 * Also proves the TWO Codex traps found in the sibling roadmap-leader-check
 * feature do NOT reproduce here:
 *  - no false completion email/notification fires for a leader completion
 *    (weekly goals never had one — see the "no side effects" describe block)
 *  - no unconditional-empty-payload 400 (weekly goals carry no per-step
 *    field-response validation to construct that bug in the first place)
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const mockRequireLeader = vi.fn();
const mockMembershipFindUnique = vi.fn();
const mockWeeklyGoalUpdateMany = vi.fn();
const mockEnqueueEmail = vi.fn();
const mockCreateNotification = vi.fn();

vi.mock("@/lib/community/auth", () => ({
  requireCommunityLeader: () => mockRequireLeader(),
}));
vi.mock("@/lib/org/todos-weekly-goals-guard", () => ({
  requireTodosAndWeeklyGoalsEnabled: () => Promise.resolve(null),
}));
vi.mock("@/lib/prisma", () => ({
  prisma: {
    brandMembership: { findUnique: (a: unknown) => mockMembershipFindUnique(a) },
    weeklyGoal: { updateMany: (a: unknown) => mockWeeklyGoalUpdateMany(a) },
  },
}));
vi.mock("@/lib/email/outbox", () => ({
  enqueueEmail: (a: unknown) => mockEnqueueEmail(a),
}));
vi.mock("@/lib/notification-service", () => ({
  createNotification: (a: unknown) => mockCreateNotification(a),
}));

import { PATCH } from "@/app/api/community/creators/[id]/weekly-goals/[goalId]/route";

const params = (id: string, goalId: string) => ({ params: Promise.resolve({ id, goalId }) });
const patchReq = (body: unknown) =>
  new NextRequest("https://app/x", {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

beforeEach(() => {
  vi.clearAllMocks();
  mockRequireLeader.mockResolvedValue({ communityId: "comm1", userId: "leader1", error: null });
  mockMembershipFindUnique.mockResolvedValue({ id: "mem1" });
  mockWeeklyGoalUpdateMany.mockResolvedValue({ count: 1 });
});

describe("leader completion — a manager toggles a creator's assigned weekly goal", () => {
  it("writes completedAt + attributes completedByUserId to the acting leader", async () => {
    const res = await PATCH(patchReq({ completed: true }), params("creator1", "g1"));
    expect(res.status).toBe(200);
    expect(mockWeeklyGoalUpdateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ id: "g1", brandId: "comm1", creatorId: "creator1" }),
        data: expect.objectContaining({ completedByUserId: "leader1" }),
      }),
    );
    expect(mockWeeklyGoalUpdateMany.mock.calls[0][0].data.completedAt).toBeInstanceOf(Date);
  });

  it("uncompleting clears the attribution (no leader-of-record for an open goal)", async () => {
    const res = await PATCH(patchReq({ completed: false }), params("creator1", "g1"));
    expect(res.status).toBe(200);
    expect(mockWeeklyGoalUpdateMany).toHaveBeenCalledWith(
      expect.objectContaining({ data: { completedAt: null, completedByUserId: null } }),
    );
  });
});

describe("leader completion — auth and tenancy", () => {
  it("a non-leader staff seat (no OWNER/MANAGER role) cannot toggle — never touches the write", async () => {
    mockRequireLeader.mockResolvedValue({
      error: new Response(JSON.stringify({ error: "Community access required" }), { status: 403 }),
    });
    const res = await PATCH(patchReq({ completed: true }), params("creator1", "g1"));
    expect(res.status).toBe(403);
    expect(mockMembershipFindUnique).not.toHaveBeenCalled();
    expect(mockWeeklyGoalUpdateMany).not.toHaveBeenCalled();
  });

  it("a member id borrowed from another org 404s (requireOrgMember, never requireCommunityMember)", async () => {
    mockMembershipFindUnique.mockResolvedValue(null); // no BrandMembership row for (comm1, creator1)
    const res = await PATCH(patchReq({ completed: true }), params("creator1", "g1"));
    expect(res.status).toBe(404);
    expect(mockWeeklyGoalUpdateMany).not.toHaveBeenCalled();
  });

  it("a goalId that doesn't belong to this org 404s (updateMany matches zero rows)", async () => {
    mockWeeklyGoalUpdateMany.mockResolvedValue({ count: 0 });
    const res = await PATCH(patchReq({ completed: true }), params("creator1", "g1"));
    expect(res.status).toBe(404);
  });
});

describe("leader completion — no false completion side effects (Codex trap #1 from the roadmap feature)", () => {
  it("never enqueues an email on a leader completion", async () => {
    await PATCH(patchReq({ completed: true }), params("creator1", "g1"));
    expect(mockEnqueueEmail).not.toHaveBeenCalled();
  });

  it("never creates an in-app/notification-service record on a leader completion", async () => {
    await PATCH(patchReq({ completed: true }), params("creator1", "g1"));
    expect(mockCreateNotification).not.toHaveBeenCalled();
  });
});

describe("leader completion — no unconditional-empty-payload 400 (Codex trap #2 from the roadmap feature)", () => {
  it("a goal that would need field validation elsewhere still completes — weekly goals carry no field payload at all", async () => {
    // setWeeklyGoalCompletionForLeader takes no fieldResponses argument, so
    // there is no equivalent "always []" construction to 400 by construction.
    const res = await PATCH(patchReq({ completed: true }), params("creator1", "g1"));
    expect(res.status).toBe(200);
  });
});
