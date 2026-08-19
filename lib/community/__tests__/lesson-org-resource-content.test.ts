/**
 * DEFECT 3 (reproduced): a lesson whose only content is an attached Org
 * Resources library item is invisible to members and unlinkable from the
 * roadmap. `lessonHasContent` only looked at video/pdf/text, so:
 *   - `getPublishedCoursesForMember` dropped the lesson entirely (D8),
 *   - the leader builder's `isEmpty` flag (getCoursesForLeader) said "empty",
 *   - `findLinkableLessons` refused to let a roadmap step require it.
 *
 * This file covers the two REAL (unmocked) courses.ts functions that were not
 * already exercised elsewhere against a live fake prisma: `getCoursesForLeader`
 * and `findLinkableLessons`. `getPublishedCoursesForMember` gets its own
 * describe block in lesson-multiformat.test.ts, alongside the rest of the D8
 * suite it already belongs to.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const prismaMock = vi.hoisted(() => ({
  course: { findMany: vi.fn() },
  lesson: { findMany: vi.fn(), findFirst: vi.fn() },
}));
vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));
vi.mock("@/lib/storage", () => ({ createSignedDownloadUrl: vi.fn() }));

import { findLinkableLessons, findOwnedLesson, getCoursesForLeader } from "@/lib/community/courses";

beforeEach(() => {
  vi.clearAllMocks();
});

/** A raw lesson row shaped like getCoursesForLeader's LESSON_SELECT + orgResources join. */
function leaderLessonRow(overrides: Record<string, unknown> = {}) {
  return {
    id: "l1",
    title: "Lesson",
    description: null,
    videoPath: null,
    pdfPath: null,
    textContent: null,
    durationSec: null,
    resources: null,
    sortOrder: 0,
    orgResources: [] as unknown[],
    ...overrides,
  };
}

function primeLeaderCourse(lessons: unknown[]) {
  prismaMock.course.findMany.mockResolvedValue([
    { id: "c1", title: "Course", modules: [{ id: "m1", title: "Module", lessons }] },
  ]);
}

const attachedLink = {
  sortOrder: 0,
  resource: {
    id: "r1",
    kind: "PDF",
    title: "Onboarding guide",
    url: null,
    storagePath: null,
    mimeType: "application/pdf",
    filename: "guide.pdf",
  },
};

describe("getCoursesForLeader — isEmpty must not warn about a lesson the leader deliberately filled with an attachment", () => {
  it("isEmpty is FALSE for a lesson whose only content is one attached resource", async () => {
    primeLeaderCourse([leaderLessonRow({ orgResources: [attachedLink] })]);

    const [course] = await getCoursesForLeader("brand-1");

    expect(course.modules[0].lessons[0].isEmpty).toBe(false);
    // The video/pdf/text flags are unaffected — attachments are a distinct signal.
    expect(course.modules[0].lessons[0].hasVideo).toBe(false);
    expect(course.modules[0].lessons[0].hasPdf).toBe(false);
    expect(course.modules[0].lessons[0].hasText).toBe(false);
  });

  it("isEmpty stays TRUE for a lesson with no video/pdf/text and NO attachments (no regression)", async () => {
    primeLeaderCourse([leaderLessonRow({ orgResources: [] })]);

    const [course] = await getCoursesForLeader("brand-1");

    expect(course.modules[0].lessons[0].isEmpty).toBe(true);
  });

  it("isEmpty stays FALSE for a lesson that already had a video, with or without attachments", async () => {
    primeLeaderCourse([leaderLessonRow({ videoPath: "v.mp4", orgResources: [] })]);

    const [course] = await getCoursesForLeader("brand-1");

    expect(course.modules[0].lessons[0].isEmpty).toBe(false);
  });
});

describe("findLinkableLessons — an attachment-only lesson is a legal roadmap-step requirement", () => {
  it("includes a lesson whose only content is an attached resource", async () => {
    prismaMock.lesson.findMany.mockResolvedValue([
      { id: "l1", videoPath: null, pdfPath: null, textContent: null, _count: { orgResources: 1 } },
    ]);

    const result = await findLinkableLessons("brand-1", ["l1"]);

    expect(result).toEqual(["l1"]);
  });

  it("still excludes a truly empty lesson (no video/pdf/text, zero attachments) — no regression", async () => {
    prismaMock.lesson.findMany.mockResolvedValue([
      { id: "l1", videoPath: null, pdfPath: null, textContent: null, _count: { orgResources: 0 } },
    ]);

    const result = await findLinkableLessons("brand-1", ["l1"]);

    expect(result).toEqual([]);
  });

  it("scopes the query to THIS brand's published courses — asserts the where clause", async () => {
    prismaMock.lesson.findMany.mockResolvedValue([]);

    await findLinkableLessons("brand-1", ["l1", "l2"]);

    expect(prismaMock.lesson.findMany).toHaveBeenCalledWith({
      where: {
        id: { in: ["l1", "l2"] },
        // kind: "COURSE" — roadmap steps link COURSE lessons only. Recorded
        // calls are a Course twin with no sequential progression, so they are
        // never a roadmap-step requirement.
        module: { course: { brandId: "brand-1", published: true, kind: "COURSE" } },
      },
      select: {
        id: true,
        videoPath: true,
        pdfPath: true,
        textContent: true,
        _count: { select: { orgResources: true } },
      },
    });
  });

  it("a cross-tenant lesson id (excluded by the where clause, so absent from the fake's result) is not linkable", async () => {
    // Simulates the where clause actually doing its job: the other org's
    // lesson never comes back from prisma at all.
    prismaMock.lesson.findMany.mockResolvedValue([
      { id: "l1", videoPath: "v.mp4", pdfPath: null, textContent: null, _count: { orgResources: 0 } },
    ]);

    const result = await findLinkableLessons("brand-1", ["l1", "other-org-lesson"]);

    expect(result).toEqual(["l1"]);
  });
});

describe("findOwnedLesson — scopes to this community AND reports the org-resource attachment count", () => {
  it("asserts the ownership where clause and selects the attachment count", async () => {
    prismaMock.lesson.findFirst.mockResolvedValue({
      id: "l1",
      videoPath: null,
      pdfPath: null,
      textContent: null,
      _count: { orgResources: 2 },
    });

    const result = await findOwnedLesson("brand-1", "l1");

    expect(prismaMock.lesson.findFirst).toHaveBeenCalledWith({
      where: { id: "l1", module: { course: { brandId: "brand-1" } } },
      select: {
        id: true,
        videoPath: true,
        pdfPath: true,
        textContent: true,
        _count: { select: { orgResources: true } },
        // The course `kind` rides along so the id routes can pick the right
        // nav-feature key (Course vs Recorded calls) instead of assuming
        // "course" — see navFeatureKeyForCourseKind.
        module: { select: { course: { select: { kind: true } } } },
      },
    });
    expect(result?._count.orgResources).toBe(2);
  });
});
