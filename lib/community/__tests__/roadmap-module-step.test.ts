/**
 * "Attach a COURSE MODULE to a roadmap step" — end-to-end behaviour of the
 * MODULE step kind (create + update routes + the member-facing resolution).
 *
 * Covered:
 *  - POST create: a valid module of the acting org → 201 persisting kind=MODULE +
 *    moduleId (and NEVER lessonId); a module belonging to ANOTHER org is rejected
 *    404 by the IDOR guard (findOwnedModule → null) and NEVER writes; a MODULE step
 *    with no moduleId → 400 (mutual-handling refine); a LESSON step never carries a
 *    moduleId.
 *  - PATCH: retarget to an owned module → 200 (persisted); a module of another org
 *    → 404 (IDOR) and never writes; null clears the link.
 *  - Member view: a MODULE step whose module's course is PUBLISHED resolves to the
 *    module's published lesson list (id/title/derived format flags ONLY — never
 *    a raw storage path); an UNPUBLISHED course yields module=null (fallback); the
 *    payload is money-free.
 *
 * Mocking mirrors roadmap-day-range-routes.test.ts (hoisted vi.fn mocks for
 * @/lib/prisma + @/lib/community/auth + @/lib/community/courses); the pure
 * re-exports (canonicalStartOffset, dueDateFor, …) run for real.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const {
  requireLeaderMock,
  findLinkableLessonsMock,
  findOwnedModuleMock,
  prismaMock,
} = vi.hoisted(() => ({
  requireLeaderMock: vi.fn(),
  findLinkableLessonsMock: vi.fn(),
  findOwnedModuleMock: vi.fn(),
  prismaMock: {
    roadmap: { findUnique: vi.fn(), create: vi.fn() },
    roadmapStep: { create: vi.fn(), findFirst: vi.fn(), findMany: vi.fn(), update: vi.fn() },
    roadmapStepField: { findMany: vi.fn() },
    // #79: retargeting a step's module NO LONGER clears its lesson links — a
    // MODULE step may carry BOTH its module and its own gating lessons now.
    // `roadmapStepLesson` is exercised directly by the "MODULE step + linked
    // lessons COEXIST" describe block below.
    roadmapStepLesson: { findMany: vi.fn(), deleteMany: vi.fn(), upsert: vi.fn() },
    roadmapStepProgress: { updateMany: vi.fn() },
    roadmapWeek: { findMany: vi.fn() },
    // Which of a step's linked lessons THIS member has finished — needed once
    // a MODULE step carries its own gating `lessons` (#79), not just LESSON.
    lessonProgress: { findMany: vi.fn() },
    user: { findUnique: vi.fn() },
    // PATCH now bundles the scalar step update (+ reminder-clear + field
    // reconcile, when present) into ONE $transaction (fix round 1: all-or-
    // nothing). None of these tests send `fields`, so this just needs to run
    // the array through — same shape used by roadmap-step-fields-crud.test.ts.
    $transaction: vi.fn((arr: unknown[]) => Promise.all(arr)),
  },
}));

vi.mock("@/lib/community/auth", () => ({ requireOrgLeader: requireLeaderMock }));
vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));
vi.mock("@/lib/org/staff-nav-access", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/org/staff-nav-access")>()),
  // These suites cover roadmap CRUD, not the per-role staff gate (that has
  // its own tests in lib/org/__tests__). Their prisma mocks do not carry the
  // user/brandTeamMember reads the real guard makes. Same pattern as
  // app/api/community/team/__tests__/route.test.ts uses for refuseHiddenStaffNav.
  refuseHiddenStaffRoadmap: vi.fn().mockResolvedValue(null),
}));
vi.mock("@/lib/community/courses", () => ({
  findLinkableLessons: findLinkableLessonsMock,
  lessonHasContent: (l: { videoPath?: string | null; pdfPath?: string | null; textContent?: string | null }) =>
    !!l.videoPath || !!l.pdfPath || !!(l.textContent && l.textContent.trim()),
  lessonContentFlags: (l: { videoPath?: string | null; pdfPath?: string | null; textContent?: string | null }) => ({
    hasVideo: !!l.videoPath,
    hasPdf: !!l.pdfPath,
    hasText: !!(l.textContent && l.textContent.trim()),
  }),
  findOwnedModule: findOwnedModuleMock,
}));
// Never actually sign anything (no video lessons in these fixtures anyway).
vi.mock("@/lib/storage", () => ({ createSignedDownloadUrl: vi.fn() }));
// roadmap.ts imports roadmap-completion at load, which pulls in the email/outbox
// (AWS SES) chain — irrelevant to this feature and unused by any code under test.
// Mock it (as roadmap.test.ts does) so the import graph stays lean.
vi.mock("@/lib/community/roadmap-completion", () => ({
  recordRoadmapCompletion: vi.fn(),
}));
// Creating a LESSON step now recomputes it (it can be born already satisfied);
// none of these fixtures exercise that, so a no-op stub keeps them focused.
vi.mock("@/lib/community/roadmap", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/community/roadmap")>();
  return { ...actual, recomputeStepsForAllMembers: vi.fn().mockResolvedValue(0) };
});

import { POST as createStep } from "@/app/api/community/roadmap/steps/route";
import { PATCH as patchStep } from "@/app/api/community/roadmap/steps/[id]/route";
import { getMemberRoadmapView } from "@/lib/community/roadmap";

function jsonReq(body: unknown, method = "POST"): NextRequest {
  return new NextRequest("http://localhost/x", {
    method,
    body: JSON.stringify(body),
    headers: { "Content-Type": "application/json" },
  });
}
function primeCreatePath() {
  prismaMock.roadmap.findUnique.mockResolvedValue({ id: "rm-1", brandId: "comm-1" });
  prismaMock.roadmapStep.findFirst.mockResolvedValue({ sortOrder: 2 });
  prismaMock.roadmapStep.create.mockImplementation(({ data }: { data: unknown }) =>
    Promise.resolve({ id: "step-new", ...(data as object) }),
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  // roadmapEnabled: true — the Roadmap master toggle (Settings → Features) is
  // ON by default so every existing test keeps its current behavior; it feeds
  // BOTH requireOrgLeader (route tests) and getMemberRoadmapView's own org
  // lookup (member-view tests below) via prisma.user.findUnique.
  requireLeaderMock.mockResolvedValue({
    orgId: "comm-1",
    roadmapEnabled: true,
    error: null,
  });
  prismaMock.user.findUnique.mockResolvedValue({ roadmapEnabled: true });
});

// ───────────────────────── POST create ─────────────────────────
describe("POST /roadmap/steps — MODULE step create", () => {
  it("accepts a module owned by the acting org → 201, persists kind=MODULE + moduleId, never lessonId", async () => {
    primeCreatePath();
    findOwnedModuleMock.mockResolvedValue({ id: "mod-1", courseId: "c-1" });

    const res = await createStep(
      jsonReq({ kind: "MODULE", title: "Finish week 1", dueDayOffset: 2, moduleId: "mod-1" }),
    );

    expect(res.status).toBe(201);
    expect(findOwnedModuleMock).toHaveBeenCalledWith("comm-1", "mod-1");
    const arg = prismaMock.roadmapStep.create.mock.calls[0][0];
    expect(arg.data.kind).toBe("MODULE");
    expect(arg.data.moduleId).toBe("mod-1");
    // XOR — a module step never links a lesson. The deprecated `lessonId`
    // scalar this used to also assert null on has been DROPPED (#71 PR 1/2),
    // so there's no column left to write or check.
    expect(arg.data.lessons).toBeUndefined();
  });

  it("rejects a module from ANOTHER org with 404 (IDOR) and never writes", async () => {
    primeCreatePath();
    findOwnedModuleMock.mockResolvedValue(null); // not owned by comm-1

    const res = await createStep(
      jsonReq({ kind: "MODULE", title: "x", dueDayOffset: 1, moduleId: "mod-other" }),
    );

    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "Module not found" });
    expect(prismaMock.roadmapStep.create).not.toHaveBeenCalled();
  });

  it("rejects a MODULE step with no moduleId → 400 (never calls the ownership check or writes)", async () => {
    primeCreatePath();
    const res = await createStep(jsonReq({ kind: "MODULE", title: "x", dueDayOffset: 1 }));
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "A module step must reference a module" });
    expect(findOwnedModuleMock).not.toHaveBeenCalled();
    expect(prismaMock.roadmapStep.create).not.toHaveBeenCalled();
  });

  it("a LESSON step still works and never carries a moduleId (XOR); the link goes to the JOIN TABLE, and the deprecated lessonId column is never written", async () => {
    primeCreatePath();
    findLinkableLessonsMock.mockResolvedValue(["les-1"]);
    const res = await createStep(
      jsonReq({ kind: "LESSON", title: "Watch intro", dueDayOffset: 0, lessonId: "les-1" }),
    );
    expect(res.status).toBe(201);
    const arg = prismaMock.roadmapStep.create.mock.calls[0][0];
    // The link is a nested RoadmapStepLesson create — the deprecated scalar
    // `lessonId` column this superseded has been DROPPED (#71 PR 1/2), so the
    // app has nothing left to write there; the join table is the only link.
    expect(arg.data.lessons).toEqual({ create: [{ lessonId: "les-1", sortOrder: 0 }] });
    expect(arg.data.moduleId).toBeNull();
    expect(findOwnedModuleMock).not.toHaveBeenCalled();
  });

  it("a TODO step links neither a lesson nor a module (neither)", async () => {
    primeCreatePath();
    const res = await createStep(jsonReq({ kind: "TODO", title: "Post a video", dueDayOffset: 1 }));
    expect(res.status).toBe(201);
    const arg = prismaMock.roadmapStep.create.mock.calls[0][0];
    expect(arg.data.lessons).toBeUndefined();
    expect(arg.data.moduleId).toBeNull();
  });

  // #79: a MODULE step can be born with BOTH its module AND its own gating
  // lessons at once — the case the old XOR forbade.
  it("a MODULE step created WITH lessonIds persists both the module and the gating lessons", async () => {
    primeCreatePath();
    findOwnedModuleMock.mockResolvedValue({ id: "mod-1", courseId: "c-1" });
    findLinkableLessonsMock.mockResolvedValue(["les-1"]);

    const res = await createStep(
      jsonReq({
        kind: "MODULE",
        title: "Finish week 1",
        dueDayOffset: 2,
        moduleId: "mod-1",
        lessonIds: ["les-1"],
      }),
    );

    expect(res.status).toBe(201);
    const arg = prismaMock.roadmapStep.create.mock.calls[0][0];
    expect(arg.data.moduleId).toBe("mod-1");
    expect(arg.data.lessons).toEqual({ create: [{ lessonId: "les-1", sortOrder: 0 }] });
  });

  it("a MODULE step's own lessonIds are IDOR-guarded exactly like a LESSON step's", async () => {
    primeCreatePath();
    findOwnedModuleMock.mockResolvedValue({ id: "mod-1", courseId: "c-1" });
    findLinkableLessonsMock.mockResolvedValue([]); // not linkable

    const res = await createStep(
      jsonReq({
        kind: "MODULE",
        title: "x",
        dueDayOffset: 1,
        moduleId: "mod-1",
        lessonIds: ["other-org-lesson"],
      }),
    );

    expect(res.status).toBe(404);
    expect(prismaMock.roadmapStep.create).not.toHaveBeenCalled();
  });
});

// ───────────────────────── PATCH retarget ─────────────────────────
describe("PATCH /roadmap/steps/[id] — module retarget IDOR", () => {
  const params = (id = "step-1") => ({ params: Promise.resolve({ id }) });
  function ownStep() {
    prismaMock.roadmapStep.findFirst.mockResolvedValue({
      id: "step-1",
      dueDayOffset: 2,
      startDayOffset: null,
    });
  }
  function echoUpdate() {
    prismaMock.roadmapStep.update.mockImplementation(({ data }: { data: unknown }) =>
      Promise.resolve({ id: "step-1", ...(data as object) }),
    );
  }

  it("retarget to an owned module → 200, persists the new moduleId", async () => {
    ownStep();
    echoUpdate();
    findOwnedModuleMock.mockResolvedValue({ id: "mod-2", courseId: "c-1" });
    const res = await patchStep(jsonReq({ moduleId: "mod-2" }, "PATCH"), params());
    expect(res.status).toBe(200);
    expect(findOwnedModuleMock).toHaveBeenCalledWith("comm-1", "mod-2");
    expect(prismaMock.roadmapStep.update.mock.calls[0][0].data.moduleId).toBe("mod-2");
  });

  it("retarget to a module of ANOTHER org → 404 (IDOR) and never writes", async () => {
    ownStep();
    findOwnedModuleMock.mockResolvedValue(null);
    const res = await patchStep(jsonReq({ moduleId: "mod-other" }, "PATCH"), params());
    expect(res.status).toBe(404);
    expect(prismaMock.roadmapStep.update).not.toHaveBeenCalled();
  });

  it("moduleId: null clears the link without an ownership lookup", async () => {
    ownStep();
    echoUpdate();
    const res = await patchStep(jsonReq({ moduleId: null }, "PATCH"), params());
    expect(res.status).toBe(200);
    expect(findOwnedModuleMock).not.toHaveBeenCalled();
    expect(prismaMock.roadmapStep.update.mock.calls[0][0].data.moduleId).toBeNull();
  });
});

// ───────────────────────── #79: MODULE + its own gating lessons coexist ─────────────────────────
describe("PATCH /roadmap/steps/[id] — MODULE step + linked lessons COEXIST (#79)", () => {
  const params = (id = "step-1") => ({ params: Promise.resolve({ id }) });
  function ownModuleStep() {
    prismaMock.roadmapStep.findFirst.mockResolvedValue({
      id: "step-1",
      kind: "MODULE",
      dueDayOffset: 2,
      startDayOffset: null,
    });
  }
  function echoUpdate() {
    prismaMock.roadmapStep.update.mockImplementation(({ data }: { data: unknown }) =>
      Promise.resolve({ id: "step-1", ...(data as object) }),
    );
  }

  // THE case the old lesson/module XOR forbade outright (400 "not both").
  it("retargeting a MODULE step's module does NOT wipe its EXISTING lesson links — the old XOR is gone", async () => {
    ownModuleStep();
    echoUpdate();
    findOwnedModuleMock.mockResolvedValue({ id: "mod-2", courseId: "c-1" });

    const res = await patchStep(jsonReq({ moduleId: "mod-2" }, "PATCH"), params());

    expect(res.status).toBe(200);
    expect(prismaMock.roadmapStep.update.mock.calls[0][0].data.moduleId).toBe("mod-2");
    // No `lessonIds` in THIS request ⇒ the lesson-links branch never fires at
    // all — no delete, no upsert. Attaching/retargeting a module must never
    // implicitly touch the step's gating lessons.
    expect(prismaMock.roadmapStepLesson.deleteMany).not.toHaveBeenCalled();
    expect(prismaMock.roadmapStepLesson.upsert).not.toHaveBeenCalled();
  });

  it("a single PATCH can retarget the module AND full-replace its gating lessons together", async () => {
    ownModuleStep();
    echoUpdate();
    findOwnedModuleMock.mockResolvedValue({ id: "mod-2", courseId: "c-1" });
    findLinkableLessonsMock.mockResolvedValue(["l1"]);
    prismaMock.roadmapStepLesson.findMany.mockResolvedValue([]); // no pre-existing links

    const res = await patchStep(
      jsonReq({ moduleId: "mod-2", lessonIds: ["l1"] }, "PATCH"),
      params(),
    );

    expect(res.status).toBe(200);
    expect(prismaMock.roadmapStep.update.mock.calls[0][0].data.moduleId).toBe("mod-2");
    expect(prismaMock.roadmapStepLesson.upsert).toHaveBeenCalledWith({
      where: { stepId_lessonId: { stepId: "step-1", lessonId: "l1" } },
      update: { sortOrder: 0 },
      create: { stepId: "step-1", lessonId: "l1", sortOrder: 0 },
    });
  });

  it("an EMPTY lessonIds array on a MODULE step unlinks everything (legitimate — lessons are an optional prerequisite here)", async () => {
    ownModuleStep();
    echoUpdate();
    findLinkableLessonsMock.mockResolvedValue([]); // requested is also [] — 0 === 0, passes
    prismaMock.roadmapStepLesson.findMany.mockResolvedValue([{ lessonId: "l1" }]);

    const res = await patchStep(jsonReq({ lessonIds: [] }, "PATCH"), params());

    expect(res.status).toBe(200);
    expect(prismaMock.roadmapStepLesson.deleteMany).toHaveBeenCalledWith({
      where: { stepId: "step-1", lessonId: { in: ["l1"] } },
    });
  });
});

// ───────────────────────── member view resolution ─────────────────────────
describe("getMemberRoadmapView — MODULE step resolves to published lessons only", () => {
  const JOIN = new Date("2026-06-01T00:00:00.000Z");
  const NOW = new Date("2026-06-05T00:00:00.000Z");

  function primeView(stepModule: unknown) {
    prismaMock.roadmap.findUnique.mockResolvedValue({ id: "rm-1", title: "R", published: true });
    prismaMock.roadmapStep.findMany.mockResolvedValue([
      {
        id: "s-mod",
        kind: "MODULE",
        title: "Complete week 1",
        description: null,
        week: 1,
        dueDayOffset: 2,
        startDayOffset: null,
        lessons: [],
        module: stepModule,
        progress: [],
        fields: [],
      },
    ]);
    prismaMock.roadmapWeek.findMany.mockResolvedValue([]);
  }

  it("published course → module projected with its lesson list (no raw storage paths)", async () => {
    primeView({
      id: "mod-1",
      title: "Foundations",
      course: { published: true },
      lessons: [
        // Lesson A is a video AND a PDF at once — impossible before 2026-07-24,
        // and the reason `contentType` had to go: one discriminator can't
        // describe it.
        { id: "l1", title: "Lesson A", videoPath: "p/a.mp4", pdfPath: "p/a.pdf", textContent: null },
        { id: "l2", title: "Lesson B", videoPath: null, pdfPath: null, textContent: "body" },
      ],
    });

    const view = await getMemberRoadmapView("comm-1", "member-1", JOIN, NOW);
    const step = view!.steps[0];
    expect(step.module).toEqual({
      id: "mod-1",
      title: "Foundations",
      lessons: [
        { id: "l1", title: "Lesson A", hasVideo: true, hasPdf: true, hasText: false },
        { id: "l2", title: "Lesson B", hasVideo: false, hasPdf: false, hasText: true },
      ],
    });
    // No raw storage paths anywhere in the serialized payload.
    const blob = JSON.stringify(step);
    expect(blob).not.toMatch(/videoPath|pdfPath|textContent|Path"/);
  });

  it("unpublished course → module resolves to null (member never sees draft content)", async () => {
    primeView({
      id: "mod-1",
      title: "Draft module",
      course: { published: false },
      lessons: [{ id: "l1", title: "Secret", videoPath: "p/s.mp4", pdfPath: null, textContent: null }],
    });
    const view = await getMemberRoadmapView("comm-1", "member-1", JOIN, NOW);
    expect(view!.steps[0].module).toBeNull();
  });

  // #79: a MODULE step's OWN gating `lessons` (the RoadmapStepLesson join —
  // the prerequisite) are a SEPARATE list from `module.lessons` (the
  // module's informational lesson list) and must surface with per-member
  // finish state, exactly like a LESSON step's lessons do.
  it("a MODULE step's own gating lessons (#79) surface with per-member finish state, independent of its module's lesson list", async () => {
    prismaMock.roadmap.findUnique.mockResolvedValue({ id: "rm-1", title: "R", published: true });
    prismaMock.roadmapStep.findMany.mockResolvedValue([
      {
        id: "s-mod",
        kind: "MODULE",
        title: "Complete week 1",
        description: null,
        week: 1,
        dueDayOffset: 2,
        startDayOffset: null,
        lessons: [
          {
            lesson: {
              id: "gate-1",
              title: "Prereq A",
              moduleId: "mod-x",
              videoPath: null,
              pdfPath: null,
              textContent: "x",
            },
          },
          {
            lesson: {
              id: "gate-2",
              title: "Prereq B",
              moduleId: "mod-x",
              videoPath: null,
              pdfPath: null,
              textContent: "x",
            },
          },
        ],
        module: null, // no module attached in THIS fixture — isolates the gating-lessons path
        progress: [],
        fields: [],
      },
    ]);
    prismaMock.roadmapWeek.findMany.mockResolvedValue([]);
    prismaMock.lessonProgress.findMany.mockResolvedValue([{ lessonId: "gate-1" }]); // only gate-1 finished

    const view = await getMemberRoadmapView("comm-1", "member-1", JOIN, NOW);
    const step = view!.steps[0];

    expect(step.lessonsTotal).toBe(2);
    expect(step.lessonsFinished).toBe(1);
    expect(step.lessons.map((l) => ({ id: l.id, finished: l.finished }))).toEqual([
      { id: "gate-1", finished: true },
      { id: "gate-2", finished: false },
    ]);
  });

  it("a deleted/absent module also resolves to null (fallback)", async () => {
    primeView(null);
    const view = await getMemberRoadmapView("comm-1", "member-1", JOIN, NOW);
    expect(view!.steps[0].module).toBeNull();
  });
});
