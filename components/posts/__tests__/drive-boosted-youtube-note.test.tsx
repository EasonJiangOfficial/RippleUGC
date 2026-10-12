// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
vi.mock("@/lib/toast-context", () => ({ useToast: () => ({ error: vi.fn(), success: vi.fn(), info: vi.fn(), warning: vi.fn() }) }));
vi.mock("@/lib/oauth-popup", () => ({ launchOAuthWithPopupFallback: vi.fn() }));
import { DriveAutoPostSettings } from "../DriveAutoPostSettings";
const account = { id: "yt", platform: "YOUTUBE", username: "synthetic", provider: "PARTNER", tokenExpiresAt: null, swelloYouTubeDefaultsAvailable: true };
const config = { id: "watch", campaignId: "campaign", folderId: "synthetic-folder", folderName: "Synthetic videos", rawFolderId: null, readyFolderId: null, driveConnected: true, isActive: true, premiumRail: true, postToAccountIds: ["yt"], timezone: "UTC", autoApprove: true, youtubeCategoryId: "24", tiktokPrivacyLevel: null, tiktokAllowComment: false, tiktokAllowDuet: false, tiktokAllowStitch: false, tiktokIsBrandOrganic: false, tiktokIsBrandedContent: false };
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
  await screen.findByText("YouTube settings");
}
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
const NOTE = "Boosted posting needs YouTube set to Public and not made for kids. Until then, YouTube is skipped for this folder.";
it.each([["unlisted", false], ["public", true], ["public", null]] as const)("boosted: YouTube %s / made-for-kids %s shows the skip note", async (privacy, kids) => {
  await open(privacy, kids);
  expect(screen.getByTestId("drive-boosted-youtube-note")).toHaveTextContent(NOTE);
});
it("boosted: Public + not made for kids shows no note", async () => {
  await open("public", false);
  expect(screen.queryByTestId("drive-boosted-youtube-note")).toBeNull();
});
