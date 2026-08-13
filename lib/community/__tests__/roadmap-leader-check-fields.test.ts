/**
 * Integration-depth coverage for handleLeaderCompleteRoadmapStep against a
 * step that carries FIELDS — deliberately NOT mocking
 * lib/community/roadmap-completion, so the REAL gateFieldResponses gate runs.
 *
 * Codex stop-gate finding: the leader route always called
 * recordRoadmapCompletion(..., []) — an EMPTY fieldResponses array — no
 * matter what the member had already answered. Any step with a required
 * field therefore 400'd for a leader BY CONSTRUCTION, even when that field
 * was already on file (the client's "hide the button" gate only checked
 * `!f.value`, so an ANSWERED required field rendered an actionable button
 * that was guaranteed to fail on click).
 *
 * lib/community/__tests__/roadmap-leader-check.test.ts covers the rest of
 * handleLeaderCompleteRoadmapStep with roadmap-completion mocked out; this
 * file is scoped to the fields interaction specifically, where the real gate
 * has to run for the bug to be visible at all.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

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
// lib/community/roadmap-completion is NOT mocked here — the real
// recordRoadmapCompletion + gateFieldResponses run, which is the whole point.

import { handleLeaderCompleteRoadmapStep } from "@/lib/community/roadmap-leader-check";

const ORG_ID = "org-A";
const MEMBER_ID = "member-1";
const STEP_ID = "step-1";
const LEADER_ID = "leader-1";
const FIELD_ID = "f1";

const scope = { orgKind: "community" as const, orgId: ORG_ID, memberId: MEMBER_ID };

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
  // The leader-check route's own org.roadmapEnabled lookup (plain prisma).
  mocks.prisma.user.findUnique.mockResolvedValue({ roadmapEnabled: true });
  mocks.prisma.roadmapStepFieldResponse.findMany.mockResolvedValue([]);

  // recordRoadmapCompletion's OWN reads, inside the transaction.
  mocks.txMock.roadmapStep.findUnique.mockResolvedValue({
    id: STEP_ID,
    title: "Share your portfolio link",
    roadmapId: "rm1",
    notifyTeamOnComplete: false,
    roadmap: { brandId: ORG_ID, published: true },
    fields: [{ id: FIELD_ID, type: "URL", required: true, mapping: "NONE" }],
  });
  mocks.txMock.roadmapStepProgress.findUnique.mockResolvedValue(null); // not yet done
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

describe("handleLeaderCompleteRoadmapStep — a step that carries a REQUIRED field", () => {
  it("succeeds when the member ALREADY answered the required field (stored value forwarded, not dropped)", async () => {
    mocks.prisma.roadmapStepFieldResponse.findMany.mockResolvedValue([
      { fieldId: FIELD_ID, value: "https://member-portfolio.example.com" },
    ]);

    const res = await handleLeaderCompleteRoadmapStep(scope, STEP_ID, LEADER_ID);
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body).toEqual({ completed: true });
  });

  it("refuses with a SPECIFIC, non-400 status when the required field was never answered — never a bare 400", async () => {
    mocks.prisma.roadmapStepFieldResponse.findMany.mockResolvedValue([]); // never answered

    const res = await handleLeaderCompleteRoadmapStep(scope, STEP_ID, LEADER_ID);
    const body = await res.json();

    expect(res.status).toBe(409);
    expect(res.status).not.toBe(400);
    expect(body.error).toMatch(/needs info only the member can provide/i);
    expect(body.fieldErrors).toEqual({ f1: "This field is required" });
    // Refused BEFORE any write.
    expect(mocks.txMock.roadmapStepProgress.upsert).not.toHaveBeenCalled();
  });
});
