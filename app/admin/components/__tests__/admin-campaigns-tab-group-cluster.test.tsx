// @vitest-environment jsdom
/**
 * Fuzzy-cluster "Group under master" picker (owner directive 2026-07-24:
 * "the brand is like a subset of all the master campaigns" — grouping
 * anchors to an existing MASTER campaign, brand-linked or standalone, not to
 * a brand org). When two or more ungrouped campaigns share a similar name
 * (clusterBySimilarName), the admin gets a picker to fold that cluster into
 * an EXISTING master (any active master, brand-linked or standalone) or
 * leave it blank to create a NEW STANDALONE master using the cluster's own
 * name + a chosen default color.
 *
 * Before 2026-07-24 this picker was labelled "Group under brand (optional)"
 * and selected a BRAND org, always sending `brandId` on the create-new path
 * (or nothing, for a brandless new master). It never had a way to target an
 * EXISTING master directly — every group-into-cluster action created a brand
 * new master. This file pins the NEW behavior: default = new STANDALONE
 * master (no brandId sent at all — brand is never selectable from this
 * picker anymore); selecting an existing master sends ONLY targetMasterId.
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
  name: "Loop Collective",
  description: null,
  color: "#6366f1",
  logo: null,
  isJoinable: false,
  niche: null,
  creatorCount: 3,
  createdAt: "2026-07-01T00:00:00.000Z",
};

// Two DIFFERENT creators, same-ish campaign name → clusterBySimilarName pairs
// them (exact-normalized-match short-circuits to similarity 1).
const CLUSTERED = [
  {
    id: "camp-a",
    name: "Glow Skincare",
    color: "#6366f1",
    owner: { id: "creator-a", label: "Creator A" },
    posts: 2,
    accounts: 1,
    createdAt: "2026-07-01T00:00:00.000Z",
  },
  {
    id: "camp-b",
    name: "Glow Skincare",
    color: "#6366f1",
    owner: { id: "creator-b", label: "Creator B" },
    posts: 4,
    accounts: 1,
    createdAt: "2026-07-01T00:00:00.000Z",
  },
];
// A lone, dissimilar campaign — never joins the cluster above (proves the
// picker is scoped to clusters.length > 0, not "any ungrouped campaign").
const SOLO = {
  id: "camp-solo",
  name: "Zephyr Launch",
  color: "#6366f1",
  owner: { id: "creator-c", label: "Creator C" },
  posts: 0,
  accounts: 0,
  createdAt: "2026-07-01T00:00:00.000Z",
};

function mockList(ungrouped: unknown[]) {
  fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    if (url === "/api/admin/campaigns" && method === "GET") {
      return jsonResponse({
        masters: [BRAND_MASTER, STANDALONE_MASTER],
        ungrouped,
        brands: [{ id: "brand-1", label: "Axle Co" }],
      });
    }
    if (url === "/api/admin/niches") {
      return jsonResponse({ niches: [] });
    }
    if (url === "/api/admin/campaigns/group" && method === "POST") {
      return jsonResponse({ grouped: 2 });
    }
    throw new Error(`unexpected fetch: ${method} ${url}`);
  });
}

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("AdminCampaignsTab — fuzzy-cluster 'Group under master' picker", () => {
  it("renders the picker for a detected cluster, defaulting to New standalone master with both a brand-linked and a standalone master offered as targets", async () => {
    mockList([...CLUSTERED, SOLO]);
    render(<AdminCampaignsTab />);
    await waitFor(() => {
      expect(screen.getByText(/“Glow Skincare” × 2 creators/)).toBeInTheDocument();
    });

    expect(screen.getByText("Group under master")).toBeInTheDocument();
    const select = screen.getByLabelText("Group under master") as HTMLSelectElement;
    expect(select.value).toBe("");
    expect(
      screen.getByRole("option", { name: "New standalone master" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("option", { name: "Axle Platform · Axle Co" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("option", { name: "Loop Collective · Standalone" }),
    ).toBeInTheDocument();

    // Default path (no target master chosen) still shows the color picker —
    // the pre-existing "new master" behavior.
    expect(screen.getByLabelText("Default master campaign color")).toBeInTheDocument();

    // The dissimilar solo campaign never joined the cluster, and still lists
    // individually below (unaffected by the picker).
    expect(screen.getByLabelText("Select Zephyr Launch")).toBeInTheDocument();
  });

  it("no target master chosen: 'Group into master' posts masterName + color, NEVER targetMasterId or brandId (new STANDALONE master)", async () => {
    mockList(CLUSTERED);
    render(<AdminCampaignsTab />);
    await waitFor(() => {
      expect(screen.getByText(/“Glow Skincare” × 2 creators/)).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole("button", { name: "Group into master" }));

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
      campaignIds: ["camp-a", "camp-b"],
      masterName: "Glow Skincare",
      color: "#6366f1",
    });
    // The new master is ALWAYS standalone from this picker now — brandId is
    // never sent, even though a `brands` list exists elsewhere in the admin
    // tab (the create-form and the toolbar's separate "New master" mode).
    expect(body).not.toHaveProperty("brandId");
    expect(body).not.toHaveProperty("targetMasterId");
  });

  it("selecting an existing master hides the color input and 'Group into master' posts ONLY targetMasterId", async () => {
    mockList(CLUSTERED);
    render(<AdminCampaignsTab />);
    await waitFor(() => {
      expect(screen.getByText(/“Glow Skincare” × 2 creators/)).toBeInTheDocument();
    });

    const select = screen.getByLabelText("Group under master") as HTMLSelectElement;
    fireEvent.change(select, { target: { value: "tgt-standalone" } });

    // Color input disappears once an existing master is targeted.
    expect(screen.queryByLabelText("Default master campaign color")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Group into master" }));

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
      campaignIds: ["camp-a", "camp-b"],
      targetMasterId: "tgt-standalone",
    });
    expect(body).not.toHaveProperty("masterName");
    expect(body).not.toHaveProperty("color");
    expect(body).not.toHaveProperty("brandId");
  });

  it("empty state: no similar-name cluster → the picker never renders, campaigns still list individually", async () => {
    mockList([SOLO, { ...SOLO, id: "camp-solo-2", name: "Totally Different", owner: { id: "creator-d", label: "Creator D" } }]);
    render(<AdminCampaignsTab />);
    await waitFor(() => {
      expect(screen.getByLabelText("Select Zephyr Launch")).toBeInTheDocument();
    });

    expect(screen.queryByLabelText("Group under master")).toBeNull();
    expect(screen.queryByText(/× 2 creators/)).toBeNull();
    expect(screen.getByLabelText("Select Totally Different")).toBeInTheDocument();
  });
});
