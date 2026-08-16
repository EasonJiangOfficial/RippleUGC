/**
 * Leader check-off auth for to-dos + weekly goals (both lenses).
 *
 * Roadmap check-off auth lives in roadmap-leader-check-lens-parity.test.ts.
 * This file pins the same outsider-403 / leader-ok contract on the existing
 * todo PATCH and weekly-goal PATCH routes.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest, NextResponse } from "next/server";

const mockRequireBrand = vi.fn();
const mockRequireCommunity = vi.fn();
const mockHandleUpdateTodo = vi.fn();
const mockRequireOrgMember = vi.fn();
const mockRequireTodosEnabled = vi.fn();
const goals = {
  updateAssignedWeeklyGoal: vi.fn(),
  setWeeklyGoalCompletionForLeader: vi.fn(),
  deleteAssignedWeeklyGoal: vi.fn(),
};

vi.mock("@/lib/brand-auth", () => ({
  requireBrandSession: () => mockRequireBrand(),
}));
vi.mock("@/lib/community/auth", () => ({
  requireCommunityLeader: () => mockRequireCommunity(),
}));
vi.mock("@/lib/org/member-ops-http", async (orig) => {
  const actual = await orig<typeof import("@/lib/org/member-ops-http")>();
  return {
    ...actual,
    handleUpdateMemberTodo: (...a: unknown[]) => mockHandleUpdateTodo(...a),
    requireOrgMember: (...a: unknown[]) => mockRequireOrgMember(...a),
  };
});
vi.mock("@/lib/org/todos-weekly-goals-guard", () => ({
  requireTodosAndWeeklyGoalsEnabled: (...a: unknown[]) => mockRequireTodosEnabled(...a),
}));
vi.mock("@/lib/community/weekly-goals", () => ({
  updateAssignedWeeklyGoal: (...a: unknown[]) => goals.updateAssignedWeeklyGoal(...a),
  setWeeklyGoalCompletionForLeader: (...a: unknown[]) =>
    goals.setWeeklyGoalCompletionForLeader(...a),
  deleteAssignedWeeklyGoal: (...a: unknown[]) => goals.deleteAssignedWeeklyGoal(...a),
}));

import { PATCH as brandTodoPatch } from "@/app/api/brand/creators/[id]/todos/[todoId]/route";
import { PATCH as communityTodoPatch } from "@/app/api/community/creators/[id]/todos/[todoId]/route";
import { PATCH as brandGoalPatch } from "@/app/api/brand/creators/[id]/weekly-goals/[goalId]/route";
import { PATCH as communityGoalPatch } from "@/app/api/community/creators/[id]/weekly-goals/[goalId]/route";

const BRAND_ID = "brand-1";
const COMMUNITY_ID = "comm-1";
const MEMBER = "member-1";
const LEADER_B = "leader-b";
const LEADER_C = "leader-c";

const todoParams = () => ({ params: Promise.resolve({ id: MEMBER, todoId: "t-1" }) });
const goalParams = () => ({ params: Promise.resolve({ id: MEMBER, goalId: "g-1" }) });
const req = (body: unknown) =>
  new NextRequest("https://app/x", {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });

beforeEach(() => {
  vi.clearAllMocks();
  mockRequireBrand.mockResolvedValue({ brandId: BRAND_ID, userId: LEADER_B, error: null });
  mockRequireCommunity.mockResolvedValue({
    communityId: COMMUNITY_ID,
    userId: LEADER_C,
    error: null,
  });
  mockHandleUpdateTodo.mockResolvedValue(NextResponse.json({ ok: true }));
  mockRequireOrgMember.mockResolvedValue(null);
  mockRequireTodosEnabled.mockResolvedValue(null);
  goals.setWeeklyGoalCompletionForLeader.mockResolvedValue(true);
  goals.updateAssignedWeeklyGoal.mockResolvedValue(true);
});

describe("to-do leader check-off", () => {
  it("brand leader PATCH { completed: true } reaches the shared handler scoped to the brand", async () => {
    const res = await brandTodoPatch(req({ completed: true }), todoParams());
    expect(res.status).toBe(200);
    expect(mockHandleUpdateTodo).toHaveBeenCalledWith(
      expect.anything(),
      { orgKind: "brand", orgId: BRAND_ID, memberId: MEMBER, todoId: "t-1" },
    );
  });

  it("community leader PATCH { completed: true } reaches the shared handler scoped to the community", async () => {
    const res = await communityTodoPatch(req({ completed: true }), todoParams());
    expect(res.status).toBe(200);
    expect(mockHandleUpdateTodo).toHaveBeenCalledWith(
      expect.anything(),
      { orgKind: "community", orgId: COMMUNITY_ID, memberId: MEMBER, todoId: "t-1" },
    );
  });

  it("outsider (not a brand leader) is 403 and never reaches the handler", async () => {
    mockRequireBrand.mockResolvedValue({
      error: NextResponse.json({ error: "Forbidden" }, { status: 403 }),
    });
    const res = await brandTodoPatch(req({ completed: true }), todoParams());
    expect(res.status).toBe(403);
    expect(mockHandleUpdateTodo).not.toHaveBeenCalled();
  });

  it("a student/member (not a community leader) is 403", async () => {
    mockRequireCommunity.mockResolvedValue({
      error: NextResponse.json({ error: "Community access required" }, { status: 403 }),
    });
    const res = await communityTodoPatch(req({ completed: true }), todoParams());
    expect(res.status).toBe(403);
    expect(mockHandleUpdateTodo).not.toHaveBeenCalled();
  });
});

describe("weekly-goal leader check-off", () => {
  it("brand leader PATCH { completed: true } attributes the completion to the leader", async () => {
    const res = await brandGoalPatch(req({ completed: true }), goalParams());
    expect(res.status).toBe(200);
    expect(goals.setWeeklyGoalCompletionForLeader).toHaveBeenCalledWith(
      "g-1",
      BRAND_ID,
      MEMBER,
      true,
      LEADER_B,
    );
  });

  it("community leader PATCH { completed: true } attributes the completion to the leader", async () => {
    const res = await communityGoalPatch(req({ completed: true }), goalParams());
    expect(res.status).toBe(200);
    expect(goals.setWeeklyGoalCompletionForLeader).toHaveBeenCalledWith(
      "g-1",
      COMMUNITY_ID,
      MEMBER,
      true,
      LEADER_C,
    );
  });

  it("outsider (not a brand leader) is 403", async () => {
    mockRequireBrand.mockResolvedValue({
      error: NextResponse.json({ error: "Forbidden" }, { status: 403 }),
    });
    const res = await brandGoalPatch(req({ completed: true }), goalParams());
    expect(res.status).toBe(403);
    expect(goals.setWeeklyGoalCompletionForLeader).not.toHaveBeenCalled();
  });

  it("a student/member (not a community leader) is 403", async () => {
    mockRequireCommunity.mockResolvedValue({
      error: NextResponse.json({ error: "Community access required" }, { status: 403 }),
    });
    const res = await communityGoalPatch(req({ completed: true }), goalParams());
    expect(res.status).toBe(403);
    expect(goals.setWeeklyGoalCompletionForLeader).not.toHaveBeenCalled();
  });
});
