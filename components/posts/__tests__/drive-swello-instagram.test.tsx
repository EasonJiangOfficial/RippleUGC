// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
const f = vi.hoisted(() => ({ error: vi.fn(), bodies: [] as Record<string, unknown>[], hold: false, resume: null as null | (() => void) }));
vi.mock("@/lib/toast-context", () => ({ useToast: () => ({ error: f.error, success: vi.fn(), info: vi.fn(), warning: vi.fn() }) }));
vi.mock("@/lib/oauth-popup", () => ({ launchOAuthWithPopupFallback: vi.fn() }));
import { DriveAutoPostSettings } from "../DriveAutoPostSettings";
const account = { id: "mapped", platform: "INSTAGRAM", username: "synthetic", provider: "PARTNER", tokenExpiresAt: null, swelloInstagramAvailable: true, swelloFacebookCrosspostAvailable: true };
const config = { id: "watch", campaignId: "campaign", folderId: "synthetic-folder", folderName: "Synthetic videos", rawFolderId: null, readyFolderId: null, driveConnected: true, isActive: true, premiumRail: true, postToAccountIds: ["mapped"], timezone: "UTC", autoApprove: true, igTrialReelType: "manual" };
async function open(options: { marker?: boolean | null; capable?: boolean; facebook?: boolean; mixed?: boolean; fail?: boolean; extra?: boolean; ready?: boolean; raw?: boolean } = {}) {
  const accounts = [{ ...account, swelloInstagramAvailable: options.capable !== false, swelloFacebookCrosspostAvailable: options.facebook !== false }, ...(options.extra ? [{ ...account, id: "second" }] : []), ...(options.mixed ? [{ ...account, id: "legacy", swelloInstagramAvailable: false }] : []), { ...account, id: "native", provider: "POST_FOR_ME", swelloInstagramAvailable: false }];
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input); let body: unknown = {};
    if (url === "/api/campaigns") body = [{ id: "campaign", name: "Synthetic campaign", fulfilment: "BOOSTED", connectedAccounts: accounts }, { id: "other", name: "Other campaign", fulfilment: "BOOSTED", connectedAccounts: [{ ...account, id: "other-account" }] }];
    else if (url === "/api/user/plan") body = { softwareFeaturesAvailable: true, isPro: true };
    else if (url === "/api/posts/premium-rail") body = { planEligible: true, railAvailable: true, balanceCredits: 100, accountStatus: "ACTIVE" };
    else if (url.startsWith("/api/drive/folders")) body = { folders: [] };
    else if (url.endsWith("/drive-watch")) {
      if (init?.method === "PATCH") { f.bodies.push(JSON.parse(String(init.body))); if (options.fail) return new Response(JSON.stringify({ error: "Synthetic refusal" }), { status: 409 }); }
      body = { ...config, rawFolderId: options.raw ? "synthetic-raw" : null, readyFolderId: options.ready ? "synthetic-ready" : null, igFacebookCrosspost: options.marker ?? null, postToAccountIds: options.mixed ? ["mapped", "legacy"] : ["mapped"] };
      if (url.includes("/other/")) body = { ...config, campaignId: "other", igFacebookCrosspost: null, postToAccountIds: ["other-account"] };
    }
    if (f.hold && url === "/api/campaigns/campaign/drive-watch" && !init?.method) await new Promise<void>(resolve => { f.resume = resolve; });
    return new Response(JSON.stringify(body), { status: 200 });
  }));
  render(<DriveAutoPostSettings />);
  fireEvent.click(await screen.findByTestId("drive-campaign-select")); fireEvent.click(await screen.findByRole("option", { name: /Synthetic campaign/ }));
  await screen.findByRole("button", { name: /Save Settings/ });
}
beforeEach(() => { vi.clearAllMocks(); f.bodies.length = 0; f.hold = false; f.resume = null; sessionStorage.clear(); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
const mode = () => screen.getByRole("checkbox", { name: "Use Swello for a standard Instagram Reel" });
const save = () => fireEvent.click(screen.getByRole("button", { name: /Save Settings/ }));
it.each([false, true])("requires explicit choice and sends Swello only (%s)", async facebook => {
  await open(); expect(mode()).not.toBeChecked();
  expect(screen.getByRole("switch", { name: "Post as a Trial Reel" })).toBeChecked();
  fireEvent.click(mode()); if (facebook) fireEvent.click(screen.getByRole("checkbox", { name: "Also post to Facebook" }));
  save(); await waitFor(() => expect(f.bodies).toHaveLength(1));
  expect(f.bodies[0].instagramSettings).toEqual({ mode: "SWELLO", facebookCrosspost: facebook });
  expect(f.bodies[0]).not.toHaveProperty("igTrialReelType");
});
it.each([false, true])("retains saved %s after refusal", async marker => {
  await open({ marker, fail: true }); expect(mode()).toBeChecked(); save();
  await waitFor(() => expect(f.error).toHaveBeenCalledWith(expect.stringContaining("Synthetic refusal")));
  expect(mode()).toBeChecked(); expect(screen.getByRole("checkbox", { name: "Also post to Facebook" })).toHaveAttribute("aria-checked", String(marker));
});
it.each(["capability", "facebook", "mixed"])("blocks saved intent for %s loss", async loss => {
  await open({ marker: true, capable: loss !== "capability", facebook: loss !== "facebook", mixed: loss === "mixed" });
  expect(screen.getByRole("checkbox", { name: "Also post to Facebook" })).toBeChecked();
  expect(screen.getByRole("checkbox", { name: "Also post to Facebook" })).toBeDisabled();
  expect(screen.queryByRole("switch", { name: "Post as a Trial Reel" })).toBeNull(); save(); expect(f.bodies).toHaveLength(0);
});
it("requires reconfirmation after account expansion and a rail round trip", async () => {
  await open({ marker: false, extra: true });
  fireEvent.click(screen.getAllByRole("checkbox").filter(node => node.tagName === "INPUT")[1]);
  expect(mode()).not.toBeChecked(); save(); expect(f.bodies).toHaveLength(0);
  fireEvent.click(mode()); fireEvent.click(screen.getByRole("radio", { name: /Normal posting/ }));
  expect(mode()).toBeDisabled(); save(); expect(f.bodies).toHaveLength(0);
  fireEvent.click(screen.getByRole("radio", { name: /^Boosted/ })); expect(mode()).not.toBeChecked();
  fireEvent.click(mode()); save(); await waitFor(() => expect(f.bodies).toHaveLength(1));
  expect(f.bodies[0].postToAccountIds).toEqual(["mapped", "second"]);
});
it("restores the saved target subset along with consent after OAuth refresh", async () => {
  await open({ marker: true, extra: true });
  fireEvent.click(screen.getAllByRole("checkbox").filter(node => node.tagName === "INPUT")[1]); expect(mode()).not.toBeChecked();
  fireEvent(window, new MessageEvent("message", { data: { type: "oauth_complete", platform: "google-drive", success: true } }));
  await waitFor(() => expect(mode()).toBeChecked());
  expect(screen.getAllByRole("checkbox").filter(node => node.tagName === "INPUT")[1]).not.toBeChecked();
});
it("keeps native preferences when Swello is explicitly deselected", async () => {
  await open(); fireEvent.click(mode()); fireEvent.click(mode());
  expect(screen.getByRole("switch", { name: "Post as a Trial Reel" })).toBeChecked(); save();
  await waitFor(() => expect(f.bodies).toHaveLength(1));
  expect(f.bodies[0].igTrialReelType).toBe("manual"); expect(f.bodies[0]).not.toHaveProperty("instagramSettings");
});
it("allows saved IG-only mode without Facebook capability", async () => {
  await open({ marker: false, facebook: false });
  expect(mode()).toBeChecked(); expect(screen.getByRole("checkbox", { name: "Also post to Facebook" })).toBeDisabled(); save();
  await waitFor(() => expect(f.bodies).toHaveLength(1)); expect(f.bodies[0].instagramSettings).toEqual({ mode: "SWELLO", facebookCrosspost: false });
});
it("does not carry consent into a different campaign", async () => {
  await open({ marker: true }); expect(mode()).toBeChecked();
  fireEvent.click(screen.getByTestId("drive-campaign-select")); fireEvent.click(await screen.findByRole("option", { name: /Other campaign/ }));
  await waitFor(() => expect(mode()).not.toBeChecked());
  expect(screen.getByRole("switch", { name: "Post as a Trial Reel" })).toBeChecked();
});
it("ignores an old campaign OAuth response after switching campaigns", async () => {
  await open({ marker: true }); f.hold = true;
  fireEvent(window, new MessageEvent("message", { data: { type: "oauth_complete", platform: "google-drive", success: true } }));
  await waitFor(() => expect(f.resume).not.toBeNull());
  fireEvent.click(screen.getByTestId("drive-campaign-select")); fireEvent.click(await screen.findByRole("option", { name: /Other campaign/ }));
  await waitFor(() => expect(mode()).not.toBeChecked());
  await act(async () => { f.resume!(); });
  await waitFor(() => expect(screen.getByRole("switch", { name: "Post as a Trial Reel" })).toBeChecked());
  expect(mode()).not.toBeChecked();
});
it("requires fresh consent after selecting a different source folder", async () => {
  await open({ marker: true });
  fireEvent.click(screen.getByRole("button", { name: "Change" }));
  fireEvent.change(await screen.findByPlaceholderText("https://drive.google.com/drive/folders/..."), { target: { value: "https://drive.google.com/drive/folders/another-folder" } });
  expect(mode()).not.toBeChecked(); save(); expect(f.bodies).toHaveLength(0);
});
it.each(["message", "focus"])("restores the saved READY source together with consent after OAuth %s", async refresh => {
  await open({ marker: true, ready: true, raw: true });
  fireEvent.click(within(screen.getByTestId("drive-ready-folder-field")).getByRole("button", { name: "Change" }));
  fireEvent.change(screen.getByRole("textbox", { name: /^READY subfolder of the folder above/ }), { target: { value: "changed-ready" } });
  expect(mode()).not.toBeChecked();
  if (refresh === "focus") {
    fireEvent.click(screen.getByRole("button", { name: "Disconnect Google Drive" }));
    fireEvent.click(await screen.findByTestId("drive-connect-button")); fireEvent.focus(window);
  } else fireEvent(window, new MessageEvent("message", { data: { type: "oauth_complete", platform: "google-drive", success: true } }));
  await waitFor(() => expect(mode()).toBeChecked()); save();
  await waitFor(() => expect(f.bodies).toHaveLength(1));
  expect(f.bodies[0].readyFolderId).toBe("synthetic-ready");
  expect(f.bodies[0].instagramSettings).toEqual({ mode: "SWELLO", facebookCrosspost: true });
});
it("stages legacy READY clearing until explicit Swello source reconfirmation", async () => {
  await open({ marker: true, ready: true });
  fireEvent.click(within(screen.getByTestId("drive-ready-folder-field")).getByRole("button", { name: "Clear" }));
  expect(f.bodies).toHaveLength(0); expect(mode()).not.toBeChecked();
  save(); expect(f.bodies).toHaveLength(0);
  fireEvent.click(mode()); fireEvent.click(screen.getByRole("checkbox", { name: "Also post to Facebook" })); save();
  await waitFor(() => expect(f.bodies).toHaveLength(1));
  expect(f.bodies[0].readyFolderId).toBeNull(); expect(f.bodies[0].instagramSettings).toEqual({ mode: "SWELLO", facebookCrosspost: true });
  expect(f.bodies[0]).not.toHaveProperty("igTrialReelType");
});
