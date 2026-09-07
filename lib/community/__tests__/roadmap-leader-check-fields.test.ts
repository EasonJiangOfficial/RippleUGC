/**
 * Integration-depth coverage for handleLeaderToggleRoadmapStep against a
 * step that carries FIELDS — deliberately NOT mocking
 * lib/community/roadmap-completion, so the REAL gateFieldResponses gate runs.
 *
 * #1324: a leader may mark ANY published step done, including one with
 * unanswered required fields. skipFieldGate is the load-bearing opt-out.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => {
  const txMock = {
    roadmapStep: { findUnique: vi.fn(), count: vi.fn() },
    roadmapStepProgress: { findUnique: vi.fn(), upsert: vi.fn(), count: vi.fn() },
    roadmapStepFieldResponse: { upsert: vi.fn() },
    user: { findUnique: vi.fn() },
    brandTeamMember: { findMany: vi.fn() },
    brandMembership: { updateMany: vi.fn(), update: vi.fn() },
    emailOutbox: { createMany: vi.fn() },
  };
  return {
    txMock,
    prisma: {
      $transaction: vi.fn((cb: (tx: typeof txMock) => unknown) => cb(txMock)),
      user: { findUnique: vi.fn() },
      roadmapStepFieldResponse: { findMany: vi.fn() },
    },
    requireOrgMember: vi.fn(),
    getStepForMember: vi.fn(),
    finishedLessonIdsFor: vi.fn(),
  };
});

vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));
vi.mock("@/lib/org/member-ops-http", () => ({
  requireOrgMember: mocks.requireOrgMember,
}));
vi.mock("@/lib/community/roadmap", () => ({
  getStepForMember: mocks.getStepForMember,
  finishedLessonIdsFor: mocks.finishedLessonIdsFor,
}));

import { handleLeaderToggleRoadmapStep } from "@/lib/community/roadmap-leader-check";

const ORG_ID = "org-A";
const MEMBER_ID = "member-1";
const STEP_ID = "step-1";
const LEADER_ID = "leader-1";
const FIELD_ID = "f1";

const scope = { orgKind: "community" as const, orgId: ORG_ID, memberId: MEMBER_ID };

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
  mocks.getStepForMember.mockResolvedValue({
    id: STEP_ID,
    kind: "TODO",
    roadmap: { published: true, brandId: ORG_ID },
    lessons: [],
    fields: [{ id: FIELD_ID, required: true }],
  });
  mocks.finishedLessonIdsFor.mockResolvedValue(new Set());
  mocks.prisma.user.findUnique.mockResolvedValue({ roadmapEnabled: true });
  mocks.prisma.roadmapStepFieldResponse.findMany.mockResolvedValue([]);

  mocks.txMock.roadmapStep.findUnique.mockResolvedValue({
    id: STEP_ID,
    title: "Share your portfolio link",
    roadmapId: "rm1",
    notifyTeamOnComplete: false,
    roadmap: { brandId: ORG_ID, published: true },
    fields: [{ id: FIELD_ID, type: "URL", required: true, mapping: "NONE" }],
  });
  mocks.txMock.roadmapStepProgress.findUnique.mockResolvedValue(null);
  mocks.txMock.roadmapStepProgress.upsert.mockResolvedValue({});
  mocks.txMock.roadmapStepFieldResponse.upsert.mockResolvedValue({});
  mocks.txMock.brandTeamMember.findMany.mockResolvedValue([]);
  mocks.txMock.brandMembership.updateMany.mockResolvedValue({ count: 0 });
  mocks.txMock.emailOutbox.createMany.mockResolvedValue({ count: 0 });
  mocks.txMock.roadmapStep.count.mockResolvedValue(1);
  mocks.txMock.roadmapStepProgress.count.mockResolvedValue(0);
  mocks.txMock.user.findUnique.mockImplementation(({ where }: { where: { id: string } }) => {
    if (where.id === ORG_ID)
      return Promise.resolve({ roadmapEnabled: true, email: "owner@x.com", name: "Owner", brandName: "Org" });
    if (where.id === MEMBER_ID) return Promise.resolve({ email: "member@x.com", name: "Member" });
    if (where.id === LEADER_ID) return Promise.resolve({ name: "Coach Sam" });
    return Promise.resolve(null);
  });
});

describe("handleLeaderToggleRoadmapStep — a step that carries a REQUIRED field", () => {
  it("succeeds when the member ALREADY answered the required field", async () => {
    mocks.prisma.roadmapStepFieldResponse.findMany.mockResolvedValue([
      { fieldId: FIELD_ID, value: "https://member-portfolio.example.com" },
    ]);

    const res = await handleLeaderToggleRoadmapStep(req({ completed: true }), scope, STEP_ID);
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body).toEqual({ completed: true });
    expect(mocks.txMock.roadmapStepProgress.upsert).toHaveBeenCalled();
  });

  it("still succeeds when the required field was never answered (skipFieldGate)", async () => {
    mocks.prisma.roadmapStepFieldResponse.findMany.mockResolvedValue([]);

    const res = await handleLeaderToggleRoadmapStep(req({ completed: true }), scope, STEP_ID);
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body).toEqual({ completed: true });
    expect(mocks.txMock.roadmapStepProgress.upsert).toHaveBeenCalled();
    expect(mocks.txMock.roadmapStepFieldResponse.upsert).not.toHaveBeenCalled();
  });
});
