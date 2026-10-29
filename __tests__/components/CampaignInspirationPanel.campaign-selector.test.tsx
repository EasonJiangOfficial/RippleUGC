// @vitest-environment jsdom
/**
 * Video Inspiration top dropdown lists the creator's CAMPAIGNS, not
 * communities / "UGC Program". Selecting campaign A scopes tracked /
 * same-campaign creators to A — community-only members stay out.
 */
import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor, fireEvent } from "@testing-library/react";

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

vi.mock("@/components/campaigns/InspirationCard", () => ({
  InspirationCard: ({ caption }: { caption?: string | null }) => (
    <div data-testid="insp-card">{caption ?? "card"}</div>
  ),
}));

import { CampaignInspirationPanel } from "@/components/inspiration/CampaignInspirationPanel";

const fetchMock = vi.fn();

const CAMPAIGN_A = {
  id: "camp-a",
  name: "Summer drops",
  brand: null,
};
const CAMPAIGN_B = {
  id: "camp-b",
  name: "Gym reels",
  brand: { orgType: "BRAND" },
};
const COMMUNITY_PROGRAM = {
  id: "camp-community",
  name: "Creator Catalyst UGC Program",
  brand: { id: "community-org-1", orgType: "COMMUNITY" },
};

function video(id: string, caption: string) {
  return {
    id,
    platformVideoId: id,
    caption,
    thumbnailUrl: null,
    postUrl: `https://x/${id}`,
    viewCount: 10,
    likeCount: 1,
    commentCount: 0,
    postedAt: "2026-07-01T00:00:00Z",
    transcript: null,
  };
}

function source(id: string, username: string, caption: string) {
  return {
    id,
    origin: "CAMPAIGN",
    platform: "TIKTOK",
    username,
    popularNicheId: null,
    lastScrapedAt: "2026-07-01T00:00:00Z",
    scrapeError: null,
    videos: [video(id, caption)],
  };
}

const A_SOURCES = [source("src-a", "alice_on_a", "campaign A video")];
const B_SOURCES = [source("src-b", "bob_on_b", "campaign B video")];
const COMMUNITY_SOURCES = [
  source("src-comm", "community_only_member", "community-only video"),
];

function jsonOk(body: unknown) {
  return Promise.resolve({ ok: true, json: async () => body });
}

beforeEach(() => {
  vi.clearAllMocks();
  fetchMock.mockImplementation((input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes("/api/campaigns/camp-a/inspiration")) {
      return jsonOk({ sources: A_SOURCES, campaignNicheId: null });
    }
    if (url.includes("/api/campaigns/camp-b/inspiration")) {
      return jsonOk({ sources: B_SOURCES, campaignNicheId: null });
    }
    if (url.includes("/api/campaigns/camp-community/inspiration")) {
      return jsonOk({ sources: COMMUNITY_SOURCES, campaignNicheId: null });
    }
    if (url.includes("/api/campaigns?excludeCommunities=1")) {
      return jsonOk([CAMPAIGN_A, CAMPAIGN_B]);
    }
    if (url === "/api/campaigns" || url.endsWith("/api/campaigns")) {
      // Unfiltered list — community first. If the panel forgets
      // excludeCommunities AND the client filter, this would become the
      // default selection and community-only members would leak in.
      return jsonOk([COMMUNITY_PROGRAM, CAMPAIGN_A, CAMPAIGN_B]);
    }
    return jsonOk({});
  });
  global.fetch = fetchMock as unknown as typeof fetch;
});

function campaignSelect(): HTMLElement {
  return screen.getByLabelText("Choose UGC deal");
}

describe("CampaignInspirationPanel campaign selector", () => {
  it("fetches campaigns with excludeCommunities=1 (not programs / communities)", async () => {
    render(<CampaignInspirationPanel />);
    await waitFor(() => {
      expect(screen.getByLabelText("Choose UGC deal")).toBeInTheDocument();
    });
    const campaignListCalls = fetchMock.mock.calls
      .map((c) => String(c[0]))
      .filter((u) => u.includes("/api/campaigns") && !u.includes("/inspiration"));
    expect(campaignListCalls).toEqual(["/api/campaigns?excludeCommunities=1"]);
    expect(campaignListCalls).not.toContain("/api/campaigns");
  });

  it("lists campaign names/ids — not the community UGC Program", async () => {
    render(<CampaignInspirationPanel />);
    await waitFor(() => {
      expect(screen.getByLabelText("Choose UGC deal")).toBeInTheDocument();
    });
    // The app's Radix Select: open it and read the options it offers.
    fireEvent.click(campaignSelect());
    const options = await screen.findAllByRole("option");
    const labels = options.map((o) => o.textContent);
    expect(labels).toEqual(["Summer drops", "Gym reels"]);
    expect(labels).not.toContain("Creator Catalyst UGC Program");
    // Picking the second really selects camp-b (the value behind the label).
    fireEvent.click(options[1]);
    await waitFor(() =>
      expect(fetchMock.mock.calls.map((c) => String(c[0]))).toContain(
        "/api/campaigns/camp-b/inspiration",
      ),
    );
    expect(fetchMock.mock.calls.map((c) => String(c[0]))).not.toContain(
      "/api/campaigns/camp-community/inspiration",
    );
  });

  it("selecting campaign A scopes same-campaign creators to A, not community-only members", async () => {
    render(<CampaignInspirationPanel />);
    await waitFor(() => {
      expect(screen.getByText("campaign A video")).toBeInTheDocument();
    });
    expect(screen.getByText("@alice_on_a")).toBeInTheDocument();
    expect(screen.queryByText("@community_only_member")).not.toBeInTheDocument();
    expect(screen.queryByText("community-only video")).not.toBeInTheDocument();
    expect(screen.getByText("Same-UGC Deal Creators")).toBeInTheDocument();

    const inspirationUrls = fetchMock.mock.calls
      .map((c) => String(c[0]))
      .filter((u) => u.includes("/inspiration"));
    expect(inspirationUrls).toContain("/api/campaigns/camp-a/inspiration");
    expect(inspirationUrls).not.toContain(
      "/api/campaigns/camp-community/inspiration",
    );
  });

  it("switching to campaign B does not keep campaign A or community members in scope", async () => {
    render(<CampaignInspirationPanel />);
    await waitFor(() => {
      expect(screen.getByText("@alice_on_a")).toBeInTheDocument();
    });
    fireEvent.click(campaignSelect());
    fireEvent.click(await screen.findByRole("option", { name: "Gym reels" }));
    await waitFor(() => {
      expect(screen.getByText("@bob_on_b")).toBeInTheDocument();
    });
    expect(screen.queryByText("@alice_on_a")).not.toBeInTheDocument();
    expect(screen.queryByText("@community_only_member")).not.toBeInTheDocument();
    expect(fetchMock.mock.calls.map((c) => String(c[0]))).toContain(
      "/api/campaigns/camp-b/inspiration",
    );
  });

  it("empty state is No campaigns yet + create campaign, not a community picker", async () => {
    fetchMock.mockImplementation((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api/campaigns?excludeCommunities=1")) {
        return jsonOk([]);
      }
      return jsonOk({});
    });
    render(<CampaignInspirationPanel />);
    await waitFor(() => {
      expect(screen.getByText("No UGC deals yet")).toBeInTheDocument();
    });
    const create = screen.getByRole("link", { name: "Create UGC deal" });
    expect(create).toHaveAttribute("href", "/campaigns/new");
    expect(screen.queryByLabelText("Choose UGC deal")).not.toBeInTheDocument();
    expect(
      screen.queryByText("Creator Catalyst UGC Program"),
    ).not.toBeInTheDocument();
  });
});
