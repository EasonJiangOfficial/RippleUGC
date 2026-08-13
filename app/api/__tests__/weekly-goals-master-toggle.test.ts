/**
 * LEADER weekly-goal routes — the org-wide To-Dos + Weekly Goals MASTER toggle,
 * on BOTH lenses (owner, 2026-08-09: *"you can remove it from community and
 * brand side too ... you should be able to disable it for everyone"*).
 *
 * These four route files are the ONE part of this feature with no shared
 * handler module: unlike the to-do routes (which all delegate to
 * lib/org/member-ops-http.ts and are gated in one place there), each weekly-goal
 * route owns its own guard call. That makes them the likeliest place for the
 * gate to be applied on one lens and forgotten on the other, so every case here
 * runs under BOTH — a fix on one side only goes red.
 *
 * What is pinned:
 *   · disabled org  → 404 `todos_and_weekly_goals_disabled`, and NO read/write
 *                     helper is ever reached
 *   · enabled org   → today's behaviour exactly
 *   · a NON-MEMBER  → refused with the MEMBERSHIP error, before the flag is
 *                     read, so a stranger never learns the org's flag state
 *                     (the ordering rule the Opportunities guard set)
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const mockRequireBrand = vi.fn();
const mockRequireCommunity = vi.fn();
const mockMembershipFindUnique = vi.fn();
const mockUserFindUnique = vi.fn();

const goals = {
  getAssignedWeeklyGoalsForLeader: vi.fn(),
  createAssignedWeeklyGoal: vi.fn(),
  updateAssignedWeeklyGoal: vi.fn(),
  deleteAssignedWeeklyGoal: vi.fn(),
};

vi.mock("@/lib/prisma", () => ({
  prisma: {
    brandMembership: { findUnique: (a: unknown) => mockMembershipFindUnique(a) },
    user: { findUnique: (a: unknown) => mockUserFindUnique(a) },
  },
}));
vi.mock("@/lib/brand-auth", () => ({
  requireBrandSession: () => mockRequireBrand(),
}));
vi.mock("@/lib/community/auth", () => ({
  requireCommunityLeader: () => mockRequireCommunity(),
}));
vi.mock("@/lib/community/weekly-goals", () => ({
  getAssignedWeeklyGoalsForLeader: (...a: unknown[]) =>
    goals.getAssignedWeeklyGoalsForLeader(...a),
  createAssignedWeeklyGoal: (...a: unknown[]) =>
    goals.createAssignedWeeklyGoal(...a),
  updateAssignedWeeklyGoal: (...a: unknown[]) =>
    goals.updateAssignedWeeklyGoal(...a),
  deleteAssignedWeeklyGoal: (...a: unknown[]) =>
    goals.deleteAssignedWeeklyGoal(...a),
}));

import * as brandList from "@/app/api/brand/creators/[id]/weekly-goals/route";
import * as communityList from "@/app/api/community/creators/[id]/weekly-goals/route";
import * as brandOne from "@/app/api/brand/creators/[id]/weekly-goals/[goalId]/route";
import * as communityOne from "@/app/api/community/creators/[id]/weekly-goals/[goalId]/route";

const BRAND_ID = "brand-1";
const COMMUNITY_ID = "comm-1";
const MEMBER = "member-1";

const params = () => ({ params: Promise.resolve({ id: MEMBER }) });
const goalParams = () => ({
  params: Promise.resolve({ id: MEMBER, goalId: "g-1" }),
});
const req = (method: string, body?: unknown) =>
  new NextRequest("https://app/x", {
    method,
    ...(body === undefined
      ? {}
      : {
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        }),
  });

const LENSES = [
  {
    lens: "brand",
    orgId: BRAND_ID,
    list: brandList,
    one: brandOne,
    memberError: "Not a member of this brand",
  },
  {
    lens: "community",
    orgId: COMMUNITY_ID,
    list: communityList,
    one: communityOne,
    memberError: "Not a member of this community",
  },
] as const;

beforeEach(() => {
  vi.clearAllMocks();
  mockRequireBrand.mockResolvedValue({ brandId: BRAND_ID, error: null });
  mockRequireCommunity.mockResolvedValue({
    communityId: COMMUNITY_ID,
    error: null,
  });
  mockMembershipFindUnique.mockResolvedValue({ id: "m-1" });
  // Default: no such column on the row → fail open → enabled.
  mockUserFindUnique.mockResolvedValue({});
  goals.getAssignedWeeklyGoalsForLeader.mockResolvedValue([]);
  goals.createAssignedWeeklyGoal.mockResolvedValue({ id: "g-new" });
  goals.updateAssignedWeeklyGoal.mockResolvedValue(true);
  goals.deleteAssignedWeeklyGoal.mockResolvedValue(true);
});

describe.each(LENSES)(
  "leader weekly-goal routes [$lens] · org master toggle",
  ({ orgId, list, one, memberError }) => {
    const disable = () =>
      mockUserFindUnique.mockResolvedValue({
        todosAndWeeklyGoalsEnabled: false,
      });

    it("ENABLED (default/absent column): every verb behaves as before", async () => {
      expect((await list.GET(req("GET"), params())).status).toBe(200);
      expect(
        (
          await list.POST(
            req("POST", { title: "Post 3 reels" }),
            params(),
          )
        ).status,
      ).toBe(201);
      expect(
        (await one.PATCH(req("PATCH", { title: "x" }), goalParams())).status,
      ).toBe(200);
      expect((await one.DELETE(req("DELETE"), goalParams())).status).toBe(200);
    });

    it("DISABLED: all four verbs 404 with the shared token", async () => {
      disable();
      for (const res of [
        await list.GET(req("GET"), params()),
        await list.POST(req("POST", { title: "Post 3 reels" }), params()),
        await one.PATCH(req("PATCH", { title: "x" }), goalParams()),
        await one.DELETE(req("DELETE"), goalParams()),
      ]) {
        expect(res.status).toBe(404);
        expect(await res.json()).toEqual({
          error: "todos_and_weekly_goals_disabled",
        });
      }
    });

    it("DISABLED: no goal is ever read, created, updated or deleted", async () => {
      disable();
      await list.GET(req("GET"), params());
      await list.POST(req("POST", { title: "Post 3 reels" }), params());
      await one.PATCH(req("PATCH", { title: "x" }), goalParams());
      await one.DELETE(req("DELETE"), goalParams());

      expect(goals.getAssignedWeeklyGoalsForLeader).not.toHaveBeenCalled();
      expect(goals.createAssignedWeeklyGoal).not.toHaveBeenCalled();
      expect(goals.updateAssignedWeeklyGoal).not.toHaveBeenCalled();
      expect(goals.deleteAssignedWeeklyGoal).not.toHaveBeenCalled();
    });

    it("reads the flag for THIS lens's server-resolved org id", async () => {
      disable();
      await list.GET(req("GET"), params());
      expect(mockUserFindUnique).toHaveBeenCalledWith(
        expect.objectContaining({ where: { id: orgId } }),
      );
    });

    it("a NON-MEMBER is refused before the flag is read (no flag-state leak)", async () => {
      mockMembershipFindUnique.mockResolvedValue(null);
      disable();
      const res = await list.GET(req("GET"), params());
      expect(res.status).toBe(404);
      expect(await res.json()).toEqual({ error: memberError });
      expect(mockUserFindUnique).not.toHaveBeenCalled();
    });
  },
);
