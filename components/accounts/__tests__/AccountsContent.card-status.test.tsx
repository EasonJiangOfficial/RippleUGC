// @vitest-environment jsdom
/**
 * One account card shows ONE status and ONE action.
 *
 * Owner, 2026-08-20, screenshot of a single card: a green "Active" badge, 201
 * posts, a campaign, and a blue "Reconnect" button in the footer — all at
 * once. "i reconnected this account on the campaign page yet it's still asking
 * to reconnect on the accounts popup".
 *
 * ROOT CAUSE: the two halves of the card read DIFFERENT predicates. The footer
 * button went through `shouldShowReconnectButton`, which carried a second
 * clause the badge did not read, so one account could satisfy one half and
 * not the other and render both states at once. Both halves now read
 * `tokenExpired` and nothing else.
 *
 * THIS MUST BE A RENDER TEST. `reconnect-button.test.ts` already pins the
 * predicate itself and passed throughout, and says so in its own header: "what
 * this doesn't cover (a wiring mistake in the JSX itself)". That was exactly
 * the defect. Asserting the predicate again would re-pin the half that was
 * never broken.
 *
 * The harness is lifted from `AccountsContent.connect-dropdown.test.tsx` — the
 * same framer-motion per-tag mock (a fresh component type per render remounts
 * the subtree and detaches held elements) and the same faked OAuth launcher.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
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

/** The owner's card: an aggregator row with a dead credential. */
const DEAD_ACCOUNT = {
  id: "ca_outstand",
  platform: "TIKTOK",
  username: "writingwitheason",
  provider: "POST_FOR_ME",
  campaignId: null,
  mediaCount: 201,
  followersCount: 0,
  tokenExpired: true,
  tokenExpiresAt: null,
  tokenExpiresInDays: null,
  createdAt: "2026-06-16T00:00:00.000Z",
};

/**
 * REAL `Response` objects, not `{ ok, json }` stubs: `fetchAccounts` parses
 * through `lib/safe-json.ts`, which reads the body itself. A duck-typed stub
 * makes it return null and the page renders its empty state, which is what a
 * first pass at this file did — the assertions then failed for a reason that
 * had nothing to do with the defect.
 */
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

describe("an account card never shows two contradictory states", () => {
  beforeEach(() => installFetch([DEAD_ACCOUNT]));

  it("does NOT show Active next to a Reconnect button", async () => {
    render(<AccountsContent hideHeading />);
    // The reconnect action is the truth for this account...
    expect(
      await screen.findByRole("button", { name: /Reconnect/i }),
    ).toBeInTheDocument();
    // ...so the badge must not claim the opposite.
    expect(screen.queryByText("Active")).not.toBeInTheDocument();
  });

  it("names the state instead, using the shared label", async () => {
    render(<AccountsContent hideHeading />);
    expect(await screen.findByText("Needs Reconnect")).toBeInTheDocument();
  });
});

describe("a healthy account is unchanged", () => {
  beforeEach(() =>
    installFetch([
      // A HEALTHY OUTSTAND row while POST_FOR_ME is the default provider.
      // This is the #1396 regression: it must read Active, not Reconnect.
      { ...DEAD_ACCOUNT, provider: "OUTSTAND", tokenExpired: false },
    ]),
  );

  it("shows Active and offers no Reconnect", async () => {
    render(<AccountsContent hideHeading />);
    expect(await screen.findByText("Active")).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /^Reconnect$/i }),
    ).not.toBeInTheDocument();
  });
});

describe("a genuinely expired credential still reads as expired", () => {
  beforeEach(() =>
    installFetch([
      {
        ...DEAD_ACCOUNT,
        provider: "YOUTUBE_DIRECT",
        platform: "YOUTUBE",
        tokenExpired: true,
      },
    ]),
  );

  it("shows the direct-provider label and the Reconnect button, and no Active", async () => {
    render(<AccountsContent hideHeading />);
    expect(await screen.findByText("Token Expired")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Reconnect/i })).toBeInTheDocument();
    expect(screen.queryByText("Active")).not.toBeInTheDocument();
  });
});

/**
 * A channel converted to YOUTUBE_DIRECT holds a Google access token that lives
 * ONE HOUR and refreshes on demand, so the route reports `tokenExpiresInDays`
 * 0 (or -1) on a perfectly healthy row. Like TikTok's 24h token, that must
 * read Active, never "Expires in 0d".
 */
describe("a healthy YOUTUBE_DIRECT channel with an hour-long token", () => {
  beforeEach(() =>
    installFetch([
      {
        ...DEAD_ACCOUNT,
        id: "ca_yt_direct",
        provider: "YOUTUBE_DIRECT",
        platform: "YOUTUBE",
        username: "My Channel",
        tokenExpired: false,
        tokenExpiresInDays: 0,
      },
    ]),
  );

  it("shows Active and no expiry warning", async () => {
    render(<AccountsContent hideHeading />);
    expect(await screen.findByText("Active")).toBeInTheDocument();
    expect(screen.queryByText(/Expires in/)).not.toBeInTheDocument();
  });
});
