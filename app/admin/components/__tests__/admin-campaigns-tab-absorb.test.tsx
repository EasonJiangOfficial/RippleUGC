// @vitest-environment jsdom
/**
 * "Absorb" — an active master's expanded editor gets a target selector
 * (any OTHER active master, brand-linked OR standalone) + an Absorb action
 * (owner directive 2026-07-10: "if I merge a brand one with an open one it
 * just combines into that brand one... the creator shouldnt have to request
 * permission to join"; generalized 2026-07-12 — "its already a master
 * campaign though I dont see an option to merge" — a brand-linked source may
 * ALSO merge into another active master, restricted to the SAME brand; the
 * TARGET side generalized again 2026-07-24 — "the brand is like a subset of
 * all the master campaigns" — a standalone master is now a valid absorb
 * TARGET too, not just a source. A brand-linked source is still restricted to
 * its own brand's masters — never a different brand's, never a standalone
 * one — so the picker still excludes those for a brand-linked source).
 *
 * This pins the UI wiring only: the action fires POST
 * /api/admin/campaigns/[id]/absorb with the chosen target, and the response
 * summary renders. The route's re-point/archive semantics are covered by the
 * route test.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor, fireEvent } from "@testing-library/react";

import AdminCampaignsTab from "@/app/admin/components/AdminCampaignsTab";
import { openOptions, pickOption, selectedText } from "@/__tests__/helpers/select-field";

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
// A SECOND standalone master (distinct from STANDALONE, which is the
// absorb SOURCE in these tests) — proves a standalone master is now a valid
// absorb TARGET too (owner: "the brand is like a subset of all the master
// campaigns"). Must be offered to a standalone SOURCE, but NEVER offered to
// a brand-linked source (which may only target its own brand's masters).
const STANDALONE_TARGET_2 = {
  id: "tgt-standalone-2",
  brandId: null,
  brandLabel: "Standalone",
  orgType: "NONE",
  name: "Loop Collective",
  description: null,
  color: "#6366f1",
  logo: null,
  isJoinable: true,
  niche: null,
  creatorCount: 3,
  createdAt: "2026-07-03T00:00:00.000Z",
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

const ALL_MASTERS = [
  STANDALONE,
  BRAND_MASTER,
  BRAND_MASTER_2,
  OTHER_BRAND_MASTER,
  STANDALONE_TARGET_2,
];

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

describe("AdminCampaignsTab — absorb flow (brand-linked and standalone targets)", () => {
  it("8. fires POST /absorb with the chosen target and renders the summary", async () => {
    render(<AdminCampaignsTab />);
    // A joinable standalone renders in BOTH the "Open campaigns" preview and the
    // "Master campaigns" list — either row opens the same editor.
    await waitFor(() => {
      expect(screen.getAllByText("Axle").length).toBeGreaterThan(0);
    });

    // Expand the STANDALONE master's editor → the Absorb selector appears.
    fireEvent.click(screen.getAllByText("Axle")[0]);
    const select = await screen.findByLabelText("Absorb into master");
    openOptions(select);

    // Both brand masters (same or different brand) are selectable targets for
    // a standalone source; the standalone itself is not.
    expect(
      screen.getByRole("option", { name: "Axle Platform · Axle Co" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("option", { name: "Other Platform · Other Co" }),
    ).toBeInTheDocument();
    // A DIFFERENT standalone master is now ALSO a valid target for a
    // standalone source — this option did not exist before the target-side
    // relaxation (the old UI filter required `t.brandId !== null`).
    expect(
      screen.getByRole("option", { name: "Loop Collective · Standalone" }),
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole("option", { name: "Axle Platform · Axle Co" }));
    fireEvent.click(screen.getByRole("button", { name: "Absorb" }));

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
    expect(screen.getByText(/1 UGC deal re-pointed and renamed/)).toBeInTheDocument();
    expect(screen.getByText(/1 empty duplicate archived/)).toBeInTheDocument();
  });

  it("standalone source confirm copy does not claim same-brand merge", async () => {
    const confirmSpy = vi.spyOn(window, "confirm").mockReturnValue(true);
    render(<AdminCampaignsTab />);
    await waitFor(() => {
      expect(screen.getAllByText("Axle").length).toBeGreaterThan(0);
    });
    fireEvent.click(screen.getAllByText("Axle")[0]);
    const select = await screen.findByLabelText("Absorb into master");
    await pickOption(select, "Axle Platform · Axle Co");
    fireEvent.click(screen.getByRole("button", { name: "Absorb" }));

    await waitFor(() => expect(confirmSpy).toHaveBeenCalled());
    const confirmText = confirmSpy.mock.calls[0][0] as string;
    expect(confirmText).toMatch(/Absorb this standalone master/);
    expect(confirmText).not.toMatch(/same brand/);
  });

  it("standalone target accepted: a standalone source absorbing into ANOTHER standalone master fires POST with that target and renders the summary (reversible per-row — same soft-archive summary path as any other absorb)", async () => {
    render(<AdminCampaignsTab />);
    await waitFor(() => {
      expect(screen.getAllByText("Axle").length).toBeGreaterThan(0);
    });
    fireEvent.click(screen.getAllByText("Axle")[0]);
    const select = await screen.findByLabelText("Absorb into master");

    await pickOption(select, "Loop Collective · Standalone");
    fireEvent.click(screen.getByRole("button", { name: "Absorb" }));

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
    expect(body).toEqual({ targetMasterId: "tgt-standalone-2" });

    await waitFor(() => {
      expect(screen.getByText(/Absorbed:/)).toBeInTheDocument();
    });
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
    const select = await screen.findByLabelText("Absorb into master");
    openOptions(select);

    // Same-brand target IS offered...
    expect(
      screen.getByRole("option", { name: "Axle Platform · Axle Co" }),
    ).toBeInTheDocument();
    // ...but NEITHER standalone master (the original one, brandId null, wrong
    // shape as a same-brand target; nor the second, newly-valid-in-general
    // standalone target) and the DIFFERENT-brand master are offered — a
    // brand-linked source is still restricted to its OWN brand's masters,
    // even though standalone targets are valid in general now.
    expect(screen.queryByRole("option", { name: /Axle$/ })).toBeNull();
    expect(
      screen.queryByRole("option", { name: "Loop Collective · Standalone" }),
    ).toBeNull();
    expect(
      screen.queryByRole("option", { name: "Other Platform · Other Co" }),
    ).toBeNull();

    fireEvent.click(screen.getByRole("option", { name: "Axle Platform · Axle Co" }));
    fireEvent.click(screen.getByRole("button", { name: "Absorb" }));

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
    const select = await screen.findByLabelText("Absorb into master");
    await pickOption(select, "Axle Platform · Axle Co");
    fireEvent.click(screen.getByRole("button", { name: "Absorb" }));

    await waitFor(() => expect(confirmSpy).toHaveBeenCalled());
    const confirmText = confirmSpy.mock.calls[0][0] as string;
    expect(confirmText).toMatch(/Merge this brand master into/);
    expect(confirmText).toMatch(/same brand/);
  });

  it("an archived niche (not in the niche list) is named in the editor, never a blank trigger", async () => {
    const base = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input) === "/api/admin/campaigns" && (init?.method ?? "GET") === "GET") {
        return jsonResponse({
          masters: [{ ...STANDALONE, niche: { id: "n-archived", name: "Old Niche" } }, BRAND_MASTER],
          ungrouped: [],
          brands: [],
        });
      }
      return base(input, init);
    });
    render(<AdminCampaignsTab />);
    await waitFor(() => expect(screen.getAllByText("Axle").length).toBeGreaterThan(0));
    fireEvent.click(screen.getAllByText("Axle")[0]);
    const niche = await screen.findByLabelText("Niche");
    expect(selectedText(niche)).toBe("Archived niche (kept on save)");
  });
});

// ─── m5: no eligible target → say so, don't render a dead end ───────────────
// The filter can legitimately leave nothing selectable (a lone master; a
// brand-linked master that is its brand's only one). Rendering an
// enabled-looking picker whose only option is the placeholder, beside a
// permanently disabled button, under copy promising a merge, reads as broken.
describe("AdminCampaignsTab — absorb picker with no eligible targets", () => {
  function mockOnly(masters: unknown[], detailId: string) {
    fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      if (url === "/api/admin/campaigns" && method === "GET") {
        return jsonResponse({ masters, ungrouped: [], brands: [] });
      }
      if (url === "/api/admin/niches") return jsonResponse({ niches: [] });
      if (url === `/api/admin/campaigns/${detailId}` && method === "GET") {
        return jsonResponse(MASTER_DETAIL);
      }
      throw new Error(`unexpected fetch: ${method} ${url}`);
    });
  }

  it("lone standalone master → empty-state copy instead of the picker and Absorb button", async () => {
    mockOnly([STANDALONE], "src-1");
    render(<AdminCampaignsTab />);
    await waitFor(() => {
      expect(screen.getAllByText("Axle").length).toBeGreaterThan(0);
    });
    fireEvent.click(screen.getAllByText("Axle")[0]);

    // The section header still renders, so the admin knows the feature exists.
    await waitFor(() => {
      expect(screen.getByText("Absorb into another master")).toBeInTheDocument();
    });
    // ...but the dead-end controls are gone, replaced by an explanation.
    expect(screen.queryByLabelText("Absorb into master")).toBeNull();
    expect(screen.queryByRole("button", { name: "Absorb" })).toBeNull();
    expect(screen.getByText(/No eligible target/)).toBeInTheDocument();
    expect(
      screen.getByText(/no other active master UGC deal to fold this one into/),
    ).toBeInTheDocument();
    // The copy promising a merge must NOT render when nothing can be merged.
    expect(screen.queryByText(/Fold this standalone master into another/)).toBeNull();
  });

  it("brand master that is its brand's ONLY master → brand-specific empty-state copy", async () => {
    // BRAND_MASTER_2 is brand-1's only master here; the other-brand master and
    // the standalones are all filtered out for a brand-linked source.
    mockOnly([BRAND_MASTER_2, OTHER_BRAND_MASTER, STANDALONE_TARGET_2], "src-2");
    render(<AdminCampaignsTab />);
    await waitFor(() => {
      expect(screen.getByText("axle - car health tracker")).toBeInTheDocument();
    });
    fireEvent.click(screen.getByText("axle - car health tracker"));

    await waitFor(() => {
      expect(screen.getByText("Absorb into another master")).toBeInTheDocument();
    });
    expect(screen.queryByLabelText("Absorb into master")).toBeNull();
    expect(screen.queryByRole("button", { name: "Absorb" })).toBeNull();
    // Names the brand and explains WHY nothing is offered (same-brand rule),
    // so the admin doesn't read it as "absorb is broken".
    const copy = screen.getByText(/No eligible target/);
    expect(copy.textContent).toContain("Axle Co");
    expect(copy.textContent).toMatch(/same brand/);
  });

  it("as soon as ONE eligible target exists the picker renders normally", async () => {
    mockOnly([STANDALONE, STANDALONE_TARGET_2], "src-1");
    render(<AdminCampaignsTab />);
    await waitFor(() => {
      expect(screen.getAllByText("Axle").length).toBeGreaterThan(0);
    });
    fireEvent.click(screen.getAllByText("Axle")[0]);

    expect(await screen.findByLabelText("Absorb into master")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Absorb" })).toBeInTheDocument();
    expect(screen.queryByText(/No eligible target/)).toBeNull();
  });
});
