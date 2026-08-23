// @vitest-environment jsdom
/**
 * "Add to existing master" — the selection toolbar's target-mode toggle
 * (owner directive 2026-07-10: "also allow ungrouped campaigns to be
 * absorbed into grouped master campaigns"). Extends the arbitrary
 * multi-select flow pinned in admin-campaigns-tab-group-any.test.tsx with a
 * mode switch: "New master" (pre-existing, unchanged) or "Add to existing
 * master" (POST targetMasterId instead of masterName/brandId/color).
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

const UNGROUPED = [
  {
    id: "camp-x",
    name: "Summer Push",
    color: "#6366f1",
    owner: { id: "creator-x", label: "Creator X" },
    posts: 3,
    accounts: 1,
    createdAt: "2026-07-01T00:00:00.000Z",
  },
  {
    id: "camp-y",
    name: "Fall Drop v2",
    color: "#6366f1",
    owner: { id: "creator-y", label: "Creator Y" },
    posts: 5,
    accounts: 2,
    createdAt: "2026-07-01T00:00:00.000Z",
  },
];

const BRAND_MASTER = {
  id: "tgt-brand",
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
const STANDALONE_MASTER = {
  id: "tgt-standalone",
  brandId: null,
  brandLabel: "Standalone",
  orgType: "NONE",
  name: "Axle Collective",
  description: null,
  color: "#6366f1",
  logo: null,
  isJoinable: false,
  niche: null,
  creatorCount: 3,
  createdAt: "2026-07-01T00:00:00.000Z",
};

function mockDefault() {
  fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    if (url === "/api/admin/campaigns" && method === "GET") {
      return jsonResponse({
        masters: [BRAND_MASTER, STANDALONE_MASTER],
        ungrouped: UNGROUPED,
        brands: [{ id: "brand-1", label: "Axle Co" }],
      });
    }
    if (url === "/api/admin/niches") {
      return jsonResponse({ niches: [] });
    }
    if (url === "/api/admin/campaigns/group" && method === "POST") {
      return jsonResponse({
        masterId: "tgt-brand",
        grouped: 1,
        renamed: 1,
        archivedEmpty: 1,
        skipped: [
          { campaignId: "camp-z", ownerName: "Creator Z", reason: "1 account(s) and 2 post(s)" },
        ],
        keptName: [],
      });
    }
    throw new Error(`unexpected fetch: ${method} ${url}`);
  });
}

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  mockDefault();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("AdminCampaignsTab — add to an existing master", () => {
  it("mode switch renders and defaults to New master (unchanged fields visible)", async () => {
    render(<AdminCampaignsTab />);
    await waitFor(() => {
      expect(screen.getByText("Summer Push")).toBeInTheDocument();
    });

    fireEvent.click(screen.getByLabelText("Select Summer Push"));
    const modeSelect = (await screen.findByLabelText(
      "Group target mode",
    )) as HTMLSelectElement;
    expect(modeSelect.value).toBe("new");
    expect(screen.getByLabelText("Master name")).toBeInTheDocument();
    expect(screen.getByLabelText("Group under brand")).toBeInTheDocument();
    expect(screen.getByLabelText("Master UGC deal color")).toBeInTheDocument();
    expect(screen.queryByLabelText("Add to existing master")).toBeNull();
  });

  it("switching to 'Add to existing master' hides master-name/brand/color and shows the master dropdown listing both brand-linked and standalone masters", async () => {
    render(<AdminCampaignsTab />);
    await waitFor(() => {
      expect(screen.getByText("Summer Push")).toBeInTheDocument();
    });

    fireEvent.click(screen.getByLabelText("Select Summer Push"));
    const modeSelect = (await screen.findByLabelText(
      "Group target mode",
    )) as HTMLSelectElement;
    fireEvent.change(modeSelect, { target: { value: "existing" } });

    expect(screen.queryByLabelText("Master name")).toBeNull();
    expect(screen.queryByLabelText("Group under brand")).toBeNull();
    expect(screen.queryByLabelText("Master UGC deal color")).toBeNull();

    const targetSelect = screen.getByLabelText("Add to existing master") as HTMLSelectElement;
    expect(
      screen.getByRole("option", { name: "Axle Platform · Axle Co" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("option", { name: "Axle Collective · Standalone" }),
    ).toBeInTheDocument();

    // Rename checkbox still present and CHECKED by default in this mode too.
    const rename = screen.getByLabelText(/Rename creators.*UGC deals to the master name/i);
    expect(rename).toBeChecked();

    // Submit disabled until a target is chosen.
    expect(screen.getByRole("button", { name: /Group 1 selected/ })).toBeDisabled();
    fireEvent.change(targetSelect, { target: { value: "tgt-brand" } });
    expect(screen.getByRole("button", { name: /Group 1 selected/ })).not.toBeDisabled();
  });

  it("choosing an existing master fires POST with targetMasterId + renameReplicas, and the summary renders skipped reasons", async () => {
    render(<AdminCampaignsTab />);
    await waitFor(() => {
      expect(screen.getByText("Summer Push")).toBeInTheDocument();
    });

    fireEvent.click(screen.getByLabelText("Select Summer Push"));
    const modeSelect = (await screen.findByLabelText(
      "Group target mode",
    )) as HTMLSelectElement;
    fireEvent.change(modeSelect, { target: { value: "existing" } });

    const targetSelect = screen.getByLabelText("Add to existing master") as HTMLSelectElement;
    fireEvent.change(targetSelect, { target: { value: "tgt-brand" } });

    fireEvent.click(screen.getByRole("button", { name: /Group 1 selected/ }));

    await waitFor(() => {
      expect(
        fetchMock.mock.calls.some(
          ([input, init]) =>
            String(input) === "/api/admin/campaigns/group" &&
            (init as RequestInit | undefined)?.method === "POST",
        ),
      ).toBe(true);
    });

    const groupCall = fetchMock.mock.calls.find(
      ([input, init]) =>
        String(input) === "/api/admin/campaigns/group" &&
        (init as RequestInit | undefined)?.method === "POST",
    );
    const body = JSON.parse((groupCall![1] as RequestInit).body as string);
    expect(body).toEqual({
      campaignIds: ["camp-x"],
      targetMasterId: "tgt-brand",
      renameReplicas: true,
    });
    // NOT the new-master shape.
    expect(body).not.toHaveProperty("masterName");
    expect(body).not.toHaveProperty("brandId");
    expect(body).not.toHaveProperty("color");

    await waitFor(() => {
      expect(screen.getByText(/Grouped 1 UGC deals into one master\./)).toBeInTheDocument();
    });
    expect(screen.getByText(/1 empty duplicate archived/)).toBeInTheDocument();
    expect(screen.getByText(/1 skipped — Creator Z: 1 account\(s\) and 2 post\(s\)/)).toBeInTheDocument();
  });
});
