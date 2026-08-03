// @vitest-environment jsdom
import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { CreatorOnboardingRoadmapCard } from "../CreatorOnboardingRoadmapCard";

vi.mock("../useCreatorOnboardingRoadmap", () => ({
  useCreatorOnboardingRoadmap: vi.fn(),
}));

vi.mock("@/components/community/RoadmapJourneyTrack", () => ({
  RoadmapJourneyTrack: () => <div data-testid="journey-track" />,
}));

import { useCreatorOnboardingRoadmap } from "../useCreatorOnboardingRoadmap";
import { ACCOUNTS_SURFACE_PATH } from "@/lib/accounts-surface";

const mockHook = useCreatorOnboardingRoadmap as unknown as ReturnType<typeof vi.fn>;

const roadmap = {
  steps: [
    { id: "campaign", title: "Set up your campaign", description: "d", href: "/campaigns", completed: false, skipped: false },
    { id: "drive", title: "Connect posting source", description: "d", href: "/posts/create", completed: false, skipped: false },
    { id: "accounts", title: "Connect your accounts", description: "d", href: ACCOUNTS_SURFACE_PATH, completed: false, skipped: false },
  ],
  trail: [
    { status: "upcoming" as const, completed: false },
    { status: "upcoming" as const, completed: false },
    { status: "upcoming" as const, completed: false },
  ],
  done: 0,
  total: 3,
  pct: 0,
  nextStep: { id: "campaign", title: "Set up your campaign", description: "d", href: "/campaigns", completed: false, skipped: false },
  focusMode: true,
  requiresDrive: false,
  driveLinked: false,
  effectivePlan: "FREE" as const,
};

describe("CreatorOnboardingRoadmapCard", () => {
  it("returns null while loading", () => {
    mockHook.mockReturnValue({ roadmap: null, loading: true, reload: vi.fn() });
    const { container } = render(<CreatorOnboardingRoadmapCard />);
    expect(container.firstChild).toBeNull();
  });

  it("shows getting started steps", () => {
    mockHook.mockReturnValue({ roadmap, loading: false, reload: vi.fn() });
    render(<CreatorOnboardingRoadmapCard />);
    expect(screen.getByText("Getting started")).toBeInTheDocument();
    expect(screen.getByText("Set up your campaign")).toBeInTheDocument();
  });

  /**
   * REGRESSION (owner-reported 2026-08-01): "I connected my Google Drive and
   * the roadmap completely disappeared off the auto posting page."
   *
   * The gate used to be `!roadmap.focusMode && compact && !alwaysShow`. Both
   * halves came from ONE fact — CreatorWorkspaceHub renders
   * `compact={!focusMode}` — so they flipped together and the card could never
   * render again once focus mode cleared, no matter how much was left to do.
   *
   * And focusMode clears EARLY: it is `!planDone`, which completes the moment a
   * planner row exists. The Drive step links to /posts/create; rendering the
   * planner auto-POSTs /api/posts/ensure-daily; those placeholder rows are
   * written `status: "SCHEDULED"` because PostStatus has no DRAFT member. So
   * doing step 2 silently completed step 4 and hid the whole checklist with
   * "Connect your accounts" and "Publish your first video" outstanding.
   *
   * The card must key on ACTUAL completion, not on focusMode.
   */
  it("REGRESSION: stays visible when focusMode has cleared but steps remain (the Drive-connect disappearance)", () => {
    mockHook.mockReturnValue({
      // Exactly the reported state: planner step done (so focusMode false),
      // two steps still outstanding.
      roadmap: {
        ...roadmap,
        focusMode: false,
        done: 1,
        total: 3,
        pct: 33,
        nextStep: roadmap.steps[2],
      },
      loading: false,
      reload: vi.fn(),
    });

    // `compact` is what the real caller passes once focusMode clears.
    render(<CreatorOnboardingRoadmapCard compact />);

    expect(screen.getByText("Getting started")).toBeInTheDocument();
    expect(screen.getByText("Connect your accounts")).toBeInTheDocument();
  });

  it("hides in compact mode when onboarding complete", () => {
    mockHook.mockReturnValue({
      roadmap: { ...roadmap, focusMode: false, done: 3, pct: 100, nextStep: null },
      loading: false,
      reload: vi.fn(),
    });
    const { container } = render(<CreatorOnboardingRoadmapCard compact />);
    expect(container.firstChild).toBeNull();
  });

  // 2026-07-22 dual-roadmap fix: a community member must keep seeing their
  // OWN roadmap alongside their community's, even once onboarding is done —
  // `alwaysShow` is how a pairing caller (CreatorWorkspaceHub) opts out of
  // the solo-creator self-hide above.
  it("stays visible in compact mode when onboarding complete AND alwaysShow is set (paired with another roadmap)", () => {
    mockHook.mockReturnValue({
      roadmap: { ...roadmap, focusMode: false, done: 3, pct: 100, nextStep: null },
      loading: false,
      reload: vi.fn(),
    });
    render(<CreatorOnboardingRoadmapCard compact alwaysShow />);
    expect(screen.getByText("Getting started")).toBeInTheDocument();
    expect(screen.getByText("You're all set — full dashboard unlocked.")).toBeInTheDocument();
  });

  it("says 'Connect posting source', never 'Connect Google Drive', anywhere in the checklist", () => {
    mockHook.mockReturnValue({ roadmap, loading: false, reload: vi.fn() });
    const { container } = render(<CreatorOnboardingRoadmapCard />);
    expect(screen.getByText("Connect posting source")).toBeInTheDocument();
    expect(container.textContent).not.toContain("Connect Google Drive");
  });

  it("'Set up your campaign' (the nextStep) CTAs navigate PLAIN to /campaigns — the Campaigns TAB it used to spotlight is gone", () => {
    // The Auto Poster redesign cut the Campaigns tab (§4 — two tabs only) and
    // /campaigns went back to being its own route. There is no control on the
    // destination to flash, so this step joins "accounts" in navigating with
    // its plain step.href. The case is UPDATED, not deleted: silently losing
    // the CTA would look identical to silently losing the spotlight.
    mockHook.mockReturnValue({ roadmap, loading: false, reload: vi.fn() });
    render(<CreatorOnboardingRoadmapCard />);
    expect(screen.getByRole("link", { name: "Start" })).toHaveAttribute(
      "href",
      "/campaigns",
    );
    expect(screen.getByRole("link", { name: /Continue: Set up your campaign/ })).toHaveAttribute(
      "href",
      "/campaigns",
    );
  });

  it("'Connect posting source' CTA (as nextStep) spotlights the posting-source button on the Auto Poster", () => {
    const driveNext = {
      ...roadmap,
      nextStep: roadmap.steps[1], // drive
    };
    mockHook.mockReturnValue({ roadmap: driveNext, loading: false, reload: vi.fn() });
    render(<CreatorOnboardingRoadmapCard />);
    const expectedHref = "/posts/create?spotlight=connect-posting-source";
    expect(screen.getByRole("link", { name: "Start" })).toHaveAttribute("href", expectedHref);
    expect(screen.getByRole("link", { name: /Continue: Connect posting source/ })).toHaveAttribute(
      "href",
      expectedHref,
    );
  });

  it("'Connect your accounts' CTA (as nextStep) navigates PLAIN — no spotlight param (destination has 4 ambiguous connect buttons)", () => {
    const accountsNext = {
      ...roadmap,
      nextStep: roadmap.steps[2], // accounts
    };
    mockHook.mockReturnValue({ roadmap: accountsNext, loading: false, reload: vi.fn() });
    render(<CreatorOnboardingRoadmapCard />);
    expect(screen.getByRole("link", { name: "Start" })).toHaveAttribute("href", ACCOUNTS_SURFACE_PATH);
    expect(screen.getByRole("link", { name: /Continue: Connect your accounts/ })).toHaveAttribute(
      "href",
      ACCOUNTS_SURFACE_PATH,
    );
  });
});
