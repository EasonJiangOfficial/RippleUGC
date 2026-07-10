// @vitest-environment jsdom
/**
 * "Group ANY campaigns" — arbitrary multi-select in the Ungrouped section
 * (owner 2026-07-10: "I should be able to combine campaigns together even if
 * they don't have the same name... I just want to be able to combine
 * whatever campaigns I want... replace it with the master group name").
 *
 * The fuzzy-cluster preview (clusterBySimilarName) only ever groups rows
 * with ≥2 SIMILAR names — by design it never surfaces a cluster for two
 * dissimilar rows. These tests use two deliberately DISSIMILAR names so the
 * fuzzy-cluster section renders nothing, isolating the new checkbox +
 * selection-toolbar flow this file is pinning.
 *
 * No AdminCampaignsTab test file existed before this one.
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

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url === "/api/admin/campaigns") {
      return jsonResponse({ masters: [], ungrouped: UNGROUPED, brands: [] });
    }
    if (url === "/api/admin/niches") {
      return jsonResponse({ niches: [] });
    }
    if (url === "/api/admin/campaigns/group") {
      return jsonResponse({ masterId: "master-new", grouped: 2, renamed: 2 });
    }
    throw new Error(`unexpected fetch: ${url}`);
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("AdminCampaignsTab — arbitrary multi-select group-any flow", () => {
  it("6. selecting two dissimilar-named rows shows the toolbar (default master name = first selection) and submits both ids + renameReplicas:true", async () => {
    render(<AdminCampaignsTab />);
    await waitFor(() => {
      expect(screen.getByText("Summer Push")).toBeInTheDocument();
    });
    // Dissimilar names never form a fuzzy cluster — confirms this UI IS the
    // new arbitrary-select path, not the pre-existing cluster flow.
    expect(screen.queryByText(/Group into master/i)).toBeNull();

    fireEvent.click(screen.getByLabelText("Select Summer Push"));
    fireEvent.click(screen.getByLabelText("Select Fall Drop v2"));

    // Toolbar appears, master-name input defaults to the FIRST row selected.
    const nameInput = (await screen.findByLabelText("Master name")) as HTMLInputElement;
    expect(nameInput.value).toBe("Summer Push");
    expect(screen.getByText("2 selected")).toBeInTheDocument();

    const rename = screen.getByLabelText(/Rename creators.*campaigns to the master name/i);
    expect(rename).toBeChecked(); // default CHECKED per owner directive

    fireEvent.click(screen.getByRole("button", { name: "Group 2 selected" }));

    await waitFor(() => {
      expect(
        fetchMock.mock.calls.some(([input]) => String(input) === "/api/admin/campaigns/group"),
      ).toBe(true);
    });

    const groupCall = fetchMock.mock.calls.find(
      ([input]) => String(input) === "/api/admin/campaigns/group",
    );
    const body = JSON.parse((groupCall![1] as RequestInit).body as string);
    expect(body.campaignIds.sort()).toEqual(["camp-x", "camp-y"]);
    expect(body.masterName).toBe("Summer Push");
    expect(body.renameReplicas).toBe(true);

    await waitFor(() => {
      expect(screen.getByText(/Grouped 2 campaigns into one master\./)).toBeInTheDocument();
    });
  });

  it("7. unchecking the rename checkbox sends renameReplicas:false", async () => {
    render(<AdminCampaignsTab />);
    await waitFor(() => {
      expect(screen.getByText("Summer Push")).toBeInTheDocument();
    });

    fireEvent.click(screen.getByLabelText("Select Summer Push"));
    fireEvent.click(screen.getByLabelText("Select Fall Drop v2"));

    const rename = await screen.findByLabelText(/Rename creators.*campaigns to the master name/i);
    fireEvent.click(rename); // uncheck (default was checked)
    expect(rename).not.toBeChecked();

    fireEvent.click(screen.getByRole("button", { name: "Group 2 selected" }));

    await waitFor(() => {
      expect(
        fetchMock.mock.calls.some(([input]) => String(input) === "/api/admin/campaigns/group"),
      ).toBe(true);
    });

    const groupCall = fetchMock.mock.calls.find(
      ([input]) => String(input) === "/api/admin/campaigns/group",
    );
    const body = JSON.parse((groupCall![1] as RequestInit).body as string);
    expect(body.renameReplicas).toBe(false);
  });
});
