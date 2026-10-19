// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
vi.mock("@/lib/toast-context", () => ({ useToast: () => ({ error: vi.fn(), success: vi.fn(), info: vi.fn(), warning: vi.fn() }) }));
vi.mock("@/lib/oauth-popup", () => ({ launchOAuthWithPopupFallback: vi.fn() }));
import { DriveAutoPostSettings } from "../DriveAutoPostSettings";
import { SNAPCHAT_WARNING } from "@/components/posts/snapchat-warning";

const ig = { id: "ig", platform: "INSTAGRAM", username: "kentinvests", provider: "PARTNER", tokenExpiresAt: null, swelloInstagramAvailable: true, swelloFacebookCrosspostAvailable: true, boostedFacebookCrosspost: false };
const snap = { id: "sc", platform: "SNAPCHAT", username: "kenthustles", provider: "PARTNER", tokenExpiresAt: null };
const config = { id: "watch", campaignId: "campaign", folderId: "f", folderName: "Clips", rawFolderId: null, readyFolderId: null, driveConnected: true, isActive: true, premiumRail: true, timezone: "UTC", autoApprove: true, igTrialReelType: null, igFacebookCrosspost: null, swelloTrialReel: null };
async function open(saved: string[]) {
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input); let body: unknown = {};
    if (url === "/api/campaigns") body = [{ id: "campaign", name: "Kent deal", fulfilment: "BOOSTED", connectedAccounts: [ig, snap] }];
    else if (url === "/api/user/plan") body = { softwareFeaturesAvailable: true, isPro: true };
    else if (url === "/api/posts/premium-rail") body = { planEligible: true, railAvailable: true, balanceCredits: 100, accountStatus: "ACTIVE" };
    else if (url.startsWith("/api/drive/folders")) body = { folders: [] };
    else if (url.endsWith("/drive-watch")) body = { ...config, postToAccountIds: saved };
    return new Response(JSON.stringify(body), { status: 200 });
  }));
  render(<DriveAutoPostSettings />);
  fireEvent.click(await screen.findByTestId("drive-campaign-select")); fireEvent.click(await screen.findByRole("option", { name: /Kent deal/ }));
  await screen.findByRole("button", { name: /Save Settings/ });
}
beforeEach(() => { sessionStorage.clear(); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it("a Boosted folder lists Snapchat with no Free badge, and warns only once Snapchat is selected", async () => {
  await open(["ig"]);
  expect(await screen.findByText("@kenthustles")).toBeInTheDocument();
  expect(screen.queryByTestId("drive-free-badge")).toBeNull();
  expect(screen.queryByText(/^Free$/)).toBeNull();
  expect(screen.queryByTestId("drive-snapchat-warning")).toBeNull();
  fireEvent.click(screen.getByText("@kenthustles"));
  expect(await screen.findByTestId("drive-snapchat-warning")).toHaveTextContent(SNAPCHAT_WARNING);
});

it("a saved Snapchat selection shows the warning on load", async () => {
  await open(["ig", "sc"]);
  expect(await screen.findByTestId("drive-snapchat-warning")).toHaveTextContent(SNAPCHAT_WARNING);
});
