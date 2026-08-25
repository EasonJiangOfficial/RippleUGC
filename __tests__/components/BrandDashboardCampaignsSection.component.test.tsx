// @vitest-environment jsdom
/**
 * Brand analytics dashboard — Campaigns + Content sections, brand vs. community
 * variant.
 *
 * Regression guard for the user-reported bug: the brand dashboard was ported 1:1
 * from the COMMUNITY leader dashboard, so it rendered COMMUNITY-shaped campaign
 * cards that are wrong/empty for a brand (a brand has ONE campaign, not many, and
 * no "brands its members work with"):
 *   - "Campaign performance — Views per campaign across all members (top 8)"
 *   - "Creators per campaign — Distinct creators placed in each"
 *   - "Brand breakdown — Views by brand members work with"  (community-only)
 *   - "Campaign leaderboard — Ranked, re-sortable"          (community-only)
 *
 * The fix renders a brand variant that DROPS the two community-only cards, REWORDS
 * the kept cards for a single campaign ("Your creators", no "per campaign (top 8) /
 * across all members" language), and POPULATES them from the PlatformPost-backed
 * `campaigns.brandCampaign` bundle. The community variant must be byte-for-byte
 * unchanged. These tests lock all of that.
 *
 * recharts is stubbed (jsdom has no layout, so ResponsiveContainer renders nothing
 * meaningful) — we assert on the card titles/subtitles + the brand creator labels,
 * which are plain DOM regardless of the chart body.
 */
import React from "react";
import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent , within } from "@testing-library/react";

// recharts: stub the primitives these sections import to inert passthroughs so
// jsdom doesn't choke on SVG layout. We only assert on card chrome + labels.
vi.mock("recharts", () => {
  const Passthrough = ({ children }: { children?: React.ReactNode }) =>
    React.createElement("div", null, children);
  const names = [
    "ResponsiveContainer",
    "BarChart",
    "Bar",
    "XAxis",
    "YAxis",
    "CartesianGrid",
    "Tooltip",
    "Cell",
    "PieChart",
    "Pie",
    "AreaChart",
    "Area",
    "LineChart",
    "Line",
    "Legend",
  ];
  return Object.fromEntries(names.map((n) => [n, Passthrough]));
});

// framer-motion: render the underlying element, drop the animation props.
vi.mock("framer-motion", () => ({
  motion: new Proxy(
    {},
    {
      get:
        (_t, tag: string) =>
        ({
          children,
          ...rest
        }: {
          children?: React.ReactNode;
          [k: string]: unknown;
        }) => {
          // Strip framer-only props that React would warn about.
          const {
            initial: _i,
            animate: _a,
            transition: _tr,
            whileHover: _wh,
            whileTap: _wt,
            exit: _e,
            ...dom
          } = rest as Record<string, unknown>;
          return React.createElement(tag, dom, children);
        },
    },
  ),
}));

import { CampaignsSection } from "@/app/community/dashboard/charts/CampaignsSection";
import { ContentSection } from "@/app/community/dashboard/charts/ContentSection";
import type {
  CampaignsData,
  ContentData,
} from "@/lib/community/dashboard-types";

function communityCampaigns(): CampaignsData {
  return {
    performance: [
      { campaign: "Summer Drop", views: 5000, videos: 4, earnings: 600, creatorCount: 3 },
    ],
    creatorsPerCampaign: [{ campaign: "Summer Drop", creatorCount: 3 }],
    brands: [{ brand: "BrandX", views: 5000, earnings: 600, creatorCount: 3 }],
    leaderboard: [
      { rank: 1, campaign: "Summer Drop", views: 5000, earnings: 600, videos: 4 },
    ],
  };
}

function brandCampaigns(): CampaignsData {
  return {
    // The community-shaped lanes are EMPTY for a brand (ScheduledPost lane) …
    performance: [],
    creatorsPerCampaign: [],
    brands: [],
    leaderboard: [],
    // … but the PlatformPost-backed single-campaign bundle is populated.
    brandCampaign: {
      campaignName: "Axle Spring Launch",
      totalViews: 3800,
      totalVideos: 3,
      byCreator: [
        { creatorId: "c-a", name: "Alice", image: null, views: 3500, videos: 2, earnings: 300 },
        { creatorId: "c-b", name: "Bob", image: null, views: 300, videos: 1, earnings: 50 },
      ],
    },
  };
}

function content(): ContentData {
  return {
    topVideos: [],
    platformViews: [
      { platform: "INSTAGRAM", views: 1000, videos: 2, pct: 50 },
      { platform: "TIKTOK", views: 800, videos: 1, pct: 40 },
      { platform: "YOUTUBE", views: 200, videos: 1, pct: 10 },
    ],
    viewDistribution: [{ label: "1K–10K", min: 1000, max: 10000, count: 2 }],
    platformVideos: [
      { platform: "INSTAGRAM", videos: 2, pct: 50 },
      { platform: "TIKTOK", videos: 1, pct: 25 },
      { platform: "YOUTUBE", videos: 1, pct: 25 },
    ],
    totalVideosDeduped: 4,
  };
}

describe("CampaignsSection · brand variant", () => {
  it("DROPS the two community-only cards (Brand breakdown + Campaign leaderboard)", () => {
    render(<CampaignsSection campaigns={brandCampaigns()} variant="brand" />);
    // Community-only cards are gone.
    expect(screen.queryByText("Brand breakdown")).toBeNull();
    expect(screen.queryByText("UGC Deal leaderboard")).toBeNull();
    expect(screen.queryByText("Views by brand members work with")).toBeNull();
    expect(screen.queryByText("Ranked, re-sortable")).toBeNull();
  });

  it("REWORDS the kept cards for a single campaign (no 'across all members / top 8' language)", () => {
    render(<CampaignsSection campaigns={brandCampaigns()} variant="brand" />);
    // Kept + reworded.
    expect(screen.getByText("UGC Deal performance")).toBeInTheDocument();
    expect(screen.getByText("Your creators")).toBeInTheDocument();
    // The single-campaign name appears in the lead subtitle.
    expect(
      screen.getByText(/Views by creator · Axle Spring Launch/),
    ).toBeInTheDocument();
    // The community framing must NOT appear.
    expect(
      screen.queryByText("Views per UGC deal across all members (top 8)"),
    ).toBeNull();
    expect(screen.queryByText("Distinct creators placed in each")).toBeNull();
    expect(screen.queryByText("Creators per UGC deal")).toBeNull();
  });

  it("POPULATES the kept cards from the PlatformPost-backed bundle (real creator names, not empty)", () => {
    render(<CampaignsSection campaigns={brandCampaigns()} variant="brand" />);
    // Creator names from brandCampaign.byCreator render (the data loaded).
    expect(screen.getAllByText("Alice").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Bob").length).toBeGreaterThan(0);
    // The community empty-state copy is absent (it's not empty).
    expect(screen.queryByText("No UGC deal activity yet")).toBeNull();
    expect(screen.queryByText("No creators yet")).toBeNull();
  });

  it("shows the brand empty-state when the brand has no campaign activity", () => {
    const empty: CampaignsData = {
      performance: [],
      creatorsPerCampaign: [],
      brands: [],
      leaderboard: [],
      brandCampaign: {
        campaignName: "Axle Spring Launch",
        totalViews: 0,
        totalVideos: 0,
        byCreator: [],
      },
    };
    render(<CampaignsSection campaigns={empty} variant="brand" />);
    expect(screen.getByText("No UGC deal activity yet")).toBeInTheDocument();
    expect(screen.getByText("No creators yet")).toBeInTheDocument();
    // Still no community-only cards.
    expect(screen.queryByText("Brand breakdown")).toBeNull();
    expect(screen.queryByText("UGC Deal leaderboard")).toBeNull();
  });
});

describe("CampaignsSection · community variant is UNCHANGED", () => {
  it("renders the remaining community cards with their original copy (default variant)", () => {
    render(<CampaignsSection campaigns={communityCampaigns()} />);
    // Campaign performance, Creators per campaign + Campaign leaderboard remain
    // with their exact subtitles.
    expect(screen.getByText("UGC Deal performance")).toBeInTheDocument();
    expect(
      screen.getByText("Views per UGC deal across all members (top 8)"),
    ).toBeInTheDocument();
    expect(screen.getByText("Creators per UGC deal")).toBeInTheDocument();
    expect(screen.getByText("Distinct creators placed in each")).toBeInTheDocument();
    expect(screen.getByText("UGC Deal leaderboard")).toBeInTheDocument();
    expect(screen.getByText("Ranked, re-sortable")).toBeInTheDocument();
    // The Brand-breakdown card was removed (its slot reflowed away) — gone from
    // the community variant too, not just the brand variant.
    expect(screen.queryByText("Brand breakdown")).toBeNull();
    expect(screen.queryByText("Views by brand members work with")).toBeNull();
    // The brand-only "Your creators" card is NOT present on community.
    expect(screen.queryByText("Your creators")).toBeNull();
  });
});

describe("ContentSection · videos-per-platform tile", () => {
  it("brand variant renders the videos-by-platform COUNT tile", () => {
    render(<ContentSection content={content()} variant="brand" />);
    expect(
      within(screen.getByRole("group", { name: "Platform mix" })).getByRole("button", { name: "Videos" }),
    ).toBeInTheDocument();
    fireEvent.click(
      within(screen.getByRole("group", { name: "Platform mix" })).getByRole("button", { name: "Videos" }),
    );
    expect(screen.getByText("Videos by platform")).toBeInTheDocument();
    expect(screen.getByText("Posts published per platform")).toBeInTheDocument();
  });

  it("community variant does NOT render the videos-per-platform tile (copy unchanged)", () => {
    render(<ContentSection content={content()} />);
    expect(screen.queryByText("Videos by platform")).toBeNull();
    // The original views donut + histogram are still present.
    expect(screen.getByText("Views by platform")).toBeInTheDocument();
    expect(screen.getByText("View distribution")).toBeInTheDocument();
  });
});
