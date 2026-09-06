/**
 * MULTI-FORMAT LESSONS + the EXPLICIT finish gate (owner 2026-07-24).
 *
 * The owner's words: "For the course each lesson should allow you to have
 * multiple types of learning whether that's video, PDF, or text. It could be all
 * three. It could be a combination of the two or it could be one. It shouldn't
 * be switching between one of the three."
 *
 * And: "implement a thing where the creator watches the video on the course and
 * only until they get to the end, when there's a finish button that appears […]
 * For pdfs and text just have the finish button show up automatically."
 *
 * Covered here:
 *  - a lesson PERSISTING and being READ BACK with all three formats at once;
 *  - D8's derived content predicate (whitespace-only text is not content);
 *  - D2's finish gate, which is server-side and shared by the member course tree
 *    and the finish route: if a lesson has a video AT ALL, the video governs;
 *  - D3's guarantee that an existing completion is never retracted by the gate;
 *  - the per-asset signing fix — a lesson holding a video AND a PDF must not be
 *    handed the video's signed URL as its `pdfUrl`.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const { prismaMock, signMock } = vi.hoisted(() => ({
  prismaMock: {
    course: { findMany: vi.fn() },
    lessonProgress: { findMany: vi.fn(), findUnique: vi.fn() },
  },
  signMock: vi.fn(),
}));
vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));
vi.mock("@/lib/storage", () => ({ createSignedDownloadUrl: signMock }));

import {
  canFinishLesson,
  getPublishedCoursesForMember,
  lessonContentFlags,
  lessonHasContent,
  VIDEO_END_TOLERANCE_SEC,
} from "@/lib/community/courses";

/** A lesson carrying ALL THREE formats simultaneously. */
function allThree() {
  return {
    id: "l-all",
    title: "Everything lesson",
    description: null,
    durationSec: 100,
    resources: null,
    sortOrder: 0,
    videoPath: "c/1/video.mp4",
    pdfPath: "c/1/notes.pdf",
    textContent: "The written companion.",
  };
}

function primeCourse(lessons: unknown[]) {
  prismaMock.course.findMany.mockResolvedValue([
    {
      id: "c1",
      title: "Course",
      published: true,
      modules: [{ id: "m1", title: "Module", sortOrder: 0, lessons }],
    },
  ]);
}

beforeEach(() => {
  vi.clearAllMocks();
  prismaMock.lessonProgress.findMany.mockResolvedValue([]);
  signMock.mockImplementation((path: string) => Promise.resolve(`signed:${path}`));
});

describe("lessonContentFlags / lessonHasContent — formats are INDEPENDENT, never a discriminator", () => {
  it("reports all three formats true at once", () => {
    expect(lessonContentFlags(allThree())).toEqual({
      hasVideo: true,
      hasPdf: true,
      hasText: true,
    });
  });

  it("reports any combination of two", () => {
    expect(
      lessonContentFlags({ videoPath: "v", pdfPath: null, textContent: "t" }),
    ).toEqual({ hasVideo: true, hasPdf: false, hasText: true });
    expect(
      lessonContentFlags({ videoPath: null, pdfPath: "p", textContent: "t" }),
    ).toEqual({ hasVideo: false, hasPdf: true, hasText: true });
  });

  it("treats whitespace-only text as NO text (a stray newline is not content)", () => {
    const l = { videoPath: null, pdfPath: null, textContent: "   \n\t " };
    expect(lessonContentFlags(l).hasText).toBe(false);
    expect(lessonHasContent(l)).toBe(false);
  });

  it("an entirely empty lesson has no content (the 24 that exist in production)", () => {
    expect(lessonHasContent({ videoPath: null, pdfPath: null, textContent: null })).toBe(false);
  });

  // DEFECT 3 (reproduced): a lesson whose only content is an attached Org
  // Resources library item was treated as empty, making it invisible to
  // members, "isEmpty" in the builder, and unlinkable from the roadmap.
  it("counts an attached Org Resources item as content, even with no video/pdf/text", () => {
    expect(
      lessonHasContent({
        videoPath: null,
        pdfPath: null,
        textContent: null,
        hasOrgResources: true,
      }),
    ).toBe(true);
  });

  it("omitting hasOrgResources (or passing false) changes nothing for a truly empty lesson", () => {
    expect(lessonHasContent({ videoPath: null, pdfPath: null, textContent: null })).toBe(false);
    expect(
      lessonHasContent({
        videoPath: null,
        pdfPath: null,
        textContent: null,
        hasOrgResources: false,
      }),
    ).toBe(false);
  });
});

describe("getPublishedCoursesForMember — a lesson persists and READS BACK with all three formats", () => {
  it("returns hasVideo + hasPdf + hasText all true, the inline text, and BOTH signed URLs", async () => {
    primeCourse([allThree()]);

    const [course] = await getPublishedCoursesForMember("b1", "m1");
    const lesson = course.modules[0].lessons[0];

    expect(lesson.hasVideo).toBe(true);
    expect(lesson.hasPdf).toBe(true);
    expect(lesson.hasText).toBe(true);
    expect(lesson.textContent).toBe("The written companion.");
  });

  it("signs the video and the PDF SEPARATELY — the PDF URL is never the video's", async () => {
    primeCourse([allThree()]);

    const [course] = await getPublishedCoursesForMember("b1", "m1");
    const lesson = course.modules[0].lessons[0];

    // Pre-2026-07-24 the signing map was keyed by lesson id alone, which was
    // only correct while a lesson could hold at most ONE asset. With both
    // present it handed back the video's URL for `pdfUrl`.
    expect(lesson.videoUrl).toBe("signed:c/1/video.mp4");
    expect(lesson.pdfUrl).toBe("signed:c/1/notes.pdf");
    expect(lesson.videoUrl).not.toBe(lesson.pdfUrl);
    expect(signMock).toHaveBeenCalledWith("c/1/video.mp4");
    expect(signMock).toHaveBeenCalledWith("c/1/notes.pdf");
  });

  it("NEVER leaks a raw storage path to the member", async () => {
    primeCourse([allThree()]);
    const [course] = await getPublishedCoursesForMember("b1", "m1");
    const blob = JSON.stringify(course);
    expect(blob).not.toMatch(/videoPath|pdfPath/);
  });

  it("OMITS empty lessons (D8) while keeping the ones that have content", async () => {
    primeCourse([
      allThree(),
      {
        ...allThree(),
        id: "l-empty",
        videoPath: null,
        pdfPath: null,
        textContent: "  ",
      },
    ]);

    const [course] = await getPublishedCoursesForMember("b1", "m1");
    expect(course.modules[0].lessons.map((l) => l.id)).toEqual(["l-all"]);
    // The empty lesson is not even signed for.
    expect(signMock).toHaveBeenCalledTimes(2); // video + pdf of l-all only
  });
});

describe("getPublishedCoursesForMember — a lesson whose ONLY content is an attached library resource (defect 3)", () => {
  /** A lesson with NO video/pdf/text, carrying one Org Resources attachment. */
  function attachmentOnlyLesson(overrides: Record<string, unknown> = {}) {
    return {
      id: "l-attachment",
      title: "Resource-only lesson",
      description: null,
      durationSec: null,
      resources: null,
      sortOrder: 0,
      videoPath: null,
      pdfPath: null,
      textContent: null,
      orgResources: [
        {
          sortOrder: 0,
          resource: {
            id: "r1",
            kind: "PDF",
            title: "Onboarding guide",
            url: null,
            storagePath: "org-resources/org-1/r1/guide.pdf",
            mimeType: "application/pdf",
            filename: "guide.pdf",
          },
        },
      ],
      ...overrides,
    };
  }

  it("is VISIBLE to the member — before the fix D8 dropped it as empty and the signing mock was never called", async () => {
    primeCourse([attachmentOnlyLesson()]);

    const [course] = await getPublishedCoursesForMember("b1", "m1");

    expect(course.modules[0].lessons.map((l) => l.id)).toEqual(["l-attachment"]);
    const lesson = course.modules[0].lessons[0];
    expect(lesson.hasVideo).toBe(false);
    expect(lesson.hasPdf).toBe(false);
    expect(lesson.hasText).toBe(false);
    expect(lesson.orgResources).toEqual([
      expect.objectContaining({ id: "r1", title: "Onboarding guide" }),
    ]);
    // It IS visible now, so the attachment gets signed for real.
    expect(signMock).toHaveBeenCalledWith("org-resources/org-1/r1/guide.pdf");
  });

  it("is finishable immediately — no video means no wait gate, same as a PDF/text-only lesson", async () => {
    primeCourse([attachmentOnlyLesson()]);

    const [course] = await getPublishedCoursesForMember("b1", "m1");

    expect(course.modules[0].lessons[0].canFinish).toBe(true);
  });

  it("a lesson with NEITHER content NOR any attachment is still OMITTED (no regression on the true-empty case)", async () => {
    primeCourse([attachmentOnlyLesson({ orgResources: [] })]);

    const [course] = await getPublishedCoursesForMember("b1", "m1");

    expect(course.modules[0].lessons).toEqual([]);
    expect(signMock).not.toHaveBeenCalled();
  });

  it("a video lesson's finish gate is unaffected by also carrying an attachment (adding a resource can't skip the video gate)", async () => {
    primeCourse([
      {
        ...attachmentOnlyLesson(),
        id: "l-video-plus-attachment",
        videoPath: "c/1/video.mp4",
        durationSec: 100,
      },
    ]);

    const [course] = await getPublishedCoursesForMember("b1", "m1");
    const lesson = course.modules[0].lessons[0];

    expect(lesson.hasVideo).toBe(true);
    expect(lesson.canFinish).toBe(false); // no progress yet — video governs
  });
});

describe("canFinishLesson (D2) — if the lesson has a video AT ALL, the video gate governs", () => {
  const video = { videoPath: "v.mp4", pdfPath: null, textContent: null, durationSec: 100 };

  it("PDF-only is finishable immediately", () => {
    expect(
      canFinishLesson({ videoPath: null, pdfPath: "p.pdf", textContent: null, durationSec: null }),
    ).toBe(true);
  });

  it("text-only is finishable immediately", () => {
    expect(
      canFinishLesson({ videoPath: null, pdfPath: null, textContent: "hi", durationSec: null }),
    ).toBe(true);
  });

  it("PDF + text together are finishable immediately", () => {
    expect(
      canFinishLesson({ videoPath: null, pdfPath: "p.pdf", textContent: "hi", durationSec: null }),
    ).toBe(true);
  });

  it("a video lesson is NOT finishable at the start", () => {
    expect(canFinishLesson(video, { finished: false, lastPositionSec: 0, maxPositionSec: 0 })).toBe(
      false,
    );
  });

  it("a video lesson is NOT finishable at the OLD 90% auto-complete threshold", () => {
    // 90 of 100 seconds used to auto-complete the lesson outright. Completion is
    // explicit now, and 90% is not the end.
    expect(canFinishLesson(video, { finished: false, lastPositionSec: 90, maxPositionSec: 90 })).toBe(
      false,
    );
  });

  it("becomes finishable at the END, within the rounding tolerance", () => {
    expect(
      canFinishLesson(video, {
        finished: false,
        lastPositionSec: 100 - VIDEO_END_TOLERANCE_SEC,
        maxPositionSec: 100 - VIDEO_END_TOLERANCE_SEC,
      }),
    ).toBe(true);
    expect(
      canFinishLesson(video, { finished: false, lastPositionSec: 100, maxPositionSec: 100 }),
    ).toBe(true);
  });

  // THE ANTI-GAMING CASE the owner's rule exists for: adding a text block to a
  // video lesson must NOT turn it into an instantly-finishable text lesson.
  it("a video + text lesson is STILL gated on the video (adding text can't skip it)", () => {
    const mixed = { videoPath: "v.mp4", pdfPath: null, textContent: "read me", durationSec: 100 };
    expect(canFinishLesson(mixed, { finished: false, lastPositionSec: 5, maxPositionSec: 5 })).toBe(
      false,
    );
    expect(
      canFinishLesson(mixed, { finished: false, lastPositionSec: 100, maxPositionSec: 100 }),
    ).toBe(true);
  });

  it("a lesson with ALL THREE formats is still gated on the video", () => {
    const three = { ...allThree(), durationSec: 100 };
    expect(canFinishLesson(three, { finished: false, lastPositionSec: 0, maxPositionSec: 0 })).toBe(
      false,
    );
  });

  // maxPositionSec is monotonic precisely so this holds.
  it("stays finishable after the member SCRUBS BACK (the resume point drops, the high-water mark doesn't)", () => {
    expect(
      canFinishLesson(video, { finished: false, lastPositionSec: 3, maxPositionSec: 100 }),
    ).toBe(true);
  });

  it("an empty lesson is never finishable", () => {
    expect(
      canFinishLesson({ videoPath: null, pdfPath: null, textContent: null, durationSec: null }),
    ).toBe(false);
  });

  // ⛔ MOVED TO THE NEW RULING (onboarding-07, 2026-09-06). This case used to be
  // titled "with NO stored duration, falls back to requiring at least some
  // playback" and pinned `maxPositionSec: 1 -> true`. That fallback WAS the
  // defect: one request at playhead 1 finished a mandatory video of any length,
  // while the step still reported `required: true`. A lesson with no denominator
  // cannot answer "did it reach the end", so the answer is no — and the roadmap
  // prunes such a lesson before it can gate anything, so nobody is walled.
  it("with NO stored duration, is not finishable at all — the end cannot be proven", () => {
    const noDuration = { videoPath: "v.mp4", pdfPath: null, textContent: null, durationSec: null };
    expect(
      canFinishLesson(noDuration, { finished: false, lastPositionSec: 0, maxPositionSec: 0 }),
    ).toBe(false);
    expect(
      canFinishLesson(noDuration, { finished: false, lastPositionSec: 1, maxPositionSec: 1 }),
    ).toBe(false);
    // A duration of 0 is the same claim as null, and was the same hole.
    expect(
      canFinishLesson(
        { videoPath: "v.mp4", pdfPath: null, textContent: null, durationSec: 0 },
        { finished: false, lastPositionSec: 99, maxPositionSec: 99 },
      ),
    ).toBe(false);
    // D3 still holds above everything: an existing completion is never retracted.
    expect(
      canFinishLesson(noDuration, { finished: true, lastPositionSec: 0, maxPositionSec: 0 }),
    ).toBe(true);
  });

  // D3: this is what makes the migration non-destructive. Every pre-existing
  // watchedAt row keeps maxPositionSec = 0 after the backfill, so a gate that
  // recomputed completion would silently UN-finish all of them.
  it("NEVER retracts a completion the member already has, even with zero recorded playback", () => {
    expect(
      canFinishLesson(video, { finished: true, lastPositionSec: 0, maxPositionSec: 0 }),
    ).toBe(true);
  });
});

describe("getPublishedCoursesForMember — existing completions survive the new code path (D3)", () => {
  it("a legacy watchedAt row (auto-completed at >=90%, maxPositionSec backfilled to 0) still reads as finished", async () => {
    primeCourse([allThree()]);
    prismaMock.lessonProgress.findMany.mockResolvedValue([
      {
        lessonId: "l-all",
        watchedAt: new Date("2026-07-01T00:00:00.000Z"),
        lastPositionSec: 0,
        maxPositionSec: 0,
      },
    ]);

    const [course] = await getPublishedCoursesForMember("b1", "m1");
    const lesson = course.modules[0].lessons[0];

    expect(lesson.finished).toBe(true);
    // And the finish gate agrees — no member is re-gated out of a completion.
    expect(lesson.canFinish).toBe(true);
  });

  it("an unfinished video lesson reports canFinish false until the end is reached", async () => {
    primeCourse([allThree()]);
    prismaMock.lessonProgress.findMany.mockResolvedValue([
      { lessonId: "l-all", watchedAt: null, lastPositionSec: 40, maxPositionSec: 40 },
    ]);

    const [course] = await getPublishedCoursesForMember("b1", "m1");
    const lesson = course.modules[0].lessons[0];

    expect(lesson.finished).toBe(false);
    expect(lesson.canFinish).toBe(false);
    expect(lesson.maxPositionSec).toBe(40);
  });
});
