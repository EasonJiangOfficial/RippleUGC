/**
 * handleLeaderToggleRoadmapStep — leader check-off for a member's step.
 * Route-layer auth is in app/api/__tests__/roadmap-leader-check-lens-parity.test.ts.
 *
 * This suite proves scoped behaviour once a leader is already resolved:
 *  - progress is written for the TARGET member
 *  - a cross-org (org, member) pair is refused via requireOrgMember
 *  - a step belonging to a DIFFERENT org's roadmap is refused
 *  - toggle off clears completedAt
 *  - LESSON / required-field steps ARE completable (leader may check without
 *    the creator doing the work)
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest, NextResponse } from "next/server";

const mocks = vi.hoisted(() => ({
  prisma: {
    user: { findUnique: vi.fn() },
    roadmapStepProgress: { upsert: vi.fn() },
  },
  requireOrgMember: vi.fn(),
  getStepForMember: vi.fn(),
  recordRoadmapCompletion: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));
vi.mock("@/lib/org/member-ops-http", () => ({
  requireOrgMember: mocks.requireOrgMember,
}));
vi.mock("@/lib/community/roadmap", () => ({
  getStepForMember: mocks.getStepForMember,
}));
vi.mock("@/lib/community/roadmap-completion", () => ({
  recordRoadmapCompletion: mocks.recordRoadmapCompletion,
}));

import { handleLeaderToggleRoadmapStep } from "@/lib/community/roadmap-leader-check";

const ORG_ID = "org-A";
const MEMBER_ID = "member-1";
const STEP_ID = "step-1";
const scope = { orgKind: "community" as const, orgId: ORG_ID, memberId: MEMBER_ID };

function todoStep(over: Record<string, unknown> = {}) {
  return {
    kind: "TODO",
    roadmap: { published: true, brandId: ORG_ID },
    lessons: [],
    ...over,
  };
}

function req(body: unknown) {
  return new NextRequest("https://app/x", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireOrgMember.mockResolvedValue(null);
  mocks.getStepForMember.mockResolvedValue(todoStep());
  mocks.prisma.user.findUnique.mockResolvedValue({ roadmapEnabled: true });
  mocks.prisma.roadmapStepProgress.upsert.mockResolvedValue({});
  mocks.recordRoadmapCompletion.mockResolvedValue({ newlyCompleted: true, is100: false });
});

describe("handleLeaderToggleRoadmapStep", () => {
  it("writes progress for the TARGET member (never the leader)", async () => {
    const res = await handleLeaderToggleRoadmapStep(req({ completed: true }), scope, STEP_ID);
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({ completed: true });
    expect(mocks.recordRoadmapCompletion).toHaveBeenCalledWith(
      STEP_ID,
      MEMBER_ID,
      undefined,
      [],
      null,
      { skipFieldGate: true },
    );
  });

  it("uncheck clears completedAt for the TARGET member", async () => {
    const res = await handleLeaderToggleRoadmapStep(req({ completed: false }), scope, STEP_ID);
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({ completed: false });
    expect(mocks.recordRoadmapCompletion).not.toHaveBeenCalled();
    expect(mocks.prisma.roadmapStepProgress.upsert).toHaveBeenCalledWith({
      where: { stepId_userId: { stepId: STEP_ID, userId: MEMBER_ID } },
      update: { completedAt: null },
      create: { stepId: STEP_ID, userId: MEMBER_ID, completedAt: null },
    });
  });

  it("refuses a cross-org target and never reaches the step", async () => {
    mocks.requireOrgMember.mockResolvedValue(
      NextResponse.json({ error: "Not a member of this community" }, { status: 404 }),
    );
    const res = await handleLeaderToggleRoadmapStep(req({ completed: true }), scope, STEP_ID);
    expect(res.status).toBe(404);
    expect(mocks.getStepForMember).not.toHaveBeenCalled();
    expect(mocks.recordRoadmapCompletion).not.toHaveBeenCalled();
  });

  it("404s a step that belongs to a DIFFERENT org's roadmap", async () => {
    mocks.getStepForMember.mockResolvedValue(
      todoStep({ roadmap: { published: true, brandId: "org-B" } }),
    );
    const res = await handleLeaderToggleRoadmapStep(req({ completed: true }), scope, STEP_ID);
    expect(res.status).toBe(404);
    expect(mocks.recordRoadmapCompletion).not.toHaveBeenCalled();
  });

  it("404s when the org's Roadmap master toggle is off", async () => {
    mocks.prisma.user.findUnique.mockResolvedValue({ roadmapEnabled: false });
    const res = await handleLeaderToggleRoadmapStep(req({ completed: true }), scope, STEP_ID);
    expect(res.status).toBe(404);
    expect(mocks.recordRoadmapCompletion).not.toHaveBeenCalled();
  });

  it("a leader CAN complete a LESSON step (does not require the creator to watch)", async () => {
    mocks.getStepForMember.mockResolvedValue(
      todoStep({ kind: "LESSON", lessons: [{ lessonId: "l1" }] }),
    );
    const res = await handleLeaderToggleRoadmapStep(req({ completed: true }), scope, STEP_ID);
    expect(res.status).toBe(200);
    expect(mocks.recordRoadmapCompletion).toHaveBeenCalled();
  });

  it("400s invalid input", async () => {
    const res = await handleLeaderToggleRoadmapStep(req({}), scope, STEP_ID);
    expect(res.status).toBe(400);
    expect(mocks.recordRoadmapCompletion).not.toHaveBeenCalled();
  });
});
