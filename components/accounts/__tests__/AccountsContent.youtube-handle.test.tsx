// @vitest-environment jsdom
/**
 * A stored YouTube handle renders with exactly ONE "@".
 *
 * Owner, 2026-08-20, screenshot of the composer's "Where should it post?"
 * step: "@@writingwitheason". YouTube's own handle format INCLUDES the "@",
 * so 5 of 120 live YOUTUBE rows store "@name" while INSTAGRAM / TIKTOK /
 * FACEBOOK store bare names. The UI prepended "@" unconditionally.
 *
 * The fix is display-only — `lib/platform-display.ts`'s `formatHandle` — and
 * the stored column is untouched, because `lib/accounts/retire-superseded.ts`
 * matches superseded rows on it.
 *
 * THIS MUST BE A RENDER TEST. The helper's own unit tests
 * (lib/__tests__/platform-display.test.ts) pin the string; they cannot see a
 * surface that still concatenates its own "@". Harness lifted from
 * AccountsContent.card-status.test.tsx.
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

const BASE = {
  provider: "OUTSTAND",
  campaignId: null,
  mediaCount: 12,
  followersCount: 0,
  tokenExpired: false,
  tokenExpiresAt: null,
  tokenExpiresInDays: null,
  createdAt: "2026-06-16T00:00:00.000Z",
};

/** Stored WITH the leading "@" — YouTube's own format, 5 live rows. */
const YT_STORED_WITH_AT = {
  ...BASE,
  id: "ca_yt_at",
  platform: "YOUTUBE",
  username: "@writingwitheason",
};
/** Stored bare — the other 115 YouTube rows and every other platform. */
const YT_STORED_BARE = {
  ...BASE,
  id: "ca_yt_bare",
  platform: "YOUTUBE",
  username: "ripplecreator",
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

describe("a YouTube handle renders with exactly one @", () => {
  it("does not double the @ on a handle stored as @name", async () => {
    installFetch([YT_STORED_WITH_AT]);
    render(<AccountsContent hideHeading />);
    expect(await screen.findByText("@writingwitheason")).toBeInTheDocument();
    expect(screen.queryByText(/@@/)).not.toBeInTheDocument();
  });

  it("still adds the @ to a handle stored bare", async () => {
    installFetch([YT_STORED_BARE]);
    render(<AccountsContent hideHeading />);
    expect(await screen.findByText("@ripplecreator")).toBeInTheDocument();
  });

  it("renders both shapes identically when they sit side by side", async () => {
    installFetch([YT_STORED_WITH_AT, YT_STORED_BARE]);
    const { container } = render(<AccountsContent hideHeading />);
    await screen.findByText("@writingwitheason");
    expect(container.textContent ?? "").not.toContain("@@");
  });
});
