// @vitest-environment jsdom
/**
 * CampaignLeaderboard — detailed-mode money-column visibility.
 *
 * GET /api/campaigns/[id]/program-leaderboard omits `totalPaid` entirely
 * (key absent, not zeroed) for non-leadership viewers (ordinary roster
 * members and EDITOR/HEAD_EDITOR/VA team roles) — only the brand
 * OWNER/MANAGER receive it. This suite pins that the "detailed" creator
 * row/header:
 *   - renders the Total Paid column + values for a leadership (money) view
 *   - HIDES the Total Paid column (header included) and never renders NaN/
 *     undefined for a member view whose entries lack the `totalPaid` key
 */
import { createElement } from "react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor, cleanup } from "@testing-library/react";
import { CampaignLeaderboard } from "@/components/campaigns/CampaignLeaderboard";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), prefetch: vi.fn(), replace: vi.fn() }),
}));

vi.mock("framer-motion", () => {
  const passthrough =
    (tag: string) =>
    (props: Record<string, unknown>) => {
      const {
        children,
        initial: _i,
        animate: _a,
        exit: _e,
        transition: _t,
        ...rest
      } = props;
      return createElement(tag, rest, children as React.ReactNode);
    };
  return {
    motion: new Proxy({} as Record<string, unknown>, {
      get: (_t, tag: string) => passthrough(tag),
    }),
  };
});

afterEach(() => {
  vi.unstubAllGlobals();
  cleanup();
});

const LEADER_ROW = {
  rank: 1,
  creatorId: "creator-leader-view",
  name: "Acme Creator",
  image: null,
  videoCount: 4,
  totalViews: 12000,
  totalPaid: 481.5,
  joinedAt: "2026-01-01T00:00:00.000Z",
  handles: [{ platform: "TIKTOK", username: "acmecreator" }],
  accountCount: 1,
};

// Non-leadership entries from the API OMIT the `totalPaid` key entirely.
const MEMBER_ROW = {
  rank: 1,
  creatorId: "creator-member-view",
  name: "Acme Creator",
  image: null,
  videoCount: 4,
  totalViews: 12000,
  joinedAt: "2026-01-01T00:00:00.000Z",
  handles: [{ platform: "TIKTOK", username: "acmecreator" }],
  accountCount: 1,
};

function stubFetch(rows: unknown[]) {
  const mock = vi.fn(async () => ({
    ok: true,
    json: async () => rows,
  }));
  vi.stubGlobal("fetch", mock);
  return mock;
}

describe("CampaignLeaderboard — detailed mode money-column visibility", () => {
  it("leader data: renders the Total Paid column header and each row's amount", async () => {
    stubFetch([LEADER_ROW]);
    render(
      <CampaignLeaderboard
        campaignId="camp_1"
        creatorRowDetail="detailed"
      />,
    );

    await waitFor(() =>
      expect(screen.getByText("Acme Creator")).toBeInTheDocument(),
    );

    expect(screen.getByText("Total Paid")).toBeInTheDocument();
    expect(screen.getByText("$481.50")).toBeInTheDocument();
  });

  it("member data (entries without totalPaid): hides the Total Paid column and never renders NaN/undefined", async () => {
    stubFetch([MEMBER_ROW]);
    render(
      <CampaignLeaderboard
        campaignId="camp_1"
        creatorRowDetail="detailed"
      />,
    );

    await waitFor(() =>
      expect(screen.getByText("Acme Creator")).toBeInTheDocument(),
    );

    expect(screen.queryByText("Total Paid")).not.toBeInTheDocument();
    expect(screen.queryByText(/NaN/)).not.toBeInTheDocument();
    expect(screen.queryByText(/undefined/)).not.toBeInTheDocument();
    expect(screen.queryByText(/^\$/)).not.toBeInTheDocument();
  });

  it("compact mode (default) never renders money regardless of totalPaid presence", async () => {
    stubFetch([LEADER_ROW]);
    render(<CampaignLeaderboard campaignId="camp_1" />);

    await waitFor(() =>
      expect(screen.getByText("Acme Creator")).toBeInTheDocument(),
    );

    expect(screen.queryByText("Total Paid")).not.toBeInTheDocument();
    expect(screen.queryByText("$481.50")).not.toBeInTheDocument();
  });
});
