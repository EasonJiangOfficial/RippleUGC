// @vitest-environment jsdom
/**
 * AdminBoostedAccountsTab — the admin attach/detach/audit-trail screen for
 * admin-controlled account connection on BOOSTED campaigns.
 *
 * Task brief pins, specifically:
 *   1. The admin screen renders each refusal reason DISTINCTLY (never one
 *      generic failure).
 *   2. The not-yet-migrated state renders legibly rather than crashing.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor, fireEvent, act, within } from "@testing-library/react";

import AdminBoostedAccountsTab from "@/app/admin/components/AdminBoostedAccountsTab";

const fetchMock = vi.fn();

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

const CAMPAIGNS = [{ id: "camp_1", name: "Summer push", ownerLabel: "Jamie", boosted: true }];

const DETAIL_ADMIN_CONTROLLED = {
  campaignId: "camp_1",
  campaignName: "Summer push",
  connectMode: "ADMIN_CONTROLLED",
  determined: true,
  unavailable: false,
  connections: [
    {
      id: "aac_1",
      connectedAccountId: "acct_1",
      creatorUserId: "creator_1",
      connectedByAdminId: "admin_1",
      connectedAt: "2026-08-13T10:00:00.000Z",
      detachedAt: null,
      note: "partner device 4",
    },
  ],
  hasStaleAdminConnections: false,
  creatorAccounts: [
    { id: "acct_1", platform: "INSTAGRAM", username: "handle1", provider: "META_DIRECT", disconnectedAt: null, campaignId: "camp_1" },
    { id: "acct_2", platform: "TIKTOK", username: "handle2", provider: "PARTNER", disconnectedAt: null, campaignId: null },
  ],
};

function mockFetchDefault() {
  fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url === "/api/admin/campaigns/boosted") {
      return jsonResponse({ unavailable: false, campaigns: CAMPAIGNS });
    }
    if (url === "/api/admin/campaigns/camp_1/connected-accounts" && (!init || init.method === undefined)) {
      return jsonResponse(DETAIL_ADMIN_CONTROLLED);
    }
    throw new Error(`unexpected fetch: ${url} ${init?.method ?? "GET"}`);
  });
}

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  mockFetchDefault();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("the campaign picker, grouped by creator", () => {
  const deal = (id: string, name: string, ownerLabel: string, ownerEmail: string, extra: Record<string, unknown> = {}) =>
    ({ id, name, ownerLabel, ownerEmail, boosted: true, archived: false, needsAttach: false, swelloSetup: null, ...extra });
  function serve(campaigns: unknown[]) {
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === "/api/admin/campaigns/boosted") return jsonResponse({ unavailable: false, campaigns });
      const m = url.match(/^\/api\/admin\/campaigns\/([^/]+)\/connected-accounts$/);
      if (m) return jsonResponse({ ...DETAIL_ADMIN_CONTROLLED, campaignId: m[1], campaignName: `Detail ${m[1]}`, connections: [], creatorAccounts: [] });
      if (url.endsWith("/swello-mapping")) return jsonResponse({ available: true, reason: null, creatorUserId: "c", mapping: null });
      return jsonResponse({});
    });
  }

  it("puts two deals of one owner under one header with the count, and no owner on the chips", async () => {
    serve([deal("a", "Alpha", "Eason", "eason@x.com"), deal("b", "Beta", "Eason", "eason@x.com", { boosted: false })]);
    render(<AdminBoostedAccountsTab />);
    const groups = await screen.findAllByTestId("boosted-campaign-owner-group");
    expect(groups).toHaveLength(1);
    expect(groups[0].textContent).toMatch(/Eason·eason@x\.com·2 deals/);
    expect(screen.getAllByTestId("boosted-campaign-owner")).toHaveLength(1);
    const chip = screen.getByRole("button", { name: /Alpha/ });
    expect(chip.textContent).not.toMatch(/eason/i);
    // API order inside the group is kept (boosted first, needs review after).
    expect(groups[0].querySelectorAll("button")[1].textContent).toMatch(/Beta.*Not boosted \/ needs review/);
  });

  it("sorts groups A-Z by creator name, case-insensitively", async () => {
    serve([deal("z", "Z1", "zed", "zed@x.com"), deal("m", "M1", "Mia", "mia@x.com"), deal("a", "A1", "anna", "anna@x.com")]);
    render(<AdminBoostedAccountsTab />);
    await screen.findAllByTestId("boosted-campaign-owner-group");
    expect(screen.getAllByTestId("boosted-campaign-owner").map(el => el.textContent)).toEqual(["anna", "Mia", "zed"]);
  });

  it("marks the header of an owner with a deal that can't post yet, and only that owner", async () => {
    serve([deal("a", "A1", "Ana", "ana@x.com", { swelloSetup: "needs_creator_link" }), deal("b", "B1", "Bo", "bo@x.com")]);
    render(<AdminBoostedAccountsTab />);
    const groups = await screen.findAllByTestId("boosted-campaign-owner-group");
    expect(groups[0].querySelector('[data-testid="boosted-campaign-owner-swello-setup"]')).not.toBeNull();
    expect(groups[1].querySelector('[data-testid="boosted-campaign-owner-swello-setup"]')).toBeNull();
  });

  it("keeps two same-name creators apart, ordered by email, and names each group for screen readers", async () => {
    serve([deal("b", "Launch", "Sam", "sam.z@x.com"), deal("a", "Launch", "Sam", "sam.a@x.com")]);
    render(<AdminBoostedAccountsTab />);
    const groups = await screen.findAllByRole("group", { name: "Sam" });
    expect(groups).toHaveLength(2);
    expect(groups[0].textContent).toMatch(/sam\.a@x\.com/);
    expect(groups[1].textContent).toMatch(/sam\.z@x\.com/);
  });

  it("hides the email when it is the only name the creator has", async () => {
    serve([deal("a", "A1", "rae@x.com", "rae@x.com")]);
    render(<AdminBoostedAccountsTab />);
    const [group] = await screen.findAllByTestId("boosted-campaign-owner-group");
    expect(group.textContent).toMatch(/^rae@x\.com·1 deal/);
  });

  it("still selects the clicked deal from inside a group", async () => {
    serve([deal("a", "A1", "Ana", "ana@x.com"), deal("b", "B1", "Ana", "ana@x.com")]);
    render(<AdminBoostedAccountsTab />);
    fireEvent.click(await screen.findByRole("button", { name: /B1/ }));
    expect(await screen.findByText("Detail b")).toBeTruthy();
  });
});

describe("the campaign picker", () => {
  it("counts every live Boosted deal that cannot post yet and marks each one", async () => {
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      if (String(input) === "/api/admin/campaigns/boosted") return jsonResponse({ unavailable: false, campaigns: [
        { id: "a", name: "Folk", ownerLabel: "G", ownerEmail: "g@x.com", boosted: true, archived: false, needsAttach: false, swelloSetup: "needs_creator_link" },
        { id: "b", name: "Glow", ownerLabel: "H", ownerEmail: "h@x.com", boosted: true, archived: false, needsAttach: false, swelloSetup: "needs_adoption" },
        { id: "c", name: "Ready", ownerLabel: "I", ownerEmail: "i@x.com", boosted: true, archived: false, needsAttach: false, swelloSetup: null },
      ] });
      throw new Error(`unexpected fetch: ${String(input)}`);
    });
    render(<AdminBoostedAccountsTab />);
    expect((await screen.findByTestId("boosted-swello-setup-count")).textContent).toMatch(/2 Boosted UGC Deals can.t post yet/);
    expect(screen.getAllByTestId("boosted-campaign-swello-setup")).toHaveLength(2);
    fireEvent.click(screen.getByRole("button", { name: /Folk/ }));
    expect((await screen.findByTestId("boosted-swello-setup-warning")).textContent).toMatch(/link it to the posting-service creator \(ID from Benson\), then adopt its accounts/);
  });

  it("shows existing links on NORMAL deals as needing review and blocks Boosted actions", async () => {
    fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/admin/campaigns/boosted") return jsonResponse({ unavailable: false, campaigns: [{ id: "normal_1", name: "Legacy link", ownerLabel: "Taylor", ownerEmail: "taylor@x.com", boosted: false, archived: false, needsAttach: false }] });
      if (url === "/api/admin/campaigns/normal_1/connected-accounts" && !init?.method) return jsonResponse({ ...DETAIL_ADMIN_CONTROLLED, campaignId: "normal_1", campaignName: "Legacy link", connectMode: "CREATOR_CONNECTED", hasStaleAdminConnections: true, creatorAccounts: [{ id: "acct_2", platform: "TIKTOK", username: "handle2", provider: "PARTNER", disconnectedAt: null, campaignId: "normal_1" }] });
      throw new Error(`unexpected fetch: ${url} ${init?.method ?? "GET"}`);
    });
    render(<AdminBoostedAccountsTab />);
    fireEvent.click(await screen.findByRole("button", { name: /Legacy link/ }));
    expect(screen.getByText("Not boosted / needs review")).toBeTruthy();
    await waitFor(() => expect(screen.getByText(/no longer boosted/)).toBeTruthy());
    expect(screen.getByText("TikTok · @handle2")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Attach$/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /^Detach$/ })).toBeNull();
    expect(screen.queryByText("Boosted account link")).toBeNull();
    expect(fetchMock.mock.calls.some(([, init]) => init?.method === "POST" || init?.method === "PATCH")).toBe(false);
  });

  it("shows unknown instead of empty when partner and audit reads fail", async () => {
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === "/api/admin/campaigns/boosted") return jsonResponse({ unavailable: false, campaigns: [{ id: "normal_1", name: "Legacy link", ownerLabel: "Taylor", boosted: false, archived: false, needsAttach: false }] });
      if (url === "/api/admin/campaigns/normal_1/connected-accounts") return jsonResponse({ ...DETAIL_ADMIN_CONTROLLED, campaignId: "normal_1", campaignName: "Legacy link", connectMode: "CREATOR_CONNECTED", connections: [], creatorAccounts: [], connectionsUnavailable: true, creatorAccountsUnavailable: true });
      throw new Error(`unexpected fetch: ${url}`);
    });
    render(<AdminBoostedAccountsTab />);
    fireEvent.click(await screen.findByRole("button", { name: /Legacy link/ }));
    expect(await screen.findByText(/Partner account links could not be checked/)).toBeTruthy();
    expect(screen.getByText(/Admin connection records could not be checked/)).toBeTruthy();
    expect(screen.queryByText(/No current partner account link found/)).toBeNull();
    expect(screen.queryByText(/No admin connections yet/)).toBeNull();
    expect(screen.getByText("Audit trail (unknown)")).toBeTruthy();
    expect(screen.queryByText("Audit trail (0)")).toBeNull();
  });

  it("does not claim the picker is empty when link discovery is unavailable", async () => {
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      if (String(input) === "/api/admin/campaigns/boosted") return jsonResponse({ unavailable: false, linksUnavailable: true, campaigns: [] });
      throw new Error(`unexpected fetch: ${String(input)}`);
    });
    render(<AdminBoostedAccountsTab />);
    expect(await screen.findByText(/Existing admin links could not be checked/)).toBeTruthy();
    expect(screen.queryByText(/No Boosted UGC Deals or existing admin links/)).toBeNull();
  });

  it("ignores an older detail response after a different deal is selected", async () => {
    let resolveOld: ((response: Response) => void) | undefined;
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === "/api/admin/campaigns/boosted") return jsonResponse({ unavailable: false, campaigns: [
        { id: "old", name: "Old deal", ownerLabel: "A", boosted: false, archived: false, needsAttach: false },
        { id: "new", name: "New deal", ownerLabel: "B", boosted: false, archived: false, needsAttach: false },
      ] });
      if (url === "/api/admin/campaigns/old/connected-accounts") return new Promise<Response>(resolve => { resolveOld = resolve; });
      if (url === "/api/admin/campaigns/new/connected-accounts") return jsonResponse({ ...DETAIL_ADMIN_CONTROLLED, campaignId: "new", campaignName: "New detail", connectMode: "CREATOR_CONNECTED", connections: [], creatorAccounts: [] });
      throw new Error(`unexpected fetch: ${url}`);
    });
    render(<AdminBoostedAccountsTab />);
    fireEvent.click(await screen.findByRole("button", { name: /Old deal/ }));
    await waitFor(() => expect(resolveOld).toBeDefined());
    fireEvent.click(screen.getByRole("button", { name: /New deal/ }));
    expect(await screen.findByText("New detail")).toBeTruthy();
    await act(async () => resolveOld?.(jsonResponse({ ...DETAIL_ADMIN_CONTROLLED, campaignId: "old", campaignName: "Old detail", connectMode: "CREATOR_CONNECTED", connections: [], creatorAccounts: [] })));
    expect(screen.queryByText("Old detail")).toBeNull();
    expect(screen.getByText("New detail")).toBeTruthy();
  });
  it("lists boosted campaigns and lets an admin select one", async () => {
    render(<AdminBoostedAccountsTab />);
    const btn = await screen.findByRole("button", { name: /Summer push/ });
    fireEvent.click(btn);
    await waitFor(() => expect(screen.getByText("Admin-controlled")).toBeTruthy());
  });

  it("⛔ THE UNDEPLOYED-MIGRATION STATE: renders a legible banner, not a crash or a blank list", async () => {
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === "/api/admin/campaigns/boosted") {
        return jsonResponse({ unavailable: true, campaigns: [] });
      }
      throw new Error(`unexpected fetch: ${url}`);
    });
    render(<AdminBoostedAccountsTab />);
    const banner = await screen.findByTestId("campaigns-unavailable-banner");
    expect(banner.textContent).toContain("isn't available yet");
    expect(banner.textContent).toContain("Campaign.fulfilment");
    expect(banner.textContent).toContain("AdminAccountConnection");
    // Never an empty list masquerading as "nobody has boosted anything" — the
    // "No live boosted campaigns" copy must NOT render alongside the banner.
    expect(screen.queryByText(/No live boosted campaigns/)).toBeNull();
  });

  it("a network failure loading the picker is reported, not silently blank", async () => {
    fetchMock.mockImplementation(async () => jsonResponse({ error: "boom" }, 500));
    render(<AdminBoostedAccountsTab />);
    await waitFor(() =>
      expect(screen.getByText(/Failed to load boosted campaigns/)).toBeTruthy(),
    );
    expect(screen.queryByText(/No Boosted UGC Deals or existing admin links/)).toBeNull();
  });
});

describe("the campaign detail panel, once a campaign is selected", () => {
  it("keeps a disabled Facebook crosspost toggle visible without an attached partner Instagram", async () => {
    render(<AdminBoostedAccountsTab />);
    fireEvent.click(await screen.findByRole("button", { name: /Summer push/ }));
    const toggle = await screen.findByRole("switch", { name: "Crosspost to Facebook" });
    expect(toggle).toBeDisabled();
    expect(toggle).toHaveAttribute("aria-checked", "false");
    expect(screen.getByText(/Attach a Boosted Instagram account first/)).toBeTruthy();
    fireEvent.click(toggle);
    expect(fetchMock.mock.calls.some(([, init]) => init?.method === "PATCH")).toBe(false);
  });

  it("a deal-wide Facebook save updates every partner Instagram row of the deal, not only the clicked one", async () => {
    const accounts = [
      { id: "ig_a", platform: "INSTAGRAM", username: "first", provider: "PARTNER", disconnectedAt: null, campaignId: "camp_1", boostedFacebookCrosspost: true },
      { id: "ig_b", platform: "INSTAGRAM", username: "second", provider: "PARTNER", disconnectedAt: null, campaignId: "camp_1", boostedFacebookCrosspost: true },
    ];
    fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/admin/campaigns/boosted") return jsonResponse({ unavailable: false, campaigns: CAMPAIGNS });
      if (url === "/api/admin/campaigns/camp_1/connected-accounts" && !init?.method) return jsonResponse({ ...DETAIL_ADMIN_CONTROLLED, creatorAccounts: accounts });
      if (url === "/api/admin/campaigns/camp_1/connected-accounts" && init?.method === "PATCH") return jsonResponse({ connectedAccountId: "ig_a", boostedFacebookCrosspost: false });
      throw new Error(`unexpected fetch: ${url} ${init?.method ?? "GET"}`);
    });
    render(<AdminBoostedAccountsTab />);
    fireEvent.click(await screen.findByRole("button", { name: /Summer push/ }));
    const first = await screen.findByRole("switch", { name: "Crosspost @first to Facebook" });
    const second = screen.getByRole("switch", { name: "Crosspost @second to Facebook" });
    expect(second).toHaveAttribute("aria-checked", "true");
    fireEvent.click(first);
    await waitFor(() => expect(first).toHaveAttribute("aria-checked", "false"));
    expect(second).toHaveAttribute("aria-checked", "false");
  });

  it("marks partner-managed rows in the existing-account picker", async () => {
    render(<AdminBoostedAccountsTab />);
    fireEvent.click(await screen.findByRole("button", { name: /Summer push/ }));
    await waitFor(() => expect(screen.getByText("Admin-controlled")).toBeTruthy());
    const select = screen.getByLabelText("Account to attach") as HTMLSelectElement;
    const partnerOption = Array.from(select.options).find((o) => o.value === "acct_2");
    expect(partnerOption?.textContent).toMatch(/partner/i);
    expect(partnerOption?.textContent).toContain("@handle2");
  });

  it("shows the un-migrated state legibly when THIS campaign's detail is unavailable", async () => {
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === "/api/admin/campaigns/boosted") {
        return jsonResponse({ unavailable: false, campaigns: CAMPAIGNS });
      }
      if (url === "/api/admin/campaigns/camp_1/connected-accounts") {
        return jsonResponse({
          campaignId: "camp_1",
          campaignName: "Summer push",
          connectMode: "CREATOR_CONNECTED",
          determined: false,
          unavailable: true,
          connections: [],
          hasStaleAdminConnections: false,
          creatorAccounts: [
            { id: "acct_1", platform: "INSTAGRAM", username: "handle1", disconnectedAt: null, campaignId: null },
          ],
        });
      }
      throw new Error(`unexpected fetch: ${url}`);
    });
    render(<AdminBoostedAccountsTab />);
    fireEvent.click(await screen.findByRole("button", { name: /Summer push/ }));

    // The campaign name and its owner's accounts still render — the picker
    // reads Campaign/ConnectedAccount directly and does not depend on the
    // missing `fulfilment` column.
    await waitFor(() => expect(screen.getByText("Summer push")).toBeTruthy());
    expect(screen.getByText(/Attach is disabled here/)).toBeTruthy();
    expect(screen.getByText(/Can't be shown: the audit table/)).toBeTruthy();

    // Attach control is disabled, not merely absent-looking.
    const attachButton = screen.getByRole("button", { name: /^Attach$/ });
    expect(attachButton).toBeDisabled();
  });

  it("shows a stale-admin-connection warning when the campaign fell back to normal", async () => {
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === "/api/admin/campaigns/boosted") {
        return jsonResponse({ unavailable: false, campaigns: CAMPAIGNS });
      }
      if (url === "/api/admin/campaigns/camp_1/connected-accounts") {
        return jsonResponse({ ...DETAIL_ADMIN_CONTROLLED, connectMode: "CREATOR_CONNECTED", hasStaleAdminConnections: true });
      }
      throw new Error(`unexpected fetch: ${url}`);
    });
    render(<AdminBoostedAccountsTab />);
    fireEvent.click(await screen.findByRole("button", { name: /Summer push/ }));
    await waitFor(() =>
      expect(screen.getByText(/no longer boosted/)).toBeTruthy(),
    );
  });
});

describe("attach — each refusal reason renders its OWN, DISTINCT message", () => {
  async function selectCampaignAndOpenAttach() {
    render(<AdminBoostedAccountsTab />);
    fireEvent.click(await screen.findByRole("button", { name: /Summer push/ }));
    await waitFor(() => expect(screen.getByText("Admin-controlled")).toBeTruthy());
    const select = screen.getByLabelText("Account to attach") as HTMLSelectElement;
    fireEvent.change(select, { target: { value: "acct_2" } });
    return screen.getByRole("button", { name: /^Attach$/ });
  }

  const CASES: Array<[string, string]> = [
    ["This campaign already has a instagram account (@other). Detach it first.", "PLATFORM_SLOT_TAKEN"],
    ["That account is disconnected. Reconnect it before binding it to a boosted campaign.", "ACCOUNT_DISCONNECTED"],
    ["That account does not belong to this campaign's creator.", "ACCOUNT_NOT_FOUND"],
    ["This campaign is not boosted, so its accounts are the creator's to connect.", "NOT_BOOSTED"],
    // 2026-08-14 staleness fix: a Serializable write-conflict caught by the
    // driver — the campaign/account/slot moved underneath the request.
    ["This campaign or account changed at the same moment. Reload this campaign and try again.", "CONFLICT"],
  ];

  it.each(CASES)("%s (%s)", async (message, reason) => {
    fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/admin/campaigns/boosted") {
        return jsonResponse({ unavailable: false, campaigns: CAMPAIGNS });
      }
      if (url === "/api/admin/campaigns/camp_1/connected-accounts" && init?.method === "POST") {
        return jsonResponse({ error: message, reason }, 409);
      }
      if (url === "/api/admin/campaigns/camp_1/connected-accounts") {
        return jsonResponse(DETAIL_ADMIN_CONTROLLED);
      }
      throw new Error(`unexpected fetch: ${url}`);
    });
    const attachButton = await selectCampaignAndOpenAttach();
    fireEvent.click(attachButton);
    await waitFor(() => expect(screen.getByRole("status").textContent).toBe(message));
  });

  it("⛔⛔ STALENESS: a CONFLICT refusal triggers a FRESH GET reload — the admin must never keep looking at stale detail next to a 'this changed' message", async () => {
    let getCount = 0;
    let campaignStillBoosted = true; // flips to false to simulate the world having moved
    fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/admin/campaigns/boosted") {
        return jsonResponse({ unavailable: false, campaigns: CAMPAIGNS });
      }
      if (url === "/api/admin/campaigns/camp_1/connected-accounts" && init?.method === "POST") {
        // The write is refused — and, in the world this refusal describes,
        // the campaign has ALSO since gone un-boosted (a concurrent change).
        campaignStillBoosted = false;
        return jsonResponse(
          {
            error: "This campaign or account changed at the same moment. Reload this campaign and try again.",
            reason: "CONFLICT",
          },
          409,
        );
      }
      if (url === "/api/admin/campaigns/camp_1/connected-accounts") {
        getCount += 1;
        return jsonResponse(
          campaignStillBoosted
            ? DETAIL_ADMIN_CONTROLLED
            : { ...DETAIL_ADMIN_CONTROLLED, connectMode: "CREATOR_CONNECTED" },
        );
      }
      throw new Error(`unexpected fetch: ${url}`);
    });
    const attachButton = await selectCampaignAndOpenAttach();
    const getsBeforeAttach = getCount;
    fireEvent.click(attachButton);
    await waitFor(() =>
      expect(screen.getByRole("status").textContent).toBe(
        "This campaign or account changed at the same moment. Reload this campaign and try again.",
      ),
    );
    // A SECOND GET fired automatically after the refusal — no manual refresh
    // needed — and it picked up the world having moved (no longer admin-
    // controlled), proving this is a REAL reload, not a re-render of stale data.
    await waitFor(() => expect(getCount).toBeGreaterThan(getsBeforeAttach));
    await waitFor(() => expect(screen.getByText("Creator-connected")).toBeTruthy());
  });

  it("a successful attach shows the account that was attached", async () => {
    fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/admin/campaigns/boosted") {
        return jsonResponse({ unavailable: false, campaigns: CAMPAIGNS });
      }
      if (url === "/api/admin/campaigns/camp_1/connected-accounts" && init?.method === "POST") {
        return jsonResponse({
          ok: true,
          account: { id: "acct_2", platform: "TIKTOK", username: "handle2", campaignId: "camp_1" },
          attributionId: "aac_2",
        });
      }
      if (url === "/api/admin/campaigns/camp_1/connected-accounts") {
        return jsonResponse(DETAIL_ADMIN_CONTROLLED);
      }
      throw new Error(`unexpected fetch: ${url}`);
    });
    const attachButton = await selectCampaignAndOpenAttach();
    fireEvent.click(attachButton);
    await waitFor(() =>
      expect(screen.getByRole("status").textContent).toBe("Attached @handle2 (tiktok)."),
    );
  });
});

describe("add the handles the partner manages", () => {
  async function openPartnerMode() {
    render(<AdminBoostedAccountsTab />);
    fireEvent.click(await screen.findByRole("button", { name: /Summer push/ }));
    await waitFor(() => expect(screen.getByText("Admin-controlled")).toBeTruthy());
    fireEvent.change(screen.getByLabelText("How to attach"), {
      target: { value: "partner-handle" },
    });
    expect(screen.getByText(/Linking for/)).toBeTruthy();
    expect(screen.getByText(/Linking for/).textContent).toContain("Jamie");
  }

  function type(platformLabel: string, value: string) {
    fireEvent.change(screen.getByLabelText(`${platformLabel} handle`), {
      target: { value },
    });
  }

  function postBodies(): Array<Record<string, unknown>> {
    return fetchMock.mock.calls
      .filter((c) => (c[1] as RequestInit | undefined)?.method === "POST")
      .map((c) => JSON.parse(String((c[1] as RequestInit).body)));
  }

  /** Every partner POST succeeds, echoing back the handle it was sent. */
  function mockAllAttachesSucceed(readability?: { status: string; message: string }) {
    fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/admin/campaigns/boosted") {
        return jsonResponse({ unavailable: false, campaigns: CAMPAIGNS });
      }
      if (url === "/api/admin/campaigns/camp_1/connected-accounts" && init?.method === "POST") {
        const sent = JSON.parse(String(init.body)) as { platform: string; handle: string };
        return jsonResponse({
          ok: true,
          account: {
            id: `acct_${sent.platform}`,
            platform: sent.platform,
            username: sent.handle,
            campaignId: "camp_1",
          },
          attributionId: `aac_${sent.platform}`,
          readability,
        });
      }
      if (url === "/api/admin/campaigns/camp_1/connected-accounts") {
        return jsonResponse(DETAIL_ADMIN_CONTROLLED);
      }
      throw new Error(`unexpected fetch: ${url}`);
    });
  }

  it("shows an unverified readability advisory while retaining attachment success", async () => {
    mockAllAttachesSucceed({ status: "unknown", message: "Public posts could not be verified. Check privacy settings." });
    await openPartnerMode(); type("Instagram", "jamie");
    fireEvent.click(screen.getByRole("button", { name: /^Add handles$/ }));
    expect(await screen.findByText(/Public posts could not be verified/)).toBeTruthy();
    expect(screen.getByTestId("partner-row-msg-INSTAGRAM").className).toContain("--color-warning");
    expect((screen.getByLabelText("Instagram handle") as HTMLInputElement).value).toBe("");
  });

  it("uses Instagram crossposting instead of a separate Facebook handle",async()=>{
    mockAllAttachesSucceed();await openPartnerMode();
    expect(screen.queryByLabelText("Facebook account type")).toBeNull();
    expect(screen.queryByLabelText("Facebook handle")).toBeNull();
  });
  // ⚠️ OWNER RULING, 2026-08-30: *"I mean all 4 out with username fields next
  // to each platform"*. NOT a platform picker feeding one field. All four
  // platforms are on screen at once, each with its OWN handle input, and the
  // admin fills in whichever ones the partner actually runs.
  it("renders Instagram, TikTok and YouTube with their own handle inputs", async () => {
    await openPartnerMode();
    for (const name of ["Instagram", "TikTok", "YouTube"]) {
      const input = screen.getByLabelText(`${name} handle`) as HTMLInputElement;
      expect(input.tagName).toBe("INPUT");
      expect(input.value).toBe("");
    }
    // No platform CHOICE step of any kind survives: no menu, and no chip whose
    // pressed state decides which single handle field is live.
    expect(screen.queryByRole("combobox", { name: "Platform" })).toBeNull();
    expect(screen.queryByRole("group", { name: "Platform" })).toBeNull();
    expect(screen.queryByLabelText("Handle the partner manages")).toBeNull();
  });

  it("renders a Snapchat handle row (Boosted posting via Swello Spotlight)", async () => {
    await openPartnerMode();
    const input = screen.getByLabelText("Snapchat handle") as HTMLInputElement;
    expect(input.tagName).toBe("INPUT");
    expect(input.value).toBe("");
  });

  // ⚠️ OWNER RULING, 2026-08-29: *"I shouldnt have to enter the handle 2x"*.
  // The confirm field is DELETED. What survives is an echo of the normalised
  // handle, PER ROW, so the admin still sees the exact string that will be
  // saved. It is not a second field and not a modal.
  it("echoes the normalised handle per row, with no confirm field", async () => {
    await openPartnerMode();
    expect(screen.queryByLabelText("Type the handle again to confirm")).toBeNull();
    const add = screen.getByRole("button", { name: /^Add handles$/ });
    expect(add).toBeDisabled();
    type("Instagram", " @Jamie ");
    const echo = screen.getByTestId("partner-row-msg-INSTAGRAM");
    expect(echo.textContent).toContain("Will be saved as");
    expect(echo.textContent).toContain("@Jamie");
    expect(echo.textContent).toContain("Instagram");
    // Only the row that was typed into says anything.
    expect(screen.queryByTestId("partner-row-msg-TIKTOK")).toBeNull();
    expect(add).not.toBeDisabled();
  });

  it("an unusable handle in any row is called out on that row and blocks submit", async () => {
    await openPartnerMode();
    type("Instagram", "jamie");
    type("TikTok", "hunter2 secret");
    expect(screen.getByTestId("partner-row-msg-TIKTOK").textContent).toMatch(
      /not a usable handle/i,
    );
    expect(screen.getByRole("button", { name: /^Add handles$/ })).toBeDisabled();
  });

  it("filling TWO rows attaches exactly two, one POST per platform", async () => {
    mockAllAttachesSucceed();
    await openPartnerMode();
    type("Instagram", "jamie.ig");
    type("YouTube", "jamie-yt");
    fireEvent.click(screen.getByRole("button", { name: /^Add handles$/ }));
    await waitFor(() => expect(postBodies()).toHaveLength(2));
    expect(postBodies()).toEqual([
      { platform: "INSTAGRAM", handle: "jamie.ig" },
      { platform: "YOUTUBE", handle: "jamie-yt" },
    ]);
    // The empty rows were SKIPPED, not sent and not reported as errors.
    expect(screen.queryByTestId("partner-row-msg-TIKTOK")).toBeNull();
    expect(screen.queryByTestId("partner-row-msg-FACEBOOK")).toBeNull();
    await waitFor(() =>
      expect(screen.getByTestId("partner-row-msg-INSTAGRAM").textContent).toBe(
        "Attached @jamie.ig (instagram).",
      ),
    );
    expect(screen.getByTestId("partner-row-msg-YOUTUBE").textContent).toBe(
      "Attached @jamie-yt (youtube).",
    );
  });

  it("filling ONLY one row still works, exactly as it did before", async () => {
    mockAllAttachesSucceed();
    await openPartnerMode();
    type("Instagram", "jamie");
    fireEvent.click(screen.getByRole("button", { name: /^Add handles$/ }));
    await waitFor(() => expect(postBodies()).toHaveLength(1));
    expect(postBodies()[0]).toEqual({ platform: "INSTAGRAM", handle: "jamie" });
    expect(postBodies()[0]).not.toHaveProperty("handleConfirm");
    expect(postBodies()[0]).not.toHaveProperty("password");
    expect(postBodies()[0]).not.toHaveProperty("accountId");
    await waitFor(() =>
      expect(screen.getByTestId("partner-row-msg-INSTAGRAM").textContent).toBe(
        "Attached @jamie (instagram).",
      ),
    );
  });

  // ⛔⛔ THE WHOLE POINT OF SUBMITTING SEVERAL AT ONCE. A partial failure is
  // neither a total failure nor a success: the rows that landed STAY landed,
  // the refused row says WHY on its own line, and it KEEPS its typed handle so
  // it can be corrected without retyping the ones that worked.
  it("a partial failure keeps the successes, reports per platform, and keeps the refused row's handle", async () => {
    fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/admin/campaigns/boosted") {
        return jsonResponse({ unavailable: false, campaigns: CAMPAIGNS });
      }
      if (url === "/api/admin/campaigns/camp_1/connected-accounts" && init?.method === "POST") {
        const sent = JSON.parse(String(init.body)) as { platform: string; handle: string };
        if (sent.platform === "TIKTOK") {
          return jsonResponse(
            {
              error: "This campaign already has a tiktok account (@other). Detach it first.",
              reason: "PLATFORM_SLOT_TAKEN",
            },
            409,
          );
        }
        return jsonResponse({
          ok: true,
          account: {
            id: `acct_${sent.platform}`,
            platform: sent.platform,
            username: sent.handle,
            campaignId: "camp_1",
          },
          attributionId: `aac_${sent.platform}`,
        });
      }
      if (url === "/api/admin/campaigns/camp_1/connected-accounts") {
        return jsonResponse(DETAIL_ADMIN_CONTROLLED);
      }
      throw new Error(`unexpected fetch: ${url}`);
    });
    await openPartnerMode();
    type("Instagram", "jamie.ig");
    type("TikTok", "jamie.tt");
    type("YouTube", "jamie-yt");
    fireEvent.click(screen.getByRole("button", { name: /^Add handles$/ }));

    // All three were attempted. The TikTok refusal did NOT abort the run, and
    // nothing was rolled back: no DELETE was ever sent.
    await waitFor(() => expect(postBodies()).toHaveLength(3));
    expect(
      fetchMock.mock.calls.some((c) => (c[1] as RequestInit | undefined)?.method === "DELETE"),
    ).toBe(false);

    await waitFor(() =>
      expect(screen.getByTestId("partner-row-msg-TIKTOK").textContent).toBe(
        "This campaign already has a tiktok account (@other). Detach it first.",
      ),
    );
    expect(screen.getByTestId("partner-row-msg-INSTAGRAM").textContent).toBe(
      "Attached @jamie.ig (instagram).",
    );
    expect(screen.getByTestId("partner-row-msg-YOUTUBE").textContent).toBe(
      "Attached @jamie-yt (youtube).",
    );

    // The refused row keeps what was typed; the two that landed are cleared so
    // a second submit cannot re-send them.
    expect((screen.getByLabelText("TikTok handle") as HTMLInputElement).value).toBe("jamie.tt");
    expect((screen.getByLabelText("Instagram handle") as HTMLInputElement).value).toBe("");
    expect((screen.getByLabelText("YouTube handle") as HTMLInputElement).value).toBe("");

    // And the summary names BOTH halves. Never "attach failed", never "added".
    const summary = screen
      .getAllByRole("status")
      .map((n) => n.textContent ?? "")
      .find((t) => t.startsWith("Added Instagram"));
    expect(summary).toContain("Instagram");
    expect(summary).toContain("YouTube");
    expect(summary).toContain("Refused: TikTok");
  });

  // ⛔ The rail-aware slot guard is untouched: a SECOND partner handle on a
  // platform this deal already fills is still refused, and the screen renders
  // the server's own words for it.
  it("a second partner handle on an occupied platform is still refused", async () => {
    fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/admin/campaigns/boosted") {
        return jsonResponse({ unavailable: false, campaigns: CAMPAIGNS });
      }
      if (url === "/api/admin/campaigns/camp_1/connected-accounts" && init?.method === "POST") {
        return jsonResponse(
          {
            error: "This campaign already has a instagram account (@other). Detach it first.",
            reason: "PLATFORM_SLOT_TAKEN",
          },
          409,
        );
      }
      if (url === "/api/admin/campaigns/camp_1/connected-accounts") {
        return jsonResponse(DETAIL_ADMIN_CONTROLLED);
      }
      throw new Error(`unexpected fetch: ${url}`);
    });
    await openPartnerMode();
    type("Instagram", "second.one");
    fireEvent.click(screen.getByRole("button", { name: /^Add handles$/ }));
    await waitFor(() =>
      expect(screen.getByTestId("partner-row-msg-INSTAGRAM").textContent).toBe(
        "This campaign already has a instagram account (@other). Detach it first.",
      ),
    );
    expect((screen.getByLabelText("Instagram handle") as HTMLInputElement).value).toBe(
      "second.one",
    );
  });
});

describe("Instagram Facebook crosspost preference", () => {
  function setupPreference(saved: boolean | null, linked: boolean | null, refuse = false) {
    let preference = saved;
    fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input) === "/api/admin/campaigns/boosted") return jsonResponse({ unavailable: false, campaigns: CAMPAIGNS });
      if (init?.method === "PATCH") {
        if (refuse) return jsonResponse({ error: "Choose a live partner Instagram account attached to this UGC Deal.", reason: "ACCOUNT_NOT_AVAILABLE" }, 409);
        preference = JSON.parse(String(init.body)).boostedFacebookCrosspost;
        return jsonResponse({ ok: true, connectedAccountId: "acct_1", boostedFacebookCrosspost: preference });
      }
      return jsonResponse({ ...DETAIL_ADMIN_CONTROLLED, creatorAccounts: [
        { ...DETAIL_ADMIN_CONTROLLED.creatorAccounts[0], provider: "PARTNER", boostedFacebookCrosspost: preference, swelloFacebookLinked: linked },
        { id: "legacy-fb", platform: "FACEBOOK", username: "legacy.page", provider: "PARTNER", disconnectedAt: null, campaignId: "camp_1" },
      ] });
    });
  }
  async function open() {
    render(<AdminBoostedAccountsTab />);
    fireEvent.click(await screen.findByRole("button", { name: /Summer push/ }));
    return screen.findByRole("switch", { name: "Crosspost @handle1 to Facebook" });
  }
  it("keeps legacy unset off and saves the preference on the Instagram account only", async () => {
    setupPreference(null, true);
    const toggle = await open();
    expect(toggle).not.toBeChecked();
    expect(screen.getByText(/Legacy Facebook account: @legacy.page/)).toBeInTheDocument();
    fireEvent.click(toggle);
    await waitFor(() => expect(screen.getByRole("switch", { name: "Crosspost @handle1 to Facebook" })).toBeChecked());
    const writes = fetchMock.mock.calls.filter(([, init]) => init?.method);
    expect(writes).toHaveLength(1);
    expect(writes[0][1].method).toBe("PATCH");
    expect(JSON.parse(writes[0][1].body)).toEqual({ connectedAccountId: "acct_1", boostedFacebookCrosspost: true });
  });
  it.each([false, null])("lets the admin turn it on before the page is linked (%s)", async linked => {
    setupPreference(false, linked);
    const toggle = await open();
    expect(toggle).not.toBeDisabled();
    expect(screen.queryByText(/Waiting for the Facebook link/)).toBeNull();
    fireEvent.click(toggle);
    await waitFor(() => expect(screen.getByRole("switch", { name: "Crosspost @handle1 to Facebook" })).toBeChecked());
    const writes = fetchMock.mock.calls.filter(([, init]) => init?.method === "PATCH");
    expect(JSON.parse(writes[0][1].body)).toEqual({ connectedAccountId: "acct_1", boostedFacebookCrosspost: true });
    expect(screen.getByText("Waiting for the Facebook link in Swello. Posts go to Instagram only.")).toBeInTheDocument();
  });
  it("shows no waiting line when linked and no stale 'Not set' line", async () => {
    setupPreference(true, true);
    await open();
    expect(screen.queryByText(/Waiting for the Facebook link/)).toBeNull();
    expect(screen.queryByText(/Not set/)).toBeNull();
  });
  it("allows switching off saved intent even after the page link is lost", async () => {
    setupPreference(true, false);
    const toggle = await open();
    expect(toggle).toBeChecked();
    expect(toggle).not.toBeDisabled();
    fireEvent.click(toggle);
    await waitFor(() => expect(screen.getByRole("switch", { name: "Crosspost @handle1 to Facebook" })).not.toBeChecked());
  });
  it("shows refusal and keeps the saved value", async () => {
    setupPreference(false, true, true);
    fireEvent.click(await open());
    expect(await screen.findByText("Choose a live partner Instagram account attached to this UGC Deal.")).toBeInTheDocument();
    expect(screen.getByRole("switch", { name: "Crosspost @handle1 to Facebook" })).not.toBeChecked();
  });
  it("locks the switch while saving and does not claim success before the reply", async () => {
    setupPreference(false, true);
    const respond = fetchMock.getMockImplementation()!;
    let finish!: () => void;
    const pending = new Promise<void>(resolve => { finish = resolve; });
    fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === "PATCH") await pending;
      return respond(input, init);
    });
    const toggle = await open();
    fireEvent.click(toggle);
    expect(toggle).toBeDisabled();
    expect(toggle).not.toBeChecked();
    fireEvent.click(toggle);
    expect(fetchMock.mock.calls.filter(([, init]) => init?.method === "PATCH")).toHaveLength(1);
    finish();
    await waitFor(() => expect(toggle).toBeChecked());
  });
});

describe("Swello trial reel eligibility and Snapchat rows", () => {
  function serve(creatorAccounts: unknown[]) {
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      if (String(input) === "/api/admin/campaigns/boosted") return jsonResponse({ unavailable: false, campaigns: CAMPAIGNS });
      return jsonResponse({ ...DETAIL_ADMIN_CONTROLLED, analyticsAccountLinks: [], creatorAccounts });
    });
  }
  const ig = (id: string, username: string, swelloTrialReelEligible: boolean | null) =>
    ({ id, platform: "INSTAGRAM", username, provider: "PARTNER", disconnectedAt: null, campaignId: "camp_1", boostedFacebookCrosspost: false, swelloFacebookLinked: true, swelloTrialReelEligible });
  it("shows each Instagram account's trial reel state read-only", async () => {
    serve([ig("a", "kentinvests", true), ig("b", "krishdoesai", false), ig("c", "newone", null)]);
    render(<AdminBoostedAccountsTab />);
    fireEvent.click(await screen.findByRole("button", { name: /Summer push/ }));
    await screen.findByRole("switch", { name: "Crosspost @kentinvests to Facebook" });
    expect(screen.getAllByText(/^Trial reels: /).map(n => n.textContent)).toEqual(["Trial reels: on", "Trial reels: off", "Trial reels: unknown"]);
    expect(screen.queryByRole("switch", { name: /trial reel/i })).toBeNull();
  });
  it("never offers a Snapchat account in the analytics-identity picker", async () => {
    serve([ig("a", "kentinvests", true), { id: "sc", platform: "SNAPCHAT", username: "kenthustles", provider: "PARTNER", disconnectedAt: null, campaignId: "camp_1" }]);
    render(<AdminBoostedAccountsTab />);
    fireEvent.click(await screen.findByRole("button", { name: /Summer push/ }));
    await screen.findByLabelText("Analytics source for @kentinvests INSTAGRAM");
    expect(screen.queryByLabelText(/Analytics source for @kenthustles/)).toBeNull();
    // A8: but it says why.
    expect(screen.getByTestId("analytics-snapchat-note")).toHaveTextContent("@kenthustles · Snapchat: Snapchat views are not tracked yet.");
  });
  it("A7: lists every live partner account on the deal, even a sync-imported one with no audit row, by platform name", async () => {
    serve([ig("a", "kentinvests", false), { id: "sc", platform: "SNAPCHAT", username: "kenthustles", provider: "PARTNER", disconnectedAt: null, campaignId: "camp_1" }, { id: "gone", platform: "TIKTOK", username: "old", provider: "PARTNER", disconnectedAt: "2026-09-01T00:00:00.000Z", campaignId: "camp_1" }]);
    render(<AdminBoostedAccountsTab />);
    fireEvent.click(await screen.findByRole("button", { name: /Summer push/ }));
    const list = within(await screen.findByTestId("deal-partner-accounts"));
    expect(list.getByText("Snapchat · @kenthustles")).toBeTruthy();
    expect(list.getByText("Instagram · @kentinvests")).toBeTruthy();
    // A5: the trial-reel state sits on the account row, not only inside the Facebook card.
    expect(list.getByText("Trial reels: off")).toBeTruthy();
    expect(list.queryByText(/@old/)).toBeNull();
    expect(screen.queryByText(/SNAPCHAT ·|INSTAGRAM ·/)).toBeNull();
  });
  it("A6: the audit trail names the platform, never the raw enum", async () => {
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      if (String(input) === "/api/admin/campaigns/boosted") return jsonResponse({ unavailable: false, campaigns: CAMPAIGNS });
      return jsonResponse({ ...DETAIL_ADMIN_CONTROLLED, analyticsAccountLinks: [], connections: [{ ...DETAIL_ADMIN_CONTROLLED.connections[0], connectedAccountId: "sc" }], creatorAccounts: [{ id: "sc", platform: "SNAPCHAT", username: "kenthustles", provider: "PARTNER", disconnectedAt: null, campaignId: "camp_1" }] });
    });
    render(<AdminBoostedAccountsTab />);
    fireEvent.click(await screen.findByRole("button", { name: /Summer push/ }));
    await screen.findByTestId("deal-partner-accounts");
    expect(screen.getAllByText("Snapchat · @kenthustles").length).toBeGreaterThanOrEqual(2);
    expect(screen.queryByText("SNAPCHAT · @kenthustles")).toBeNull();
  });
});

describe("Facebook public analytics URL", () => {
  function setup(sourceUrl: string | null, preference: boolean) {
    fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input) === "/api/admin/campaigns/boosted") return jsonResponse({ unavailable: false, campaigns: CAMPAIGNS });
      if (init?.method === "PATCH") {
        const body = JSON.parse(String(init.body));
        return jsonResponse({ ok: true, connectedAccountId: "acct_1", ...body });
      }
      return jsonResponse({ ...DETAIL_ADMIN_CONTROLLED, creatorAccounts: [{
        ...DETAIL_ADMIN_CONTROLLED.creatorAccounts[0], provider: "PARTNER",
        boostedFacebookCrosspost: preference, swelloFacebookLinked: true,
        facebookScrapeUrl: sourceUrl, facebookResourceKind: "PAGE",
      }] });
    });
  }

  async function open() {
    render(<AdminBoostedAccountsTab />);
    fireEvent.click(await screen.findByRole("button", { name: /Summer push/ }));
    await screen.findByRole("switch", { name: "Crosspost @handle1 to Facebook" });
  }

  it("saves a Page URL while explicit cross-posting false stays false", async () => {
    setup(null, false);
    await open();
    fireEvent.change(screen.getByLabelText("Facebook Page or public-profile URL for @handle1"), { target: { value: "https://facebook.com/acme?utm_source=test" } });
    fireEvent.click(screen.getByRole("button", { name: "Save Facebook analytics URL for @handle1" }));
    await waitFor(() => expect(fetchMock.mock.calls.some(([, init]) => init?.method === "PATCH" && JSON.parse(String(init.body)).facebookScrapeUrl)).toBe(true));
    const write = fetchMock.mock.calls.find(([, init]) => init?.method === "PATCH")!;
    expect(JSON.parse(String(write[1].body))).toEqual({ connectedAccountId: "acct_1", facebookScrapeUrl: "https://facebook.com/acme?utm_source=test", facebookResourceKind: "PAGE" });
    expect(screen.getByRole("switch", { name: "Crosspost @handle1 to Facebook" })).not.toBeChecked();
  });

  it("clears the URL while explicit cross-posting true stays true", async () => {
    setup("https://www.facebook.com/acme", true);
    await open();
    fireEvent.change(screen.getByLabelText("Facebook Page or public-profile URL for @handle1"), { target: { value: "" } });
    fireEvent.click(screen.getByRole("button", { name: "Clear Facebook analytics URL for @handle1" }));
    await waitFor(() => expect(fetchMock.mock.calls.some(([, init]) => init?.method === "PATCH")).toBe(true));
    const write = fetchMock.mock.calls.find(([, init]) => init?.method === "PATCH")!;
    expect(JSON.parse(String(write[1].body))).toEqual({ connectedAccountId: "acct_1", facebookScrapeUrl: null, facebookResourceKind: "PAGE" });
    expect(screen.getByRole("switch", { name: "Crosspost @handle1 to Facebook" })).toBeChecked();
  });

  it("explains that the URL is analytics-only and does not enable posting", async () => {
    setup(null, false);
    await open();
    expect(screen.getByText("Used to find public Facebook posts for analytics. Does not connect or enable posting; Boosted publishing still uses Instagram cross-posting.")).toBeInTheDocument();
  });
});

describe("detach", () => {
  it("confirms, then DELETEs and reports success", async () => {
    vi.spyOn(window, "confirm").mockReturnValue(true);
    fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/admin/campaigns/boosted") {
        return jsonResponse({ unavailable: false, campaigns: CAMPAIGNS });
      }
      if (url === "/api/admin/campaigns/camp_1/connected-accounts" && init?.method === "DELETE") {
        return jsonResponse({ ok: true });
      }
      if (url === "/api/admin/campaigns/camp_1/connected-accounts") {
        return jsonResponse(DETAIL_ADMIN_CONTROLLED);
      }
      throw new Error(`unexpected fetch: ${url}`);
    });
    render(<AdminBoostedAccountsTab />);
    fireEvent.click(await screen.findByRole("button", { name: /Summer push/ }));
    await waitFor(() => expect(screen.getByText("Admin-controlled")).toBeTruthy());
    fireEvent.click(screen.getAllByRole("button", { name: /Detach/ })[0]);
    await waitFor(() =>
      expect(screen.getByRole("status", { name: undefined }).textContent).toMatch(/^Detached/),
    );
    const deleteCalls = fetchMock.mock.calls.filter(
      (c) => (c[1] as RequestInit | undefined)?.method === "DELETE",
    );
    expect(deleteCalls).toHaveLength(1);
  });

  it("does not call DELETE when the confirm dialog is declined", async () => {
    vi.spyOn(window, "confirm").mockReturnValue(false);
    render(<AdminBoostedAccountsTab />);
    fireEvent.click(await screen.findByRole("button", { name: /Summer push/ }));
    await waitFor(() => expect(screen.getByText("Admin-controlled")).toBeTruthy());
    fireEvent.click(screen.getAllByRole("button", { name: /Detach/ })[0]);
    await new Promise((r) => setTimeout(r, 0));
    expect(
      fetchMock.mock.calls.some((c) => (c[1] as RequestInit | undefined)?.method === "DELETE"),
    ).toBe(false);
  });

  it("UNAVAILABLE detach refusal renders its own message", async () => {
    vi.spyOn(window, "confirm").mockReturnValue(true);
    fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/admin/campaigns/boosted") {
        return jsonResponse({ unavailable: false, campaigns: CAMPAIGNS });
      }
      if (url === "/api/admin/campaigns/camp_1/connected-accounts" && init?.method === "DELETE") {
        return jsonResponse(
          { error: "Admin-controlled connections are not available in this environment yet.", reason: "UNAVAILABLE" },
          409,
        );
      }
      if (url === "/api/admin/campaigns/camp_1/connected-accounts") {
        return jsonResponse(DETAIL_ADMIN_CONTROLLED);
      }
      throw new Error(`unexpected fetch: ${url}`);
    });
    render(<AdminBoostedAccountsTab />);
    fireEvent.click(await screen.findByRole("button", { name: /Summer push/ }));
    await waitFor(() => expect(screen.getByText("Admin-controlled")).toBeTruthy());
    fireEvent.click(screen.getAllByRole("button", { name: /Detach/ })[0]);
    await waitFor(() =>
      expect(screen.getByText(/not available in this environment yet/)).toBeTruthy(),
    );
  });

  it("⛔⛔ STALENESS: a NOT_FOUND detach refusal (someone else already detached this pair) triggers a FRESH reload, clearing the stale 'Live' row", async () => {
    vi.spyOn(window, "confirm").mockReturnValue(true);
    let getCount = 0;
    let stillLive = true; // flips to false once the "other admin" detach lands
    fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/admin/campaigns/boosted") {
        return jsonResponse({ unavailable: false, campaigns: CAMPAIGNS });
      }
      if (url === "/api/admin/campaigns/camp_1/connected-accounts" && init?.method === "DELETE") {
        stillLive = false;
        return jsonResponse(
          {
            error: "No live admin connection exists for that account and campaign. It may already have been detached.",
            reason: "NOT_FOUND",
          },
          404,
        );
      }
      if (url === "/api/admin/campaigns/camp_1/connected-accounts") {
        getCount += 1;
        return jsonResponse({
          ...DETAIL_ADMIN_CONTROLLED,
          connections: stillLive
            ? DETAIL_ADMIN_CONTROLLED.connections
            : DETAIL_ADMIN_CONTROLLED.connections.map((c) => ({
                ...c,
                detachedAt: "2026-08-14T12:00:00.000Z",
              })),
        });
      }
      throw new Error(`unexpected fetch: ${url}`);
    });
    render(<AdminBoostedAccountsTab />);
    fireEvent.click(await screen.findByRole("button", { name: /Summer push/ }));
    await waitFor(() => expect(screen.getByText("Admin-controlled")).toBeTruthy());
    const getsBeforeDetach = getCount;
    fireEvent.click(screen.getAllByRole("button", { name: /Detach/ })[0]);
    await waitFor(() =>
      expect(screen.getByText(/may already have been detached/)).toBeTruthy(),
    );
    // A fresh GET fired after the refusal, and the row is no longer shown as
    // "Live" — the stale row does not linger next to the error message.
    await waitFor(() => expect(getCount).toBeGreaterThan(getsBeforeDetach));
    await waitFor(() => expect(screen.queryByText("Live")).toBeNull());
  });
});
