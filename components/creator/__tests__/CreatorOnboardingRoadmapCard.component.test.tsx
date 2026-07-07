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
    { id: "accounts", title: "Connect your accounts", description: "d", href: "/accounts", completed: false, skipped: false },
  ],
  trail: [{ status: "upcoming" as const, completed: false }, { status: "upcoming" as const, completed: false }],
  done: 0,
  total: 2,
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
    expect(screen.getByRole("link", { name: "Start" })).toHaveAttribute("href", "/campaigns");
  });

  it("hides in compact mode when onboarding complete", () => {
    mockHook.mockReturnValue({
      roadmap: { ...roadmap, focusMode: false, done: 2, pct: 100, nextStep: null },
      loading: false,
      reload: vi.fn(),
    });
    const { container } = render(<CreatorOnboardingRoadmapCard compact />);
    expect(container.firstChild).toBeNull();
  });
});
