/**
 * THE FOUR CREATOR STEP ROUTES — play, progress, finish, complete.
 *
 * Owner, 2026-09-04: *"The video should be gated sequentially to make sure that
 * they can't watch ahead."* and *"Make it mandatory for them to watch it."* and
 * *"people who are already onboarded too ... should be able to check things off
 * themselves instead of the system checking for them."*
 *
 * ⚠️ WHAT THESE CASES ARE FOR. The roadmap payload already hides a locked step's
 * material — but a signed URL is a bearer token and a POST is a POST, so a
 * refusal that lives only in the payload is a refusal a `curl` walks straight
 * past. Every case below hits the ROUTE, which is the only thing a direct
 * request meets.
 *
 * The roadmap itself is mocked: what is under test here is the gate each route
 * applies to a roadmap, not how a roadmap is built (that is
 * `onboarding-roadmap-sequence.test.ts`).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const mocks = vi.hoisted(() => ({
  resolveActingUserId: vi.fn(),
  getCreatorOnboardingRoadmap: vi.fn(),
  platformCourseOrgId: vi.fn(),
  createSignedDownloadUrl: vi.fn(),
  prisma: {
    lesson: { findFirst: vi.fn() },
    lessonProgress: { findUnique: vi.fn(), upsert: vi.fn(), updateMany: vi.fn() },
    creatorOnboardingStepProgress: { upsert: vi.fn(), updateMany: vi.fn() },
  },
}));

vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));
vi.mock("@/lib/community/acting-user", () => ({
  resolveActingUserId: () => mocks.resolveActingUserId(),
}));
vi.mock("@/lib/creator/onboarding-roadmap", () => ({
  getCreatorOnboardingRoadmap: (id: string) => mocks.getCreatorOnboardingRoadmap(id),
}));
vi.mock("@/lib/editor/course-access", () => ({
  platformCourseOrgId: () => mocks.platformCourseOrgId(),
}));
vi.mock("@/lib/storage", () => ({
  createSignedDownloadUrl: (p: string) => mocks.createSignedDownloadUrl(p),
}));

import { GET as play } from "@/app/api/creator/onboarding-roadmap/steps/[stepId]/video/play/route";
import { POST as progress } from "@/app/api/creator/onboarding-roadmap/steps/[stepId]/video/progress/route";
import { POST as finish } from "@/app/api/creator/onboarding-roadmap/steps/[stepId]/video/finish/route";
import { POST as complete } from "@/app/api/creator/onboarding-roadmap/steps/[stepId]/complete/route";

const USER = "creator-1";
const LESSON = "lesson-1";
const ORG = "platform-org";

type StepState = "done" | "current" | "locked";

/** A roadmap with three steps: one done, one current, one locked. */
function roadmap(over: {
  mode?: "SYSTEM" | "MANUAL";
  states?: Partial<Record<string, StepState>>;
  videoOn?: string[];
  canCheckOff?: string[];
  skipped?: string[];
} = {}) {
  const states = { first: "done", second: "current", third: "locked", ...over.states } as Record<
    string,
    StepState
  >;
  const videoOn = over.videoOn ?? ["first", "second", "third"];
  return {
    mode: over.mode ?? "SYSTEM",
    steps: ["first", "second", "third"].map((id) => ({
      id,
      title: id,
      description: "",
      href: "/x",
      completed: states[id] === "done",
      skipped: (over.skipped ?? []).includes(id),
      state: states[id],
      videos: videoOn.includes(id)
        ? [{ lessonId: LESSON, required: true, watchedAt: null, locked: false }]
        : [],
      canCheckOff: (over.canCheckOff ?? []).includes(id),
    })),
  };
}

const ctx = (stepId: string) => ({ params: Promise.resolve({ stepId }) });
const post = (body: unknown = {}) =>
  new Request("http://localhost/x", { method: "POST", body: JSON.stringify(body) });

beforeEach(() => {
  vi.clearAllMocks();
  mocks.resolveActingUserId.mockResolvedValue({
    actingUserId: USER,
    sessionUserId: USER,
    impersonating: false,
    error: null,
  });
  mocks.getCreatorOnboardingRoadmap.mockResolvedValue(roadmap());
  mocks.platformCourseOrgId.mockResolvedValue(ORG);
  mocks.prisma.lesson.findFirst.mockResolvedValue({
    id: LESSON,
    videoPath: `community-courses/${ORG}/${LESSON}/a.mp4`,
    videoRenditionPath: null,
    pdfPath: null,
    textContent: null,
    durationSec: 100,
    _count: { orgResources: 0 },
  });
  mocks.prisma.lessonProgress.findUnique.mockResolvedValue(null);
  mocks.prisma.lessonProgress.upsert.mockResolvedValue({});
  mocks.prisma.lessonProgress.updateMany.mockResolvedValue({ count: 1 });
  mocks.prisma.creatorOnboardingStepProgress.upsert.mockResolvedValue({});
  mocks.prisma.creatorOnboardingStepProgress.updateMany.mockResolvedValue({ count: 1 });
  mocks.createSignedDownloadUrl.mockResolvedValue("https://signed.example/a.mp4");
});

describe("play — the sequential gate", () => {
  it("the CURRENT step plays", async () => {
    const res = await play(new Request("http://localhost/x"), ctx("second"));
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toMatchObject({
      url: "https://signed.example/a.mp4",
      durationSec: 100,
      required: true,
    });
  });

  it("a DONE step REPLAYS — collapsing a finished step is not revoking it", async () => {
    const res = await play(new Request("http://localhost/x"), ctx("first"));
    expect(res.status).toBe(200);
  });

  it("a LOCKED step is refused 403 and nothing is signed", async () => {
    const res = await play(new Request("http://localhost/x"), ctx("third"));
    expect(res.status).toBe(403);
    await expect(res.json()).resolves.toMatchObject({ code: "step_locked" });
    expect(mocks.createSignedDownloadUrl).not.toHaveBeenCalled();
  });

  it("a step with no attached lesson is 404, not an empty player", async () => {
    mocks.getCreatorOnboardingRoadmap.mockResolvedValue(roadmap({ videoOn: [] }));
    const res = await play(new Request("http://localhost/x"), ctx("second"));
    expect(res.status).toBe(404);
    await expect(res.json()).resolves.toMatchObject({ code: "no_video" });
  });

  it("an unknown step id is 404", async () => {
    const res = await play(new Request("http://localhost/x"), ctx("nope"));
    expect(res.status).toBe(404);
    await expect(res.json()).resolves.toMatchObject({ code: "step_not_found" });
  });

  it("a SKIPPED step is 404, not a playable one — a LITE creator has no `editing` video", async () => {
    // The sequence walk gives a skipped step `state: "done"` so it cannot stall
    // the walk. That must not read as "watchable": the step does not apply to
    // this creator's plan, and the `complete` route already calls it not found.
    mocks.getCreatorOnboardingRoadmap.mockResolvedValue(
      roadmap({ states: { second: "done" }, skipped: ["second"] }),
    );
    const res = await play(new Request("http://localhost/x"), ctx("second"));
    expect(res.status).toBe(404);
    await expect(res.json()).resolves.toMatchObject({ code: "step_not_found" });
    expect(mocks.createSignedDownloadUrl).not.toHaveBeenCalled();
  });

  it("a SKIPPED step banks no progress and cannot be finished", async () => {
    mocks.getCreatorOnboardingRoadmap.mockResolvedValue(
      roadmap({ states: { second: "done" }, skipped: ["second"] }),
    );
    const p = await progress(post({ positionSec: 10 }), ctx("second"));
    expect(p.status).toBe(404);
    const f = await finish(post(), ctx("second"));
    expect(f.status).toBe(404);
    expect(mocks.prisma.lessonProgress.upsert).not.toHaveBeenCalled();
    expect(mocks.prisma.creatorOnboardingStepProgress.upsert).not.toHaveBeenCalled();
  });

  it("a stored path outside this lesson's own prefix is never signed", async () => {
    // Defence in depth, mirroring the community play route: one bad row (a
    // restore, an import, a future writer that forgets) must not hand out an
    // object belonging to something else.
    mocks.prisma.lesson.findFirst.mockResolvedValue({
      id: LESSON,
      videoPath: "community-courses/other-org/other-lesson/a.mp4",
      videoRenditionPath: null,
      pdfPath: null,
      textContent: null,
      durationSec: 100,
      _count: { orgResources: 0 },
    });
    const res = await play(new Request("http://localhost/x"), ctx("second"));
    expect(res.status).toBe(404);
    expect(mocks.createSignedDownloadUrl).not.toHaveBeenCalled();
  });

  it("a lesson outside the PLATFORM org is refused — the tenant boundary", async () => {
    mocks.prisma.lesson.findFirst.mockResolvedValue(null);
    const res = await play(new Request("http://localhost/x"), ctx("second"));
    expect(res.status).toBe(404);
    await expect(res.json()).resolves.toMatchObject({ code: "video_unavailable" });
    // The scope is asserted, not assumed: a query that forgot it would pass the
    // status check above while handing out another org's private video.
    expect(mocks.prisma.lesson.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: LESSON, module: { course: { brandId: ORG } } },
      }),
    );
  });
});

describe("progress — the playhead, clamped", () => {
  it("a LOCKED step cannot bank progress", async () => {
    const res = await progress(post({ positionSec: 10 }), ctx("third"));
    expect(res.status).toBe(403);
    expect(mocks.prisma.lessonProgress.upsert).not.toHaveBeenCalled();
  });

  it("a fabricated position is CLAMPED by the wall clock, not stored", async () => {
    const res = await progress(post({ positionSec: 86400 }), ctx("second"));
    expect(res.status).toBe(200);
    const body = await res.json();
    // No stored row ⇒ INITIAL_MAX_POSITION_SEC (10) is all the server will
    // believe on a first ping, whatever the client claims.
    expect(body.maxPositionSec).toBe(10);
    expect(body.canFinish).toBe(false);
  });

  it("a non-numeric body is a 400, not a silent zero", async () => {
    const res = await progress(post({ positionSec: "lots" }), ctx("second"));
    expect(res.status).toBe(400);
  });

  it("a read-only View-as session cannot write into a creator's account", async () => {
    mocks.resolveActingUserId.mockResolvedValue({
      actingUserId: USER,
      sessionUserId: "leader",
      impersonating: true,
      error: null,
    });
    const res = await progress(post({ positionSec: 5 }), ctx("second"));
    expect(res.status).toBe(403);
    await expect(res.json()).resolves.toMatchObject({ code: "read_only" });
    expect(mocks.prisma.lessonProgress.upsert).not.toHaveBeenCalled();
  });
});

describe("finish — reaching the end", () => {
  it("refuses 409 when the banked playhead is short of the end", async () => {
    mocks.prisma.lessonProgress.findUnique.mockResolvedValue({
      watchedAt: null,
      lastPositionSec: 20,
      maxPositionSec: 20,
      updatedAt: new Date(),
    });
    const res = await finish(post(), ctx("second"));
    expect(res.status).toBe(409);
    await expect(res.json()).resolves.toMatchObject({ code: "video_not_finished" });
    expect(mocks.prisma.creatorOnboardingStepProgress.upsert).not.toHaveBeenCalled();
  });

  it("accepts at the end (within the 2s tolerance) and stamps BOTH write-once marks", async () => {
    mocks.prisma.lessonProgress.findUnique.mockResolvedValue({
      watchedAt: null,
      lastPositionSec: 98,
      maxPositionSec: 98,
      updatedAt: new Date(),
    });
    const res = await finish(post(), ctx("second"));
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toMatchObject({ finished: true, alreadyFinished: false });
    // The lesson mark…
    expect(mocks.prisma.lessonProgress.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ watchedAt: null }),
      }),
    );
    // …and the STEP mark, which is what the roadmap's sequence reads.
    expect(mocks.prisma.creatorOnboardingStepProgress.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { userId: USER, stepId: "second", videoWatchedAt: null },
      }),
    );
  });

  it("is idempotent for an already-finished lesson, and still stamps the step", async () => {
    mocks.prisma.lessonProgress.findUnique.mockResolvedValue({
      watchedAt: new Date(),
      lastPositionSec: 5,
      maxPositionSec: 5,
      updatedAt: new Date(),
    });
    const res = await finish(post(), ctx("second"));
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toMatchObject({ alreadyFinished: true });
    expect(mocks.prisma.creatorOnboardingStepProgress.upsert).toHaveBeenCalled();
  });

  it("a LOCKED step cannot be finished", async () => {
    const res = await finish(post(), ctx("third"));
    expect(res.status).toBe(403);
  });
});

describe("complete — the MANUAL tick", () => {
  it("a SYSTEM creator is refused 403 — this must never satisfy a nav gate", async () => {
    const res = await complete(post(), ctx("second"));
    expect(res.status).toBe(403);
    await expect(res.json()).resolves.toMatchObject({ code: "not_manual" });
    expect(mocks.prisma.creatorOnboardingStepProgress.upsert).not.toHaveBeenCalled();
  });

  it("a MANUAL creator ticks the CURRENT step", async () => {
    mocks.getCreatorOnboardingRoadmap.mockResolvedValue(
      roadmap({ mode: "MANUAL", canCheckOff: ["second"] }),
    );
    const res = await complete(post(), ctx("second"));
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toMatchObject({ completed: true, alreadyCompleted: false });
    expect(mocks.prisma.creatorOnboardingStepProgress.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { userId: USER, stepId: "second", manualCompletedAt: null },
      }),
    );
  });

  it("a LOCKED step is refused 403 — ticking ahead is watching ahead", async () => {
    mocks.getCreatorOnboardingRoadmap.mockResolvedValue(roadmap({ mode: "MANUAL" }));
    const res = await complete(post(), ctx("third"));
    expect(res.status).toBe(403);
    await expect(res.json()).resolves.toMatchObject({ code: "step_locked" });
    expect(mocks.prisma.creatorOnboardingStepProgress.upsert).not.toHaveBeenCalled();
  });

  it("an unwatched REQUIRED video refuses 409", async () => {
    // `canCheckOff` is false because the video is unwatched; the step is still
    // current, so this is the only remaining reason.
    mocks.getCreatorOnboardingRoadmap.mockResolvedValue(roadmap({ mode: "MANUAL" }));
    const res = await complete(post(), ctx("second"));
    expect(res.status).toBe(409);
    await expect(res.json()).resolves.toMatchObject({ code: "video_not_finished" });
    expect(mocks.prisma.creatorOnboardingStepProgress.upsert).not.toHaveBeenCalled();
  });

  it("an already-done step is an idempotent no-op, not a second stamp", async () => {
    mocks.getCreatorOnboardingRoadmap.mockResolvedValue(roadmap({ mode: "MANUAL" }));
    const res = await complete(post(), ctx("first"));
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toMatchObject({ alreadyCompleted: true });
    expect(mocks.prisma.creatorOnboardingStepProgress.upsert).not.toHaveBeenCalled();
  });

  it("a read-only View-as session cannot tick a creator's step", async () => {
    mocks.getCreatorOnboardingRoadmap.mockResolvedValue(
      roadmap({ mode: "MANUAL", canCheckOff: ["second"] }),
    );
    mocks.resolveActingUserId.mockResolvedValue({
      actingUserId: USER,
      sessionUserId: "leader",
      impersonating: true,
      error: null,
    });
    const res = await complete(post(), ctx("second"));
    expect(res.status).toBe(403);
    await expect(res.json()).resolves.toMatchObject({ code: "read_only" });
    expect(mocks.prisma.creatorOnboardingStepProgress.upsert).not.toHaveBeenCalled();
  });
});
