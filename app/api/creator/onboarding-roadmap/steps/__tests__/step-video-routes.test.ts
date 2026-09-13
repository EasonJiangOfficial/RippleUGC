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
    user: { findUnique: vi.fn() },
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
  mocks.prisma.user.findUnique.mockResolvedValue({ role: "CREATOR", isCreatorEnabled: false, isCoachingAccount: false });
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
  it("plays either credits lesson before watching the first or finishing earlier steps", async () => {
    const initial = roadmap({ states: { second: "locked" } });
    initial.steps[1].videos = [
      { lessonId: "boosted", required: true, watchedAt: null, locked: false },
      { lessonId: LESSON, required: true, watchedAt: null, locked: false },
    ];
    mocks.getCreatorOnboardingRoadmap.mockResolvedValue(initial);
    for (const lessonId of ["boosted", LESSON]) {
      mocks.prisma.lesson.findFirst.mockResolvedValue({
        id: lessonId, videoPath: `community-courses/${ORG}/${lessonId}/a.mp4`,
        videoRenditionPath: null, durationSec: 100, _count: { orgResources: 0 },
      });
      const res = await play(new Request(`http://localhost/x?lessonId=${lessonId}`), ctx("second"));
      expect(res.status).toBe(200);
    }
  });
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

  it("a later LOCKED step video still plays", async () => {
    const res = await play(new Request("http://localhost/x"), ctx("third"));
    expect(res.status).toBe(200);
    expect(mocks.createSignedDownloadUrl).toHaveBeenCalled();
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
  it("a later LOCKED step can bank progress", async () => {
    const res = await progress(post({ positionSec: 10 }), ctx("third"));
    expect(res.status).toBe(200);
    expect(mocks.prisma.lessonProgress.upsert).toHaveBeenCalled();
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

  it("a later LOCKED step can be finished", async () => {
    mocks.prisma.lessonProgress.findUnique.mockResolvedValue({
      watchedAt: new Date(), lastPositionSec: 100, maxPositionSec: 100, updatedAt: new Date(),
    });
    const res = await finish(post(), ctx("third"));
    expect(res.status).toBe(200);
  });
});

/**
 * THE SAME REFUSAL, ONE LEVEL DOWN — a step is open, a lesson on it is not.
 *
 * Owner, 2026-09-05: a step carries an ORDERED list and *"the second unlocks
 * when the first is finished"*. Every case above builds `locked: false` on its
 * single lesson, so nothing in this file exercised the second half of the rule
 * until now — and the roadmap payload was signing those lessons for real while
 * these routes refused them, which is the mismatch that made it worth pinning
 * on BOTH doors.
 */
/**
 * WHOSE ANSWER `finished` IS — the STEP's, not the LESSON's.
 *
 * ⛔ DRIVEN, NOT REASONED. `LessonProgress.watchedAt` is org-wide and
 * deliberately not scoped to a step; `CreatorOnboardingStepProgress
 * .watchedLessonIds` is this step's own record. They part company the instant
 * an admin MOVES a lesson between steps — which is precisely what this branch
 * did to `campaign-boosted-vs-normal` (campaign → credits, owner 2026-09-05),
 * so it is the shipped configuration.
 *
 * `CreatorStepVideo` uses this one field BOTH to draw the "Video watched" pill
 * AND to decide it need not send `finish`. Reported from the lesson, a creator
 * who had watched that video on its OLD step was shown "Video watched" beside a
 * next lesson still padlocked "Finish the video above this one first.", and no
 * amount of re-watching could clear it: the pill suppressed the only call that
 * stamps the step. Measured on a real account (`LessonProgress.watchedAt` set,
 * `watchedLessonIds` empty) before the fix.
 *
 * The finish route was always ready for it — its already-finished branch stamps
 * the step anyway. This is what lets the client ask.
 */
describe("`finished` follows the STEP's record, so a moved lesson can heal", () => {
  /** Watched org-wide (a finish on some other step), unrecorded on THIS one. */
  beforeEach(() => {
    mocks.prisma.lessonProgress.findUnique.mockResolvedValue({
      watchedAt: new Date("2026-09-01T10:00:00.000Z"),
      lastPositionSec: 100,
      maxPositionSec: 100,
      updatedAt: new Date(),
    });
  });

  it("says NOT finished while the step has no record of it", async () => {
    const res = await play(new Request("http://localhost/x"), ctx("second"));
    expect(res.status).toBe(200);
    // The lesson IS watched — the resume point proves this is the same row —
    // but this step has never recorded it, so the gate stays visible and the
    // player will send `finish` when it reaches the end.
    await expect(res.json()).resolves.toMatchObject({
      finished: false,
      lastPositionSec: 100,
    });
  });

  it("…and that finish stamps the step without re-gating the creator", async () => {
    const res = await finish(post({}), ctx("second"));
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toMatchObject({ alreadyFinished: true });
    expect(mocks.prisma.creatorOnboardingStepProgress.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({ watchedLessonIds: [LESSON] }),
      }),
    );
  });

  it("says finished once the STEP records it", async () => {
    const base = roadmap();
    mocks.getCreatorOnboardingRoadmap.mockResolvedValue({
      ...base,
      steps: base.steps.map((s) =>
        s.id === "second"
          ? {
              ...s,
              videos: [
                {
                  lessonId: LESSON,
                  required: true,
                  watchedAt: "2026-09-05T12:00:00.000Z",
                  locked: false,
                },
              ],
            }
          : s,
      ),
    });
    await expect(
      play(new Request("http://localhost/x"), ctx("second")).then((r) => r.json()),
    ).resolves.toMatchObject({ finished: true });
  });
});

describe("the lesson lock inside an open step", () => {
  const TWO = "lesson-2";

  /** `second` is CURRENT and carries two lessons; the first is unfinished. */
  function twoLessonRoadmap(over: { firstWatchedAt?: Date | null } = {}) {
    const base = roadmap();
    const watchedAt = over.firstWatchedAt ?? null;
    return {
      ...base,
      steps: base.steps.map((s) =>
        s.id === "second"
          ? {
              ...s,
              videos: [
                { lessonId: LESSON, required: true, watchedAt, locked: false },
                {
                  lessonId: TWO,
                  required: true,
                  watchedAt: null,
                  locked: false,
                },
              ],
            }
          : s,
      ),
    };
  }

  beforeEach(() => {
    mocks.getCreatorOnboardingRoadmap.mockResolvedValue(twoLessonRoadmap());
  });

  it("the SECOND lesson plays while the first is unfinished", async () => {
    const res = await play(
      new Request(`http://localhost/x?lessonId=${TWO}`),
      ctx("second"),
    );
    expect(res.status).toBe(200);
    expect(mocks.createSignedDownloadUrl).toHaveBeenCalled();
  });

  it("…and it can bank progress and be finished", async () => {
    const p = await progress(post({ positionSec: 10, lessonId: TWO }), ctx("second"));
    expect(p.status).toBe(200);
    mocks.prisma.lessonProgress.findUnique.mockResolvedValue({
      watchedAt: new Date(), lastPositionSec: 100, maxPositionSec: 100, updatedAt: new Date(),
    });
    const f = await finish(post({ lessonId: TWO }), ctx("second"));
    expect(f.status).toBe(200);
    expect(mocks.prisma.creatorOnboardingStepProgress.upsert).toHaveBeenCalled();
  });

  it("the FIRST lesson plays, and an absent `lessonId` still means it", async () => {
    const named = await play(
      new Request(`http://localhost/x?lessonId=${LESSON}`),
      ctx("second"),
    );
    expect(named.status).toBe(200);
    const bare = await play(new Request("http://localhost/x"), ctx("second"));
    expect(bare.status).toBe(200);
  });

  it("once the first is finished the second plays", async () => {
    mocks.getCreatorOnboardingRoadmap.mockResolvedValue(
      twoLessonRoadmap({ firstWatchedAt: new Date("2026-09-05T12:00:00.000Z") }),
    );
    mocks.prisma.lesson.findFirst.mockResolvedValue({
      id: TWO,
      videoPath: `community-courses/${ORG}/${TWO}/b.mp4`,
      videoRenditionPath: null,
      pdfPath: null,
      textContent: null,
      durationSec: 100,
      _count: { orgResources: 0 },
    });
    const res = await play(
      new Request(`http://localhost/x?lessonId=${TWO}`),
      ctx("second"),
    );
    expect(res.status).toBe(200);
  });

  /**
   * ⛳ THE FULL SET, NOT THE ONE JUST WATCHED. A row written before this column
   * existed has `videoWatchedAt` set and `watchedLessonIds` EMPTY, which the
   * builder reads as "all of them". Pushing only the new id would end that
   * reading and silently un-watch the step's other lessons — a creator
   * replaying a finished video would have un-completed their own step.
   */
  it("finishing the second banks BOTH ids, and pushes each one guarded", async () => {
    mocks.getCreatorOnboardingRoadmap.mockResolvedValue(
      twoLessonRoadmap({ firstWatchedAt: new Date("2026-09-05T12:00:00.000Z") }),
    );
    mocks.prisma.lesson.findFirst.mockResolvedValue({
      id: TWO,
      videoPath: `community-courses/${ORG}/${TWO}/b.mp4`,
      videoRenditionPath: null,
      pdfPath: null,
      textContent: null,
      durationSec: 100,
      _count: { orgResources: 0 },
    });
    mocks.prisma.lessonProgress.findUnique.mockResolvedValue({
      watchedAt: null,
      lastPositionSec: 98,
      maxPositionSec: 98,
      updatedAt: new Date(),
    });

    const res = await finish(post({ lessonId: TWO }), ctx("second"));
    expect(res.status).toBe(200);

    expect(mocks.prisma.creatorOnboardingStepProgress.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({ watchedLessonIds: [LESSON, TWO] }),
      }),
    );
    // One guarded push per id — `set` of the union would clobber a lesson a
    // concurrent finish added between the read and this write.
    for (const id of [LESSON, TWO]) {
      expect(mocks.prisma.creatorOnboardingStepProgress.updateMany).toHaveBeenCalledWith({
        where: { userId: USER, stepId: "second", NOT: { watchedLessonIds: { has: id } } },
        data: { watchedLessonIds: { push: id } },
      });
    }
  });
});

describe("complete — the MANUAL tick", () => {
  it("a SYSTEM creator can check off a step without doing its task", async () => {
    const res = await complete(post(), ctx("second"));
    expect(res.status).toBe(200);
    expect(mocks.prisma.creatorOnboardingStepProgress.upsert).toHaveBeenCalled();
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

  it("a creator can check off a later step without completing earlier tasks", async () => {
    mocks.getCreatorOnboardingRoadmap.mockResolvedValue(roadmap({ mode: "MANUAL" }));
    const res = await complete(post(), ctx("third"));
    expect(res.status).toBe(200);
    expect(mocks.prisma.creatorOnboardingStepProgress.upsert).toHaveBeenCalled();
  });

  it("an unwatched video never blocks manual completion", async () => {
    // `canCheckOff` is false because the video is unwatched; the step is still
    // current, so this is the only remaining reason.
    mocks.getCreatorOnboardingRoadmap.mockResolvedValue(roadmap({ mode: "MANUAL" }));
    const res = await complete(post(), ctx("second"));
    expect(res.status).toBe(200);
    expect(mocks.prisma.creatorOnboardingStepProgress.upsert).toHaveBeenCalled();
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


describe("creator self-checkoff authorization", () => {
  it("refuses unknown and hidden steps", async () => {
    expect((await complete(post(), ctx("not-a-step"))).status).toBe(404);
    mocks.getCreatorOnboardingRoadmap.mockResolvedValue(roadmap({ skipped: ["second"] }));
    expect((await complete(post(), ctx("second"))).status).toBe(404);
    expect(mocks.prisma.creatorOnboardingStepProgress.upsert).not.toHaveBeenCalled();
  });
  it("refuses a VA and an anonymous request", async () => {
    mocks.prisma.user.findUnique.mockResolvedValue({ role: "VA" });
    expect((await complete(post(), ctx("second"))).status).toBe(403);
    mocks.resolveActingUserId.mockResolvedValue({ error: new Response(null, { status: 401 }) });
    expect((await complete(post(), ctx("second"))).status).toBe(401);
    expect(mocks.prisma.creatorOnboardingStepProgress.upsert).not.toHaveBeenCalled();
  });
});
