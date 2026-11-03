// @vitest-environment jsdom
/**
 * Drive auto-post never offers or preselects a tracking-only account
 * (provider PUBLIC_HANDLE — added by username). Harness lifted from
 * drive-boosted-youtube-note.test.tsx.
 */
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
vi.mock("@/lib/toast-context", () => ({ useToast: () => ({ error: vi.fn(), success: vi.fn(), info: vi.fn(), warning: vi.fn() }) }));
vi.mock("@/lib/oauth-popup", () => ({ launchOAuthWithPopupFallback: vi.fn() }));
import { DriveAutoPostSettings } from "../DriveAutoPostSettings";
import { PUBLIC_HANDLE_PROVIDER } from "@/lib/connected-account/rails";
import { textOutsideTrackingNotice } from "./helpers/tracking-only-notice";

const own = { id: "ig-own", platform: "INSTAGRAM", username: "own.login", provider: "POST_FOR_ME", tokenExpiresAt: null };
const tracking = { id: "ig-handle", platform: "INSTAGRAM", username: "trackcam", provider: PUBLIC_HANDLE_PROVIDER, tokenExpiresAt: null };

const config = { id: "watch", campaignId: "campaign", folderId: "synthetic-folder", folderName: "Synthetic videos", rawFolderId: null, readyFolderId: null, driveConnected: true, isActive: true, premiumRail: false, postToAccountIds: ["ig-own", "ig-handle"], timezone: "UTC", autoApprove: true, youtubeCategoryId: "24", tiktokPrivacyLevel: null, tiktokAllowComment: false, tiktokAllowDuet: false, tiktokAllowStitch: false, tiktokIsBrandOrganic: false, tiktokIsBrandedContent: false };

async function open(accounts: unknown[] = [own, tracking], props: React.ComponentProps<typeof DriveAutoPostSettings> = {}) {
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    let body: unknown = {};
    if (url === "/api/campaigns") body = [{ id: "campaign", name: "Synthetic campaign", fulfilment: "NORMAL", connectedAccounts: accounts }];
    else if (url === "/api/user/plan") body = { softwareFeaturesAvailable: true, isPro: true };
    else if (url === "/api/posts/premium-rail") body = { planEligible: true, railAvailable: true, balanceCredits: 100, accountStatus: "ACTIVE" };
    else if (url.startsWith("/api/drive/folders")) body = { folders: [] };
    // A saved folder that (somehow) still names the tracking-only id.
    else if (url.endsWith("/drive-watch")) body = config;
    return new Response(JSON.stringify(body), { status: 200 });
  }));
  render(<DriveAutoPostSettings {...props} />);
  fireEvent.click(await screen.findByTestId("drive-campaign-select"));
  fireEvent.click(await screen.findByRole("option", { name: /Synthetic campaign/ }));
  await screen.findByRole("button", { name: /Save Settings/ });
}

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it("offers the login account and never the tracking-only one", async () => {
  await open();
  expect(screen.getAllByText("@own.login").length).toBeGreaterThan(0);
  // Named once, in the reconnect notice (owner 2026-11-03), and nowhere else.
  expect(screen.getByTestId("tracking-only-notice")).toHaveTextContent("@trackcam on Instagram is tracking only.");
  expect(textOutsideTrackingNotice()).not.toContain("trackcam");
});

it("with only a tracking-only account, the notice replaces the empty state", async () => {
  const onShowAccounts = vi.fn();
  await open([tracking], { onShowAccounts });
  expect(screen.getByTestId("tracking-only-notice")).toHaveTextContent("@trackcam on Instagram is tracking only.");
  expect(screen.queryByTestId("drive-empty-rail")).not.toBeInTheDocument();
  // Hosted inside the Accounts modal: the link scrolls to that list instead.
  fireEvent.click(screen.getByRole("link", { name: /Connect accounts/ }));
  expect(onShowAccounts).toHaveBeenCalledTimes(1);
});
