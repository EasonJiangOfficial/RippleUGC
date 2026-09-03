// @vitest-environment jsdom
/**
 * AccountsContent — boosted / PARTNER handles are read-only for the creator.
 * Display uses provider === "PARTNER". partnerManaged is wire-only.
 * Empty list on an all-boosted creator must not say Connect an account.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, cleanup, within } from "@testing-library/react";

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
    motion: new Proxy(
      {},
      { get: (_t, tag: string) => (stableTags[tag] ??= makeTag(tag)) },
    ),
  };
});
vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("@/components/ImpersonationBanner", () => ({
  useImpersonation: () => ({ readOnly: false }),
}));
vi.mock("@/lib/toast-context", () => ({
  useToast: () => ({
    success: vi.fn(),
    error: vi.fn(),
    warning: vi.fn(),
    info: vi.fn(),
  }),
}));
vi.mock("@/lib/oauth-popup", () => ({
  launchOAuthWithPopupFallback: () => ({
    mode: "popup" as const,
    window: { closed: false } as Window,
  }),
  isPopupDefinitelyOpen: () => true,
  // Added with the popup-cancel watchdog: AccountsContent now subscribes to
  // the popup closing. No-op unsubscribe; this suite is not its subject.
  watchPopupClosed: () => () => {},
}));

import { AccountsContent } from "@/components/accounts/AccountsContent";
import { BOOSTED_MANAGED_BY_RIPPLE } from "@/lib/plan/boosted-campaigns";

function partnerAccount(over: Record<string, unknown> = {}) {
  return {
    id: "acc-partner",
    platform: "INSTAGRAM",
    username: "ripple_ig",
    platformUserId: "partner:ripple_ig",
    provider: "PARTNER",
    partnerManaged: true,
    tokenExpiresAt: null,
    createdAt: "2026-08-01T00:00:00.000Z",
    tokenExpired: false,
    tokenExpiresInDays: null,
    cookieLinked: false,
    cookieExpired: false,
    cookieExpiresInDays: null,
    autoWarmup: false,
    hasProxy: false,
    campaignId: "camp-boosted",
    campaign: { id: "camp-boosted", name: "Boosted", color: null },
    displayName: null,
    profilePictureUrl: null,
    followersCount: null,
    followsCount: null,
    mediaCount: null,
    biography: null,
    website: null,
    profileSyncedAt: null,
    fbPageName: null,
    ...over,
  };
}

function oauthAccount(over: Record<string, unknown> = {}) {
  return partnerAccount({
    id: "acc-oauth",
    username: "self_ig",
    platformUserId: "ig-oauth-1",
    provider: "POST_FOR_ME",
    partnerManaged: false,
    campaignId: "camp-normal",
    campaign: { id: "camp-normal", name: "Normal", color: null },
    ...over,
  });
}

function installFetch(
  payload: Record<string, unknown>[] = [],
  campaigns: Record<string, unknown>[] = [],
) {
  const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
    const url = typeof input === "string" ? input : input.toString();
    if (url.startsWith("/api/user/plan")) {
      return { ok: true, json: async () => ({ proFeaturesAvailable: true }) } as Response;
    }
    if (url.startsWith("/api/accounts/sync-from-pfm")) {
      return { ok: true, json: async () => ({}) } as Response;
    }
    if (url.startsWith("/api/accounts")) {
      const body = JSON.stringify(payload);
      return {
        ok: true,
        json: async () => payload,
        text: async () => body,
      } as Response;
    }
    if (url.startsWith("/api/campaigns")) {
      return { ok: true, json: async () => campaigns } as Response;
    }
    return { ok: false, json: async () => ({}) } as Response;
  });
  vi.stubGlobal("fetch", fetchMock);
}

beforeEach(() => {
  installFetch();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("AccountsContent — partner handles are read-only", () => {
  it("shows the linked handle and the shared boosted mark, not a text pill", async () => {
    installFetch([partnerAccount()]);
    render(<AccountsContent hideHeading />);

    const card = await screen.findByTestId("account-card-acc-partner");
    expect(within(card).getByText("@ripple_ig")).toBeTruthy();
    // ⛳ Owner, 2026-08-31: *"instead of managed by ripple team put the
    // boosted tag graphic on the card"*. The SHARED mark
    // (components/posts/BoostedMark.tsx), by its testid — a hand-rolled
    // look-alike must not satisfy this.
    const mark = within(card).getByTestId("boosted-mark");
    expect(mark).toBeTruthy();
    // The sentence is gone from the card, but the fact it carried is not: it
    // is the hover copy on the mark.
    expect(mark.getAttribute("title")).toBe(BOOSTED_MANAGED_BY_RIPPLE);
    expect(card.textContent).not.toMatch(/Managed by the Ripple team/);
  });

  it("does not put the boosted mark on a normal OAuth card", async () => {
    installFetch([oauthAccount()]);
    render(<AccountsContent hideHeading />);
    const card = await screen.findByTestId("account-card-acc-oauth");
    expect(within(card).queryByTestId("boosted-mark")).toBeNull();
    // and that card keeps its own status pill exactly as it was
    expect(within(card).getByText("Active")).toBeTruthy();
  });

  it("hides Reconnect and Disconnect on a partner row", async () => {
    installFetch([partnerAccount({ tokenExpired: true })]);
    render(<AccountsContent hideHeading />);
    const card = await screen.findByTestId("account-card-acc-partner");

    expect(within(card).queryByRole("button", { name: /Reconnect/i })).toBeNull();
    expect(within(card).queryByRole("button", { name: /Disconnect/i })).toBeNull();
  });

  it("hides the campaign picker on a partner row", async () => {
    installFetch([partnerAccount()]);
    render(<AccountsContent hideHeading />);
    const card = await screen.findByTestId("account-card-acc-partner");
    expect(within(card).queryByRole("combobox")).toBeNull();
    expect(card.querySelector("select")).toBeNull();
  });

  it("still lets an OAuth row disconnect", async () => {
    installFetch([oauthAccount()]);
    render(<AccountsContent hideHeading />);
    const card = await screen.findByTestId("account-card-acc-oauth");
    expect(within(card).getByRole("button", { name: /Disconnect/i })).toBeTruthy();
  });
});

describe("AccountsContent — empty list stays today's copy", () => {
  it("keeps 'No accounts connected yet' and does not mention the onboarding call", async () => {
    installFetch([]);
    render(<AccountsContent hideHeading />);

    // ⛳ THE COPY IS TWO LINES, NOT ONE SENTENCE. This asserted the pre-#1437
    // string "No accounts connected yet. Connect an account to get started.".
    // The Linear/Notion redesign split it into a heading plus a supporting
    // line, and this file arrived on the merge still pinning the old wording —
    // the assertion, not the component, is what went stale. The PROPERTY under
    // test is unchanged and is what the three checks below actually secure:
    // the ordinary empty state, never the boosted one.
    expect(await screen.findByText("No accounts connected yet")).toBeTruthy();
    expect(
      screen.getByText(/Connect Instagram, TikTok, YouTube or Facebook/),
    ).toBeTruthy();
    expect(screen.queryByTestId("boosted-accounts-empty")).toBeNull();
    expect(screen.queryByText(/onboarding call/i)).toBeNull();
    expect(document.body.textContent).not.toMatch(/coming\s*soon/i);
  });
});

describe("AccountsContent — boosted empty list does not say Connect", () => {
  it("tells a boosted-only creator the partner attaches handles", async () => {
    installFetch([], [
      { id: "camp-boosted", name: "Boosted", color: null, fulfilment: "BOOSTED" },
    ]);
    render(<AccountsContent hideHeading />);

    expect(await screen.findByTestId("boosted-accounts-empty")).toBeTruthy();
    // Same copy update as above: the ordinary empty state must be ABSENT here.
    expect(screen.queryByText("No accounts connected yet")).toBeNull();
    expect(screen.queryByTestId("connect-account-trigger")).toBeNull();
  });
});
