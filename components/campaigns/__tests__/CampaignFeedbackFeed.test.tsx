// @vitest-environment jsdom
/**
 * CampaignFeedbackFeed component tests.
 *
 * Covers:
 *  - feedback cards render the brand's reason, the creator's display name,
 *    the platform labels, the caption snippet, and the thumbnail
 *  - the empty state renders when the campaign has no feedback yet
 *  - nothing renders when the API refuses (non-member 403) or the fetch fails
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import { CampaignFeedbackFeed } from "@/components/campaigns/CampaignFeedbackFeed";
import type { CampaignFeedbackResponse } from "@/lib/campaigns/feedback/types";

// Cache the passthrough per tag — an uncached Proxy mock remounts subtrees on
// every render (see framer-motion mock remounts note).
vi.mock("framer-motion", () => {
  const React = require("react");
  const cache = new Map<string, unknown>();
  const passthrough = (tag: string) => {
    if (!cache.has(tag)) {
      cache.set(
        tag,
        React.forwardRef((props: Record<string, unknown>, _ref: unknown) => {
          const { initial, animate, exit, transition, ...rest } = props as Record<
            string,
            unknown
          >;
          return React.createElement(tag, rest);
        }),
      );
    }
    return cache.get(tag);
  };
  return {
    AnimatePresence: ({ children }: { children: React.ReactNode }) => children,
    motion: new Proxy({}, { get: (_t, tag: string) => passthrough(tag) }),
  };
});

const fetchMock = vi.fn();

function jsonRes(body: unknown, ok = true, status = 200) {
  return { ok, status, json: async () => body };
}

const TWO_ITEMS: CampaignFeedbackResponse = {
  items: [
    {
      postId: "post-1",
      caption: "My summer hook video",
      platforms: ["TIKTOK", "INSTAGRAM"],
      thumbnailUrl: "https://cdn.example/thumbs/post-1.jpg",
      reason: "Hook is too slow. Cut the first 3 seconds.",
      creatorName: "Jane Creator",
      decidedAt: "2026-06-02T08:30:00.000Z",
    },
    {
      postId: "post-2",
      caption: "",
      platforms: [],
      thumbnailUrl: null,
      reason: "Please add the brand hashtag.",
      creatorName: null,
      decidedAt: "2026-06-01T10:00:00.000Z",
    },
  ],
};

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
});
afterEach(() => vi.unstubAllGlobals());

describe("CampaignFeedbackFeed", () => {
  it("renders a card per feedback item with reason, creator, platforms, caption, thumbnail", async () => {
    fetchMock.mockResolvedValue(jsonRes(TWO_ITEMS));
    render(<CampaignFeedbackFeed campaignId="camp-1" />);

    await waitFor(() =>
      expect(screen.getAllByTestId("campaign-feedback-card")).toHaveLength(2),
    );
    expect(fetchMock).toHaveBeenCalledWith("/api/campaigns/camp-1/feedback");

    // Section header
    expect(screen.getByText("Brand feedback")).toBeInTheDocument();

    // Card 1 — full data
    expect(
      screen.getByText("Hook is too slow. Cut the first 3 seconds."),
    ).toBeInTheDocument();
    expect(screen.getByText("Jane Creator")).toBeInTheDocument();
    expect(screen.getByText("TikTok")).toBeInTheDocument();
    expect(screen.getByText("Instagram")).toBeInTheDocument();
    expect(screen.getByText("My summer hook video")).toBeInTheDocument();
    expect(screen.getByAltText("My summer hook video")).toHaveAttribute(
      "src",
      "https://cdn.example/thumbs/post-1.jpg",
    );

    // Card 2 — anonymous-name fallback, no thumbnail, still shows the reason
    expect(screen.getByText("Please add the brand hashtag.")).toBeInTheDocument();
    expect(screen.getByText("Creator")).toBeInTheDocument();

    // No empty state when there are items.
    expect(screen.queryByTestId("campaign-feedback-empty")).not.toBeInTheDocument();
  });

  it("renders the empty state when the campaign has no feedback yet", async () => {
    fetchMock.mockResolvedValue(jsonRes({ items: [] }));
    render(<CampaignFeedbackFeed campaignId="camp-1" />);

    await waitFor(() =>
      expect(screen.getByTestId("campaign-feedback-empty")).toBeInTheDocument(),
    );
    expect(screen.getByText(/no brand feedback yet/i)).toBeInTheDocument();
    expect(screen.queryAllByTestId("campaign-feedback-card")).toHaveLength(0);
  });

  it("shows 'Ripple team feedback' (not 'Brand feedback') for a NON-brand-sponsored campaign", async () => {
    // A community / own Ultra campaign: the VA (Ripple team) reviewed it, not a brand.
    fetchMock.mockResolvedValue(
      jsonRes({ ...TWO_ITEMS, isBrandSponsored: false }),
    );
    render(<CampaignFeedbackFeed campaignId="camp-1" />);

    await waitFor(() =>
      expect(screen.getByText("Ripple team feedback")).toBeInTheDocument(),
    );
    expect(screen.queryByText("Brand feedback")).not.toBeInTheDocument();
    // The reason still renders — only the attribution copy changed.
    expect(
      screen.getByText("Hook is too slow. Cut the first 3 seconds."),
    ).toBeInTheDocument();
  });

  it("brand-sponsored campaign (isBrandSponsored true) keeps 'Brand feedback'", async () => {
    fetchMock.mockResolvedValue(
      jsonRes({ ...TWO_ITEMS, isBrandSponsored: true }),
    );
    render(<CampaignFeedbackFeed campaignId="camp-1" />);

    await waitFor(() =>
      expect(screen.getByText("Brand feedback")).toBeInTheDocument(),
    );
    expect(screen.queryByText("Ripple team feedback")).not.toBeInTheDocument();
  });

  it("empty state uses Ripple copy for a non-brand-sponsored campaign", async () => {
    fetchMock.mockResolvedValue(jsonRes({ items: [], isBrandSponsored: false }));
    render(<CampaignFeedbackFeed campaignId="camp-1" />);

    await waitFor(() =>
      expect(screen.getByTestId("campaign-feedback-empty")).toBeInTheDocument(),
    );
    expect(screen.getByText(/no feedback yet/i)).toBeInTheDocument();
    expect(screen.queryByText(/no brand feedback yet/i)).not.toBeInTheDocument();
  });

  it("renders NOTHING when the API refuses (non-member 403)", async () => {
    fetchMock.mockResolvedValue(jsonRes({ error: "Forbidden" }, false, 403));
    const { container } = render(<CampaignFeedbackFeed campaignId="camp-1" />);
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    await waitFor(() => expect(container).toBeEmptyDOMElement());
  });

  it("renders NOTHING when the fetch fails outright", async () => {
    fetchMock.mockRejectedValue(new Error("network down"));
    const { container } = render(<CampaignFeedbackFeed campaignId="camp-1" />);
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    await waitFor(() => expect(container).toBeEmptyDOMElement());
  });
});
