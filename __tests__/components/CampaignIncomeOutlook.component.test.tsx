// @vitest-environment jsdom
/**
 * CampaignIncomeOutlook — the campaign page's display-only
 * Current / Projected row (this-month scope).
 *
 * Locks the surface contract:
 *   1. Requests /api/finances with the campaignId AND the full-month
 *      projection params (projGranularity=month + projStart/projEnd).
 *   2. Renders the two server-computed numbers verbatim (no client math),
 *      including the "N posts max × $X" projection sub-label.
 *   3. No Realistic column anywhere (the lens was removed product-wide).
 *   4. A failed fetch shows an inline error, not a crash or fake zeros.
 */
import React from "react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import { CampaignIncomeOutlook } from "@/components/creator/CampaignIncomeOutlook";

const fetchMock = vi.fn();

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

function mockOutlookResponse(opts: {
  current?: number;
  projected?: number;
  maxPosts?: number;
  basePayPerPost?: number | null;
}) {
  fetchMock.mockResolvedValue({
    ok: true,
    json: async () => ({
      summary: { totalEarned: opts.current ?? 0 },
      projection: {
        granularity: "month",
        buckets: [],
        byCampaign: [
          {
            campaignId: "camp-1",
            maxPosts: opts.maxPosts ?? 30,
            // `?? 10` would coerce an EXPLICIT null (no base pay) into $10.
            basePayPerPost:
              opts.basePayPerPost === undefined ? 10 : opts.basePayPerPost,
            projected: opts.projected ?? 300,
          },
        ],
      },
    }),
  });
}

describe("CampaignIncomeOutlook", () => {
  it("requests the campaign-scoped full-month projection", async () => {
    mockOutlookResponse({});
    render(<CampaignIncomeOutlook campaignId="camp-1" />);

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    const url = new URL(`http://localhost${fetchMock.mock.calls[0][0]}`);
    expect(url.pathname).toBe("/api/finances");
    expect(url.searchParams.get("campaignId")).toBe("camp-1");
    expect(url.searchParams.get("projGranularity")).toBe("month");
    // Current and projection share the SAME full-month window.
    expect(url.searchParams.get("start")).toBe(url.searchParams.get("projStart"));
    expect(url.searchParams.get("end")).toBe(url.searchParams.get("projEnd"));
    expect(url.searchParams.get("projStart")).toBeTruthy();
    expect(url.searchParams.get("projEnd")).toBeTruthy();
  });

  it("renders the two server numbers with the projection sub-label", async () => {
    mockOutlookResponse({
      current: 120,
      projected: 300,
      maxPosts: 30,
      basePayPerPost: 10,
    });
    render(<CampaignIncomeOutlook campaignId="camp-1" />);

    expect(await screen.findByText("$120.00")).toBeTruthy(); // Current
    expect(screen.getByText("$300.00")).toBeTruthy(); // Projected
    expect(screen.getByText("30 posts max × $10.00")).toBeTruthy();
    expect(screen.getByText("Display only")).toBeTruthy();
  });

  it("shows no Realistic column (the lens was removed)", async () => {
    mockOutlookResponse({ current: 50, projected: 500 });
    render(<CampaignIncomeOutlook campaignId="camp-1" />);

    await screen.findByText("$50.00");
    expect(screen.queryByText("Realistic")).toBeNull();
    expect(screen.queryByText(/of projection historically/)).toBeNull();
    expect(screen.queryByText("Not enough history yet")).toBeNull();
  });

  it("null base pay omits the '× $X' suffix but keeps the max-posts label", async () => {
    mockOutlookResponse({
      current: 0,
      projected: 0,
      maxPosts: 12,
      basePayPerPost: null,
    });
    render(<CampaignIncomeOutlook campaignId="camp-1" />);

    expect(await screen.findByText("12 posts max")).toBeTruthy();
  });

  it("shows an inline error when the fetch fails", async () => {
    fetchMock.mockResolvedValue({ ok: false, status: 500, json: async () => ({}) });
    render(<CampaignIncomeOutlook campaignId="camp-1" />);

    expect(
      await screen.findByText("Failed to load outlook (500)"),
    ).toBeTruthy();
  });
});
