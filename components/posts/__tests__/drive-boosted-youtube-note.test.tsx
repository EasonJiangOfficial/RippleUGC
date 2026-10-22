// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
vi.mock("@/lib/toast-context", () => ({ useToast: () => ({ error: vi.fn(), success: vi.fn(), info: vi.fn(), warning: vi.fn() }) }));
vi.mock("@/lib/oauth-popup", () => ({ launchOAuthWithPopupFallback: vi.fn() }));
import { DriveAutoPostSettings } from "../DriveAutoPostSettings";
const partner = { id: "yt", platform: "YOUTUBE", username: "synthetic", provider: "PARTNER", tokenExpiresAt: null, swelloYouTubeDefaultsAvailable: true };
const own = { id: "yt-own", platform: "YOUTUBE", username: "synthetic.own", provider: "POST_FOR_ME", tokenExpiresAt: null };
let account: Record<string, unknown> = partner;
const config = { id: "watch", campaignId: "campaign", folderId: "synthetic-folder", folderName: "Synthetic videos", rawFolderId: null, readyFolderId: null, driveConnected: true, isActive: true, premiumRail: true, postToAccountIds: ["yt", "yt-own"], timezone: "UTC", autoApprove: true, youtubeCategoryId: "24", tiktokPrivacyLevel: null, tiktokAllowComment: false, tiktokAllowDuet: false, tiktokAllowStitch: false, tiktokIsBrandOrganic: false, tiktokIsBrandedContent: false };
async function open(youtubePrivacy: string, youtubeMadeForKids: boolean | null) {
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input); let body: unknown = {};
    if (url === "/api/campaigns") body = [{ id: "campaign", name: "Synthetic campaign", fulfilment: "BOOSTED", connectedAccounts: [account] }];
    else if (url === "/api/user/plan") body = { softwareFeaturesAvailable: true, isPro: true };
    else if (url === "/api/posts/premium-rail") body = { planEligible: true, railAvailable: true, balanceCredits: 100, accountStatus: "ACTIVE" };
    else if (url.startsWith("/api/drive/folders")) body = { folders: [] };
    else if (url.endsWith("/drive-watch")) body = { ...config, youtubePrivacy, youtubeMadeForKids };
    return new Response(JSON.stringify(body), { status: 200 });
  }));
  render(<DriveAutoPostSettings />);
  fireEvent.click(await screen.findByTestId("drive-campaign-select")); fireEvent.click(await screen.findByRole("option", { name: /Synthetic campaign/ }));
  await screen.findByRole("button", { name: /Save Settings/ });
}
afterEach(() => { cleanup(); vi.unstubAllGlobals(); account = partner; });
// SPEC CHANGE (owner 2026-10-21: "turn off boosted posting across the board
// for everyone"). The Boosted-only YouTube skip note is gone: even a legacy
// folder whose deal still reads BOOSTED is on the normal rail, as the worker
// treats it (driveFolderRail), so no Boosted note or Boosted account renders.
it.each([["unlisted", false], ["public", true], ["public", null], ["public", false]] as const)("a legacy boosted folder: YouTube %s / made-for-kids %s shows no Boosted note", async (privacy, kids) => {
  await open(privacy, kids);
  expect(screen.queryByTestId("drive-boosted-youtube-note")).toBeNull();
  expect(document.body.textContent).not.toMatch(/Boosted posting needs YouTube/);
  // The partner's handle is not offered: the folder is on the normal rail.
  expect(document.body.textContent).not.toContain("@synthetic ");
});

it("the creator's own YouTube account gets the normal YouTube settings, with no Boosted note", async () => {
  account = own;
  await open("unlisted", false);
  expect(await screen.findByText("YouTube settings")).toBeTruthy();
  expect(screen.queryByTestId("drive-boosted-youtube-note")).toBeNull();
});
