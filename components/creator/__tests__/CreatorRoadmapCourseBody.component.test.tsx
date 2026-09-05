// @vitest-environment jsdom
/**
 * "HOW TO USE RIPPLE" — the creator course page (`/roadmap/course`).
 *
 * Owner, 2026-09-05, verbatim: *"I was thinking htey click on the video and it
 * takes them to a page with course videos for how to use ripple."*
 *
 * ═══ WHY THIS FILE EXISTS AT ALL ════════════════════════════════════════════
 * TWO blocks of coverage MOVED here on 2026-09-05 and would otherwise be
 * asserted nowhere:
 *
 *   1. THE PLAYER. `CreatorStepVideo` used to be mounted by the roadmap ROW,
 *      and CreatorRoadmapSequence.component.test.tsx drove it there: the play
 *      request, the "Watch to the end to continue" gate line, `ended` → finish,
 *      and the ORDER of the last two calls (a final progress ping has to land
 *      BEFORE the finish, or the server's banked mark is up to 15s short and it
 *      answers 409). The row carries posters now, so those cases moved with the
 *      player and this is where they live.
 *   2. THE MATERIAL. `CreatorStepMediaBlock` was mounted by the row too, with
 *      `showVideo` deciding whether it drew its own `<video>`. The row mounts
 *      it no longer; the course page mounts it with `showVideo={false}` beside
 *      the real player, so the PDF / notes / links / library files are rendered
 *      here and their coverage came with them.
 *
 * ═══ WHAT THIS PAGE DOES NOT DECIDE ═════════════════════════════════════════
 * Nothing here decides what may be played. A padlock is a RENDERING of a
 * refusal the server already made: a locked step's lessons come back with
 * `videoUrl: null` (never signed — `resolveCreatorStepMedia`), a lesson whose
 * predecessor on the same step is unfinished carries `locked: true`, and the
 * play / progress / finish routes 403 either way. So these cases assert the
 * page OBEYS the payload, and the payload's own rules are pinned in
 * lib/creator/__tests__/onboarding-roadmap-sequence.test.ts.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor, fireEvent } from "@testing-library/react";
import type {
  CreatorOnboardingRoadmap,
  CreatorOnboardingStep,
  CreatorStepMedia,
  CreatorStepVideo,
} from "@/lib/creator/onboarding-roadmap-shared";

vi.mock("../useCreatorOnboardingRoadmap", () => ({
  useCreatorOnboardingRoadmap: vi.fn(),
}));

import { CreatorRoadmapCourseBody } from "../CreatorRoadmapCourseBody";
import { useCreatorOnboardingRoadmap } from "../useCreatorOnboardingRoadmap";

const mockHook = useCreatorOnboardingRoadmap as unknown as ReturnType<typeof vi.fn>;

/**
 * The eight step ids in the order the owner settled on 2026-09-05: *"Move this
 * step above the campaign creation thing."*
 */
const ORDER = [
  "discord",
  "credits",
  "campaign",
  "accounts",
  "inspiration",
  "editing",
  "finances",
  "publish",
] as const;

function media(over: Partial<CreatorStepMedia> & { lessonId: string }): CreatorStepMedia {
  return {
    title: `${over.lessonId} lesson`,
    videoUrl: "https://signed.example/web.mp4",
    durationSec: 238,
    pdfUrl: null,
    textContent: null,
    links: [],
    resources: [],
    ...over,
  };
}

function video(over: Partial<CreatorStepVideo> & { lessonId: string }): CreatorStepVideo {
  return { required: true, watchedAt: null, locked: false, ...over };
}

function step(over: Partial<CreatorOnboardingStep> & { id: string }): CreatorOnboardingStep {
  return {
    title: `${over.id} title`,
    description: `${over.id} description`,
    href: `/${over.id}`,
    completed: false,
    skipped: false,
    state: "current",
    videos: [],
    media: [],
    canCheckOff: false,
    ...over,
  };
}

function roadmap(steps: CreatorOnboardingStep[]): CreatorOnboardingRoadmap {
  return {
    steps,
    trail: steps.map((s) => ({
      status: s.state === "done" ? ("done" as const) : ("upcoming" as const),
      completed: s.state === "done",
    })),
    done: steps.filter((s) => s.state === "done").length,
    total: steps.length,
    pct: 0,
    nextStep: steps.find((s) => s.state === "current") ?? null,
    focusMode: true,
    requiresDrive: false,
    driveLinked: false,
    effectivePlan: "MAX",
    mode: "SYSTEM",
    navRules: {},
  };
}

/** The whole eight-group course, with the credits step carrying TWO lessons. */
function fullCourse(): CreatorOnboardingRoadmap {
  return roadmap(
    ORDER.map((id, i) => {
      if (id === "credits") {
        return step({
          id,
          title: "How boosted versus normal UGC deals and credits work",
          state: "current",
          videos: [
            video({ lessonId: "lesson-boosted" }),
            // ⛳ THE SECOND LESSON IS LOCKED UNTIL THE FIRST IS FINISHED.
            video({ lessonId: "lesson-credits", locked: true }),
          ],
          media: [
            media({ lessonId: "lesson-boosted", title: "Boosted vs normal posting, and UGC deals" }),
            media({ lessonId: "lesson-credits", title: "How credits work", durationSec: 217 }),
          ],
        });
      }
      const state = i === 0 ? "done" : i < 2 ? "current" : "locked";
      return step({
        id,
        state,
        videos: id === "accounts" ? [] : [video({ lessonId: `lesson-${id}` })],
        media:
          id === "accounts"
            ? []
            : [
                media({
                  lessonId: `lesson-${id}`,
                  // A LOCKED step's lessons are never signed — title and length
                  // only, which is what the padlocked tile renders.
                  videoUrl: state === "locked" ? null : "https://signed.example/web.mp4",
                }),
              ],
      });
    }),
  );
}

let fetchMock: ReturnType<typeof vi.fn>;
let calls: string[];

function playPayload(over: Record<string, unknown> = {}) {
  return {
    url: "https://signed.example/step.mp4",
    durationSec: 20,
    lastPositionSec: 0,
    maxPositionSec: 0,
    finished: false,
    required: true,
    ...over,
  };
}

beforeEach(() => {
  calls = [];
  fetchMock = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    calls.push(url);
    const body = url.includes("/video/play")
      ? playPayload()
      : url.includes("/video/finish")
        ? { finished: true, alreadyFinished: false }
        : {};
    return { ok: true, status: 200, json: async () => body } as unknown as Response;
  });
  vi.stubGlobal("fetch", fetchMock);
  mockHook.mockImplementation((initial: CreatorOnboardingRoadmap) => ({
    roadmap: initial,
    loading: false,
    reload: vi.fn(),
  }));
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe("the course lists every step, in roadmap order", () => {
  it("renders one group per non-skipped step, in the order the roadmap gave", () => {
    const r = fullCourse();
    render(<CreatorRoadmapCourseBody roadmap={r} />);
    // `section`, not any `[data-testid^="course-step-"]` — the empty-state
    // paragraph inside a group carries `course-step-empty-<id>` and would
    // otherwise be counted as a ninth group.
    const groups = Array.from(document.querySelectorAll("section[data-testid^='course-step-']")).map(
      (el) => el.getAttribute("id"),
    );
    // EIGHT groups. `credits` sits second — the owner's 2026-09-05 move — and
    // carries two lessons rather than being two groups.
    expect(groups).toEqual([...ORDER]);
    expect(groups).toHaveLength(8);
  });

  it("a SKIPPED step is not a group — it does not apply to this creator", () => {
    const r = roadmap([
      step({ id: "campaign", state: "current" }),
      step({ id: "editing", skipped: true, state: "done" }),
    ]);
    render(<CreatorRoadmapCourseBody roadmap={r} />);
    expect(screen.getByTestId("course-step-campaign")).toBeInTheDocument();
    expect(screen.queryByTestId("course-step-editing")).toBeNull();
  });

  it("a step with NO lesson still gets a group, and says so", () => {
    // `accounts` carries no video since 2026-09-05 (owner: the set-up video
    // belongs on the deal row). An empty group is honest; dropping it would
    // renumber the course every time an admin attached a file.
    render(
      <CreatorRoadmapCourseBody
        roadmap={roadmap([step({ id: "accounts", state: "current", videos: [], media: [] })])}
      />,
    );
    expect(screen.getByTestId("course-step-empty-accounts").textContent).toContain(
      "No video on this step",
    );
  });

  /**
   * ⛳ MOVED 2026-09-05, AND THE ASSERTION IT REPLACES IS THE RULING.
   *
   * This demanded that ANY locked empty group say "Finish the steps above to
   * see what is here." Read on a real capture that is a promise of material
   * that will never arrive: `accounts` is by ruling 3 a step with NO video,
   * ever (its own live predicate completes it), so the course told a creator to
   * finish six steps to reach nothing. The two sentences answer two different
   * questions and the padlock alone cannot pick between them.
   */
  it("a LOCKED step with NO lesson says \"no video\" — it promises nothing", () => {
    render(<CreatorRoadmapCourseBody roadmap={fullCourse()} />);
    expect(screen.getByTestId("course-step-empty-accounts").textContent).toContain(
      "No video on this step",
    );
  });

  it("a LOCKED step WITH lessons still says the sequence", () => {
    // An empty `media` beside a non-empty `videos` is a step whose lesson row
    // has gone (a stale id, a failed resolve) — but the step HAS material
    // configured, so "you cannot see this yet" is the honest half.
    render(
      <CreatorRoadmapCourseBody
        roadmap={roadmap([
          step({
            id: "editing",
            state: "locked",
            videos: [video({ lessonId: "lesson-editing" })],
            media: [],
          }),
        ])}
      />,
    );
    expect(screen.getByTestId("course-step-empty-editing").textContent).toContain(
      "Finish the steps above",
    );
  });

  it("each group anchors on its own step id, which is what the roadmap row links to", () => {
    render(<CreatorRoadmapCourseBody roadmap={fullCourse()} />);
    // `creatorRoadmapCourseHref("credits")` is "/roadmap/course#credits", so
    // the anchor and the link have to be the same string.
    expect(screen.getByTestId("course-step-credits")).toHaveAttribute("id", "credits");
  });
});

describe("the second lesson on a step is locked until the first is finished", () => {
  it("plays the first and padlocks the second, with a reason naming the video above it", async () => {
    render(<CreatorRoadmapCourseBody roadmap={fullCourse()} />);

    // The FIRST lesson mounts the player, which asks for its own signed URL.
    await waitFor(() => expect(screen.getByTestId("step-video-lesson-boosted")).toBeInTheDocument());
    expect(screen.queryByTestId("course-lesson-locked-lesson-boosted")).toBeNull();

    // The SECOND renders a padlock and NO player…
    const locked = screen.getByTestId("course-lesson-locked-lesson-credits");
    expect(locked.textContent).toContain("Finish the video above this one first");
    expect(screen.queryByTestId("step-video-lesson-credits")).toBeNull();
    expect(screen.getByTestId("course-lesson-lesson-credits").dataset.locked).toBe("true");

    // …and, more to the point, never asks for a URL for it. Not mounting the
    // player IS the client half of "can't watch ahead"; the server half is the
    // 403 in the play route, which does not trust this one.
    const played = calls.filter((u) => u.includes("/video/play"));
    expect(played.some((u) => u.includes("lessonId=lesson-boosted"))).toBe(true);
    expect(played.some((u) => u.includes("lessonId=lesson-credits"))).toBe(false);
  });

  it("a LOCKED STEP padlocks every lesson on it, with the step-level reason", () => {
    render(<CreatorRoadmapCourseBody roadmap={fullCourse()} />);
    // `publish` is locked in this fixture.
    const locked = screen.getByTestId("course-lesson-locked-lesson-publish");
    expect(locked.textContent).toContain("Finish the steps above this one first");
    expect(screen.getByTestId("course-step-publish").dataset.state).toBe("locked");
    expect(screen.queryByTestId("step-video-lesson-publish")).toBeNull();
  });

  it("a locked lesson shows NO material either — not the PDF, not the notes", () => {
    const r = roadmap([
      step({
        id: "publish",
        state: "locked",
        videos: [video({ lessonId: "lesson-publish", locked: true })],
        media: [
          media({
            lessonId: "lesson-publish",
            videoUrl: null,
            pdfUrl: "https://signed.example/brief.pdf",
            textContent: "read this first",
          }),
        ],
      }),
    ]);
    render(<CreatorRoadmapCourseBody roadmap={r} />);
    expect(screen.queryByText(/Open the PDF/)).toBeNull();
    expect(screen.queryByText("read this first")).toBeNull();
  });
});

describe("the finish gate, driven end to end", () => {
  function oneLesson(over: Partial<CreatorStepVideo> = {}) {
    return roadmap([
      step({
        id: "credits",
        state: "current",
        videos: [video({ lessonId: "lesson-boosted", ...over })],
        media: [media({ lessonId: "lesson-boosted" })],
      }),
    ]);
  }

  it("asks for the signed URL with the lesson id, and shows the gate line", async () => {
    render(<CreatorRoadmapCourseBody roadmap={oneLesson()} />);
    await waitFor(() => expect(screen.getByTestId("step-video-lesson-boosted")).toBeInTheDocument());

    // ⛳ `?lessonId=` ON EVERY CALL. A step can carry more than one lesson since
    // 2026-09-05, so "the step's video" is not something a route can guess.
    expect(calls[0]).toBe(
      "/api/creator/onboarding-roadmap/steps/credits/video/play?lessonId=lesson-boosted",
    );
    expect(screen.getByTestId("step-video-gate-lesson-boosted").textContent).toBe(
      "Watch to the end to continue",
    );
  });

  it("`ended` sends the final progress ping BEFORE the finish, then banks it", async () => {
    const reload = vi.fn();
    mockHook.mockReturnValue({ roadmap: oneLesson(), loading: false, reload });
    render(<CreatorRoadmapCourseBody roadmap={oneLesson()} />);

    const player = await screen.findByTestId("step-video-player-lesson-boosted");
    Object.defineProperty(player, "currentTime", { value: 20, configurable: true });
    Object.defineProperty(player, "duration", { value: 20, configurable: true });
    fireEvent.ended(player);

    await waitFor(() => expect(calls.some((u) => u.includes("/video/finish"))).toBe(true));

    // ⚠️ THE ORDER IS THE ASSERTION. The mark the finish gate reads is the one
    // the last accepted ping banked, and that is up to PING_EVERY_SEC (15s)
    // short of the end — so a finish sent first is answered 409 and the step
    // never completes. Progress, THEN finish.
    const progressAt = calls.findIndex((u) => u.includes("/video/progress"));
    const finishAt = calls.findIndex((u) => u.includes("/video/finish"));
    expect(progressAt).toBeGreaterThanOrEqual(0);
    expect(finishAt).toBeGreaterThan(progressAt);

    // The gate line is replaced by the watched line, and the roadmap is re-read
    // so the NEXT lesson's padlock lifts because the SERVER said so.
    await waitFor(() =>
      expect(screen.getByTestId("step-video-watched-lesson-boosted")).toBeInTheDocument(),
    );
    expect(screen.queryByTestId("step-video-gate-lesson-boosted")).toBeNull();
    expect(reload).toHaveBeenCalled();
  });

  it("a refused finish is reported in place of the gate line, and banks nothing", async () => {
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      calls.push(url);
      if (url.includes("/video/finish")) {
        return {
          ok: false,
          status: 409,
          json: async () => ({ error: "Watch to the end of the video first." }),
        } as unknown as Response;
      }
      return {
        ok: true,
        status: 200,
        json: async () => (url.includes("/video/play") ? playPayload() : {}),
      } as unknown as Response;
    });

    render(<CreatorRoadmapCourseBody roadmap={oneLesson()} />);
    const player = await screen.findByTestId("step-video-player-lesson-boosted");
    Object.defineProperty(player, "currentTime", { value: 5, configurable: true });
    fireEvent.ended(player);

    await waitFor(() =>
      expect(screen.getByTestId("step-video-gate-lesson-boosted").textContent).toBe(
        "Watch to the end of the video first.",
      ),
    );
    expect(screen.queryByTestId("step-video-watched-lesson-boosted")).toBeNull();
  });

  it("an already-watched lesson renders finished on the first paint, with no round trip", async () => {
    // Owner: *"After that just collapse the previous step so they can't see the
    // video anymore and it is completed."* That is a COLLAPSE, not a
    // revocation — a done step's lesson is still replayable here.
    render(<CreatorRoadmapCourseBody roadmap={oneLesson({ watchedAt: "2026-09-05T10:00:00.000Z" })} />);
    // The watched state is SEEDED from the roadmap, so it is already true when
    // the player first paints — this play route answers `finished: false` and
    // it stays watched anyway, which is what "no round trip" means here.
    await waitFor(() =>
      expect(screen.getByTestId("step-video-player-lesson-boosted")).toBeInTheDocument(),
    );
    expect(screen.getByTestId("step-video-watched-lesson-boosted")).toBeInTheDocument();
    expect(screen.queryByTestId("step-video-gate-lesson-boosted")).toBeNull();
  });

  it("a play route that refuses says so, and mounts no player", async () => {
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      calls.push(String(input));
      return {
        ok: false,
        status: 403,
        json: async () => ({ error: "Finish the step above this one first." }),
      } as unknown as Response;
    });
    render(<CreatorRoadmapCourseBody roadmap={oneLesson()} />);
    await waitFor(() =>
      expect(screen.getByTestId("step-video-error-lesson-boosted").textContent).toBe(
        "Finish the step above this one first.",
      ),
    );
    expect(screen.queryByTestId("step-video-player-lesson-boosted")).toBeNull();
  });
});

describe("the lesson's OTHER material renders beside the player, never a second one", () => {
  const withEverything = () =>
    roadmap([
      step({
        id: "credits",
        state: "current",
        videos: [video({ lessonId: "lesson-boosted" })],
        media: [
          media({
            lessonId: "lesson-boosted",
            pdfUrl: "https://signed.example/brief.pdf",
            textContent: "Read this before you start.",
            links: [{ label: "Ripple help", url: "https://help.example.com" }],
            resources: [
              {
                id: "res-1",
                kind: "PDF",
                title: "Checklist.pdf",
                url: null,
                downloadUrl: "https://signed.example/checklist.pdf",
              },
            ],
          }),
        ],
      }),
    ]);

  it("shows the PDF, the notes, the links and the library files", async () => {
    render(<CreatorRoadmapCourseBody roadmap={withEverything()} />);
    await waitFor(() => expect(screen.getByTestId("step-media-lesson-boosted")).toBeInTheDocument());
    expect(screen.getByText("Open the PDF")).toHaveAttribute(
      "href",
      "https://signed.example/brief.pdf",
    );
    expect(screen.getByText("Read this before you start.")).toBeInTheDocument();
    // `.closest("a")`: the label is a truncating <span> inside the anchor.
    expect(screen.getByText("Ripple help").closest("a")).toHaveAttribute(
      "href",
      "https://help.example.com",
    );
    expect(screen.getByText("Checklist.pdf")).toBeInTheDocument();
  });

  it("EXACTLY ONE player per lesson, and it is the one whose finish is banked", async () => {
    // `CreatorStepMediaBlock` can draw its own `<video>`; the course page passes
    // `showVideo={false}` precisely so it does not. Two players of one lesson
    // would mean a creator could watch the one that counts for nothing.
    const { container } = render(<CreatorRoadmapCourseBody roadmap={withEverything()} />);
    await waitFor(() => expect(screen.getByTestId("step-media-lesson-boosted")).toBeInTheDocument());
    expect(container.querySelectorAll("video")).toHaveLength(1);
    expect(container.querySelector("video")).toBe(
      screen.getByTestId("step-video-player-lesson-boosted"),
    );
  });

  it("a lesson with nothing but a video renders no material block at all", async () => {
    render(
      <CreatorRoadmapCourseBody
        roadmap={roadmap([
          step({
            id: "credits",
            state: "current",
            videos: [video({ lessonId: "lesson-boosted" })],
            media: [media({ lessonId: "lesson-boosted" })],
          }),
        ])}
      />,
    );
    await waitFor(() => expect(screen.getByTestId("step-video-lesson-boosted")).toBeInTheDocument());
    expect(screen.queryByTestId("step-media-lesson-boosted")).toBeNull();
  });
});
