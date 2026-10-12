// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
const f = vi.hoisted(() => ({ error: vi.fn(), bodies: [] as Record<string, unknown>[], hold: false, resume: null as null | (() => void) }));
vi.mock("@/lib/toast-context", () => ({ useToast: () => ({ error: f.error, success: vi.fn(), info: vi.fn(), warning: vi.fn() }) }));
vi.mock("@/lib/oauth-popup", () => ({ launchOAuthWithPopupFallback: vi.fn() }));
import { DriveAutoPostSettings } from "../DriveAutoPostSettings";
const account = { id: "mapped", platform: "INSTAGRAM", username: "synthetic", provider: "PARTNER", tokenExpiresAt: null, swelloInstagramAvailable: true, swelloFacebookCrosspostAvailable: true };
const config = { id: "watch", campaignId: "campaign", folderId: "synthetic-folder", folderName: "Synthetic videos", rawFolderId: null, readyFolderId: null, driveConnected: true, isActive: true, premiumRail: true, postToAccountIds: ["mapped"], timezone: "UTC", autoApprove: true, igTrialReelType: "manual" };
async function open(options: { marker?: boolean | null; capable?: boolean; facebook?: boolean; mixed?: boolean; fail?: boolean; extra?: boolean; ready?: boolean; raw?: boolean; deal?: boolean; yt?: boolean } = {}) {
  const accounts = [{ ...account, boostedFacebookCrosspost: options.deal, swelloInstagramAvailable: options.capable !== false, swelloFacebookCrosspostAvailable: options.facebook !== false }, ...(options.extra ? [{ ...account, id: "second" }] : []), ...(options.yt ? [{ ...account, id: "yt", platform: "YOUTUBE", username: "ytsynthetic", swelloInstagramAvailable: false, swelloYouTubeDefaultsAvailable: true }] : []), ...(options.mixed ? [{ ...account, id: "legacy", swelloInstagramAvailable: false }] : []), { ...account, id: "native", provider: "POST_FOR_ME", swelloInstagramAvailable: false }];
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input); let body: unknown = {};
    if (url === "/api/campaigns") body = [{ id: "campaign", name: "Synthetic campaign", fulfilment: "BOOSTED", connectedAccounts: accounts }, { id: "other", name: "Other campaign", fulfilment: "BOOSTED", connectedAccounts: [{ ...account, id: "other-account" }] }];
    else if (url === "/api/user/plan") body = { softwareFeaturesAvailable: true, isPro: true };
    else if (url === "/api/posts/premium-rail") body = { planEligible: true, railAvailable: true, balanceCredits: 100, accountStatus: "ACTIVE" };
    else if (url.startsWith("/api/drive/folders")) body = { folders: [] };
    else if (url.endsWith("/drive-watch")) {
      if (init?.method === "PATCH") { f.bodies.push(JSON.parse(String(init.body))); if (options.fail) return new Response(JSON.stringify({ error: "Synthetic refusal" }), { status: 409 }); }
      body = { ...config, rawFolderId: options.raw ? "synthetic-raw" : null, readyFolderId: options.ready ? "synthetic-ready" : null, igFacebookCrosspost: options.marker ?? null, postToAccountIds: options.yt ? ["mapped", "yt"] : options.mixed ? ["mapped", "legacy"] : ["mapped"] };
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
const fb = () => screen.getByRole("switch", { name: "Also post to Facebook" });
const noReelBox = () => expect(screen.queryByRole("checkbox", { name: "Standard Instagram Reel" })).toBeNull();
const noTrial = () => expect(screen.queryByRole("switch", { name: "Post as a Trial Reel" })).toBeNull();
const save = () => fireEvent.click(screen.getByRole("button", { name: /Save Settings/ }));
// Owner, 2026-10-04: boosted posting is always a standard Reel, so there is no
// box to tick. Owner, 2026-10-12: Facebook is a switch that follows the deal;
// a folder stores a choice only when the switch differs from the deal.
it.each([false, true])("has no Standard Reel box and sends the Swello standard Reel default (Facebook %s)", async facebook => {
  await open(); noReelBox(); noTrial();
  await waitFor(() => expect(fb()).not.toBeChecked());
  if (facebook) fireEvent.click(fb());
  save(); await waitFor(() => expect(f.bodies).toHaveLength(1));
  if (facebook) {
    expect(f.bodies[0].instagramSettings).toEqual({ mode: "SWELLO", facebookCrosspost: true });
    expect(f.bodies[0]).not.toHaveProperty("igTrialReelType");
  } else {
    // No choice of its own: the folder keeps following the deal.
    expect(f.bodies[0]).not.toHaveProperty("instagramSettings");
    expect(f.bodies[0].igTrialReelType).toBeNull();
  }
});
// The deal's Facebook setting is what a folder with no saved choice shows and
// follows, but only when Facebook is actually available for the accounts. It
// writes nothing until the creator changes it.
it.each([
  { deal: true, facebook: true, checked: true },
  { deal: false, facebook: true, checked: false },
  { deal: true, facebook: false, checked: false },
])("shows the deal on the Facebook switch without saving a choice ($deal, Facebook capable $facebook)", async ({ deal, facebook, checked }) => {
  await open({ deal, facebook });
  await waitFor(() => expect(fb()).toHaveAttribute("aria-checked", String(checked)));
  save(); await waitFor(() => expect(f.bodies).toHaveLength(1));
  expect(f.bodies[0]).not.toHaveProperty("instagramSettings");
});
it("saves an explicit OFF when the deal is ON, and nothing once it is back on the deal", async () => {
  await open({ deal: true });
  await waitFor(() => expect(fb()).toBeChecked());
  fireEvent.click(fb()); expect(fb()).not.toBeChecked();
  save(); await waitFor(() => expect(f.bodies).toHaveLength(1));
  expect(f.bodies[0].instagramSettings).toEqual({ mode: "SWELLO", facebookCrosspost: false });
  fireEvent.click(fb()); expect(fb()).toBeChecked();
  save(); await waitFor(() => expect(f.bodies).toHaveLength(2));
  expect(f.bodies[1]).not.toHaveProperty("instagramSettings");
});
it.each([false, true])("retains saved %s after refusal", async marker => {
  await open({ marker, fail: true }); expect(fb()).toHaveAttribute("aria-checked", String(marker)); save();
  await waitFor(() => expect(f.error).toHaveBeenCalledWith(expect.stringContaining("Synthetic refusal")));
  expect(fb()).toHaveAttribute("aria-checked", String(marker));
});
it.each(["capability", "mixed"])("blocks saved intent for %s loss and names the reason", async loss => {
  await open({ marker: true, capable: loss !== "capability", mixed: loss === "mixed" });
  expect(screen.queryByRole("switch", { name: "Also post to Facebook" })).toBeNull();
  expect(screen.getAllByRole("alert").length).toBeGreaterThan(0);
  noTrial(); save(); expect(f.bodies).toHaveLength(0);
});
it("blocks a saved Facebook ON after Facebook loss until the creator turns it off", async () => {
  await open({ marker: true, facebook: false });
  expect(fb()).toBeChecked(); expect(fb()).toBeEnabled();
  noTrial(); save(); expect(f.bodies).toHaveLength(0);
  // A creator's OFF is stored as false, so a later relink cannot re-enable it.
  fireEvent.click(fb()); expect(fb()).not.toBeChecked(); expect(fb()).toBeDisabled();
  save(); await waitFor(() => expect(f.bodies).toHaveLength(1));
  expect(f.bodies[0].instagramSettings).toEqual({ mode: "SWELLO", facebookCrosspost: false });
});
it("drops Facebook back to the safe default after account expansion and a rail round trip", async () => {
  await open({ marker: true, extra: true }); expect(fb()).toBeChecked();
  fireEvent.click(screen.getAllByRole("checkbox").filter(node => node.tagName === "INPUT")[1]);
  await waitFor(() => expect(fb()).not.toBeChecked());
  fireEvent.click(fb()); fireEvent.click(screen.getByRole("radio", { name: /Normal posting/ }));
  expect(screen.queryByRole("switch", { name: "Also post to Facebook" })).toBeNull();
  // The rail change cleared the choice, so there is nothing left to reconfirm.
  expect(screen.queryByText(/Confirm the Boosted Instagram settings again/)).toBeNull();
  fireEvent.click(screen.getByRole("radio", { name: /^Boosted/ }));
  await waitFor(() => expect(fb()).not.toBeChecked());
  save(); await waitFor(() => expect(f.bodies).toHaveLength(1));
  expect(f.bodies[0].postToAccountIds).toEqual(["mapped", "second"]);
  expect(f.bodies[0]).not.toHaveProperty("instagramSettings");
});
it("restores the saved target subset along with consent after OAuth refresh", async () => {
  await open({ marker: true, extra: true });
  fireEvent.click(screen.getAllByRole("checkbox").filter(node => node.tagName === "INPUT")[1]);
  await waitFor(() => expect(fb()).not.toBeChecked());
  fireEvent(window, new MessageEvent("message", { data: { type: "oauth_complete", platform: "google-drive", success: true } }));
  await waitFor(() => expect(fb()).toBeChecked());
  expect(screen.getAllByRole("checkbox").filter(node => node.tagName === "INPUT")[1]).not.toBeChecked();
});
it("does not revive Trial Reels when Facebook is toggled on and off on Boosted", async () => {
  await open(); await waitFor(() => expect(fb()).not.toBeChecked());
  fireEvent.click(fb()); fireEvent.click(fb());
  noTrial(); save();
  await waitFor(() => expect(f.bodies).toHaveLength(1));
  // ON then OFF stores an explicit OFF (never "follow"), and no Trial Reel returns.
  expect(f.bodies[0].instagramSettings).toEqual({ mode: "SWELLO", facebookCrosspost: false });
  // The Swello shape carries no Trial Reel field at all.
  expect(f.bodies[0].igTrialReelType ?? null).toBeNull();
});
it("allows saved IG-only mode without Facebook capability", async () => {
  await open({ marker: false, facebook: false });
  noReelBox(); expect(fb()).not.toBeChecked(); expect(fb()).toBeDisabled(); save();
  await waitFor(() => expect(f.bodies).toHaveLength(1)); expect(f.bodies[0].instagramSettings).toEqual({ mode: "SWELLO", facebookCrosspost: false });
});
it("does not carry Facebook into a different campaign", async () => {
  await open({ marker: true }); expect(fb()).toBeChecked();
  fireEvent.click(screen.getByTestId("drive-campaign-select")); fireEvent.click(await screen.findByRole("option", { name: /Other campaign/ }));
  await waitFor(() => expect(fb()).not.toBeChecked());
  noTrial();
});
it("ignores an old campaign OAuth response after switching campaigns", async () => {
  await open({ marker: true }); f.hold = true;
  fireEvent(window, new MessageEvent("message", { data: { type: "oauth_complete", platform: "google-drive", success: true } }));
  await waitFor(() => expect(f.resume).not.toBeNull());
  fireEvent.click(screen.getByTestId("drive-campaign-select")); fireEvent.click(await screen.findByRole("option", { name: /Other campaign/ }));
  await waitFor(() => expect(fb()).not.toBeChecked());
  await act(async () => { f.resume!(); });
  noTrial();
  expect(fb()).not.toBeChecked();
});
it("drops Facebook back to the safe default after selecting a different source folder", async () => {
  await open({ marker: true }); expect(fb()).toBeChecked();
  fireEvent.click(screen.getByRole("button", { name: "Change" }));
  fireEvent.change(await screen.findByPlaceholderText("https://drive.google.com/drive/folders/..."), { target: { value: "https://drive.google.com/drive/folders/another-folder" } });
  await waitFor(() => expect(fb()).not.toBeChecked());
});
it.each(["message", "focus"])("restores the saved READY source together with consent after OAuth %s", async refresh => {
  await open({ marker: true, ready: true, raw: true });
  fireEvent.click(within(screen.getByTestId("drive-ready-folder-field")).getByRole("button", { name: "Change" }));
  fireEvent.change(screen.getByRole("textbox", { name: /^READY subfolder of the folder above/ }), { target: { value: "changed-ready" } });
  await waitFor(() => expect(fb()).not.toBeChecked());
  if (refresh === "focus") {
    fireEvent.click(screen.getByRole("button", { name: "Disconnect Google Drive" }));
    fireEvent.click(await screen.findByTestId("drive-connect-button")); fireEvent.focus(window);
  } else fireEvent(window, new MessageEvent("message", { data: { type: "oauth_complete", platform: "google-drive", success: true } }));
  await waitFor(() => expect(fb()).toBeChecked()); save();
  await waitFor(() => expect(f.bodies).toHaveLength(1));
  expect(f.bodies[0].readyFolderId).toBe("synthetic-ready");
  expect(f.bodies[0].instagramSettings).toEqual({ mode: "SWELLO", facebookCrosspost: true });
});
it("stages legacy READY clearing and returns Facebook to following the deal, with nothing to reconfirm", async () => {
  await open({ marker: true, ready: true });
  fireEvent.click(within(screen.getByTestId("drive-ready-folder-field")).getByRole("button", { name: "Clear" }));
  expect(f.bodies).toHaveLength(0); await waitFor(() => expect(fb()).not.toBeChecked());
  expect(screen.queryByText(/Confirm the Boosted Instagram settings again/)).toBeNull();
  save();
  await waitFor(() => expect(f.bodies).toHaveLength(1));
  expect(f.bodies[0].readyFolderId).toBeNull(); expect(f.bodies[0]).not.toHaveProperty("instagramSettings");
});
it("says a boosted folder's YouTube title comes from its caption", async () => {
  await open({ yt: true });
  expect(await screen.findByText(/Each video.s title comes from its caption\./)).toBeTruthy();
  expect(screen.queryByText(/title comes from its filename/)).toBeNull();
});
