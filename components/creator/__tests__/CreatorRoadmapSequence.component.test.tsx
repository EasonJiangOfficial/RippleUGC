// @vitest-environment jsdom
/**
 * THE SEQUENTIAL ROADMAP CARD — one open row, a gated video, a locked tail.
 *
 * Owner, 2026-09-04: *"The step should be expandable and it should only expand
 * to show the video if the person is on that step. The video should be hidden
 * on the other steps until the person has completed the previous step. Then it
 * should expand automatically on the next step. After that just collapse the
 * previous step so they can't see the video anymore and it is completed."*
 * And: *"The video should be gated sequentially to make sure that they can't
 * watch ahead."*
 *
 * The card's ORIGINAL cases (self-hide, CTAs, spotlight, Discord) stay in
 * CreatorOnboardingRoadmapCard.component.test.tsx. This file is only the
 * sequence: what is open, what is locked, what is fetched, and what the MANUAL
 * check-off may do.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor, act, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type {
  CreatorOnboardingRoadmap,
  CreatorOnboardingStep,
  CreatorRoadmapMode,
  CreatorStepState,
} from "@/lib/creator/onboarding-roadmap-shared";

vi.mock("../useCreatorOnboardingRoadmap", () => ({
  useCreatorOnboardingRoadmap: vi.fn(),
}));
vi.mock("@/components/community/RoadmapJourneyTrack", () => ({
  RoadmapJourneyTrack: () => <div data-testid="journey-track" />,
}));
// Reduced motion, everywhere in this file: the accordion must be instant and
// the scroll must not animate. The open/closed OUTCOME is identical either way,
// which is the point — motion is decoration on this card, never the mechanism.
vi.mock("framer-motion", async (importOriginal) => ({
  ...(await importOriginal<typeof import("framer-motion")>()),
  useReducedMotion: () => true,
}));

import { CreatorOnboardingRoadmapCard } from "../CreatorOnboardingRoadmapCard";
import { useCreatorOnboardingRoadmap } from "../useCreatorOnboardingRoadmap";

const mockHook = useCreatorOnboardingRoadmap as unknown as ReturnType<typeof vi.fn>;

const IDS = ["campaign", "accounts", "publish"] as const;
const TITLES: Record<string, string> = {
  campaign: "Set up your deal",
  accounts: "Connect your accounts",
  publish: "Publish your first video",
};

/** A roadmap whose creator is on `currentIndex`, with a video on every step. */
function sequence(opts: {
  currentIndex: number;
  mode?: CreatorRoadmapMode;
  watched?: boolean;
  selfServe?: boolean;
}): CreatorOnboardingRoadmap {
  const steps: CreatorOnboardingStep[] = IDS.map((id, i) => {
    const state: CreatorStepState =
      i < opts.currentIndex ? "done" : i === opts.currentIndex ? "current" : "locked";
    const watchedAt =
      state === "done" || (state === "current" && opts.watched) ? "2026-09-04T10:00:00.000Z" : null;
    return {
      id,
      title: TITLES[id],
      description: `${id} description`,
      href: `/${id}`,
      completed: state === "done",
      skipped: false,
      state,
      // ONE lesson per row. `locked: false` because a step's FIRST lesson is
      // never waiting on an earlier one — the second-lesson gate is its own case.
      videos: [{ lessonId: `lesson-${id}`, required: true, watchedAt, locked: false }],
      // `media` is the lesson's OTHER material, resolved for every step the
      // creator owns — a locked one included, with every signed field null
      // (`resolveCreatorStepMedia`). The row renders it with `showVideo={false}`
      // beside `CreatorStepVideo`, so `videoUrl` here is never what plays: the
      // player mints its own signed URL per request.
      media: [
        {
          lessonId: `lesson-${id}`,
          title: `${TITLES[id]} lesson`,
          videoUrl: state === "locked" ? null : "https://signed.example/web.mp4",
          durationSec: 154,
          pdfUrl: null,
          textContent: null,
          links: [],
          resources: [],
        },
      ],
      canCheckOff: opts.selfServe ? state !== "done" : opts.mode === "MANUAL" && state === "current" && opts.watched === true,
    };
  });
  return {
    steps,
    trail: steps.map((s) => ({
      status: s.state === "done" ? ("done" as const) : ("upcoming" as const),
      completed: s.state === "done",
    })),
    done: opts.currentIndex,
    total: steps.length,
    pct: Math.round((opts.currentIndex / steps.length) * 100),
    nextStep: steps[opts.currentIndex] ?? null,
    focusMode: true,
    requiresDrive: false,
    driveLinked: false,
    effectivePlan: "MAX",
    mode: opts.mode ?? "SYSTEM",
    navRules: {},
  };
}

let fetchMock: ReturnType<typeof vi.fn>;

function playPayload() {
  return {
    url: "https://signed.example/step.mp4",
    durationSec: 20,
    lastPositionSec: 0,
    maxPositionSec: 0,
    finished: false,
    required: true,
  };
}

beforeEach(() => {
  fetchMock = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    const body = url.includes("/video/play")
      ? playPayload()
      : url.includes("/video/finish")
        ? { finished: true, alreadyFinished: false }
        : url.includes("/complete")
          ? { completed: true, alreadyCompleted: false }
          : {};
    return { ok: true, status: 200, json: async () => body } as unknown as Response;
  });
  vi.stubGlobal("fetch", fetchMock);
  // ⚠️ ON `HTMLElement`, NOT `Element`. vitest.setup.ts already stubs it there
  // (jsdom implements no layout), and that definition SHADOWS anything put on
  // Element.prototype — a spy installed one level up is never the one called.
  HTMLElement.prototype.scrollIntoView = vi.fn();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

/** Every step id whose expanded body is on screen. */
function openRows(): string[] {
  return IDS.filter((id) => screen.getByTestId(`onboarding-step-${id}`).dataset.open === "true");
}

describe("one row is open, and it is the row the creator is on", () => {
  it("opens the current step and leaves every other row closed", async () => {
    mockHook.mockReturnValue({ roadmap: sequence({ currentIndex: 1 }), loading: false, reload: vi.fn() });
    render(<CreatorOnboardingRoadmapCard alwaysShow />);

    await waitFor(() => expect(openRows()).toEqual(["accounts"]));
    // A closed row shows its title and nothing else — no description, no player.
    expect(screen.getByText("Connect your accounts")).toBeInTheDocument();
    expect(screen.queryByText("campaign description")).toBeNull();
    expect(screen.queryByText("publish description")).toBeNull();
  });

  it("a done row is closed, keeps its check, and ONLY the open row carries a player", async () => {
    /**
     * ⛳ MOVED 2026-09-05, BACK. For four hours this demanded ZERO players on
     * the card, because the lessons had moved to /roadmap/course. Owner:
     * *"cancel this course thing, revert it to the video in the onbaridng"*,
     * then *"revert the row"*. The right number is one again — the OPEN row's —
     * which is the older and stronger rule: a closed row hides its video, so a
     * creator cannot watch ahead by scrolling.
     */
    mockHook.mockReturnValue({ roadmap: sequence({ currentIndex: 1 }), loading: false, reload: vi.fn() });
    const { container } = render(<CreatorOnboardingRoadmapCard alwaysShow />);

    await waitFor(() => expect(openRows()).toEqual(["accounts"]));
    const doneRow = screen.getByTestId("onboarding-step-campaign");
    expect(doneRow.dataset.state).toBe("done");
    expect(doneRow.querySelector("video")).toBeNull();
    await waitFor(() =>
      expect(screen.getByTestId("step-video-player-lesson-accounts")).toBeInTheDocument(),
    );
    expect(container.querySelectorAll("video")).toHaveLength(1);
  });

  it("a creator can collapse the open row, leaving nothing open", async () => {
    const user = userEvent.setup();
    mockHook.mockReturnValue({ roadmap: sequence({ currentIndex: 0 }), loading: false, reload: vi.fn() });
    render(<CreatorOnboardingRoadmapCard alwaysShow />);

    await waitFor(() => expect(openRows()).toEqual(["campaign"]));
    await user.click(screen.getByRole("button", { name: /Set up your deal/ }));
    expect(openRows()).toEqual([]);
  });
});

describe("a locked step cannot be watched ahead", () => {
  it("renders no video element on a locked row, and never asks for its play URL", async () => {
    /**
     * ⛳ MOVED 2026-09-05, BACK. For four hours this demanded that the card mint
     * NO signed URL for any row at all, because every lesson played on
     * /roadmap/course. Owner: *"cancel this course thing, revert it to the
     * video in the onbaridng"*, then *"revert the row"*. So exactly one play
     * request is permitted again — the open row's — and the gate this file is
     * really about is unchanged: a LOCKED row mounts no player, so its signed
     * URL is never requested and cannot leak to a creator who scrolls.
     */
    mockHook.mockReturnValue({ roadmap: sequence({ currentIndex: 0 }), loading: false, reload: vi.fn() });
    render(<CreatorOnboardingRoadmapCard alwaysShow />);

    await waitFor(() =>
      expect(screen.getByTestId("step-video-player-lesson-campaign")).toBeInTheDocument(),
    );

    for (const locked of ["accounts", "publish"]) {
      const row = screen.getByTestId(`onboarding-step-${locked}`);
      expect(row.dataset.state).toBe("locked");
      expect(row.querySelector("video")).toBeNull();
      expect(screen.queryByTestId(`step-video-${locked === "accounts" ? "lesson-accounts" : "lesson-publish"}`)).toBeNull();
    }

    const asked = fetchMock.mock.calls.map((c) => String(c[0])).filter((u) => u.includes("/video/play"));
    expect(asked).toEqual([
      "/api/creator/onboarding-roadmap/steps/campaign/video/play?lessonId=lesson-campaign",
    ]);
  });

  it("clicking a locked row does not open it", async () => {
    const user = userEvent.setup();
    mockHook.mockReturnValue({ roadmap: sequence({ currentIndex: 0 }), loading: false, reload: vi.fn() });
    render(<CreatorOnboardingRoadmapCard alwaysShow />);

    const lockedButton = screen.getByRole("button", { name: /Connect your accounts/ });
    expect(lockedButton).toHaveAttribute("aria-disabled", "true");
    await user.click(lockedButton);
    expect(openRows()).toEqual(["campaign"]);
    // Plural: a row further down has a LOCKED step above it too, so the
    // singular named something the creator equally could not do.
    expect(screen.getByTestId("onboarding-step-lock-reason-accounts")).toHaveTextContent(
      "Finish the steps above first",
    );
    // And the reason is DESCRIBED, not merely drawn next to the title — the
    // span is `sr-only` under 640px, where it used to be `hidden` outright.
    expect(lockedButton).toHaveAttribute(
      "aria-describedby",
      "onboarding-step-lock-reason-accounts",
    );
  });
});

describe("the video gate, and the row that opens after it", () => {
  /**
   * ⛳ THIS CASE CAME BACK TO THIS FILE ON 2026-09-05. For four hours it was a
   * poster assertion — an href to /roadmap/course and the word "Watched" — and
   * its player half was owed to a `CreatorRoadmapCourseBody` test file that now
   * never has to exist. Owner: *"cancel this course thing, revert it to the
   * video in the onbaridng"*, then, against a screenshot of the poster row,
   * *"revert the row"*. The whole gate happens in the row again, so the whole
   * gate is asserted here again.
   *
   * ⚠️ NOT A MANDATORY WATCH. Owner, earlier: *"dont maek them complete the
   * video"* — `optionalVideoSteps` decides whether a step waits on this, and
   * that is pinned in onboarding-roadmap-sequence.test.ts. What this case pins
   * is only that a watch, when it happens, is BANKED: the finish is what makes
   * `videoWatchedAt` exist, and a raw `<video>` would play and count for
   * nothing.
   */
  it("shows the watch-to-the-end line, then the check once the finish is accepted", async () => {
    mockHook.mockReturnValue({ roadmap: sequence({ currentIndex: 0 }), loading: false, reload: vi.fn() });
    render(<CreatorOnboardingRoadmapCard alwaysShow />);

    await waitFor(() =>
      expect(screen.getByTestId("step-video-gate-lesson-campaign")).toHaveTextContent(
        "Watch to the end to continue",
      ),
    );

    const player = screen.getByTestId("step-video-player-lesson-campaign") as HTMLVideoElement;
    await act(async () => {
      player.dispatchEvent(new Event("ended"));
    });

    await waitFor(() =>
      expect(screen.getByTestId("step-video-watched-lesson-campaign")).toBeInTheDocument(),
    );
    // A final ping BEFORE the finish: the mark the server's gate reads is the
    // one the last accepted ping banked, and that is up to 15s short of the end.
    const posted = fetchMock.mock.calls.map((c) => String(c[0]));
    const progress = "/api/creator/onboarding-roadmap/steps/campaign/video/progress";
    const finish = "/api/creator/onboarding-roadmap/steps/campaign/video/finish";
    expect(posted).toContain(progress);
    expect(posted.indexOf(progress)).toBeLessThan(posted.indexOf(finish));
  });

  it("closes the finished row and opens the next one when the server moves the sequence", async () => {
    mockHook.mockReturnValue({ roadmap: sequence({ currentIndex: 0 }), loading: false, reload: vi.fn() });
    const { rerender } = render(<CreatorOnboardingRoadmapCard alwaysShow />);
    await waitFor(() => expect(openRows()).toEqual(["campaign"]));

    // What `reload()` produces once the step completed: step 1 done, step 2 current.
    mockHook.mockReturnValue({ roadmap: sequence({ currentIndex: 1 }), loading: false, reload: vi.fn() });
    rerender(<CreatorOnboardingRoadmapCard alwaysShow />);

    await waitFor(() => expect(openRows()).toEqual(["accounts"]));
    expect(screen.getByTestId("onboarding-step-campaign").dataset.state).toBe("done");
    // Reduced motion: brought into view instantly, never smoothly.
    expect(HTMLElement.prototype.scrollIntoView).toHaveBeenCalledWith({
      behavior: "auto",
      block: "nearest",
    });
  });
});


describe("the \"Not checked\" badge belongs to Discord and to nothing else", () => {
  /**
   * `optional` has TWO producers: an INDETERMINATE Discord membership answer,
   * and `publish`, which is permanently optional because publishing never
   * blocks. Only the first one means "we could not check this".
   *
   * The badge was tied to the flag rather than to the step, so a padlocked
   * bottom row read "Publish your first video  NOT CHECKED" — two contradictory
   * statuses on one line, and a label that lied about why.
   */
  function roadmapOf(steps: CreatorOnboardingStep[]): CreatorOnboardingRoadmap {
    return {
      steps,
      trail: steps.map((s) => ({
        status: s.state === "done" ? ("done" as const) : ("upcoming" as const),
        completed: s.state === "done",
      })),
      done: 0,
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

  function step(
    id: "discord" | "publish",
    state: CreatorStepState,
    optional: boolean,
  ): CreatorOnboardingStep {
    return {
      id,
      title: id === "discord" ? "Join the Discord" : "Publish your first video",
      description: `${id} description`,
      href: `/${id}`,
      completed: state === "done",
      skipped: false,
      optional,
      state,
      videos: [],
    };
  }

  it("does not badge the permanently optional publish row", async () => {
    mockHook.mockReturnValue({
      roadmap: roadmapOf([step("discord", "current", false), step("publish", "locked", true)]),
      loading: false,
      reload: vi.fn(),
    });
    render(<CreatorOnboardingRoadmapCard alwaysShow />);

    await waitFor(() =>
      expect(screen.getByTestId("onboarding-step-publish").dataset.state).toBe("locked"),
    );
    // The flag is still on the row for anything that reads it…
    expect(screen.getByTestId("onboarding-step-publish").dataset.optional).toBe("true");
    // …but the label that means "Discord did not answer" is nowhere on screen.
    expect(screen.queryByText("Not checked")).toBeNull();
  });

  it("keeps the badge on the Discord row when the membership check is indeterminate", async () => {
    mockHook.mockReturnValue({
      roadmap: roadmapOf([step("discord", "current", true), step("publish", "locked", true)]),
      loading: false,
      reload: vi.fn(),
    });
    render(<CreatorOnboardingRoadmapCard alwaysShow />);

    await waitFor(() => expect(screen.getByText("Not checked")).toBeInTheDocument());
    expect(screen.getAllByText("Not checked")).toHaveLength(1);
  });
});

describe("MANUAL creators tick their own steps", () => {
  it("renders check-off for a SYSTEM creator without watched videos", async () => {
    mockHook.mockReturnValue({
      roadmap: sequence({ currentIndex: 0, mode: "SYSTEM", watched: false, selfServe: true }),
      loading: false,
      reload: vi.fn(),
    });
    render(<CreatorOnboardingRoadmapCard alwaysShow />);
    await waitFor(() => expect(openRows()).toEqual(["campaign"]));
    expect(screen.getByTestId("onboarding-step-check-campaign")).toBeEnabled();
  });

  it("allows marking complete before or after the video", async () => {
    mockHook.mockReturnValue({
      roadmap: sequence({ currentIndex: 0, mode: "MANUAL", watched: false, selfServe: true }),
      loading: false,
      reload: vi.fn(),
    });
    const { rerender } = render(<CreatorOnboardingRoadmapCard alwaysShow />);

    await waitFor(() => expect(screen.getByTestId("onboarding-step-check-campaign")).toBeEnabled());

    mockHook.mockReturnValue({
      roadmap: sequence({ currentIndex: 0, mode: "MANUAL", watched: true }),
      loading: false,
      reload: vi.fn(),
    });
    rerender(<CreatorOnboardingRoadmapCard alwaysShow />);
    expect(screen.getByTestId("onboarding-step-check-campaign")).toBeEnabled();
  });

  it("posts the complete route and re-fetches the roadmap", async () => {
    const user = userEvent.setup();
    const reload = vi.fn();
    mockHook.mockReturnValue({
      roadmap: sequence({ currentIndex: 0, mode: "MANUAL", watched: true }),
      loading: false,
      reload,
    });
    render(<CreatorOnboardingRoadmapCard alwaysShow />);

    await user.click(screen.getByTestId("onboarding-step-check-campaign"));

    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/creator/onboarding-roadmap/steps/campaign/complete",
        expect.objectContaining({ method: "POST" }),
      ),
    );
    await waitFor(() => expect(reload).toHaveBeenCalled());
  });

  it("re-fetches even when the server REFUSES the tick, so the row re-states the truth", async () => {
    const user = userEvent.setup();
    const reload = vi.fn();
    // A tick the server will not accept (a tick-ahead, or a video it does not
    // agree is finished). This used to do nothing at all on screen: the
    // creator pressed the button and the page sat there.
    fetchMock.mockImplementation(
      async () => ({ ok: false, status: 409, json: async () => ({ code: "video_not_finished" }) }) as unknown as Response,
    );
    mockHook.mockReturnValue({
      roadmap: sequence({ currentIndex: 0, mode: "MANUAL", watched: true }),
      loading: false,
      reload,
    });
    render(<CreatorOnboardingRoadmapCard alwaysShow />);

    await user.click(screen.getByTestId("onboarding-step-check-campaign"));
    await waitFor(() => expect(reload).toHaveBeenCalled());
  });
});


it("shows Benson's existing booking URL on accounts without a duplicate Start action", async () => {
  const user = userEvent.setup();
  const roadmap = sequence({ currentIndex: 0, selfServe: true });
  roadmap.partnerCallBookingUrl = "https://example.com/existing-booking";
  roadmap.steps[0] = { ...roadmap.steps[0], id: "credits", title: "Boosted UGC deals and credits" };
  roadmap.nextStep = roadmap.steps[0];
  mockHook.mockReturnValue({ roadmap, loading: false, reload: vi.fn() });
  render(<CreatorOnboardingRoadmapCard alwaysShow />);
  expect(await screen.findByText(/Boosted posts go out from real phones/)).toHaveTextContent("Your content and audience response still determine reach.");
  expect(within(screen.getByTestId("onboarding-step-credits")).queryByRole("link", { name: "Book a call with Benson" })).toBeNull();
  expect(screen.getByTestId("onboarding-step-check-credits")).toBeEnabled();
  await user.click(screen.getByRole("button", { name: "Connect your accounts" }));
  const accounts = within(screen.getByTestId("onboarding-step-accounts"));
  expect(await accounts.findByRole("link", { name: "Book a call with Benson" })).toHaveAttribute("href", roadmap.partnerCallBookingUrl);
  expect(accounts.queryByRole("link", { name: "Start" })).toBeNull();
  expect(accounts.getByRole("button", { name: "Mark as completed" })).toBeEnabled();
});
