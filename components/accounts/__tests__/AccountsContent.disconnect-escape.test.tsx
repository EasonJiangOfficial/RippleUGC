// @vitest-environment jsdom
/**
 * There is ALWAYS a way out of a campaign's occupied platform slot.
 *
 * The footer was a strict ternary — `shouldShowReconnectButton(account) ?
 * <Reconnect/> : <Disconnect/>`. Under the Post for Me -> Outstand cutover
 * that predicate is true for every stored Post for Me row (503 of them on
 * production), so NO account rendered a Disconnect button at all.
 *
 * That closed a loop. A creator who renames their handle before reconnecting
 * gets a NEW row (no campaign) while the stale row keeps the campaign —
 * `findSupersededAccounts` matches on the normalized handle, so a renamed
 * account is never retired. Assigning the new row to that campaign 409s with
 * "Disconnect that account first", and the only control that could satisfy it
 * was not on screen.
 *
 * Harness lifted from AccountsContent.card-status.test.tsx.
 */
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, cleanup } from "@testing-library/react";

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
  launchOAuthWithPopupFallback: () => ({ mode: "popup" as const, window: { closed: false } as Window }),
  isPopupDefinitelyOpen: () => true,
  // Added with the popup-cancel watchdog: AccountsContent now subscribes to
  // the popup closing. No-op unsubscribe; this suite is not its subject.
  watchPopupClosed: () => () => {},
}));

import { AccountsContent } from "@/components/accounts/AccountsContent";

const STALE_ACCOUNT = {
  id: "ca_stale",
  platform: "INSTAGRAM",
  username: "old",
  provider: "POST_FOR_ME",
  campaignId: "camp-1",
  mediaCount: 12,
  followersCount: 0,
  tokenExpired: true,
  tokenExpiresAt: null,
  tokenExpiresInDays: null,
  createdAt: "2026-06-16T00:00:00.000Z",
};

function json(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

function installFetch(accounts: unknown[]) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.startsWith("/api/user/plan")) return json({ isPro: false });
      if (url.startsWith("/api/accounts/sync-from-pfm")) return json({});
      if (url.startsWith("/api/accounts")) return json(accounts);
      if (url.startsWith("/api/campaigns")) return json([]);
      return new Response("{}", { status: 404 });
    }),
  );
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("an account flagged for reconnect can still be disconnected", () => {
  it("renders BOTH Reconnect and Disconnect", async () => {
    installFetch([STALE_ACCOUNT]);
    render(<AccountsContent hideHeading />);
    expect(
      await screen.findByRole("button", { name: /Reconnect/i }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /Disconnect/i }),
    ).toBeInTheDocument();
  });

  it("offers Disconnect for a credential-expired account too", async () => {
    installFetch([
      { ...STALE_ACCOUNT, tokenExpired: true },
    ]);
    render(<AccountsContent hideHeading />);
    expect(
      await screen.findByRole("button", { name: /Disconnect/i }),
    ).toBeInTheDocument();
  });
});

describe("a healthy account is unchanged", () => {
  it("shows Disconnect and no Reconnect", async () => {
    installFetch([
      {
        ...STALE_ACCOUNT,
        provider: "OUTSTAND",
        tokenExpired: false,
      },
    ]);
    render(<AccountsContent hideHeading />);
    expect(
      await screen.findByRole("button", { name: /Disconnect/i }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /Reconnect/i }),
    ).not.toBeInTheDocument();
  });
});
