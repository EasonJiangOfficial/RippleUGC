// @vitest-environment jsdom
/**
 * Closing the OAuth popup CANCELS the connect.
 *
 * Owner report, 2026-09-01: "if a person exits the window for connecting their
 * account with oauth it shouldnt get stuck with connecting account on the card
 * with the loading bar, it should cancel".
 *
 * The old popup-closed watchdog force-started `runConnectPolling`. Phase 1 of
 * that loop falls back to "any account of this platform" when it cannot spot a
 * brand-new row, so on a reconnect — or any connect for a platform the creator
 * already has an account on — an ABANDONED connect matched the pre-existing row
 * on its first attempt and dropped into phase 2, painting a "Syncing…" progress
 * bar over an account nobody had touched for up to 20 x 3s.
 *
 * Both halves are asserted here: the "Connecting…" placeholder goes away, and
 * no "Syncing…" bar is ever fabricated on the existing card.
 */
import React from "react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, within, fireEvent, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const popupHandle: { closed: boolean } = { closed: false };
vi.mock(import("@/lib/oauth-popup"), async (importOriginal) => ({
  ...(await importOriginal()),
  launchOAuthWithPopupFallback: () => ({
    mode: "popup" as const,
    window: popupHandle as unknown as Window,
  }),
}));

vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(""),
}));

vi.mock("@/lib/toast-context", () => ({
  useToast: () => ({
    success: vi.fn(),
    error: vi.fn(),
    warning: vi.fn(),
    info: vi.fn(),
  }),
}));

vi.mock("framer-motion", async () => {
  const ReactMod = await import("react");
  const Stub = ReactMod.forwardRef(
    ({ children }: Record<string, unknown>, ref: unknown) =>
      ReactMod.createElement("div", { ref }, children as React.ReactNode),
  );
  return {
    motion: new Proxy({}, { get: () => Stub }),
    AnimatePresence: ({ children }: { children: React.ReactNode }) => children,
  };
});

import { AccountsContent } from "@/components/accounts/AccountsContent";

const tiktokAccount = {
  id: "acc_tt_1",
  platform: "TIKTOK",
  username: "writingwitheason",
  platformUserId: "tt_1",
  provider: "POST_FOR_ME",
  tokenExpiresAt: null,
  createdAt: new Date("2026-06-01").toISOString(),
  tokenExpired: false,
  tokenExpiresInDays: null,
  cookieLinked: false,
  cookieExpired: false,
  cookieExpiresInDays: null,
  autoWarmup: false,
  hasProxy: false,
  campaignId: null,
  campaign: null,
  displayName: null,
  profilePictureUrl: null,
  followersCount: null,
  followsCount: null,
  mediaCount: 12,
  biography: null,
  website: null,
  profileSyncedAt: null,
  fbPageName: null,
};

function installFetch() {
  const body = [tiktokAccount];
  vi.stubGlobal(
    "fetch",
    vi.fn((input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.includes("/api/user/plan")) {
        return Promise.resolve({
          ok: true,
          json: () => Promise.resolve({ isPro: true }),
        } as unknown as Response);
      }
      if (url.includes("/api/accounts/sync-from-pfm")) {
        return Promise.resolve({
          ok: true,
          json: () => Promise.resolve({ total: 0 }),
        } as unknown as Response);
      }
      if (url.includes("/api/accounts")) {
        return Promise.resolve({
          ok: true,
          json: () => Promise.resolve(body),
          text: () => Promise.resolve(JSON.stringify(body)),
        } as unknown as Response);
      }
      return Promise.resolve({
        ok: true,
        json: () => Promise.resolve([]),
      } as unknown as Response);
    }),
  );
}

describe("Accounts — closing the OAuth popup cancels the connect", () => {
  beforeEach(() => {
    popupHandle.closed = false;
    vi.clearAllMocks();
    vi.spyOn(console, "error").mockImplementation(() => {});
    installFetch();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("clears the Connecting placeholder and never fakes a Syncing bar", async () => {
    const user = userEvent.setup();
    render(<AccountsContent />);

    await user.click(await screen.findByTestId("connect-account-trigger"));
    const menu = await screen.findByRole("menu");
    await user.click(within(menu).getByRole("menuitem", { name: /TikTok/i }));
    fireEvent.click(screen.getByText(/I understand/i));

    // The spinner the click set.
    expect(screen.getByText(/Connecting TikTok account/i)).toBeInTheDocument();

    // The user closes the OAuth window without finishing.
    popupHandle.closed = true;
    // Real timers: watchPopupClosed polls every 500ms, then
    // CONNECT_POPUP_CLOSED_GRACE_MS (2000ms) before it cancels.
    await waitFor(
      () =>
        expect(screen.queryByText(/Connecting TikTok account/i)).toBeNull(),
      { timeout: 6000 },
    );
    expect(screen.queryByText(/Syncing/i)).toBeNull();
    // The existing account is still shown, with its real post count.
    expect(screen.getByText("@writingwitheason")).toBeInTheDocument();
  });
});
