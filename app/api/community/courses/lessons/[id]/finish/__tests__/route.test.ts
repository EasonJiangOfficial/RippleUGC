/**
 * POST /api/community/courses/lessons/[id]/finish — SERVER-SIDE enforcement of
 * the owner's explicit-finish rule (2026-07-24).
 *
 * The point of these tests is that the video gate is not merely a hidden button.
 * A member who POSTs straight to this route without reaching the end of the
 * video is REFUSED by the server, and nothing is written.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({
  getLessonForPlayback: vi.fn(),
  getLessonProgressState: vi.fn(),
  requireCommunityMember: vi.fn(),
  recomputeLessonStepsForMember: vi.fn(),
  prisma: {
    lessonProgress: { upsert: vi.fn(), updateMany: vi.fn() },
  },
}));

vi.mock("@/lib/org/nav-feature-guard", () => ({
  // Wiring only: this suite is not about the Team-members visibility toggles,
  // and the real guard reads prisma. The gate itself is covered by
  // lib/org/__tests__/nav-feature-guard.test.ts.
  refuseHiddenNavFeature: vi.fn().mockResolvedValue(null),
  isNavFeatureVisible: vi.fn().mockResolvedValue(true),
}));

vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));
vi.mock("@/lib/community/member-access", () => ({
  requireCommunityMember: mocks.requireCommunityMember,
}));
vi.mock("@/lib/community/roadmap", () => ({
  recomputeLessonStepsForMember: mocks.recomputeLessonStepsForMember,
}));
// The gate itself (canFinishLesson / lessonHasContent) runs FOR REAL — mocking
// it would test nothing. Only the DB reads are stubbed.
vi.mock("@/lib/community/courses", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/community/courses")>();
  return {
    ...actual,
    getLessonForPlayback: mocks.getLessonForPlayback,
    getLessonProgressState: mocks.getLessonProgressState,
  };
});

import { POST } from "@/app/api/community/courses/lessons/[id]/finish/route";

const LESSON_ID = "lesson-1";
const MEMBER_ID = "member-1";

function req() {
  return new NextRequest(
    `http://localhost/api/community/courses/lessons/${LESSON_ID}/finish`,
    { method: "POST" },
  );
}
const ctx = () => ({ params: Promise.resolve({ id: LESSON_ID }) });

function lesson(over: Record<string, unknown> = {}) {
  return {
    videoPath: "c/1/v.mp4",
    pdfPath: null,
    textContent: null,
    durationSec: 100,
    module: { course: { brandId: "brand-1", published: true } },
    ...over,
  };
}
function progress(over: Record<string, unknown> = {}) {
  return { finished: false, lastPositionSec: 0, maxPositionSec: 0, ...over };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireCommunityMember.mockResolvedValue({ memberId: MEMBER_ID, error: null });
  mocks.recomputeLessonStepsForMember.mockResolvedValue([]);
  mocks.prisma.lessonProgress.upsert.mockResolvedValue({});
  mocks.prisma.lessonProgress.updateMany.mockResolvedValue({ count: 1 });
});

describe("POST .../finish — the video gate is enforced by the SERVER (D2)", () => {
  it("409s a finish attempted before the end of the video, and writes NOTHING", async () => {
    mocks.getLessonForPlayback.mockResolvedValue(lesson());
    mocks.getLessonProgressState.mockResolvedValue(progress({ maxPositionSec: 10 }));

    const res = await POST(req(), ctx());

    expect(res.status).toBe(409);
    expect((await res.json()).code).toBe("video_not_finished");
    expect(mocks.prisma.lessonProgress.upsert).not.toHaveBeenCalled();
    expect(mocks.prisma.lessonProgress.updateMany).not.toHaveBeenCalled();
    expect(mocks.recomputeLessonStepsForMember).not.toHaveBeenCalled();
  });

  it("409s at the OLD 90% auto-complete threshold — 90% is not the end", async () => {
    mocks.getLessonForPlayback.mockResolvedValue(lesson());
    mocks.getLessonProgressState.mockResolvedValue(progress({ maxPositionSec: 90 }));

    expect((await POST(req(), ctx())).status).toBe(409);
    expect(mocks.prisma.lessonProgress.updateMany).not.toHaveBeenCalled();
  });

  it("accepts the finish once the video reached the end, and recomputes linked roadmap steps", async () => {
    mocks.getLessonForPlayback.mockResolvedValue(lesson());
    mocks.getLessonProgressState.mockResolvedValue(progress({ maxPositionSec: 100 }));
    mocks.recomputeLessonStepsForMember.mockResolvedValue(["step-9"]);

    const res = await POST(req(), ctx());

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      finished: true,
      alreadyFinished: false,
      completedSteps: ["step-9"],
    });
    // Write-once: the transition is a GUARDED update, so two racing finishes
    // produce one completion event and one set of emails.
    expect(mocks.prisma.lessonProgress.updateMany).toHaveBeenCalledWith({
      where: { lessonId: LESSON_ID, userId: MEMBER_ID, watchedAt: null },
      data: { watchedAt: expect.any(Date) },
    });
    expect(mocks.recomputeLessonStepsForMember).toHaveBeenCalledWith(
      MEMBER_ID,
      LESSON_ID,
      expect.any(Date),
    );
  });

  it("accepts IMMEDIATELY for a PDF-only lesson (no playback required)", async () => {
    mocks.getLessonForPlayback.mockResolvedValue(
      lesson({ videoPath: null, pdfPath: "c/1/n.pdf", durationSec: null }),
    );
    mocks.getLessonProgressState.mockResolvedValue(progress());

    expect((await POST(req(), ctx())).status).toBe(200);
    expect(mocks.prisma.lessonProgress.updateMany).toHaveBeenCalled();
  });

  it("accepts IMMEDIATELY for a text-only lesson", async () => {
    mocks.getLessonForPlayback.mockResolvedValue(
      lesson({ videoPath: null, textContent: "read this", durationSec: null }),
    );
    mocks.getLessonProgressState.mockResolvedValue(progress());

    expect((await POST(req(), ctx())).status).toBe(200);
  });

  it("STILL gates a video+text lesson on the video — attaching text can't be used to skip it", async () => {
    mocks.getLessonForPlayback.mockResolvedValue(lesson({ textContent: "notes" }));
    mocks.getLessonProgressState.mockResolvedValue(progress({ maxPositionSec: 1 }));

    expect((await POST(req(), ctx())).status).toBe(409);
  });
});

describe("POST .../finish — idempotence, preservation, and visibility", () => {
  it("is a no-op for a lesson already finished (never re-fires completion emails)", async () => {
    mocks.getLessonForPlayback.mockResolvedValue(lesson());
    mocks.getLessonProgressState.mockResolvedValue(progress({ finished: true }));

    const res = await POST(req(), ctx());

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      finished: true,
      alreadyFinished: true,
      completedSteps: [],
    });
    expect(mocks.prisma.lessonProgress.upsert).not.toHaveBeenCalled();
    expect(mocks.recomputeLessonStepsForMember).not.toHaveBeenCalled();
  });

  // D3: pre-existing completions predate maxPositionSec entirely (backfilled to
  // 0). The already-finished check runs BEFORE the gate precisely so the gate
  // can never retract one.
  it("keeps a LEGACY completion finished even though it has zero recorded playback", async () => {
    mocks.getLessonForPlayback.mockResolvedValue(lesson());
    mocks.getLessonProgressState.mockResolvedValue(
      progress({ finished: true, maxPositionSec: 0, lastPositionSec: 0 }),
    );

    const res = await POST(req(), ctx());
    expect(res.status).toBe(200);
    expect((await res.json()).finished).toBe(true);
  });

  it("404s an EMPTY lesson — it isn't member-visible, so it isn't finishable either (D8)", async () => {
    mocks.getLessonForPlayback.mockResolvedValue(
      lesson({ videoPath: null, pdfPath: null, textContent: "   ", durationSec: null }),
    );
    mocks.getLessonProgressState.mockResolvedValue(progress());

    const res = await POST(req(), ctx());
    expect(res.status).toBe(404);
    expect(mocks.prisma.lessonProgress.upsert).not.toHaveBeenCalled();
  });

  it("404s a lesson whose course is unpublished", async () => {
    mocks.getLessonForPlayback.mockResolvedValue(
      lesson({ module: { course: { brandId: "brand-1", published: false } } }),
    );
    expect((await POST(req(), ctx())).status).toBe(404);
  });

  it("refuses a non-member before touching progress", async () => {
    mocks.getLessonForPlayback.mockResolvedValue(lesson());
    mocks.requireCommunityMember.mockResolvedValue({
      memberId: null,
      error: Response.json({ error: "nope" }, { status: 403 }),
    });

    expect((await POST(req(), ctx())).status).toBe(403);
    expect(mocks.getLessonProgressState).not.toHaveBeenCalled();
  });
});
