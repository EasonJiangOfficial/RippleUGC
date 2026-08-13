/**
 * handleLeaderCompleteRoadmapStep (lib/community/roadmap-leader-check.ts) —
 * the leader "check off for a member" mutation. Auth (which guard a caller
 * must pass) is proven at the ROUTE layer
 * (app/api/__tests__/roadmap-leader-check-lens-parity.test.ts); this suite
 * proves the SCOPED behaviour once a leader is already resolved:
 *  - progress is written for the TARGET member, attributed to the LEADER
 *    (RoadmapStepProgress.completedByUserId);
 *  - a cross-org (org, member) pair is refused via requireOrgMember, even
 *    with a stepId that's otherwise perfectly valid;
 *  - a step belonging to a DIFFERENT org's roadmap is refused too, even when
 *    the target member legitimately belongs to the caller's org;
 *  - a LESSON step and an unfinished lesson-gated TODO/MODULE step (#79) are
 *    BOTH refused — a leader may never override a lesson gate;
 *  - a step with an unanswered required field refuses rather than writing an
 *    empty completion.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const mocks = vi.hoisted(() => ({
  prisma: {
    user: { findUnique: vi.fn() },
    roadmapStepFieldResponse: { findMany: vi.fn() },
  },
  requireOrgMember: vi.fn(),
  getStepForMember: vi.fn(),
  finishedLessonIdsFor: vi.fn(),
  recordRoadmapCompletion: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));
vi.mock("@/lib/org/member-ops-http", () => ({
  requireOrgMember: mocks.requireOrgMember,
}));
vi.mock("@/lib/community/roadmap", () => ({
  getStepForMember: mocks.getStepForMember,
  finishedLessonIdsFor: mocks.finishedLessonIdsFor,
}));
vi.mock("@/lib/community/roadmap-completion", () => ({
  recordRoadmapCompletion: mocks.recordRoadmapCompletion,
  RoadmapFieldValidationError: class RoadmapFieldValidationError extends Error {
    fieldErrors: Record<string, string>;
    constructor(fieldErrors: Record<string, string>) {
      super("Required roadmap step fields are missing or invalid");
      this.fieldErrors = fieldErrors;
    }
  },
}));

import { handleLeaderCompleteRoadmapStep } from "@/lib/community/roadmap-leader-check";
import { RoadmapFieldValidationError } from "@/lib/community/roadmap-completion";

const ORG_ID = "org-A";
const MEMBER_ID = "member-1";
const STEP_ID = "step-1";
const LEADER_ID = "leader-1";

const scope = { orgKind: "community" as const, orgId: ORG_ID, memberId: MEMBER_ID };

function todoStep(over: Record<string, unknown> = {}) {
  return {
    id: STEP_ID,
    kind: "TODO",
    roadmap: { published: true, brandId: ORG_ID },
    lessons: [],
    fields: [] as { id: string; required: boolean }[],
    ...over,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireOrgMember.mockResolvedValue(null); // caller's target IS a member of their org
  mocks.getStepForMember.mockResolvedValue(todoStep());
  mocks.prisma.user.findUnique.mockResolvedValue({ roadmapEnabled: true });
  mocks.prisma.roadmapStepFieldResponse.findMany.mockResolvedValue([]);
  mocks.finishedLessonIdsFor.mockResolvedValue(new Set());
  mocks.recordRoadmapCompletion.mockResolvedValue(undefined);
});

describe("handleLeaderCompleteRoadmapStep", () => {
  it("writes progress for the TARGET member, attributed to the LEADER", async () => {
    const res = await handleLeaderCompleteRoadmapStep(scope, STEP_ID, LEADER_ID);
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({ completed: true });
    expect(mocks.recordRoadmapCompletion).toHaveBeenCalledWith(
      STEP_ID,
      MEMBER_ID, // the TARGET, never the leader
      undefined,
      [],
      LEADER_ID, // attribution
    );
  });

  it("checks tenancy via requireOrgMember BEFORE touching the step", async () => {
    await handleLeaderCompleteRoadmapStep(scope, STEP_ID, LEADER_ID);
    expect(mocks.requireOrgMember).toHaveBeenCalledWith(scope);
  });

  it("refuses a cross-org target (member not in the leader's own org) and never reaches the step", async () => {
    const denied = new Response(JSON.stringify({ error: "Not a member of this community" }), {
      status: 404,
    });
    mocks.requireOrgMember.mockResolvedValue(denied);

    const res = await handleLeaderCompleteRoadmapStep(scope, STEP_ID, LEADER_ID);

    expect(res.status).toBe(404);
    expect(mocks.getStepForMember).not.toHaveBeenCalled();
    expect(mocks.recordRoadmapCompletion).not.toHaveBeenCalled();
  });

  it("404s a step that belongs to a DIFFERENT org's roadmap, even though the member is genuinely this org's", async () => {
    mocks.getStepForMember.mockResolvedValue(todoStep({ roadmap: { published: true, brandId: "org-B" } }));

    const res = await handleLeaderCompleteRoadmapStep(scope, STEP_ID, LEADER_ID);

    expect(res.status).toBe(404);
    expect(mocks.recordRoadmapCompletion).not.toHaveBeenCalled();
  });

  it("404s when the step doesn't exist", async () => {
    mocks.getStepForMember.mockResolvedValue(null);
    const res = await handleLeaderCompleteRoadmapStep(scope, STEP_ID, LEADER_ID);
    expect(res.status).toBe(404);
  });

  it("404s an unpublished roadmap", async () => {
    mocks.getStepForMember.mockResolvedValue(todoStep({ roadmap: { published: false, brandId: ORG_ID } }));
    const res = await handleLeaderCompleteRoadmapStep(scope, STEP_ID, LEADER_ID);
    expect(res.status).toBe(404);
  });

  it("404s when the org's Roadmap master toggle is off", async () => {
    mocks.prisma.user.findUnique.mockResolvedValue({ roadmapEnabled: false });
    const res = await handleLeaderCompleteRoadmapStep(scope, STEP_ID, LEADER_ID);
    expect(res.status).toBe(404);
    expect(mocks.recordRoadmapCompletion).not.toHaveBeenCalled();
  });

  it("409s a LESSON step that requires lessons — a leader can never override derived completion", async () => {
    mocks.getStepForMember.mockResolvedValue(
      todoStep({ kind: "LESSON", lessons: [{ lessonId: "l1" }] }),
    );
    const res = await handleLeaderCompleteRoadmapStep(scope, STEP_ID, LEADER_ID);
    expect(res.status).toBe(409);
    expect(mocks.recordRoadmapCompletion).not.toHaveBeenCalled();
  });

  it("allows a LESSON step whose linked-lesson set is empty (D5 empty-set rule, inherited)", async () => {
    mocks.getStepForMember.mockResolvedValue(todoStep({ kind: "LESSON", lessons: [] }));
    const res = await handleLeaderCompleteRoadmapStep(scope, STEP_ID, LEADER_ID);
    expect(res.status).toBe(200);
  });

  it("409s a TODO/MODULE step while any linked lesson (#79 prerequisite) is unfinished — no leader override", async () => {
    mocks.getStepForMember.mockResolvedValue(
      todoStep({ lessons: [{ lessonId: "l1" }, { lessonId: "l2" }] }),
    );
    mocks.finishedLessonIdsFor.mockResolvedValue(new Set(["l1"]));

    const res = await handleLeaderCompleteRoadmapStep(scope, STEP_ID, LEADER_ID);

    expect(res.status).toBe(409);
    expect(mocks.finishedLessonIdsFor).toHaveBeenCalledWith(MEMBER_ID, ["l1", "l2"]);
    expect(mocks.recordRoadmapCompletion).not.toHaveBeenCalled();
  });

  it("succeeds once every linked lesson is finished", async () => {
    mocks.getStepForMember.mockResolvedValue(todoStep({ lessons: [{ lessonId: "l1" }] }));
    mocks.finishedLessonIdsFor.mockResolvedValue(new Set(["l1"]));

    const res = await handleLeaderCompleteRoadmapStep(scope, STEP_ID, LEADER_ID);

    expect(res.status).toBe(200);
  });

  it("409s (never a bare 400) with per-field errors, and writes nothing, when the step has an unanswered required field", async () => {
    mocks.getStepForMember.mockResolvedValue(todoStep({ fields: [{ id: "f1", required: true }] }));
    mocks.recordRoadmapCompletion.mockRejectedValue(
      new RoadmapFieldValidationError({ f1: "This field is required" }),
    );

    const res = await handleLeaderCompleteRoadmapStep(scope, STEP_ID, LEADER_ID);

    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body.error).toMatch(/needs info only the member can provide/i);
    expect(body.fieldErrors).toEqual({ f1: "This field is required" });
  });

  it("forwards the member's ALREADY-STORED field answers instead of an empty array — the fix for the guaranteed-400 bug", async () => {
    mocks.getStepForMember.mockResolvedValue(todoStep({ fields: [{ id: "f1", required: true }] }));
    mocks.prisma.roadmapStepFieldResponse.findMany.mockResolvedValue([
      { fieldId: "f1", value: "https://member-portfolio.example.com" },
    ]);

    const res = await handleLeaderCompleteRoadmapStep(scope, STEP_ID, LEADER_ID);

    expect(res.status).toBe(200);
    expect(mocks.prisma.roadmapStepFieldResponse.findMany).toHaveBeenCalledWith({
      where: { fieldId: { in: ["f1"] }, userId: MEMBER_ID },
      select: { fieldId: true, value: true },
    });
    expect(mocks.recordRoadmapCompletion).toHaveBeenCalledWith(
      STEP_ID,
      MEMBER_ID,
      undefined,
      [{ fieldId: "f1", value: "https://member-portfolio.example.com" }],
      LEADER_ID,
    );
  });

  it("never queries stored field responses for a step with no fields at all", async () => {
    await handleLeaderCompleteRoadmapStep(scope, STEP_ID, LEADER_ID);
    expect(mocks.prisma.roadmapStepFieldResponse.findMany).not.toHaveBeenCalled();
    expect(mocks.recordRoadmapCompletion).toHaveBeenCalledWith(
      STEP_ID,
      MEMBER_ID,
      undefined,
      [],
      LEADER_ID,
    );
  });

  it("propagates an unrelated failure from recordRoadmapCompletion (mapped upstream by the JSON error boundary)", async () => {
    mocks.recordRoadmapCompletion.mockRejectedValue(new Error("db down"));
    await expect(
      handleLeaderCompleteRoadmapStep(scope, STEP_ID, LEADER_ID),
    ).rejects.toThrow("db down");
  });
});
