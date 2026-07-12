// @vitest-environment jsdom
/**
 * "Absorb into brand" — an active master's expanded editor gets a target
 * selector (brand-linked masters) + an Absorb action (owner directive
 * 2026-07-10: "if I merge a brand one with an open one it just combines into
 * that brand one... the creator shouldnt have to request permission to
 * join"; generalized 2026-07-12 — "its already a master campaign though I
 * dont see an option to merge" — a brand-linked source may ALSO merge into
 * another active master, restricted to the SAME brand).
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
// A SECOND active master under the SAME brand as BRAND_MASTER — the
// master-to-master merge case (owner: "its already a master campaign though
// I dont see an option to merge").
const BRAND_MASTER_2 = {
  id: "src-2",
  brandId: "brand-1",
  brandLabel: "Axle Co",
  orgType: "STANDARD",
  name: "axle - car health tracker",
  description: null,
  color: "#6366f1",
  logo: null,
  isJoinable: false,
  niche: null,
  creatorCount: 1,
  createdAt: "2026-07-05T00:00:00.000Z",
};
// An active master under a DIFFERENT brand — must NEVER appear as a target
// for BRAND_MASTER_2 (cross-brand merges are unsupported).
const OTHER_BRAND_MASTER = {
  id: "tgt-3",
  brandId: "brand-2",
  brandLabel: "Other Co",
  orgType: "STANDARD",
  name: "Other Platform",
  description: null,
  color: "#6366f1",
  logo: null,
  isJoinable: false,
  niche: null,
  creatorCount: 4,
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

const ALL_MASTERS = [STANDALONE, BRAND_MASTER, BRAND_MASTER_2, OTHER_BRAND_MASTER];

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  vi.spyOn(window, "confirm").mockReturnValue(true);
  fetchMock.mockReset();
  fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    if (url === "/api/admin/campaigns" && method === "GET") {
      return jsonResponse({ masters: ALL_MASTERS, ungrouped: [], brands: [] });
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

    // Both brand masters (same or different brand) are selectable targets for
    // a standalone source; the standalone itself is not.
    expect(
      screen.getByRole("option", { name: "Axle Platform · Axle Co" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("option", { name: "Other Platform · Other Co" }),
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

  it("standalone source confirm copy does not claim same-brand merge", async () => {
    const confirmSpy = vi.spyOn(window, "confirm").mockReturnValue(true);
    render(<AdminCampaignsTab />);
    await waitFor(() => {
      expect(screen.getAllByText("Axle").length).toBeGreaterThan(0);
    });
    fireEvent.click(screen.getAllByText("Axle")[0]);
    const select = (await screen.findByLabelText(
      "Absorb into brand master",
    )) as HTMLSelectElement;
    fireEvent.change(select, { target: { value: "tgt-1" } });
    fireEvent.click(screen.getByRole("button", { name: "Absorb into brand" }));

    await waitFor(() => expect(confirmSpy).toHaveBeenCalled());
    const confirmText = confirmSpy.mock.calls[0][0] as string;
    expect(confirmText).toMatch(/Absorb this standalone master/);
    expect(confirmText).not.toMatch(/same brand/);
  });

  it("offers Absorb on a brand-linked master too, restricted to SAME-brand targets", async () => {
    render(<AdminCampaignsTab />);
    await waitFor(() => {
      expect(screen.getByText("axle - car health tracker")).toBeInTheDocument();
    });

    // The brand master GET detail is fetched on expand; add a handler for it.
    fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      if (url === "/api/admin/campaigns" && method === "GET") {
        return jsonResponse({ masters: ALL_MASTERS, ungrouped: [], brands: [] });
      }
      if (url === "/api/admin/niches") return jsonResponse({ niches: [] });
      if (url === "/api/admin/campaigns/src-2" && method === "GET") {
        return jsonResponse(MASTER_DETAIL);
      }
      if (url === "/api/admin/campaigns/src-2/absorb" && method === "POST") {
        return jsonResponse({
          absorbed: 1,
          archivedEmpty: 0,
          skipped: [],
          keptName: [],
          sourceArchived: true,
        });
      }
      throw new Error(`unexpected fetch: ${method} ${url}`);
    });

    // Expand the SECOND brand-linked master ("axle - car health tracker",
    // brand-1) — the exact scenario the owner hit: a brand-linked master
    // with no merge option visible.
    fireEvent.click(screen.getByText("axle - car health tracker"));
    const select = (await screen.findByLabelText(
      "Absorb into brand master",
    )) as HTMLSelectElement;

    // Same-brand target IS offered...
    expect(
      screen.getByRole("option", { name: "Axle Platform · Axle Co" }),
    ).toBeInTheDocument();
    // ...but the standalone (brandId null, wrong shape as a target) and the
    // DIFFERENT-brand master are NOT offered as targets.
    expect(screen.queryByRole("option", { name: /Axle$/ })).toBeNull();
    expect(
      screen.queryByRole("option", { name: "Other Platform · Other Co" }),
    ).toBeNull();

    fireEvent.change(select, { target: { value: "tgt-1" } });
    fireEvent.click(screen.getByRole("button", { name: "Absorb into brand" }));

    await waitFor(() => {
      expect(
        fetchMock.mock.calls.some(
          ([input, init]) =>
            String(input) === "/api/admin/campaigns/src-2/absorb" &&
            (init as RequestInit | undefined)?.method === "POST",
        ),
      ).toBe(true);
    });
    const absorbCall = fetchMock.mock.calls.find(
      ([input, init]) =>
        String(input) === "/api/admin/campaigns/src-2/absorb" &&
        (init as RequestInit | undefined)?.method === "POST",
    );
    const body = JSON.parse((absorbCall![1] as RequestInit).body as string);
    expect(body).toEqual({ targetMasterId: "tgt-1" });
  });

  it("brand-linked source confirm copy plainly describes a same-brand merge", async () => {
    const confirmSpy = vi.spyOn(window, "confirm").mockReturnValue(true);
    fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      if (url === "/api/admin/campaigns" && method === "GET") {
        return jsonResponse({ masters: ALL_MASTERS, ungrouped: [], brands: [] });
      }
      if (url === "/api/admin/niches") return jsonResponse({ niches: [] });
      if (url === "/api/admin/campaigns/src-2" && method === "GET") {
        return jsonResponse(MASTER_DETAIL);
      }
      if (url === "/api/admin/campaigns/src-2/absorb" && method === "POST") {
        return jsonResponse({
          absorbed: 1,
          archivedEmpty: 0,
          skipped: [],
          keptName: [],
          sourceArchived: true,
        });
      }
      throw new Error(`unexpected fetch: ${method} ${url}`);
    });

    render(<AdminCampaignsTab />);
    await waitFor(() => {
      expect(screen.getByText("axle - car health tracker")).toBeInTheDocument();
    });
    fireEvent.click(screen.getByText("axle - car health tracker"));
    const select = (await screen.findByLabelText(
      "Absorb into brand master",
    )) as HTMLSelectElement;
    fireEvent.change(select, { target: { value: "tgt-1" } });
    fireEvent.click(screen.getByRole("button", { name: "Absorb into brand" }));

    await waitFor(() => expect(confirmSpy).toHaveBeenCalled());
    const confirmText = confirmSpy.mock.calls[0][0] as string;
    expect(confirmText).toMatch(/Merge this brand master into/);
    expect(confirmText).toMatch(/same brand/);
  });
});
