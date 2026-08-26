// @vitest-environment jsdom
/**
 * "Videos by platform" — the donut's centre must be the denominator its own
 * slices' percentages were computed against.
 *
 * `buildPublicPlatformVideos` counts POSTS per platform: a video cross-posted
 * to Instagram and TikTok contributes one unit to each slice, and its `pct` is
 * taken over that per-platform SUM. The centre used to read
 * `charts.uniqueVideoCount`, which dedupes cross-posts GLOBALLY. Paired, a
 * creator with 10 cross-posted videos saw slices of 10 and 10, each labelled
 * "50%", around a centre reading 10 — a chart contradicting itself on a public
 * page a brand is looking at.
 *
 * The card's own subtitle already says "Posts published per platform", and the
 * "Views by platform" donut one card over already centres the sum of its own
 * slices. This test pins that the videos donut now matches both. The deduped
 * video count is not lost — it is the KPI strip's `videoCount`.
 */
import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { PortfolioAnalyticsCharts } from "@/components/marketplace/PortfolioAnalyticsCharts";

// ResponsiveContainer measures a real box; jsdom reports 0 and recharts warns.
// The centre value and legend are plain DOM outside the SVG, which is what
// this test reads.
vi.mock("recharts", async () => {
  const actual = await vi.importActual<typeof import("recharts")>("recharts");
  return {
    ...actual,
    ResponsiveContainer: ({ children }: { children: React.ReactNode }) => (
      <div style={{ width: 400, height: 300 }}>{children}</div>
    ),
  };
});

/** 10 videos, every one cross-posted to Instagram AND TikTok. */
const CROSS_POSTED = {
  viewsSeries: [],
  platformViews: [
    { platform: "INSTAGRAM" as const, value: 500, pct: 50 },
    { platform: "TIKTOK" as const, value: 500, pct: 50 },
    { platform: "YOUTUBE" as const, value: 0, pct: 0 },
    { platform: "FACEBOOK" as const, value: 0, pct: 0 },
  ],
  platformVideos: [
    { platform: "INSTAGRAM" as const, value: 10, pct: 50 },
    { platform: "TIKTOK" as const, value: 10, pct: 50 },
    { platform: "YOUTUBE" as const, value: 0, pct: 0 },
    { platform: "FACEBOOK" as const, value: 0, pct: 0 },
  ],
  viewDistribution: [],
  dealViews: { deals: [], series: [] },
  engagementSeries: [],
  totalLikes: 0,
  totalComments: 0,
  analyticsPosts: [],
  // The globally-deduped count — 10 real videos.
  videoCount: 10,
};

/**
 * The ChartCard whose heading is `title` — walk up until the subtree also
 * holds the donut's centre overlay, which is a sibling of the chart, not of
 * the heading.
 */
function chartCard(title: string): HTMLElement {
  let node: HTMLElement | null = screen.getByText(title);
  while (node && !node.className.includes("space-y-4")) {
    if (node.querySelector(".nums")) return node;
    node = node.parentElement;
  }
  throw new Error(`no chart card found for ${title}`);
}

describe("Videos by platform donut", () => {
  it("centres the sum of its own slices, not the deduped video count", () => {
    render(<PortfolioAnalyticsCharts profile={CROSS_POSTED} />);

    const card = chartCard("Videos by platform");

    // 10 + 10 = 20 posts, which is what the two "50%" slices are halves of.
    expect(card.textContent).toContain("20");
    expect(card.textContent).toContain("total posts");
    // The literal defect: a centre of 10 under two 50% slices summing to 20.
    expect(card.textContent).not.toContain("total videos");
  });

  it("leaves the views donut centred on ITS slice sum (unchanged)", () => {
    render(<PortfolioAnalyticsCharts profile={CROSS_POSTED} />);
    const card = chartCard("Views by platform");
    expect(card.textContent).toContain("1.0K"); // 500 + 500
    expect(card.textContent).toContain("total views");
  });
});
