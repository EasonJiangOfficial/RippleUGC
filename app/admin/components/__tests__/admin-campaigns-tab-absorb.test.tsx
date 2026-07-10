// @vitest-environment jsdom
/**
 * "Absorb into brand" — a STANDALONE master's expanded editor gets a target
 * selector (brand-linked masters) + an Absorb action (owner directive
 * 2026-07-10: "if I merge a brand one with an open one it just combines into
 * that brand one... the creator shouldnt have to request permission to join").
 *
 * This pins the UI wiring only: the action fires POST
 * /api/admin/campaigns/[id]/absorb with the chosen target, and the response
 * summary renders. The route's re-point/archive semantics are covered by the
 * route test.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor, fireEvent } from "@testing-library/react";

import AdminCampaignsTab from "@/app/admin/components/AdminCampaignsTab";

const fetchMock = vi.fn();

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

const STANDALONE = {
  id: "src-1",
  brandId: null,
  brandLabel: "Standalone",
  orgType: "NONE",
  name: "Axle",
  description: null,
  color: "#6366f1",
  logo: null,
  isJoinable: true,
  niche: null,
  creatorCount: 2,
  createdAt: "2026-07-01T00:00:00.000Z",
};
const BRAND_MASTER = {
  id: "tgt-1",
  brandId: "brand-1",
  brandLabel: "Axle Co",
  orgType: "STANDARD",
  name: "Axle Platform",
  description: null,
  color: "#6366f1",
  logo: null,
  isJoinable: false,
  niche: null,
  creatorCount: 11,
  createdAt: "2026-07-01T00:00:00.000Z",
};

const MASTER_DETAIL = {
  master: {
    paymentPerVideo: null,
    basePayMinViews: 0,
    viewBonusMode: "REPLACE",
    viewBonuses: null,
    cpmRate: null,
    cpmViewUnit: 1000,
    cpmCapViews: null,
    dailyVideos: null,
    defaultHashtags: null,
    postIntervalMin: null,
    brandContactNote: null,
    isBrandSponsored: false,
  },
  groupPay: null,
  groupHashtags: null,
};

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  vi.spyOn(window, "confirm").mockReturnValue(true);
  fetchMock.mockReset();
  fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    if (url === "/api/admin/campaigns" && method === "GET") {
      return jsonResponse({ masters: [STANDALONE, BRAND_MASTER], ungrouped: [], brands: [] });
    }
    if (url === "/api/admin/niches") {
      return jsonResponse({ niches: [] });
    }
    if (url === "/api/admin/campaigns/src-1" && method === "GET") {
      return jsonResponse(MASTER_DETAIL);
    }
    if (url === "/api/admin/campaigns/src-1/absorb" && method === "POST") {
      return jsonResponse({
        absorbed: 1,
        archivedEmpty: 1,
        skipped: [],
        keptName: [],
        sourceArchived: true,
      });
    }
    throw new Error(`unexpected fetch: ${method} ${url}`);
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("AdminCampaignsTab — absorb a standalone master into a brand master", () => {
  it("8. fires POST /absorb with the chosen target and renders the summary", async () => {
    render(<AdminCampaignsTab />);
    // A joinable standalone renders in BOTH the "Open campaigns" preview and the
    // "Master campaigns" list — either row opens the same editor.
    await waitFor(() => {
      expect(screen.getAllByText("Axle").length).toBeGreaterThan(0);
    });

    // Expand the STANDALONE master's editor → the Absorb selector appears.
    fireEvent.click(screen.getAllByText("Axle")[0]);
    const select = (await screen.findByLabelText(
      "Absorb into brand master",
    )) as HTMLSelectElement;

    // The brand master is a selectable target; the standalone itself is not.
    expect(
      screen.getByRole("option", { name: "Axle Platform · Axle Co" }),
    ).toBeInTheDocument();

    fireEvent.change(select, { target: { value: "tgt-1" } });
    fireEvent.click(screen.getByRole("button", { name: "Absorb into brand" }));

    await waitFor(() => {
      expect(
        fetchMock.mock.calls.some(
          ([input, init]) =>
            String(input) === "/api/admin/campaigns/src-1/absorb" &&
            (init as RequestInit | undefined)?.method === "POST",
        ),
      ).toBe(true);
    });

    const absorbCall = fetchMock.mock.calls.find(
      ([input, init]) =>
        String(input) === "/api/admin/campaigns/src-1/absorb" &&
        (init as RequestInit | undefined)?.method === "POST",
    );
    const body = JSON.parse((absorbCall![1] as RequestInit).body as string);
    expect(body).toEqual({ targetMasterId: "tgt-1" });

    // Summary banner renders the response counts.
    await waitFor(() => {
      expect(screen.getByText(/Absorbed:/)).toBeInTheDocument();
    });
    expect(screen.getByText(/1 campaign re-pointed and renamed/)).toBeInTheDocument();
    expect(screen.getByText(/1 empty duplicate archived/)).toBeInTheDocument();
  });

  it("does not offer Absorb on a brand-linked master (no selector in its editor)", async () => {
    render(<AdminCampaignsTab />);
    await waitFor(() => {
      expect(screen.getByText("Axle Platform")).toBeInTheDocument();
    });

    // The brand master GET detail is fetched on expand; add a handler for it.
    fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      if (url === "/api/admin/campaigns" && method === "GET") {
        return jsonResponse({ masters: [STANDALONE, BRAND_MASTER], ungrouped: [], brands: [] });
      }
      if (url === "/api/admin/niches") return jsonResponse({ niches: [] });
      if (url === "/api/admin/campaigns/tgt-1" && method === "GET") {
        return jsonResponse(MASTER_DETAIL);
      }
      throw new Error(`unexpected fetch: ${method} ${url}`);
    });

    fireEvent.click(screen.getByText("Axle Platform"));
    // Its editor opens (Description label is editor-only) but NO absorb selector.
    await waitFor(() => {
      expect(screen.getAllByText("Description").length).toBeGreaterThan(0);
    });
    expect(screen.queryByLabelText("Absorb into brand master")).toBeNull();
  });
});
