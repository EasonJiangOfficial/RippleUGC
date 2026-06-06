// @vitest-environment jsdom
/**
 * InspirationSection must NOT fetch /api/campaigns/<id>/inspiration with an
 * empty campaignId. Repro: the Post Planner slideout renders the "Video
 * Inspiration" panel before a campaign is picked; an empty id produced
 * /api/campaigns//inspiration → 404 → the misleading "Failed to load
 * inspiration sources" / "Network error" the user saw. The guard short-circuits
 * the fetch (the slideout also hides the panel until a campaign is selected).
 */
import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";

vi.mock("framer-motion", async () => {
  const ReactMod = await import("react");
  return {
    motion: new Proxy(
      {},
      {
        get:
          () =>
          ({ children }: Record<string, unknown>) =>
            ReactMod.createElement("div", {}, children as React.ReactNode),
      },
    ),
    AnimatePresence: ({ children }: { children: React.ReactNode }) => children,
  };
});
// Stub the card so its own thumbnail fetch doesn't run.
vi.mock("@/components/campaigns/InspirationCard", () => ({
  InspirationCard: () => null,
}));

import { InspirationSection } from "@/components/campaigns/InspirationSection";

const fetchMock = vi.fn();

beforeEach(() => {
  vi.clearAllMocks();
  global.fetch = fetchMock as unknown as typeof fetch;
  fetchMock.mockResolvedValue({
    ok: true,
    json: async () => ({ sources: [] }),
  });
});

describe("InspirationSection — empty-campaign guard", () => {
  it("does NOT fetch inspiration sources when campaignId is empty", async () => {
    render(<InspirationSection campaignId="" />);
    // Give effects a tick to run.
    await waitFor(() => {
      expect(screen.getByText("Video Inspiration")).toBeTruthy();
    });
    // The bug: this would have hit /api/campaigns//inspiration.
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("fetches the campaign's sources when a real campaignId is provided", async () => {
    render(<InspirationSection campaignId="camp_1" />);
    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith("/api/campaigns/camp_1/inspiration");
    });
  });
});
