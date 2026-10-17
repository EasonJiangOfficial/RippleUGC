// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
const f = vi.hoisted(() => ({ error: vi.fn(), native: vi.fn(), bodies: [] as Record<string, unknown>[] }));
vi.mock("@/lib/toast-context", () => ({ useToast: () => ({ error: f.error, success: vi.fn(), info: vi.fn(), warning: vi.fn() }) }));
vi.mock("@/lib/oauth-popup", () => ({ launchOAuthWithPopupFallback: vi.fn() }));
vi.mock("@/components/posts/TikTokPostSettings", async original => ({ ...await original<typeof import("../TikTokPostSettings")>(), TikTokPostSettings: () => { f.native(); return <div data-testid="native-tiktok" />; } }));
import { DriveAutoPostSettings } from "../DriveAutoPostSettings";
const account = { id: "mapped", platform: "TIKTOK", username: "synthetic", provider: "PARTNER", tokenExpiresAt: null, swelloTikTokDefaultsAvailable: true };
const config = { id: "watch", campaignId: "campaign", folderId: "synthetic-folder", folderName: "Synthetic videos", rawFolderId: null, readyFolderId: null, driveConnected: true, isActive: true, premiumRail: true, postToAccountIds: ["mapped"], timezone: "UTC", autoApprove: true, tiktokPrivacyLevel: "PUBLIC_TO_EVERYONE", tiktokAllowComment: false, tiktokAllowDuet: false, tiktokAllowStitch: false, tiktokIsBrandOrganic: false, tiktokIsBrandedContent: false };
async function open(options: { marker?: boolean | null; capable?: boolean; mixed?: boolean; fail?: boolean; extraMapped?: boolean } = {}) {
  const accounts = [{ ...account, swelloTikTokDefaultsAvailable: options.capable !== false }, ...(options.extraMapped ? [{ ...account, id: "mapped-second" }] : []), ...(options.mixed ? [{ ...account, id: "legacy", swelloTikTokDefaultsAvailable: false }] : []), { ...account, id: "native", provider: "POST_FOR_ME", swelloTikTokDefaultsAvailable: false }];
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input); let body: unknown = {};
    if (url === "/api/campaigns") body = [{ id: "campaign", name: "Synthetic campaign", fulfilment: "BOOSTED", connectedAccounts: accounts }];
    else if (url === "/api/user/plan") body = { softwareFeaturesAvailable: true, isPro: true };
    else if (url === "/api/posts/premium-rail") body = { planEligible: true, railAvailable: true, balanceCredits: 100, accountStatus: "ACTIVE" };
    else if (url.startsWith("/api/drive/folders")) body = { folders: [] };
    else if (url.endsWith("/drive-watch")) {
      if (init?.method === "PATCH") { f.bodies.push(JSON.parse(String(init.body))); if (options.fail) return new Response(JSON.stringify({ error: "Synthetic refusal" }), { status: 409 }); }
      body = { ...config, swelloUseAccountDefaults: options.marker ?? null, postToAccountIds: options.mixed ? ["mapped", "legacy"] : ["mapped"] };
    }
    return new Response(JSON.stringify(body), { status: 200 });
  }));
  render(<DriveAutoPostSettings />);
  fireEvent.click(await screen.findByTestId("drive-campaign-select")); fireEvent.click(await screen.findByRole("option", { name: /Synthetic campaign/ }));
  await screen.findByRole("button", { name: /Save Settings/ });
}
beforeEach(() => { vi.clearAllMocks(); f.bodies.length = 0; sessionStorage.clear(); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
it("requires unchecked explicit consent and sends only the strict Swello variant", async () => {
  await open(); const consent = await screen.findByRole("checkbox", { name: "Use this account’s posting defaults" }); expect(consent).not.toBeChecked(); expect(f.native).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: /Save Settings/ })); expect(f.bodies).toHaveLength(0);
  fireEvent.click(consent); fireEvent.click(screen.getByRole("button", { name: /Save Settings/ }));
  await waitFor(() => expect(f.bodies).toHaveLength(1)); expect(f.bodies[0].tiktokSettings).toEqual({ mode: "SWELLO_ACCOUNT_DEFAULTS", soundUrl: null }); expect(f.bodies[0]).not.toHaveProperty("tiktokAllowComment");
});
it.each([true, false, null])("hydrates only stored true (%s) and keeps consent after refused save", async marker => {
  await open({ marker, fail: true }); const consent = await screen.findByRole("checkbox", { name: "Use this account’s posting defaults" });
  expect(consent).toHaveAttribute("aria-checked", String(marker === true));
  if (marker !== true) fireEvent.click(consent);
  fireEvent.click(screen.getByRole("button", { name: /Save Settings/ }));
  await waitFor(() => expect(f.error).toHaveBeenCalledWith(expect.stringContaining("Synthetic refusal")));
  expect(consent).toBeChecked(); expect(f.native).not.toHaveBeenCalled();
});
it("blocks saved consent when current mapping is unavailable", async () => {
  await open({ marker: true, capable: false });
  expect(await screen.findByRole("checkbox", { name: "Use this account’s posting defaults" })).toBeDisabled();
  fireEvent.click(screen.getByRole("button", { name: /Save Settings/ })); expect(f.bodies).toHaveLength(0); expect(f.native).not.toHaveBeenCalled(); expect(screen.getByRole("alert")).toHaveTextContent("eligible accounts for every selected TikTok account");
});
it("refuses mixed TikTok modes and requires fresh consent after selection correction", async () => {
  await open({ marker: true, mixed: true });
  expect(await screen.findByRole("checkbox", { name: "Use this account’s posting defaults" })).toBeDisabled();
  fireEvent.click(screen.getByRole("button", { name: /Save Settings/ })); expect(f.bodies).toHaveLength(0);
  const accountChecks = screen.getAllByRole("checkbox").filter(node => node.tagName === "INPUT");
  fireEvent.click(accountChecks[1]);
  const consent = screen.getByRole("checkbox", { name: "Use this account’s posting defaults" }); expect(consent).not.toBeChecked(); expect(consent).not.toBeDisabled();
});
it("keeps saved intent blocked after switching to the native rail", async () => {
  await open({ marker: true }); await screen.findByRole("checkbox", { name: "Use this account’s posting defaults" });
  fireEvent.click(screen.getByRole("radio", { name: /Normal posting/ }));
  expect(screen.getByRole("checkbox", { name: "Use this account’s posting defaults" })).not.toBeChecked(); expect(screen.getByRole("checkbox", { name: "Use this account’s posting defaults" })).toBeDisabled();
  fireEvent.click(screen.getByRole("button", { name: /Save Settings/ })); expect(f.bodies).toHaveLength(0); expect(f.native).not.toHaveBeenCalled();
});
it.each([true, null])("requires fresh confirmation when a round-trip rail switch expands the subset (stored %s)", async marker => {
  await open({ marker, extraMapped: true });
  const original = await screen.findByRole("checkbox", { name: "Use this account’s posting defaults" });
  if (marker !== true) fireEvent.click(original);
  expect(original).toBeChecked();
  fireEvent.click(screen.getByRole("radio", { name: /Normal posting/ }));
  expect(screen.getByRole("checkbox", { name: "Use this account’s posting defaults" })).toBeDisabled(); expect(f.native).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("radio", { name: /^Boosted/ }));
  const consent = screen.getByRole("checkbox", { name: "Use this account’s posting defaults" });
  expect(consent).not.toBeChecked();
  fireEvent.click(screen.getByRole("button", { name: /Save Settings/ })); expect(f.bodies).toHaveLength(0);
  fireEvent.click(consent); fireEvent.click(screen.getByRole("button", { name: /Save Settings/ }));
  await waitFor(() => expect(f.bodies).toHaveLength(1)); expect(f.bodies[0].postToAccountIds).toEqual(["mapped", "mapped-second"]);
});
it.each(["message", "focus"])("restores consent only with its saved account selection after OAuth %s refresh", async refresh => {
  await open({ marker: true, extraMapped: true });
  fireEvent.click(screen.getAllByRole("checkbox").filter(node => node.tagName === "INPUT")[1]);
  expect(screen.getByRole("checkbox", { name: "Use this account’s posting defaults" })).not.toBeChecked();
  if (refresh === "focus") {
    fireEvent.click(screen.getByRole("button", { name: "Disconnect Google Drive" }));
    fireEvent.click(await screen.findByTestId("drive-connect-button"));
    fireEvent.focus(window);
  } else fireEvent(window, new MessageEvent("message", { data: { type: "oauth_complete", platform: "google-drive", success: true } }));
  await waitFor(() => expect(screen.getByRole("checkbox", { name: "Use this account’s posting defaults" })).toBeChecked());
  const accountChecks = screen.getAllByRole("checkbox").filter(node => node.tagName === "INPUT");
  expect(accountChecks[0]).toBeChecked(); expect(accountChecks[1]).not.toBeChecked();
});
// Owner, 2026-10-17: a Boosted folder kept native TikTok settings for an account
// not yet ready for posting defaults, so every TikTok import stalled unsent.
it("on the Boosted rail, an account not ready for posting defaults never offers native TikTok settings, and the save sends nothing", async () => {
  await open({ marker: false, capable: false });
  const consent = await screen.findByRole("checkbox", { name: "Use this account’s posting defaults" });
  expect(consent).toBeDisabled(); expect(consent).not.toBeChecked();
  expect(f.native).not.toHaveBeenCalled();
  expect(screen.getByTestId("drive-boosted-tiktok-required")).toHaveTextContent("Required for Boosted posting: TikTok goes out with the account's own posting settings.");
  // The save's refusal now shows before the click: Save is disabled with its reason beside it.
  const save = screen.getByRole("button", { name: /Save Settings/ });
  expect(save).toBeDisabled(); expect(save).toHaveAttribute("aria-disabled", "true");
  expect(screen.getByTestId("drive-save-blocked-reason")).toHaveTextContent("These TikTok accounts aren’t ready for Boosted posting yet.");
  expect(screen.getByRole("alert")).toHaveTextContent("eligible accounts for every selected TikTok account");
  fireEvent.click(save);
  expect(f.bodies).toHaveLength(0);
});
it("the Boosted requirement is the rail's, not a saved intent: normal posting gets native TikTok settings back", async () => {
  await open({ marker: false, capable: false });
  await screen.findByTestId("drive-boosted-tiktok-required");
  fireEvent.click(screen.getByRole("radio", { name: /Normal posting/ }));
  expect(screen.queryByTestId("drive-boosted-tiktok-required")).toBeNull();
  expect(screen.queryByRole("checkbox", { name: "Use this account’s posting defaults" })).toBeNull();
  expect(f.native).toHaveBeenCalled();
});
// 2026-10-16: on the Boosted rail an unticked TikTok "posting defaults" box left
// Save looking enabled (solid primary) while every click was refused.
it("on the Boosted rail, Save is visibly disabled until the posting-defaults box is ticked", async () => {
  await open();
  const save = screen.getByRole("button", { name: /Save Settings/ });
  expect(save).toBeDisabled(); expect(save).toHaveAttribute("aria-disabled", "true");
  expect(save).toHaveAttribute("aria-describedby", "drive-save-blocked-reason");
  const reason = screen.getByTestId("drive-save-blocked-reason");
  expect(reason).toHaveAttribute("id", "drive-save-blocked-reason");
  expect(reason).toHaveTextContent("Turn on “Use this account’s posting defaults” to save.");
  expect(reason.textContent).not.toMatch(/swello/i);
  fireEvent.click(save); expect(f.bodies).toHaveLength(0);
  const consent = screen.getByRole("checkbox", { name: "Use this account’s posting defaults" });
  fireEvent.click(consent);
  expect(save).not.toBeDisabled(); expect(save).not.toHaveAttribute("aria-disabled"); expect(save).not.toHaveAttribute("aria-describedby");
  expect(screen.queryByTestId("drive-save-blocked-reason")).toBeNull();
  fireEvent.click(consent);
  expect(save).toBeDisabled(); expect(screen.getByTestId("drive-save-blocked-reason")).toBeInTheDocument();
  fireEvent.click(consent); fireEvent.click(save);
  await waitFor(() => expect(f.bodies).toHaveLength(1));
});
it("switching a not-ready Boosted folder to normal posting re-enables Save", async () => {
  await open({ marker: false, capable: false });
  const save = screen.getByRole("button", { name: /Save Settings/ });
  expect(save).toBeDisabled();
  fireEvent.click(screen.getByRole("radio", { name: /Normal posting/ }));
  expect(save).not.toBeDisabled(); expect(save).not.toHaveAttribute("aria-disabled");
  expect(screen.queryByTestId("drive-save-blocked-reason")).toBeNull();
  fireEvent.click(screen.getByRole("radio", { name: /^Boosted/ }));
  expect(save).toBeDisabled(); expect(screen.getByTestId("drive-save-blocked-reason")).toHaveTextContent("aren’t ready for Boosted posting");
});
