// @vitest-environment jsdom
/**
 * Accounts page — account-card stat cards.
 *
 * Regression guard for the user-reported bug: connected account cards showed
 * "FOLLOWERS 0" and "FOLLOWING 0" while POSTS rendered a real value (e.g. 96).
 *
 * Root cause: only `mediaCount` is reliably populated across providers —
 * POST_FOR_ME accounts never receive follower/following counts from upstream
 * (lib/providers/pfm-reconcile.ts only writes username/profilePictureUrl),
 * and /api/accounts back-fills `mediaCount` from the synced PlatformPost row
 * count but has no equivalent source for followers/following. Those two cards
 * therefore rendered a hard-coded 0.
 *
 * The fix (per the user) removes the FOLLOWERS and FOLLOWING stat cards from
 * the account card entirely and keeps POSTS. These tests lock that:
 *   1. A connected account renders POSTS with its media count, and NEITHER
 *      the "Followers" nor the "Following" label appears — even when the API
 *      response still carries non-null followersCount/followsCount.
 *   2. The POSTS card uses the mediaCount back-fill from /api/accounts.
 */
import React from "react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";

// --- Mocks (mirror AccountsConnectFlow.component.test.tsx) ----------------

const openOAuthPopupMock = vi.fn();
vi.mock("@/lib/oauth-popup", () => ({
  openOAuthPopup: (url: string) => openOAuthPopupMock(url),
  // The accounts page now launches connects via launchOAuthWithPopupFallback
  // (which wraps startOAuthFlow); this test doesn't trigger a connect, but the
  // mock must export both so the page's import resolves. Desktop popup path.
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
  return {
    motion: new Proxy(
      {},
      {
        get:
          () =>
          ({ children }: Record<string, unknown>) =>
            ReactMod.createElement("div", {}, children as React.ReactNode),
      },
    ),
    AnimatePresence: ({ children }: { children: React.ReactNode }) => children,
  };
});

vi.mock("@/components/engagement/BatchLinkCookiesModal", () => ({
  BatchLinkCookiesModal: () => null,
}));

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

function makeAccount(over: Partial<AccountFixture> = {}): AccountFixture {
  return {
    id: "acc_1",
    platform: "INSTAGRAM",
    username: "creator",
    platformUserId: "ig_1",
    provider: "POST_FOR_ME",
    tokenExpiresAt: null,
    createdAt: new Date("2026-05-01").toISOString(),
    tokenExpired: false,
    tokenExpiresInDays: null,
    cookieLinked: false,
    cookieExpired: false,
    cookieExpiresInDays: null,
    autoWarmup: false,
    hasProxy: false,
    campaignId: null,
    campaign: null,
    displayName: "Creator",
    profilePictureUrl: null,
    // Non-null on purpose: the API may still ship these, but the card must
    // not surface them anymore.
    followersCount: 100,
    followsCount: 50,
    mediaCount: 96,
    biography: null,
    website: null,
    profileSyncedAt: null,
    fbPageName: null,
    ...over,
  };
}

function installFetch(accounts: AccountFixture[]) {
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
        json: () => Promise.resolve(accounts),
        // safeJson (lib/safe-json.ts) reads the body via `.text()` first,
        // not `.json()` — a real Response supports both, mock must too.
        text: () => Promise.resolve(JSON.stringify(accounts)),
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

describe("Accounts page — account-card stat cards", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("renders POSTS but NOT the Followers / Following stat cards", async () => {
    installFetch([makeAccount()]);
    openOAuthPopupMock.mockReturnValue({ closed: false });

    render(<AccountsPage />);

    // Wait for the connected account card to render (its username appears).
    await waitFor(() =>
      expect(screen.getByText("@creator")).toBeInTheDocument(),
    );

    // POSTS card stays — both label and the media count are shown.
    expect(screen.getByText("Posts")).toBeInTheDocument();
    expect(screen.getByText("96")).toBeInTheDocument();

    // Followers / Following cards are gone — labels must not appear, and the
    // hard-coded "0" they used to render for unpopulated counts must not leak.
    expect(screen.queryByText("Followers")).not.toBeInTheDocument();
    expect(screen.queryByText("Following")).not.toBeInTheDocument();
    expect(screen.queryByText("100")).not.toBeInTheDocument();
    expect(screen.queryByText("50")).not.toBeInTheDocument();
  });

  it("does not show Followers / Following even when those counts are null (0 would have rendered before)", async () => {
    installFetch([
      makeAccount({ followersCount: null, followsCount: null, mediaCount: 12 }),
    ]);
    openOAuthPopupMock.mockReturnValue({ closed: false });

    render(<AccountsPage />);

    await waitFor(() =>
      expect(screen.getByText("@creator")).toBeInTheDocument(),
    );

    expect(screen.getByText("Posts")).toBeInTheDocument();
    expect(screen.getByText("12")).toBeInTheDocument();
    expect(screen.queryByText("Followers")).not.toBeInTheDocument();
    expect(screen.queryByText("Following")).not.toBeInTheDocument();
  });
});
