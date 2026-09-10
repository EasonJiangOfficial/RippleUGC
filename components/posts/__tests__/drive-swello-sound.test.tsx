// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
const f = vi.hoisted(() => ({ error: vi.fn(), bodies: [] as Record<string, unknown>[] }));
vi.mock("@/lib/toast-context", () => ({ useToast: () => ({ error: f.error, success: vi.fn(), info: vi.fn(), warning: vi.fn() }) }));
vi.mock("@/lib/oauth-popup", () => ({ launchOAuthWithPopupFallback: vi.fn() }));
import { DriveAutoPostSettings } from "../DriveAutoPostSettings";
const sound = "https://www.tiktok.com/music/synthetic-1234567890";
const account = { id: "mapped", platform: "TIKTOK", username: "synthetic", provider: "PARTNER", tokenExpiresAt: null, swelloTikTokDefaultsAvailable: true };
async function open(options: { marker?: boolean; capable?: boolean; sound?: string | null; extra?: boolean; ready?: boolean; fail?: boolean } = {}) {
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input); let body: unknown = {};
    if (url === "/api/campaigns") body = [{ id: "campaign", name: "Synthetic campaign", fulfilment: "BOOSTED", connectedAccounts: [{ ...account, swelloTikTokDefaultsAvailable: options.capable !== false }, ...(options.extra ? [{ ...account, id: "second" }] : []), { ...account, id: "native", provider: "POST_FOR_ME", swelloTikTokDefaultsAvailable: false }] }];
    else if (url === "/api/user/plan") body = { softwareFeaturesAvailable: true, isPro: true };
    else if (url === "/api/posts/premium-rail") body = { planEligible: true, railAvailable: true, balanceCredits: 100, accountStatus: "ACTIVE" };
    else if (url.startsWith("/api/drive/folders")) body = { folders: [] };
    else if (url.endsWith("/drive-watch")) {
      if (init?.method === "PATCH") { f.bodies.push(JSON.parse(String(init.body))); if (options.fail) return new Response(JSON.stringify({ error: "Synthetic refusal" }), { status: 409 }); }
      body = { id: "watch", campaignId: "campaign", folderId: "synthetic-folder", folderName: "Synthetic videos", rawFolderId: null, readyFolderId: options.ready ? "synthetic-ready" : null, driveConnected: true, isActive: true, premiumRail: true, postToAccountIds: ["mapped"], timezone: "UTC", autoApprove: true, swelloUseAccountDefaults: options.marker ?? false, tiktokSoundUrl: options.sound ?? null };
    }
    return new Response(JSON.stringify(body), { status: 200 });
  }));
  render(<DriveAutoPostSettings />);
  fireEvent.click(await screen.findByTestId("drive-campaign-select")); fireEvent.click(await screen.findByRole("option", { name: /Synthetic campaign/ }));
  await screen.findByRole("button", { name: /Save Settings/ });
}
beforeEach(() => { vi.clearAllMocks(); f.bodies.length = 0; sessionStorage.clear(); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
const consent = () => screen.getByRole("checkbox", { name: "Use this account’s posting defaults" });
const input = () => screen.getByRole("textbox", { name: "TikTok music link (optional)" });
const save = () => fireEvent.click(screen.getByRole("button", { name: /Save Settings/ }));
it("does not enable sound before explicit defaults consent and submits a canonical URL", async () => {
  await open(); expect(input()).toBeDisabled(); fireEvent.click(consent());
  fireEvent.change(input(), { target: { value: sound } }); save();
  await waitFor(() => expect(f.bodies).toHaveLength(1)); expect(f.bodies[0].tiktokSettings).toEqual({ mode: "SWELLO_ACCOUNT_DEFAULTS", soundUrl: sound });
  expect(f.bodies[0]).not.toHaveProperty("instagramSettings");
});
it("clears sound explicitly and keeps edits after a refused save", async () => {
  await open({ marker: true, sound, fail: true }); expect(input()).toHaveValue(sound);
  fireEvent.change(input(), { target: { value: "" } }); save();
  await waitFor(() => expect(f.error).toHaveBeenCalledWith(expect.stringContaining("Synthetic refusal")));
  expect(input()).toHaveValue(""); expect(f.bodies[0].tiktokSettings).toEqual({ mode: "SWELLO_ACCOUNT_DEFAULTS", soundUrl: null });
});
it("refuses invalid links without a request", async () => {
  await open({ marker: true }); fireEvent.change(input(), { target: { value: "https://unrelated.invalid/music" } }); save(); expect(f.bodies).toHaveLength(0); expect(input()).toHaveAttribute("aria-invalid", "true");
});
it("retains saved audio disabled after capability loss", async () => {
  await open({ marker: true, sound, capable: false }); expect(input()).toHaveValue(sound); expect(input()).toBeDisabled(); save(); expect(f.bodies).toHaveLength(0);
});
it.each(["account", "rail", "folder", "ready"])("requires new consent and clears audio after %s change", async source => {
  await open({ marker: true, sound, extra: true, ready: true });
  if (source === "account") fireEvent.click(screen.getAllByRole("checkbox").filter(node => node.tagName === "INPUT")[1]);
  else if (source === "rail") { fireEvent.click(screen.getByRole("radio", { name: /Normal posting/ })); fireEvent.click(screen.getByRole("radio", { name: /^Boosted/ })); }
  else if (source === "ready") fireEvent.click(within(screen.getByTestId("drive-ready-folder-field")).getByRole("button", { name: "Clear" }));
  else { fireEvent.click(screen.getByRole("button", { name: "Change" })); fireEvent.change(await screen.findByPlaceholderText("https://drive.google.com/drive/folders/..."), { target: { value: "https://drive.google.com/drive/folders/another-folder" } }); }
  expect(consent()).not.toBeChecked(); expect(input()).toHaveValue(""); save(); expect(f.bodies).toHaveLength(0);
  fireEvent.click(consent()); save(); await waitFor(() => expect(f.bodies).toHaveLength(1)); expect(f.bodies[0].tiktokSettings).toEqual({ mode: "SWELLO_ACCOUNT_DEFAULTS", soundUrl: null });
});
it.each(["message", "focus"])("restores saved audio and target subset on OAuth %s", async refresh => {
  await open({ marker: true, sound, extra: true });
  fireEvent.click(screen.getAllByRole("checkbox").filter(node => node.tagName === "INPUT")[1]);
  if (refresh === "focus") { fireEvent.click(screen.getByRole("button", { name: "Disconnect Google Drive" })); fireEvent.click(await screen.findByTestId("drive-connect-button")); fireEvent.focus(window); }
  else fireEvent(window, new MessageEvent("message", { data: { type: "oauth_complete", platform: "google-drive", success: true } }));
  await waitFor(() => expect(consent()).toBeChecked()); expect(input()).toHaveValue(sound);
  expect(screen.getAllByRole("checkbox").filter(node => node.tagName === "INPUT")[1]).not.toBeChecked();
});
