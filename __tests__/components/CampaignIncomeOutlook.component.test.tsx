// @vitest-environment jsdom
/**
 * CampaignIncomeOutlook — the campaign page's display-only
 * Current / Projected / Realistic row (this-month scope).
 *
 * Locks the surface contract:
 *   1. Requests /api/finances with the campaignId AND the full-month
 *      projection params (projGranularity=month + projStart/projEnd).
 *   2. Renders the three server-computed numbers verbatim (no client math),
 *      including the "N posts max × $X" projection sub-label and the
 *      attainment percentage on Realistic.
 *   3. Honest fallback: null attainment renders "—" + "Not enough history
 *      yet" — never a fabricated dollar amount.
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
  attainment?: number | null;
  realistic?: number | null;
}) {
  fetchMock.mockResolvedValue({
    ok: true,
    json: async () => ({
      summary: { totalEarned: opts.current ?? 0 },
      projection: {
        granularity: "month",
        trailingPeriodCount: 3,
        byCampaign: [
          {
            campaignId: "camp-1",
            maxPosts: opts.maxPosts ?? 30,
            basePayPerPost: opts.basePayPerPost ?? 10,
            projected: opts.projected ?? 300,
            attainment: opts.attainment ?? null,
            realistic: opts.realistic ?? null,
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

  it("renders the three server numbers with the projection sub-label and attainment %", async () => {
    mockOutlookResponse({
      current: 120,
      projected: 300,
      maxPosts: 30,
      basePayPerPost: 10,
      attainment: 0.73,
      realistic: 219,
    });
    render(<CampaignIncomeOutlook campaignId="camp-1" />);

    expect(await screen.findByText("$120.00")).toBeTruthy(); // Current
    expect(screen.getByText("$300.00")).toBeTruthy(); // Projected
    expect(screen.getByText("$219.00")).toBeTruthy(); // Realistic
    expect(screen.getByText("30 posts max × $10.00")).toBeTruthy();
    expect(screen.getByText("73% of projection historically")).toBeTruthy();
    expect(screen.getByText("Display only")).toBeTruthy();
  });

  it("null attainment → '—' and 'Not enough history yet' (never a fake number)", async () => {
    mockOutlookResponse({
      current: 0,
      projected: 1500,
      maxPosts: 60,
      basePayPerPost: 25,
      attainment: null,
      realistic: null,
    });
    render(<CampaignIncomeOutlook campaignId="camp-1" />);

    expect(await screen.findByText("$1,500.00")).toBeTruthy();
    expect(screen.getByText("—")).toBeTruthy();
    expect(screen.getByText("Not enough history yet")).toBeTruthy();
  });

  it("shows an inline error when the fetch fails", async () => {
    fetchMock.mockResolvedValue({ ok: false, status: 500, json: async () => ({}) });
    render(<CampaignIncomeOutlook campaignId="camp-1" />);

    expect(
      await screen.findByText("Failed to load outlook (500)"),
    ).toBeTruthy();
  });
});
