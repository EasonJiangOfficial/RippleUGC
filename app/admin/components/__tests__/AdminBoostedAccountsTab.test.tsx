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
import { render, screen, waitFor, fireEvent } from "@testing-library/react";

import AdminBoostedAccountsTab from "@/app/admin/components/AdminBoostedAccountsTab";

const fetchMock = vi.fn();

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

const CAMPAIGNS = [{ id: "camp_1", name: "Summer push", ownerLabel: "Jamie" }];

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

describe("the campaign picker", () => {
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
  });
});

describe("the campaign detail panel, once a campaign is selected", () => {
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

describe("add a handle the partner manages", () => {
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

  // ⚠️ OWNER RULING, 2026-08-29: *"the 4 options for social media accounts
  // should be out"*. The platform picker is four buttons, not a <select>, so
  // the admin picks in one click. If this ever regresses to a menu, the four
  // names stop being reachable as buttons and this fails.
  it("shows all four platforms as buttons — no menu to open", async () => {
    await openPartnerMode();
    for (const name of ["Instagram", "TikTok", "YouTube", "Facebook"]) {
      const chip = screen.getByRole("button", { name });
      expect(chip.getAttribute("aria-pressed")).toBe("false");
    }
    expect(screen.queryByRole("combobox", { name: "Platform" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Instagram" }));
    expect(
      screen.getByRole("button", { name: "Instagram" }).getAttribute("aria-pressed"),
    ).toBe("true");
  });

  // ⚠️ OWNER RULING, 2026-08-29: *"I shouldnt have to enter the handle 2x"*.
  // The confirm field is DELETED. What survives is an echo of the normalised
  // handle, so the admin still sees the exact string that will be saved —
  // that is the safeguard, and it is not a second field or a modal.
  it("needs ONE handle field, and echoes what will be saved", async () => {
    await openPartnerMode();
    expect(screen.queryByLabelText("Type the handle again to confirm")).toBeNull();
    const add = screen.getByRole("button", { name: /^Add handle$/ });
    expect(add).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Instagram" }));
    fireEvent.change(screen.getByLabelText("Handle the partner manages"), {
      target: { value: " @Jamie " },
    });
    expect(screen.getByText(/Will be saved as/).textContent).toContain("@Jamie");
    expect(screen.getByText(/Will be saved as/).textContent).toContain("Instagram");
    expect(add).not.toBeDisabled();
  });

  it("an unusable handle is called out and blocks submit", async () => {
    await openPartnerMode();
    fireEvent.click(screen.getByRole("button", { name: "Instagram" }));
    fireEvent.change(screen.getByLabelText("Handle the partner manages"), {
      target: { value: "hunter2 secret" },
    });
    expect(screen.getByText(/not a usable handle/i)).toBeTruthy();
    expect(screen.getByRole("button", { name: /^Add handle$/ })).toBeDisabled();
  });

  it("POSTs platform + handle only, never a confirm and never a password", async () => {
    fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/admin/campaigns/boosted") {
        return jsonResponse({ unavailable: false, campaigns: CAMPAIGNS });
      }
      if (url === "/api/admin/campaigns/camp_1/connected-accounts" && init?.method === "POST") {
        return jsonResponse({
          ok: true,
          account: { id: "acct_p", platform: "INSTAGRAM", username: "jamie", campaignId: "camp_1" },
          attributionId: "aac_p",
        });
      }
      if (url === "/api/admin/campaigns/camp_1/connected-accounts") {
        return jsonResponse(DETAIL_ADMIN_CONTROLLED);
      }
      throw new Error(`unexpected fetch: ${url}`);
    });
    await openPartnerMode();
    fireEvent.click(screen.getByRole("button", { name: "Instagram" }));
    fireEvent.change(screen.getByLabelText("Handle the partner manages"), {
      target: { value: "jamie" },
    });
    fireEvent.click(screen.getByRole("button", { name: /^Add handle$/ }));
    await waitFor(() =>
      expect(screen.getByRole("status").textContent).toBe("Attached @jamie (instagram)."),
    );
    const post = fetchMock.mock.calls.find(
      (c) => (c[1] as RequestInit | undefined)?.method === "POST",
    );
    expect(post).toBeTruthy();
    const sent = JSON.parse(String((post![1] as RequestInit).body));
    expect(sent).toEqual({
      platform: "INSTAGRAM",
      handle: "jamie",
    });
    expect(sent).not.toHaveProperty("handleConfirm");
    expect(sent).not.toHaveProperty("password");
    expect(sent).not.toHaveProperty("accountId");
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
    fireEvent.click(screen.getByRole("button", { name: /Detach/ }));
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
    fireEvent.click(screen.getByRole("button", { name: /Detach/ }));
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
    fireEvent.click(screen.getByRole("button", { name: /Detach/ }));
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
    fireEvent.click(screen.getByRole("button", { name: /Detach/ }));
    await waitFor(() =>
      expect(screen.getByText(/may already have been detached/)).toBeTruthy(),
    );
    // A fresh GET fired after the refusal, and the row is no longer shown as
    // "Live" — the stale row does not linger next to the error message.
    await waitFor(() => expect(getCount).toBeGreaterThan(getsBeforeDetach));
    await waitFor(() => expect(screen.queryByText("Live")).toBeNull());
  });
});
