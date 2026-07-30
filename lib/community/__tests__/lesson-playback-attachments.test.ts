/**
 * B6 — the predicate that ENABLES "Finish" and the predicate the server
 * ENFORCES must see the same data.
 *
 * `getPublishedCoursesForMember` includes the lesson's org-resource links, so a
 * lesson whose only content is an attached library PDF is member-visible and is
 * projected with `canFinish: true`. `POST .../finish` re-checks the same rule
 * with `lessonHasContent(lesson)` — but its row comes from
 * `getLessonForPlayback`, whose select carried NO attachment information at
 * all. `hasOrgResources` was therefore `undefined` ⇒ falsy ⇒ "empty lesson"
 * ⇒ 404, every time. The Finish button was enabled and permanently broken, and
 * any roadmap step requiring that lesson could never be completed.
 *
 * `lessonHasContent` was already the one shared function; what drifted was the
 * DATA it was handed. So the fix — and this test — is at the query: the
 * playback row must carry `hasOrgResources`, derived server-side, so no caller
 * can accidentally evaluate the predicate against a field that was never
 * selected.
 *
 * NOTE ON NON-VACUITY: a fake prisma returns whatever the test hands it
 * regardless of the `select`, so asserting only on the returned shape would
 * pass against the broken query. The select itself is therefore pinned too.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const mockPrisma = vi.hoisted(() => ({
  lesson: { findUnique: vi.fn() },
}));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));
vi.mock("@/lib/storage", () => ({ createSignedDownloadUrl: vi.fn() }));

import {
  canFinishLesson,
  getLessonForPlayback,
  lessonHasContent,
} from "@/lib/community/courses";

/** An attachment-only lesson: no video, no PDF, no text, one library item. */
const ATTACHMENT_ONLY_ROW = {
  videoPath: null,
  pdfPath: null,
  textContent: null,
  durationSec: null,
  _count: { orgResources: 1 },
  module: { course: { brandId: "brand-1", published: true } },
};

beforeEach(() => {
  vi.clearAllMocks();
});

describe("getLessonForPlayback carries the attachment signal", () => {
  it("SELECTS the org-resource count (the field the finish gate reads)", async () => {
    mockPrisma.lesson.findUnique.mockResolvedValue(ATTACHMENT_ONLY_ROW);
    await getLessonForPlayback("lesson-1");

    const args = mockPrisma.lesson.findUnique.mock.calls[0][0] as {
      select: Record<string, unknown>;
    };
    expect(args.select._count).toEqual({ select: { orgResources: true } });
    // The columns the other two callers (play, progress) rely on must survive.
    expect(args.select.videoPath).toBe(true);
    expect(args.select.pdfPath).toBe(true);
    expect(args.select.durationSec).toBe(true);
    expect(args.select.module).toBeTruthy();
  });

  it("projects `hasOrgResources` rather than leaking a raw _count", async () => {
    mockPrisma.lesson.findUnique.mockResolvedValue(ATTACHMENT_ONLY_ROW);
    const lesson = await getLessonForPlayback("lesson-1");
    expect(lesson).toMatchObject({ hasOrgResources: true });
    // Callers still need the course/publish gate and the duration.
    expect(lesson!.module.course.published).toBe(true);
    expect(lesson!.durationSec).toBeNull();
  });

  it("reports hasOrgResources: false when nothing is attached", async () => {
    mockPrisma.lesson.findUnique.mockResolvedValue({
      ...ATTACHMENT_ONLY_ROW,
      videoPath: "c/1/v.mp4",
      _count: { orgResources: 0 },
    });
    expect(await getLessonForPlayback("lesson-1")).toMatchObject({
      hasOrgResources: false,
    });
  });

  it("returns null for a missing lesson", async () => {
    mockPrisma.lesson.findUnique.mockResolvedValue(null);
    expect(await getLessonForPlayback("nope")).toBeNull();
  });
});

describe("the finish gate agrees with the member view for an attachment-only lesson", () => {
  it("treats the playback row as HAVING content", async () => {
    mockPrisma.lesson.findUnique.mockResolvedValue(ATTACHMENT_ONLY_ROW);
    const lesson = await getLessonForPlayback("lesson-1");
    // This is the exact expression `POST .../finish` evaluates before its 404.
    expect(lessonHasContent(lesson!)).toBe(true);
    // …and the exact expression the member view uses to enable the button.
    expect(canFinishLesson(lesson!)).toBe(true);
  });

  it("still treats a genuinely empty lesson as empty", async () => {
    mockPrisma.lesson.findUnique.mockResolvedValue({
      ...ATTACHMENT_ONLY_ROW,
      _count: { orgResources: 0 },
    });
    const lesson = await getLessonForPlayback("lesson-1");
    expect(lessonHasContent(lesson!)).toBe(false);
    expect(canFinishLesson(lesson!)).toBe(false);
  });
});
