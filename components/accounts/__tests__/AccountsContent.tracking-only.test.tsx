// @vitest-environment jsdom
/**
 * The Accounts page card for a tracking-only account (added by username by a
 * coach, provider PUBLIC_HANDLE). Owner 2026-11-03: "if they want to post tell
 * them to connect their accounts again to post".
 *
 * The card shows the "Tracking only" chip, the line telling the student how
 * to post, and a "Log in" button that starts the page's normal connect flow
 * for that platform, carrying the account's UGC deal. It never shows Active,
 * an expiry, or Reconnect. Remove calls the account DELETE (a soft disconnect
 * on the server for these rows).
 *
 * Harness lifted from AccountsContent.card-status.test.tsx.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, cleanup, fireEvent, waitFor } from "@testing-library/react";

const launch = vi.hoisted(() =>
  vi.fn(() => ({ mode: "popup" as const, window: { closed: false } as Window })),
);

vi.mock("framer-motion", () => {
  const React = require("react");
  const stableTags: Record<string, unknown> = {};
  const makeTag = (tag: string) =>
    React.forwardRef((props: Record<string, unknown>, ref: unknown) => {
      const { initial, animate, exit, transition, ...rest } = props;
      return React.createElement(tag, { ...rest, ref });
    });
  return {
    AnimatePresence: ({ children }: { children: React.ReactNode }) => children,
    motion: new Proxy({}, { get: (_t, tag: string) => (stableTags[tag] ??= makeTag(tag)) }),
  };
});
vi.mock("next/navigation", () => ({ useSearchParams: () => new URLSearchParams() }));
vi.mock("@/components/ImpersonationBanner", () => ({
  useImpersonation: () => ({ readOnly: false }),
}));
vi.mock("@/lib/toast-context", () => ({
  useToast: () => ({ success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() }),
}));
vi.mock("@/lib/oauth-popup", () => ({
  launchOAuthWithPopupFallback: launch,
  isPopupDefinitelyOpen: () => true,
  watchPopupClosed: () => () => {},
}));
// The warmed-up-account warning is its own suite's subject: pass straight
// through to the connect so this one can see which URL it launches.
vi.mock("@/lib/hooks/useConnectWithWarning", () => ({
  useConnectWithWarning: (run: (p: string) => void) => ({
    requestConnect: run,
    modalProps: { open: false, platform: null, onConfirm: () => {}, onCancel: () => {} },
  }),
}));
vi.mock("@/components/accounts/ConnectWarmupWarningModal", () => ({
  ConnectWarmupWarningModal: () => null,
}));

import { AccountsContent } from "@/components/accounts/AccountsContent";

const TRACKING = {
  id: "ca_handle",
  platform: "INSTAGRAM",
  username: "maya.creates",
  platformUserId: "handle:maya.creates",
  provider: "PUBLIC_HANDLE",
  trackingOnly: true,
  campaignId: "deal-1",
  campaign: { id: "deal-1", name: "Glow Serum", color: null },
  mediaCount: 12,
  followersCount: null,
  // Even a stale "expired" flag must not turn this into a reconnect card.
  tokenExpired: true,
  tokenExpiresAt: null,
  tokenExpiresInDays: null,
  createdAt: "2026-11-03T00:00:00.000Z",
};

function json(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  launch.mockClear();
  fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input.toString();
    if (url.startsWith("/api/user/plan")) return json({ isPro: false });
    if (url.startsWith("/api/accounts/sync-from-pfm")) return json({});
    if (url === "/api/accounts/ca_handle" && init?.method === "DELETE") return json({ success: true });
    if (url.startsWith("/api/accounts")) return json([TRACKING]);
    if (url.startsWith("/api/campaigns")) return json([{ id: "deal-1", name: "Glow Serum", color: null }]);
    return new Response("{}", { status: 404 });
  });
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("a tracking-only account card", () => {
  it("shows the chip and the line, and no Active, expiry or Reconnect", async () => {
    render(<AccountsContent hideHeading />);
    expect(await screen.findByTestId("tracking-only-badge")).toHaveTextContent("Tracking only");
    expect(
      screen.getByText((_, el) => el?.tagName === "P" && el.textContent === "Views update on their own. Log in to post from Ripple."),
    ).toBeInTheDocument();
    expect(screen.queryByText("Active")).not.toBeInTheDocument();
    expect(screen.queryByText(/Needs Reconnect|Token Expired|Expires in/)).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Reconnect/i })).not.toBeInTheDocument();
  });

  it("Log in starts the normal connect for that platform, carrying the account's UGC deal", async () => {
    render(<AccountsContent hideHeading />);
    fireEvent.click(await screen.findByRole("button", { name: "Log in" }));
    expect(launch).toHaveBeenCalledWith("/api/oauth/instagram?campaignId=deal-1");
  });

  it("Remove calls the account DELETE", async () => {
    vi.spyOn(window, "confirm").mockReturnValue(true);
    render(<AccountsContent hideHeading />);
    fireEvent.click(await screen.findByRole("button", { name: "Remove" }));
    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith("/api/accounts/ca_handle", { method: "DELETE" }),
    );
    expect(window.confirm).toHaveBeenCalledWith(
      "Stop tracking this account? The views Ripple already has stay.",
    );
  });

  it("says Added, not Connected, in the footer", async () => {
    render(<AccountsContent hideHeading />);
    await screen.findByTestId("tracking-only-badge");
    expect(screen.getByText(/^Added /)).toBeInTheDocument();
    expect(screen.queryByText(/^Connected /)).not.toBeInTheDocument();
  });
});
