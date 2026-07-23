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

const mockHook = useCreatorOnboardingRoadmap as unknown as ReturnType<typeof vi.fn>;

const roadmap = {
  steps: [
    { id: "campaign", title: "Set up your campaign", description: "d", href: "/campaigns", completed: false, skipped: false },
    { id: "drive", title: "Connect posting source", description: "d", href: "/posts/create", completed: false, skipped: false },
    { id: "accounts", title: "Connect your accounts", description: "d", href: "/accounts", completed: false, skipped: false },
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

  it("hides in compact mode when onboarding complete", () => {
    mockHook.mockReturnValue({
      roadmap: { ...roadmap, focusMode: false, done: 3, pct: 100, nextStep: null },
      loading: false,
      reload: vi.fn(),
    });
    const { container } = render(<CreatorOnboardingRoadmapCard compact />);
    expect(container.firstChild).toBeNull();
  });

  it("says 'Connect posting source', never 'Connect Google Drive', anywhere in the checklist", () => {
    mockHook.mockReturnValue({ roadmap, loading: false, reload: vi.fn() });
    const { container } = render(<CreatorOnboardingRoadmapCard />);
    expect(screen.getByText("Connect posting source")).toBeInTheDocument();
    expect(container.textContent).not.toContain("Connect Google Drive");
  });

  it("'Set up your campaign' (the nextStep) Start/Continue CTAs land on the Auto Poster's Campaigns tab with a spotlight param on the campaign tab", () => {
    mockHook.mockReturnValue({ roadmap, loading: false, reload: vi.fn() });
    render(<CreatorOnboardingRoadmapCard />);
    const expectedHref = "/posts/create?tab=campaigns&spotlight=campaign-tab";
    expect(screen.getByRole("link", { name: "Start" })).toHaveAttribute("href", expectedHref);
    expect(screen.getByRole("link", { name: /Continue: Set up your campaign/ })).toHaveAttribute(
      "href",
      expectedHref,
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
    expect(screen.getByRole("link", { name: "Start" })).toHaveAttribute("href", "/accounts");
    expect(screen.getByRole("link", { name: /Continue: Connect your accounts/ })).toHaveAttribute(
      "href",
      "/accounts",
    );
  });
});
