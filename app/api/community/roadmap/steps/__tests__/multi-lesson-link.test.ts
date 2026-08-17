/**
 * "I should be able to link multiple lessons to one roadmap item" (owner,
 * 2026-07-24) — the CRUD boundary for RoadmapStepLesson.
 *
 * Also covers D8 at the link site: an EMPTY lesson can never be linked. It isn't
 * member-visible, so a step requiring it could never be completed by anyone.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({
  requireOrgLeader: vi.fn(),
  findLinkableLessons: vi.fn(),
  findOwnedModule: vi.fn(),
  recomputeStepsForAllMembers: vi.fn(),
  getOrCreateRoadmap: vi.fn(),
  nextStepSortOrder: vi.fn(),
  findOwnedStep: vi.fn(),
  prisma: {
    roadmapStep: { create: vi.fn(), findFirst: vi.fn(), update: vi.fn() },
    roadmapStepField: { findMany: vi.fn() },
    roadmapStepLesson: { findMany: vi.fn(), deleteMany: vi.fn(), upsert: vi.fn() },
    roadmapStepProgress: { updateMany: vi.fn() },
    $transaction: vi.fn((ops: unknown[]) => Promise.all(ops)),
  },
}));

vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));
vi.mock("@/lib/org/staff-nav-access", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/org/staff-nav-access")>()),
  // These suites cover roadmap CRUD, not the per-role staff gate (that has
  // its own tests in lib/org/__tests__). Their prisma mocks do not carry the
  // user/brandTeamMember reads the real guard makes. Same pattern as
  // app/api/community/team/__tests__/route.test.ts uses for refuseHiddenStaffNav.
  refuseHiddenStaffRoadmap: vi.fn().mockResolvedValue(null),
}));
vi.mock("@/lib/community/auth", () => ({ requireOrgLeader: mocks.requireOrgLeader }));
vi.mock("@/lib/community/courses", () => ({
  findLinkableLessons: mocks.findLinkableLessons,
  findOwnedModule: mocks.findOwnedModule,
}));
vi.mock("@/lib/community/roadmap", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/community/roadmap")>();
  return {
    ...actual,
    getOrCreateRoadmap: mocks.getOrCreateRoadmap,
    nextStepSortOrder: mocks.nextStepSortOrder,
    findOwnedStep: mocks.findOwnedStep,
    recomputeStepsForAllMembers: mocks.recomputeStepsForAllMembers,
  };
});
vi.mock("@/lib/community/roadmap-completion", () => ({
  recordRoadmapCompletion: vi.fn(),
  RoadmapFieldValidationError: class extends Error {},
}));

import { POST as createStep } from "@/app/api/community/roadmap/steps/route";
import { PATCH as patchStep } from "@/app/api/community/roadmap/steps/[id]/route";

const STEP_ID = "step-1";

function jsonReq(body: unknown, method = "POST") {
  return new NextRequest("http://localhost/x", {
    method,
    body: JSON.stringify(body),
    headers: { "Content-Type": "application/json" },
  });
}
const ctx = () => ({ params: Promise.resolve({ id: STEP_ID }) });

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireOrgLeader.mockResolvedValue({
    orgId: "org-1",
    roadmapEnabled: true,
    error: null,
  });
  mocks.getOrCreateRoadmap.mockResolvedValue({ id: "rm-1", brandId: "org-1" });
  mocks.nextStepSortOrder.mockResolvedValue(3);
  mocks.prisma.roadmapStep.create.mockImplementation(({ data }: { data: unknown }) =>
    Promise.resolve({ id: "step-new", ...(data as object) }),
  );
  mocks.prisma.roadmapStep.update.mockImplementation(({ data }: { data: unknown }) =>
    Promise.resolve({ id: STEP_ID, ...(data as object) }),
  );
  mocks.prisma.roadmapStepLesson.findMany.mockResolvedValue([]);
  mocks.prisma.$transaction.mockImplementation((ops: unknown[]) => Promise.all(ops));
  mocks.recomputeStepsForAllMembers.mockResolvedValue(0);
});

describe("POST /roadmap/steps — a LESSON step may require MANY lessons", () => {
  it("creates one join row per lesson, in the submitted order", async () => {
    mocks.findLinkableLessons.mockResolvedValue(["l1", "l2", "l3"]);

    const res = await createStep(
      jsonReq({
        kind: "LESSON",
        title: "Finish onboarding",
        dueDayOffset: 3,
        lessonIds: ["l1", "l2", "l3"],
      }),
    );

    expect(res.status).toBe(201);
    const data = mocks.prisma.roadmapStep.create.mock.calls[0][0].data;
    expect(data.lessons).toEqual({
      create: [
        { lessonId: "l1", sortOrder: 0 },
        { lessonId: "l2", sortOrder: 1 },
        { lessonId: "l3", sortOrder: 2 },
      ],
    });
    // Nested create ⇒ the step and its requirements land atomically. A step
    // that committed without its links would silently become a manually-
    // checkable zero-lesson step. (The deprecated `RoadmapStep.lessonId`
    // scalar this join table superseded has been dropped — #71 PR 1/2 — so
    // there is no longer a scalar column to assert null on.)
    // A step can be born ALREADY SATISFIED when members finished these lessons
    // before the leader built the roadmap — recompute or it strands at "3 of 3"
    // with completedAt null forever.
    expect(mocks.recomputeStepsForAllMembers).toHaveBeenCalledWith(["step-new"]);
  });

  // Owner 2026-07-25 (#79): TODO/MODULE steps may now link lessons too — as a
  // manual-completion PREREQUISITE, never the completion trigger. This used to
  // 400 with "Only lesson steps can link lessons"; that guard is gone.
  it("accepts lessonIds on a TODO step — an OPTIONAL prerequisite, not the completion trigger", async () => {
    mocks.findLinkableLessons.mockResolvedValue(["l1"]);

    const res = await createStep(
      jsonReq({ kind: "TODO", title: "x", dueDayOffset: 0, lessonIds: ["l1"] }),
    );

    expect(res.status).toBe(201);
    expect(mocks.findLinkableLessons).toHaveBeenCalledWith("org-1", ["l1"]);
    expect(mocks.prisma.roadmapStep.create.mock.calls[0][0].data.lessons).toEqual({
      create: [{ lessonId: "l1", sortOrder: 0 }],
    });
  });

  it("still enforces the IDOR/D8 guard for lessonIds on a TODO step — cross-tenant/empty lessons are rejected exactly as on LESSON", async () => {
    mocks.findLinkableLessons.mockResolvedValue([]); // not linkable — another org's or empty

    const res = await createStep(
      jsonReq({ kind: "TODO", title: "x", dueDayOffset: 0, lessonIds: ["other-org-lesson"] }),
    );

    expect(res.status).toBe(404);
    expect(mocks.prisma.roadmapStep.create).not.toHaveBeenCalled();
  });

  it("does not recompute for a TODO step with no lesson requirements at all", async () => {
    const res = await createStep(jsonReq({ kind: "TODO", title: "x", dueDayOffset: 0 }));

    expect(res.status).toBe(201);
    expect(mocks.recomputeStepsForAllMembers).not.toHaveBeenCalled();
  });

  it("de-duplicates repeated ids (the unique index would otherwise reject the write)", async () => {
    mocks.findLinkableLessons.mockResolvedValue(["l1", "l2"]);

    await createStep(
      jsonReq({ kind: "LESSON", title: "x", dueDayOffset: 0, lessonIds: ["l1", "l2", "l1"] }),
    );

    expect(mocks.prisma.roadmapStep.create.mock.calls[0][0].data.lessons).toEqual({
      create: [
        { lessonId: "l1", sortOrder: 0 },
        { lessonId: "l2", sortOrder: 1 },
      ],
    });
  });

  it("still accepts the DEPRECATED singular lessonId from a not-yet-updated builder", async () => {
    mocks.findLinkableLessons.mockResolvedValue(["l1"]);

    const res = await createStep(
      jsonReq({ kind: "LESSON", title: "x", dueDayOffset: 0, lessonId: "l1" }),
    );

    expect(res.status).toBe(201);
    expect(mocks.prisma.roadmapStep.create.mock.calls[0][0].data.lessons).toEqual({
      create: [{ lessonId: "l1", sortOrder: 0 }],
    });
  });

  it("400s a LESSON step with no lessons at all", async () => {
    const res = await createStep(
      jsonReq({ kind: "LESSON", title: "x", dueDayOffset: 0, lessonIds: [] }),
    );

    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({
      error: "A lesson step must reference at least one lesson",
    });
    expect(mocks.prisma.roadmapStep.create).not.toHaveBeenCalled();
  });

  // IDOR and D8 collapse into ONE rejection on purpose: a cross-tenant id and an
  // empty lesson are indistinguishable to the caller, so this can't be used to
  // probe which lesson ids exist in another community.
  it("404s and writes nothing when ANY id is not linkable (another org's, or an EMPTY lesson)", async () => {
    mocks.findLinkableLessons.mockResolvedValue(["l1"]); // l2 rejected

    const res = await createStep(
      jsonReq({ kind: "LESSON", title: "x", dueDayOffset: 0, lessonIds: ["l1", "l2"] }),
    );

    expect(res.status).toBe(404);
    expect(mocks.prisma.roadmapStep.create).not.toHaveBeenCalled();
    expect(mocks.findLinkableLessons).toHaveBeenCalledWith("org-1", ["l1", "l2"]);
  });

  it("still rejects input fields on a LESSON step (enforcement site 1 of the server pair)", async () => {
    const res = await createStep(
      jsonReq({
        kind: "LESSON",
        title: "x",
        dueDayOffset: 0,
        lessonIds: ["l1"],
        fields: [{ label: "URL", type: "URL", required: true, mapping: "NONE" }],
      }),
    );

    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "Lesson steps can't have input fields" });
    expect(mocks.prisma.roadmapStep.create).not.toHaveBeenCalled();
  });
});

describe("PATCH /roadmap/steps/[id] — full-replace of the required lessons", () => {
  function ownLessonStep() {
    mocks.prisma.roadmapStep.findFirst.mockResolvedValue({
      id: STEP_ID,
      kind: "LESSON",
      dueDayOffset: 2,
      startDayOffset: null,
    });
  }

  // GROWTH recomputes too. "Growing can never complete anything" is false when
  // the ADDED lesson was already finished — the leader building a roadmap around
  // a course members have already worked through is the normal case here, not an
  // edge case, and skipping the recompute strands the step at "2 of 2" with
  // completedAt null and no member-side escape.
  it("adds a lesson without disturbing the existing ones, and STILL recomputes (the added lesson may already be finished)", async () => {
    ownLessonStep();
    mocks.findLinkableLessons.mockResolvedValue(["l1", "l2"]);
    mocks.prisma.roadmapStepLesson.findMany.mockResolvedValue([{ lessonId: "l1" }]);

    const res = await patchStep(jsonReq({ lessonIds: ["l1", "l2"] }, "PATCH"), ctx());

    expect(res.status).toBe(200);
    expect(mocks.prisma.roadmapStepLesson.deleteMany).not.toHaveBeenCalled();
    expect(mocks.prisma.roadmapStepLesson.upsert).toHaveBeenCalledTimes(2);
    expect(mocks.recomputeStepsForAllMembers).toHaveBeenCalledWith([STEP_ID]);
  });

  it("does NOT recompute when the PATCH doesn't touch the lesson set at all", async () => {
    ownLessonStep();

    const res = await patchStep(jsonReq({ title: "Just a rename" }, "PATCH"), ctx());

    expect(res.status).toBe(200);
    expect(mocks.recomputeStepsForAllMembers).not.toHaveBeenCalled();
  });

  // Owner 2026-07-25 (#79): the old lesson/module XOR is GONE — a step may now
  // carry BOTH a module and its own gating lessons at once. This used to 400
  // with "not both"; see roadmap-module-step.test.ts for the full MODULE +
  // lessons coexistence coverage (module attach no longer wipes links).
  it("no longer 400s a PATCH sending BOTH moduleId and lessonIds — both land in the SAME transaction", async () => {
    ownLessonStep();
    mocks.findLinkableLessons.mockResolvedValue(["l1"]);
    mocks.findOwnedModule.mockResolvedValue({ id: "mod-1", courseId: "c-1" });
    mocks.prisma.roadmapStepLesson.findMany.mockResolvedValue([]);

    const res = await patchStep(
      jsonReq({ moduleId: "mod-1", lessonIds: ["l1"] }, "PATCH"),
      ctx(),
    );

    expect(res.status).toBe(200);
    expect(mocks.prisma.roadmapStep.update.mock.calls[0][0].data).toMatchObject({
      kind: "MODULE",
      moduleId: "mod-1",
    });
    expect(mocks.prisma.roadmapStepLesson.upsert).toHaveBeenCalledWith({
      where: { stepId_lessonId: { stepId: STEP_ID, lessonId: "l1" } },
      update: { sortOrder: 0 },
      create: { stepId: STEP_ID, lessonId: "l1", sortOrder: 0 },
    });
  });

  it("no longer accepts a per-item sortOrder — ordering belongs to the reorder endpoint", async () => {
    ownLessonStep();

    const res = await patchStep(jsonReq({ sortOrder: 5 }, "PATCH"), ctx());

    // `sortOrder` is stripped by zod, leaving an empty patch → "No fields to update".
    expect(res.status).toBe(400);
    expect(mocks.prisma.roadmapStep.update).not.toHaveBeenCalled();
  });

  it("UNLINKING a lesson deletes only the removed link and RECOMPUTES the step for every member", async () => {
    ownLessonStep();
    mocks.findLinkableLessons.mockResolvedValue(["l1"]);
    mocks.prisma.roadmapStepLesson.findMany.mockResolvedValue([
      { lessonId: "l1" },
      { lessonId: "l2" },
    ]);

    const res = await patchStep(jsonReq({ lessonIds: ["l1"] }, "PATCH"), ctx());

    expect(res.status).toBe(200);
    expect(mocks.prisma.roadmapStepLesson.deleteMany).toHaveBeenCalledWith({
      where: { stepId: STEP_ID, lessonId: { in: ["l2"] } },
    });
    // Members who had already finished l1 must not be stranded on a step whose
    // remaining requirement they have met — their finish events never retry.
    expect(mocks.recomputeStepsForAllMembers).toHaveBeenCalledWith([STEP_ID]);
  });

  it("reconciles the links inside the SAME transaction as the scalar update (all-or-nothing)", async () => {
    ownLessonStep();
    mocks.findLinkableLessons.mockResolvedValue(["l2"]);
    mocks.prisma.roadmapStepLesson.findMany.mockResolvedValue([{ lessonId: "l1" }]);

    await patchStep(jsonReq({ title: "Renamed", lessonIds: ["l2"] }, "PATCH"), ctx());

    expect(mocks.prisma.$transaction).toHaveBeenCalledTimes(1);
    const ops = mocks.prisma.$transaction.mock.calls[0][0] as unknown[];
    // step update + link delete + link upsert
    expect(ops.length).toBeGreaterThanOrEqual(3);
  });

  it("404s and writes NOTHING when a replacement id isn't linkable", async () => {
    ownLessonStep();
    mocks.findLinkableLessons.mockResolvedValue([]); // empty or another org's

    const res = await patchStep(jsonReq({ lessonIds: ["nope"] }, "PATCH"), ctx());

    expect(res.status).toBe(404);
    expect(mocks.prisma.$transaction).not.toHaveBeenCalled();
    expect(mocks.prisma.roadmapStepLesson.deleteMany).not.toHaveBeenCalled();
  });

  function ownTodoStep() {
    mocks.prisma.roadmapStep.findFirst.mockResolvedValue({
      id: STEP_ID,
      kind: "TODO",
      dueDayOffset: 2,
      startDayOffset: null,
    });
  }

  // #79: TODO steps accept lessonIds now — an OPTIONAL manual-completion
  // prerequisite, never the completion trigger. This used to 400 with "Only
  // lesson steps can link lessons"; that guard is gone.
  it("PATCHes lessonIds onto a TODO step — an OPTIONAL prerequisite, not derived completion", async () => {
    ownTodoStep();
    mocks.findLinkableLessons.mockResolvedValue(["l1"]);
    mocks.prisma.roadmapStepLesson.findMany.mockResolvedValue([]);

    const res = await patchStep(jsonReq({ lessonIds: ["l1"] }, "PATCH"), ctx());

    expect(res.status).toBe(200);
    expect(mocks.prisma.roadmapStepLesson.upsert).toHaveBeenCalledWith({
      where: { stepId_lessonId: { stepId: STEP_ID, lessonId: "l1" } },
      update: { sortOrder: 0 },
      create: { stepId: STEP_ID, lessonId: "l1", sortOrder: 0 },
    });
    // Recompute still fires — but recomputeStepsForAllMembers itself stays
    // hard-scoped to kind=LESSON, so for a TODO step this is a harmless no-op.
    expect(mocks.recomputeStepsForAllMembers).toHaveBeenCalledWith([STEP_ID]);
  });

  // TODO/MODULE lessons are OPTIONAL — an empty array legitimately means
  // "unlink everything", unlike the LESSON case below which stays forbidden.
  it("allows an EXPLICIT empty lessonIds array on a TODO step — unlinks everything", async () => {
    ownTodoStep();
    mocks.findLinkableLessons.mockResolvedValue([]); // requested is also [] — 0 === 0, passes
    mocks.prisma.roadmapStepLesson.findMany.mockResolvedValue([
      { lessonId: "l1" },
      { lessonId: "l2" },
    ]);

    const res = await patchStep(jsonReq({ lessonIds: [] }, "PATCH"), ctx());

    expect(res.status).toBe(200);
    expect(mocks.prisma.roadmapStepLesson.deleteMany).toHaveBeenCalledWith({
      where: { stepId: STEP_ID, lessonId: { in: ["l1", "l2"] } },
    });
  });

  it("still enforces the IDOR/D8 guard on a TODO step's lessonIds, exactly as on LESSON", async () => {
    ownTodoStep();
    mocks.findLinkableLessons.mockResolvedValue([]); // not linkable

    const res = await patchStep(jsonReq({ lessonIds: ["other-org-lesson"] }, "PATCH"), ctx());

    expect(res.status).toBe(404);
    expect(mocks.prisma.$transaction).not.toHaveBeenCalled();
  });

  // A zero-lesson LESSON step is only ever meant to ARISE from a lesson being
  // deleted — not to be created deliberately by emptying the list here.
  it("400s an explicit empty lessonIds array", async () => {
    ownLessonStep();

    const res = await patchStep(jsonReq({ lessonIds: [] }, "PATCH"), ctx());

    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({
      error: "A lesson step must reference at least one lesson",
    });
    expect(mocks.prisma.$transaction).not.toHaveBeenCalled();
  });
});
