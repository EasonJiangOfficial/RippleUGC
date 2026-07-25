/**
 * Draft and EMPTY content must never reach a member through the ROADMAP.
 *
 * The course tab already filtered both (`getPublishedCoursesForMember`). The
 * roadmap is a second, independent path to the same lessons, and it was not
 * applying either filter — so a member could be shown, on the roadmap, a lesson
 * that is invisible in the Course tab and whose /play and /finish both 404.
 *
 * Two separate leaks, same class:
 *  - EMPTY lessons reaching the member through a MODULE step's lesson list.
 *    24 empty lessons exist in production, so any MODULE step over a module
 *    containing one hits this.
 *  - DRAFT-course lessons required by a LESSON step, where the roadmap was
 *    signing a first-frame thumbnail for unpublished content — while the
 *    sibling MODULE branch had always gated on `course.published`.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const { prismaMock, signMock } = vi.hoisted(() => ({
  prismaMock: {
    roadmap: { findUnique: vi.fn() },
    roadmapStep: { findMany: vi.fn() },
    roadmapWeek: { findMany: vi.fn() },
    lessonProgress: { findMany: vi.fn() },
    user: { findUnique: vi.fn() },
  },
  signMock: vi.fn(),
}));
vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));
vi.mock("@/lib/storage", () => ({ createSignedDownloadUrl: signMock }));
vi.mock("@/lib/community/roadmap-completion", () => ({
  recordRoadmapCompletion: vi.fn(),
  RoadmapFieldValidationError: class extends Error {},
}));

import { getMemberRoadmapView } from "@/lib/community/roadmap";

const JOIN = new Date("2026-06-01T00:00:00.000Z");
const NOW = new Date("2026-06-10T00:00:00.000Z");

function primeStep(over: Record<string, unknown>) {
  prismaMock.roadmap.findUnique.mockResolvedValue({
    id: "r1",
    title: "Onboarding",
    published: true,
  });
  prismaMock.roadmapStep.findMany.mockResolvedValue([
    {
      id: "s1",
      kind: "TODO",
      title: "Step",
      description: null,
      week: 1,
      sortOrder: 0,
      startDayOffset: null,
      dueDayOffset: 0,
      progress: [],
      lesson: null,
      lessons: [],
      module: null,
      fields: [],
      ...over,
    },
  ]);
  prismaMock.roadmapWeek.findMany.mockResolvedValue([]);
}

beforeEach(() => {
  vi.clearAllMocks();
  prismaMock.user.findUnique.mockResolvedValue({ roadmapEnabled: true });
  prismaMock.lessonProgress.findMany.mockResolvedValue([]);
  signMock.mockImplementation((p: string) => Promise.resolve(`signed:${p}`));
});

describe("MODULE step lesson list — empty lessons are filtered out (D8)", () => {
  it("omits a lesson with no video, no PDF and no text", async () => {
    primeStep({
      kind: "MODULE",
      module: {
        id: "mod-1",
        title: "Foundations",
        course: { published: true },
        lessons: [
          { id: "l-real", title: "Real", videoPath: "v.mp4", pdfPath: null, textContent: null },
          { id: "l-empty", title: "Placeholder", videoPath: null, pdfPath: null, textContent: null },
          { id: "l-blank", title: "Blank text", videoPath: null, pdfPath: null, textContent: "  \n " },
        ],
      },
    });

    const view = await getMemberRoadmapView("b1", "m1", JOIN, NOW);

    // Only the lesson the member can actually open in the Course tab.
    expect(view!.steps[0].module!.lessons).toEqual([
      { id: "l-real", title: "Real", hasVideo: true, hasPdf: false, hasText: false },
    ]);
  });

  it("still resolves the module to null when its course is a draft", async () => {
    primeStep({
      kind: "MODULE",
      module: {
        id: "mod-1",
        title: "Draft",
        course: { published: false },
        lessons: [{ id: "l1", title: "Secret", videoPath: "v.mp4", pdfPath: null, textContent: null }],
      },
    });

    const view = await getMemberRoadmapView("b1", "m1", JOIN, NOW);
    expect(view!.steps[0].module).toBeNull();
  });
});

describe("LESSON step required set — scoped to PUBLISHED courses at the QUERY", () => {
  it("asks the database for published-course links only, so a draft lesson is never signed or counted", async () => {
    primeStep({ kind: "LESSON" });

    await getMemberRoadmapView("b1", "m1", JOIN, NOW);

    const args = prismaMock.roadmapStep.findMany.mock.calls[0][0];
    // The filter lives in the WHERE, not in a post-hoc projection — a draft
    // lesson never reaches the signing loop at all, so no member-facing signed
    // URL can point at unpublished content.
    expect(args.include.lessons.where).toEqual({
      lesson: { module: { course: { published: true } } },
    });
  });

  it("signs a thumbnail for a published required lesson (the normal path still works)", async () => {
    primeStep({
      kind: "LESSON",
      lessons: [
        {
          lesson: {
            id: "l1",
            title: "Intro",
            moduleId: "m1",
            videoPath: "c/1/v.mp4",
            pdfPath: null,
            textContent: null,
          },
        },
      ],
    });

    const view = await getMemberRoadmapView("b1", "m1", JOIN, NOW);
    const step = view!.steps[0];

    expect(step.lessonsTotal).toBe(1);
    expect(step.lessons[0].thumbnailUrl).toBe("signed:c/1/v.mp4");
    expect(signMock).toHaveBeenCalledWith("c/1/v.mp4");
  });

  it("a step whose links are ALL filtered away reports 0 of 0 (the empty-set rule), never a phantom requirement", async () => {
    // The query returned no links because every one of them is in a draft
    // course. The step must read as 0 of 0 — which the check route treats as
    // manually checkable — rather than as an unsatisfiable requirement.
    primeStep({ kind: "LESSON", lessons: [] });

    const view = await getMemberRoadmapView("b1", "m1", JOIN, NOW);
    const step = view!.steps[0];

    expect(step.lessonsTotal).toBe(0);
    expect(step.lessonsFinished).toBe(0);
    expect(step.lessons).toEqual([]);
    expect(signMock).not.toHaveBeenCalled();
  });
});
