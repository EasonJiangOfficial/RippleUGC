/**
 * Brand-lens twin of app/api/community/creators/[id]/weekly-goals/[goalId]/__tests__/route.test.ts
 * — proves the leader completion wiring (requireOrgMember scope.orgKind
 * "brand", actingUserId from requireBrandSession) on the brand side too, not
 * just community. See that file for the fuller scenario coverage; this one
 * is trimmed to the seams that actually differ between the two lenses.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const mockRequireBrand = vi.fn();
const mockMembershipFindUnique = vi.fn();
const mockWeeklyGoalUpdateMany = vi.fn();

vi.mock("@/lib/brand-auth", () => ({
  requireBrandSession: () => mockRequireBrand(),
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

import { PATCH } from "@/app/api/brand/creators/[id]/weekly-goals/[goalId]/route";

const params = (id: string, goalId: string) => ({ params: Promise.resolve({ id, goalId }) });
const patchReq = (body: unknown) =>
  new NextRequest("https://app/x", {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

beforeEach(() => {
  vi.clearAllMocks();
  mockRequireBrand.mockResolvedValue({ brandId: "brand1", userId: "leader1", error: null });
  mockMembershipFindUnique.mockResolvedValue({ id: "mem1" });
  mockWeeklyGoalUpdateMany.mockResolvedValue({ count: 1 });
});

describe("brand leader completion", () => {
  it("attributes to the acting brand-side leader, scoped to the brand's own org id", async () => {
    const res = await PATCH(patchReq({ completed: true }), params("creator1", "g1"));
    expect(res.status).toBe(200);
    expect(mockMembershipFindUnique).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { brandId_creatorId: { brandId: "brand1", creatorId: "creator1" } },
      }),
    );
    expect(mockWeeklyGoalUpdateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ id: "g1", brandId: "brand1", creatorId: "creator1" }),
        data: expect.objectContaining({ completedByUserId: "leader1" }),
      }),
    );
  });

  it("a member id borrowed from another org 404s and never writes", async () => {
    mockMembershipFindUnique.mockResolvedValue(null);
    const res = await PATCH(patchReq({ completed: true }), params("creator1", "g1"));
    expect(res.status).toBe(404);
    expect(mockWeeklyGoalUpdateMany).not.toHaveBeenCalled();
  });

  it("propagates the brand auth guard's error verbatim", async () => {
    mockRequireBrand.mockResolvedValue({
      error: new Response(JSON.stringify({ error: "Forbidden" }), { status: 403 }),
    });
    const res = await PATCH(patchReq({ completed: true }), params("creator1", "g1"));
    expect(res.status).toBe(403);
    expect(mockMembershipFindUnique).not.toHaveBeenCalled();
  });
});
