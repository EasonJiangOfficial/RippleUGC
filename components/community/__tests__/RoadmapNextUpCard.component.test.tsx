// @vitest-environment jsdom
/**
 * 2026-07-22 dual-roadmap fix: RoadmapNextUpCard had zero dedicated coverage
 * before this change (only exercised indirectly, mocked out, from
 * CreatorWorkspaceHub.component.test.tsx). This file pins its actual
 * multi-community behavior — a creator in N communities with a published
 * roadmap must see N cards, one per community, clearly labeled by
 * community name so "both roadmaps" generalizes correctly to "all
 * applicable roadmaps".
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import { RoadmapNextUpCard } from "../RoadmapNextUpCard";
import { roadmapCardDismissKey } from "@/lib/community/roadmap-card-dismiss";

vi.mock("../RoadmapJourneyTrack", () => ({
  RoadmapJourneyTrack: () => <div data-testid="journey-track" />,
}));

const summary = (communityId: string, communityName: string, title = "Onboarding") => ({
  communityId,
  communityName,
  title,
  total: 3,
  done: 1,
  pct: 33,
  trail: [
    { status: "done", completed: true },
    { status: "overdue", completed: false },
    { status: "upcoming", completed: false },
  ],
  nextSteps: [
    {
      id: "s2",
      title: "Step two",
      kind: "TODO",
      status: "overdue",
      startDate: null,
      dueDate: "2026-07-20T00:00:00.000Z",
    },
  ],
});

describe("RoadmapNextUpCard", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    window.localStorage.clear();
  });

  it("self-hides when the creator has no community roadmap (loading resolves to empty)", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({ ok: true, json: async () => ({ summaries: [] }) })) as unknown as typeof fetch,
    );
    const { container } = render(<RoadmapNextUpCard />);
    await waitFor(() => expect(container).toBeEmptyDOMElement());
  });

  it("shows one card for a single community", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: true,
        json: async () => ({ summaries: [summary("c1", "Alpha Creators")] }),
      })) as unknown as typeof fetch,
    );
    render(<RoadmapNextUpCard />);
    await waitFor(() => {
      expect(screen.getByText(/Alpha Creators/)).toBeInTheDocument();
    });
    expect(screen.getAllByText("Onboarding").length).toBe(1);
  });

  // The exact "both/multiple roadmaps" requirement: a creator in >1
  // community, each with a published roadmap, sees a card for EVERY one —
  // not just the first.
  it("shows one card PER community when the creator belongs to multiple (all applicable roadmaps, not just one)", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: true,
        json: async () => ({
          summaries: [
            summary("c1", "Alpha Creators", "Alpha Onboarding"),
            summary("c2", "Beta Creators", "Beta Onboarding"),
          ],
        }),
      })) as unknown as typeof fetch,
    );
    render(<RoadmapNextUpCard />);
    await waitFor(() => {
      expect(screen.getByText(/Alpha Creators/)).toBeInTheDocument();
    });
    // Both communities' names are shown, clearly attributing each card.
    expect(screen.getByText(/Alpha Creators/)).toBeInTheDocument();
    expect(screen.getByText(/Beta Creators/)).toBeInTheDocument();
    expect(screen.getByText("Alpha Onboarding")).toBeInTheDocument();
    expect(screen.getByText("Beta Onboarding")).toBeInTheDocument();
  });

  it("a dismissed community's card is hidden while the other community's card stays visible", async () => {
    window.localStorage.setItem(roadmapCardDismissKey("c1"), "1");
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: true,
        json: async () => ({
          summaries: [
            summary("c1", "Alpha Creators", "Alpha Onboarding"),
            summary("c2", "Beta Creators", "Beta Onboarding"),
          ],
        }),
      })) as unknown as typeof fetch,
    );
    render(<RoadmapNextUpCard />);
    await waitFor(() => {
      expect(screen.getByText(/Beta Creators/)).toBeInTheDocument();
    });
    expect(screen.queryByText(/Alpha Creators/)).not.toBeInTheDocument();
  });
});
