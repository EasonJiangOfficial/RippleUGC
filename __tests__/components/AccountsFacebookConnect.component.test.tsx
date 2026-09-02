// @vitest-environment jsdom
/**
 * Accounts page — Facebook as a connectable platform (Phase 1, PFM path).
 *
 * Locks the UI contract for the Facebook integration:
 *   1. Facebook is one of the four items in the "Connect account" dropdown,
 *      alongside IG/TikTok/YouTube (owner, 2026-08-03: four per-platform
 *      buttons collapsed into one dropdown).
 *   2. Selecting it goes through the SAME warmed-up-account warning gate as
 *      the other platforms (no path to OAuth that skips the warning), and
 *      confirming opens the OAuth flow at /api/oauth/facebook.
 *   3. While connecting, the placeholder card says "Connecting Facebook
 *      account…" (not a mislabeled platform).
 *   4. A connected FACEBOOK account renders a card with its @username and
 *      the "Facebook" platform label.
 *
 * Mock setup mirrors AccountsConnectFlow.component.test.tsx.
 */
import React from "react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, within, fireEvent, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

// --- Mocks (mirroring AccountsConnectFlow.component.test.tsx) --------------

const openOAuthPopupMock = vi.fn();
// Partial mock: only the three LAUNCH entry points are stubbed, so the popup
// is recorded instead of really opened. Everything else (watchPopupClosed,
// isPopupDefinitelyOpen) comes from the real module — a hand-written full mock
// silently loses whatever the component starts using next, which is exactly
// how this file broke when the connect flow adopted watchPopupClosed.
vi.mock(import("@/lib/oauth-popup"), async (importOriginal) => ({
  ...(await importOriginal()),
  openOAuthPopup: (url: string) => openOAuthPopupMock(url),
  startOAuthFlow: (url: string) => ({
    mode: "popup" as const,
    window: openOAuthPopupMock(url),
  }),
  launchOAuthWithPopupFallback: (url: string) => ({
    mode: "popup" as const,
    window: openOAuthPopupMock(url),
  }),
}));

vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(""),
}));

const toastSuccess = vi.fn();
const toastError = vi.fn();
vi.mock("@/lib/toast-context", () => ({
  useToast: () => ({
    success: toastSuccess,
    error: toastError,
    warning: vi.fn(),
    info: vi.fn(),
  }),
}));

vi.mock("framer-motion", async () => {
  const ReactMod = await import("react");
  // A single stable component reused across renders — a `Proxy` `get` trap
  // that manufactures a NEW component on every access hands React a
  // different type each render, forcing a remount of everything below it
  // (detaches any element reference a test is mid-interaction with). See
  // AccountsContent.connect-dropdown.test.tsx's mock docblock for the traced
  // repro.
  const Stub = ReactMod.forwardRef(
    ({ children }: Record<string, unknown>, ref: unknown) =>
      ReactMod.createElement("div", { ref }, children as React.ReactNode),
  );
  return {
    motion: new Proxy({}, { get: () => Stub }),
    AnimatePresence: ({ children }: { children: React.ReactNode }) => children,
  };
});


// The default export was dropped when this became a modal body rather
// than a route (Auto Poster redesign, D5). Alias the NAMED export so the
// rest of the file — which renders `<AccountsPage />` — is unchanged.
import { AccountsContent as AccountsPage } from "@/components/accounts/AccountsContent";

interface AccountFixture {
  id: string;
  platform: string;
  username: string;
  platformUserId: string;
  provider: string;
  tokenExpiresAt: string | null;
  createdAt: string;
  tokenExpired: boolean;
  tokenExpiresInDays: number | null;
  cookieLinked: boolean;
  cookieExpired: boolean;
  cookieExpiresInDays: number | null;
  autoWarmup: boolean;
  hasProxy: boolean;
  campaignId: string | null;
  campaign: null;
  displayName: string | null;
  profilePictureUrl: string | null;
  followersCount: number | null;
  followsCount: number | null;
  mediaCount: number | null;
  biography: string | null;
  website: string | null;
  profileSyncedAt: string | null;
  fbPageName: string | null;
}

function makeFacebookAccount(over: Partial<AccountFixture> = {}): AccountFixture {
  return {
    id: "acc_fb_1",
    platform: "FACEBOOK",
    username: "ripple.page",
    platformUserId: "fbpage_1",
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
    mediaCount: 3,
    biography: null,
    website: null,
    profileSyncedAt: null,
    fbPageName: null,
    ...over,
  };
}

/** Route-aware fetch mock — /api/accounts serves `accountsRef.current`. */
function installFetch(accountsRef: { current: AccountFixture[] }) {
  const fetchMock = vi.fn((input: RequestInfo | URL) => {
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
        json: () => Promise.resolve({ created: [], updated: [], total: 0 }),
      } as unknown as Response);
    }
    if (url.includes("/api/accounts")) {
      return Promise.resolve({
        ok: true,
        json: () => Promise.resolve(accountsRef.current),
        // safeJson (lib/safe-json.ts) reads the body via `.text()` first,
        // not `.json()` — a real Response supports both, mock must too.
        text: () => Promise.resolve(JSON.stringify(accountsRef.current)),
      } as unknown as Response);
    }
    if (url.includes("/api/campaigns")) {
      return Promise.resolve({
        ok: true,
        json: () => Promise.resolve([]),
      } as unknown as Response);
    }
    return Promise.resolve({
      ok: true,
      json: () => Promise.resolve({}),
    } as unknown as Response);
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

describe("Accounts page — Facebook connect", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("lists Facebook in the Connect account dropdown, alongside the other platforms", async () => {
    installFetch({ current: [] });
    const user = userEvent.setup();
    render(<AccountsPage />);

    const trigger = await screen.findByTestId("connect-account-trigger");
    await user.click(trigger);
    const menu = await screen.findByRole("menu");
    // The original three are still present — Facebook is additive.
    expect(within(menu).getByRole("menuitem", { name: /Facebook/i })).toBeInTheDocument();
    expect(within(menu).getByRole("menuitem", { name: /Instagram/i })).toBeInTheDocument();
    expect(within(menu).getByRole("menuitem", { name: /TikTok/i })).toBeInTheDocument();
    expect(within(menu).getByRole("menuitem", { name: /YouTube/i })).toBeInTheDocument();
  });

  it("gates the Facebook connect behind the warmup warning, then opens /api/oauth/facebook", async () => {
    installFetch({ current: [] });
    openOAuthPopupMock.mockReturnValue({ closed: false });
    const user = userEvent.setup();
    render(<AccountsPage />);

    const trigger = await screen.findByTestId("connect-account-trigger");
    await user.click(trigger);
    const menu = await screen.findByRole("menu");
    await user.click(within(menu).getByRole("menuitem", { name: /Facebook/i }));
    // The warning modal interposes — OAuth must NOT have started yet.
    expect(openOAuthPopupMock).not.toHaveBeenCalled();

    fireEvent.click(screen.getByText(/I understand/i));
    expect(openOAuthPopupMock).toHaveBeenCalledWith("/api/oauth/facebook");

    // The connecting placeholder names the right platform.
    expect(
      screen.getByText(/Connecting Facebook account/i),
    ).toBeInTheDocument();
  });

  it("renders a connected FACEBOOK account card with username + platform label", async () => {
    installFetch({ current: [makeFacebookAccount()] });
    render(<AccountsPage />);

    await waitFor(() =>
      expect(screen.getByText("@ripple.page")).toBeInTheDocument(),
    );
    // The non-rich-profile branch renders the title-cased platform label.
    expect(screen.getByText("Facebook")).toBeInTheDocument();
  });
});
