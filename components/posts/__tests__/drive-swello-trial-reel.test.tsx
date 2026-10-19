// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
const f = vi.hoisted(() => ({ error: vi.fn(), bodies: [] as Record<string, unknown>[] }));
vi.mock("@/lib/toast-context", () => ({ useToast: () => ({ error: f.error, success: vi.fn(), info: vi.fn(), warning: vi.fn() }) }));
vi.mock("@/lib/oauth-popup", () => ({ launchOAuthWithPopupFallback: vi.fn() }));
import { DriveAutoPostSettings } from "../DriveAutoPostSettings";

const ig = { id: "ig", platform: "INSTAGRAM", username: "kentinvests", provider: "PARTNER", tokenExpiresAt: null, swelloInstagramAvailable: true, swelloFacebookCrosspostAvailable: true, boostedFacebookCrosspost: true };
const config = { id: "watch", campaignId: "campaign", folderId: "f", folderName: "Clips", rawFolderId: null, readyFolderId: null, driveConnected: true, isActive: true, premiumRail: true, timezone: "UTC", autoApprove: true, igTrialReelType: null };
async function open({ eligible = [true], saved = null as boolean | null, fb = null as boolean | null } = {}) {
  const accounts = eligible.map((swelloTrialReelAvailable, i) => ({ ...ig, id: `ig${i}`, username: `ig${i}`, swelloTrialReelAvailable }));
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input); let body: unknown = {};
    if (url === "/api/campaigns") body = [{ id: "campaign", name: "Kent deal", fulfilment: "BOOSTED", connectedAccounts: accounts }];
    else if (url === "/api/user/plan") body = { softwareFeaturesAvailable: true, isPro: true };
    else if (url === "/api/posts/premium-rail") body = { planEligible: true, railAvailable: true, balanceCredits: 100, accountStatus: "ACTIVE" };
    else if (url.startsWith("/api/drive/folders")) body = { folders: [] };
    else if (url.endsWith("/drive-watch")) {
      if (init?.method === "PATCH") f.bodies.push(JSON.parse(String(init.body)));
      body = { ...config, igFacebookCrosspost: fb, swelloTrialReel: saved, postToAccountIds: accounts.map(a => a.id) };
    }
    return new Response(JSON.stringify(body), { status: 200 });
  }));
  render(<DriveAutoPostSettings />);
  fireEvent.click(await screen.findByTestId("drive-campaign-select")); fireEvent.click(await screen.findByRole("option", { name: /Kent deal/ }));
  await screen.findByRole("button", { name: /Save Settings/ });
}
beforeEach(() => { vi.clearAllMocks(); f.bodies.length = 0; sessionStorage.clear(); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
const trial = () => screen.queryByRole("switch", { name: "Boosted trial reel" });
const save = () => fireEvent.click(screen.getByRole("button", { name: /Save Settings/ }));

it("offers the folder trial reel only when every selected Instagram account is eligible", async () => {
  await open({ eligible: [true, false] });
  await screen.findByRole("switch", { name: "Also post to Facebook" });
  expect(trial()).toBeNull();
  cleanup(); vi.unstubAllGlobals();
  await open({ eligible: [true, true] });
  await waitFor(() => expect(trial()).toHaveAttribute("aria-checked", "false"));
  expect(screen.queryByRole("switch", { name: "Post as a Trial Reel" })).toBeNull();
});

it("saves a trial reel with the explicit Facebook value the card shows", async () => {
  await open();
  await waitFor(() => expect(trial()).not.toBeNull());
  fireEvent.click(trial()!);
  save(); await waitFor(() => expect(f.bodies).toHaveLength(1));
  expect(f.bodies[0].instagramSettings).toEqual({ mode: "SWELLO", facebookCrosspost: true, trialReel: true });
});

it("restores a saved trial reel and turning it off sends a standard Reel", async () => {
  await open({ saved: true, fb: false });
  await waitFor(() => expect(trial()).toHaveAttribute("aria-checked", "true"));
  fireEvent.click(trial()!);
  save(); await waitFor(() => expect(f.bodies).toHaveLength(1));
  expect(f.bodies[0].instagramSettings).toEqual({ mode: "SWELLO", facebookCrosspost: false });
});
