// @vitest-environment jsdom
/**
 * THE SEQUENTIAL ROADMAP CARD — one open row, a locked tail, a MANUAL tick.
 *
 * Owner, 2026-09-04: *"The step should be expandable and it should only expand
 * ... Then it should expand automatically on the next step. After that just
 * collapse the previous step"*. The accordion is still the sequence. The
 * per-step video player / play URL / watch-to-end gate is gone (owner,
 * 2026-09-16: *"replace all the entire onboarding vids with just this video"*).
 *
 * The card's ORIGINAL cases (self-hide, CTAs, spotlight, Discord) stay in
 * CreatorOnboardingRoadmapCard.component.test.tsx. This file is only the
 * sequence: what is open, what is locked, and what the MANUAL check-off may do.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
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

/** A roadmap whose creator is on `currentIndex`. Steps carry no videos. */
function sequence(opts: {
  currentIndex: number;
  mode?: CreatorRoadmapMode;
  selfServe?: boolean;
}): CreatorOnboardingRoadmap {
  const steps: CreatorOnboardingStep[] = IDS.map((id, i) => {
    const state: CreatorStepState =
      i < opts.currentIndex ? "done" : i === opts.currentIndex ? "current" : "locked";
    return {
      id,
      title: TITLES[id],
      description: `${id} description`,
      href: `/${id}`,
      completed: state === "done",
      skipped: false,
      state,
      canCheckOff: opts.selfServe
        ? state !== "done"
        : opts.mode === "MANUAL" && state !== "done",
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

beforeEach(() => {
  fetchMock = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    const body = url.includes("/complete")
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
    // A closed row shows its title and nothing else — no description.
    expect(screen.getByText("Connect your accounts")).toBeInTheDocument();
    expect(screen.queryByText("campaign description")).toBeNull();
    expect(screen.queryByText("publish description")).toBeNull();
  });

  it("a done row is closed and keeps its check", async () => {
    mockHook.mockReturnValue({ roadmap: sequence({ currentIndex: 1 }), loading: false, reload: vi.fn() });
    render(<CreatorOnboardingRoadmapCard alwaysShow />);

    await waitFor(() => expect(openRows()).toEqual(["accounts"]));
    const doneRow = screen.getByTestId("onboarding-step-campaign");
    expect(doneRow.dataset.state).toBe("done");
    expect(doneRow.dataset.open).not.toBe("true");
  });

  it("a creator can collapse the open row, leaving nothing open", async () => {
    const user = userEvent.setup();
    mockHook.mockReturnValue({ roadmap: sequence({ currentIndex: 0 }), loading: false, reload: vi.fn() });
    render(<CreatorOnboardingRoadmapCard alwaysShow />);

    await waitFor(() => expect(openRows()).toEqual(["campaign"]));
    await user.click(screen.getByRole("button", { name: /Set up your deal/ }));
    expect(openRows()).toEqual([]);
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

describe("a locked step cannot be opened ahead", () => {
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
  it("renders check-off for a SYSTEM creator who can self-serve", async () => {
    mockHook.mockReturnValue({
      roadmap: sequence({ currentIndex: 0, mode: "SYSTEM", selfServe: true }),
      loading: false,
      reload: vi.fn(),
    });
    render(<CreatorOnboardingRoadmapCard alwaysShow />);
    await waitFor(() => expect(openRows()).toEqual(["campaign"]));
    expect(screen.getByTestId("onboarding-step-check-campaign")).toBeEnabled();
  });

  it("posts the complete route and re-fetches the roadmap", async () => {
    const user = userEvent.setup();
    const reload = vi.fn();
    mockHook.mockReturnValue({
      roadmap: sequence({ currentIndex: 0, mode: "MANUAL" }),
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
    // A tick the server will not accept (a tick-ahead). This used to do
    // nothing at all on screen: the creator pressed the button and the page
    // sat there.
    fetchMock.mockImplementation(
      async () => ({ ok: false, status: 409, json: async () => ({ code: "not_current" }) }) as unknown as Response,
    );
    mockHook.mockReturnValue({
      roadmap: sequence({ currentIndex: 0, mode: "MANUAL" }),
      loading: false,
      reload,
    });
    render(<CreatorOnboardingRoadmapCard alwaysShow />);

    await user.click(screen.getByTestId("onboarding-step-check-campaign"));
    await waitFor(() => expect(reload).toHaveBeenCalled());
  });
});


// SPEC CHANGE (owner 2026-10-21): the Benson call was the Boosted partner's
// account-connection call, so the accounts step shows Start instead.
it("never shows a Benson booking link on accounts, even with a booking URL set", async () => {
  const user = userEvent.setup();
  const roadmap = sequence({ currentIndex: 0, selfServe: true });
  roadmap.partnerCallBookingUrl = "https://example.com/existing-booking";
  roadmap.steps[0] = { ...roadmap.steps[0], id: "credits", title: "See how credits work" };
  roadmap.nextStep = roadmap.steps[0];
  mockHook.mockReturnValue({ roadmap, loading: false, reload: vi.fn() });
  render(<CreatorOnboardingRoadmapCard alwaysShow />);
  // ⬅️ 2026-10-21: the credits step lost its boosted lesson with boosted
  // posting (owner: "boosted posting no longer exists").
  expect(await screen.findByTestId("onboarding-step-credits")).toBeTruthy();
  expect(screen.queryByText(/Boosted posts go out from real phones/)).toBeNull();
  expect(within(screen.getByTestId("onboarding-step-credits")).queryByRole("link", { name: "Book a call with Benson" })).toBeNull();
  expect(screen.getByTestId("onboarding-step-check-credits")).toBeEnabled();
  await user.click(screen.getByRole("button", { name: "Connect your accounts" }));
  const accounts = within(screen.getByTestId("onboarding-step-accounts"));
  expect(await accounts.findByRole("link", { name: "Start" })).toBeTruthy();
  expect(accounts.queryByRole("link", { name: "Book a call with Benson" })).toBeNull();
  expect(accounts.getByRole("button", { name: "Mark as completed" })).toBeEnabled();
});
