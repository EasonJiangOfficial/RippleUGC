// @vitest-environment jsdom
/**
 * The converted-deal prompt on the accounts surface (owner 2026-10-21: boosted
 * deals = "Convert + in-app prompt"). A deal the server marks `boostEnded`
 * gets the exact owner-approved sentence and a connect that binds to THAT
 * deal. PARTNER rows (the retired boosted rail) are never listed.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, cleanup, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { pickOption, selectedText } from "@/__tests__/helpers/select-field";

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

/** Every URL the (faked) OAuth launcher was asked to open. */
const launchCalls: string[] = [];
vi.mock("@/lib/oauth-popup", () => ({
  launchOAuthWithPopupFallback: (url: string) => {
    launchCalls.push(url);
    return { mode: "popup" as const, window: { closed: false } as Window };
  },
  isPopupDefinitelyOpen: () => true,
  // Added with the popup-cancel watchdog: AccountsContent now subscribes to
  // the popup closing. No-op unsubscribe; this suite is not its subject.
  watchPopupClosed: () => () => {},
}));

import { AccountsContent } from "@/components/accounts/AccountsContent";

const CONFIRM = "I understand, continue";
const PROMPT = "Boosted posting has ended. Connect your own accounts to keep posting.";

type Campaign = { id: string; name: string; color: string | null; boostEnded?: boolean };

function installFetch(campaigns: Campaign[], accounts: unknown[] = []) {
  const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
    const url = typeof input === "string" ? input : input.toString();
    if (url.startsWith("/api/user/plan")) {
      return { ok: true, json: async () => ({ proFeaturesAvailable: false }) } as Response;
    }
    if (url.startsWith("/api/accounts/sync-from-pfm")) {
      return { ok: true, json: async () => ({}) } as Response;
    }
    if (url.startsWith("/api/accounts")) {
      return { ok: true, json: async () => accounts } as Response;
    }
    if (url.startsWith("/api/campaigns")) {
      return { ok: true, json: async () => campaigns } as Response;
    }
    return { ok: false, json: async () => ({}) } as Response;
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

beforeEach(() => {
  launchCalls.length = 0;
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("accounts surface — boost-ended prompt", () => {
  // SPEC CHANGE (review UI-3, 2026-10-22, under the owner's 2026-10-20 rule
  // "dont have ui repeating same info multiple times"): the notice used to
  // carry a second "Connect account" menu right under the header's identical
  // one. It now links to the converted deal, and a connect to that deal still
  // binds to it, through the page's one Connect control.
  it("names the converted deal with the exact prompt, links to it, and repeats no Connect control", async () => {
    installFetch([
      { id: "camp-1", name: "Study Content", color: null },
      { id: "camp-2", name: "Old Boost", color: null, boostEnded: true },
    ]);
    const user = userEvent.setup();
    render(<AccountsContent hideHeading />);

    const notice = await screen.findByTestId("boost-ended-notice");
    expect(notice).toHaveTextContent(PROMPT);
    expect(notice).toHaveTextContent("Old Boost");
    expect(screen.getAllByTestId("boost-ended-notice")).toHaveLength(1);
    expect(within(notice).getByRole("link")).toHaveAttribute("href", "/campaigns/camp-2");
    expect(within(notice).queryByText(/Connect account/)).toBeNull();
    expect(screen.getAllByText("Connect account")).toHaveLength(1);

    // The standard dropdown (owner 2026-10-29): open it, then pick the deal.
    await pickOption(screen.getByTestId("connect-campaign-target"), /Old Boost/);
    expect(selectedText(screen.getByTestId("connect-campaign-target"))).toMatch(/Old Boost/);
    await user.click(screen.getByTestId("connect-account-trigger"));
    await user.click(await screen.findByRole("menuitem", { name: /Instagram/i }));
    await user.click(screen.getByRole("button", { name: CONFIRM }));
    await waitFor(() => expect(launchCalls).toHaveLength(1));
    expect(launchCalls[0]).toBe("/api/oauth/instagram?campaignId=camp-2");
  });

  it("shows no prompt when no deal is boostEnded", async () => {
    installFetch([{ id: "camp-1", name: "Study Content", color: null, boostEnded: false }]);
    render(<AccountsContent hideHeading />);
    await screen.findByTestId("connect-campaign-target");
    expect(screen.queryByTestId("boost-ended-notice")).toBeNull();
    expect(screen.queryByText(PROMPT)).toBeNull();
  });

  it("never lists a PARTNER row", async () => {
    installFetch(
      [{ id: "camp-1", name: "Study Content", color: null }],
      [
        { id: "p1", platform: "INSTAGRAM", username: "partner_handle", platformUserId: "x", provider: "PARTNER", partnerManaged: true, tokenExpiresAt: null, createdAt: "2026-09-01T00:00:00.000Z", tokenExpired: false, tokenExpiresInDays: null, cookieLinked: false, cookieExpired: false, cookieExpiresInDays: null, autoWarmup: false, hasProxy: false, campaignId: "camp-1", campaign: null, displayName: null, profilePictureUrl: null, followersCount: null, followsCount: null, mediaCount: null },
      ],
    );
    render(<AccountsContent hideHeading />);
    await screen.findByTestId("connect-campaign-target");
    await screen.findByText(/No accounts connected yet/i);
    expect(screen.queryByText(/partner_handle/)).toBeNull();
    expect(screen.queryByTestId("boosted-mark")).toBeNull();
  });
});
