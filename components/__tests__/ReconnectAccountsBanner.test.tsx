// @vitest-environment jsdom
/**
 * ReconnectAccountsBanner — the "one of your connections is dead" notice.
 *
 * The behaviours that must hold, in order of how badly a regression would
 * hurt:
 *
 *   1. IT FIRES ON OBSERVED BREAKAGE ONLY (`tokenExpired`, i.e. a stamped
 *      needsReauthAt for an aggregator row). It used to fire on PROVIDER
 *      MISMATCH, which was about to tell ten working OUTSTAND accounts they
 *      could not post. A healthy account NEVER sees this banner, whatever
 *      provider it is stored against.
 *   2. It is driven by REAL per-account state — a creator who has already
 *      reconnected, or who has no connected accounts, sees nothing. It is
 *      never shown to everyone unconditionally.
 *   3. Its copy states what to do and why, contains no em dash, promises no
 *      date, and never claims posting is down (that is
 *      PostingPausedBanner's separate state).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import { ReconnectAccountsBanner } from "@/components/ReconnectAccountsBanner";

vi.mock("next/link", () => ({
  default: ({
    children,
    href,
  }: {
    children: React.ReactNode;
    href: string;
  }) => <a href={href}>{children}</a>,
}));

const TESTID = "reconnect-accounts-banner";

function mockAccounts(accounts: unknown[]) {
  const fetchMock = vi.fn().mockResolvedValue({
    ok: true,
    json: async () => accounts,
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

beforeEach(() => {
  vi.restoreAllMocks();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("healthy accounts on a NON-default provider (the #1396 regression)", () => {
  it("shows NOTHING for a healthy OUTSTAND account", async () => {
    mockAccounts([
      {
        id: "a1",
        platform: "INSTAGRAM",
        provider: "OUTSTAND",
        tokenExpired: false,
      },
    ]);
    const { container } = render(<ReconnectAccountsBanner />);
    await waitFor(() => expect(global.fetch).toHaveBeenCalled());
    expect(container.firstChild).toBeNull();
    expect(screen.queryByTestId(TESTID)).toBeNull();
  });

  it("shows NOTHING for a healthy POST_FOR_ME account (the 503-row guard)", async () => {
    mockAccounts([
      {
        id: "a1",
        platform: "INSTAGRAM",
        provider: "POST_FOR_ME",
        tokenExpired: false,
      },
    ]);
    const { container } = render(<ReconnectAccountsBanner />);
    await waitFor(() => expect(global.fetch).toHaveBeenCalled());
    expect(container.firstChild).toBeNull();
  });

  it("DOES show for a dead OUTSTAND account", async () => {
    mockAccounts([
      {
        id: "a1",
        platform: "INSTAGRAM",
        provider: "OUTSTAND",
        tokenExpired: true,
      },
    ]);
    render(<ReconnectAccountsBanner />);
    const el = await screen.findByTestId(TESTID);
    expect(el.textContent).toContain("Reconnect your Instagram account.");
  });

  it("DOES show for a dead POST_FOR_ME account", async () => {
    mockAccounts([
      {
        id: "a1",
        platform: "TIKTOK",
        provider: "POST_FOR_ME",
        tokenExpired: true,
      },
    ]);
    render(<ReconnectAccountsBanner />);
    const el = await screen.findByTestId(TESTID);
    expect(el.textContent).toContain("Reconnect your TikTok account.");
  });
});

describe("a dead connection", () => {
  it("shows for a creator whose connection can no longer publish", async () => {
    mockAccounts([
      { id: "a1", platform: "INSTAGRAM", tokenExpired: true },
    ]);
    render(<ReconnectAccountsBanner />);
    const el = await screen.findByTestId(TESTID);
    expect(el.textContent).toContain("Reconnect your Instagram account.");
    expect(el.textContent).toContain("Reconnect now");
  });

  it("names the count and the platforms when several are stale", async () => {
    mockAccounts([
      { id: "a1", platform: "INSTAGRAM", tokenExpired: true },
      { id: "a2", platform: "TIKTOK", tokenExpired: true },
    ]);
    render(<ReconnectAccountsBanner />);
    const el = await screen.findByTestId(TESTID);
    expect(el.textContent).toContain("Reconnect your 2 social accounts");
    expect(el.textContent).toContain("Instagram and TikTok");
  });

  it("shows NOTHING for a creator who has already reconnected", async () => {
    mockAccounts([
      { id: "a1", platform: "INSTAGRAM", tokenExpired: false },
      { id: "a2", platform: "TIKTOK", tokenExpired: false },
    ]);
    const { container } = render(<ReconnectAccountsBanner />);
    await waitFor(() => expect(global.fetch).toHaveBeenCalled());
    expect(container.firstChild).toBeNull();
  });

  it("shows NOTHING for a creator with no connected accounts", async () => {
    mockAccounts([]);
    const { container } = render(<ReconnectAccountsBanner />);
    await waitFor(() => expect(global.fetch).toHaveBeenCalled());
    expect(container.firstChild).toBeNull();
  });

  it("fails quiet when /api/accounts errors", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("offline")));
    const { container } = render(<ReconnectAccountsBanner />);
    await waitFor(() => expect(global.fetch).toHaveBeenCalled());
    expect(container.firstChild).toBeNull();
  });

  it("links to the accounts surface, not a dead route", async () => {
    mockAccounts([
      { id: "a1", platform: "INSTAGRAM", tokenExpired: true },
    ]);
    render(<ReconnectAccountsBanner />);
    const link = await screen.findByRole("link", { name: /reconnect now/i });
    expect(link.getAttribute("href")).toContain("/posts/create");
  });

  it("is announced politely and offers a labelled dismiss control", async () => {
    mockAccounts([
      { id: "a1", platform: "INSTAGRAM", tokenExpired: true },
    ]);
    render(<ReconnectAccountsBanner />);
    const el = await screen.findByTestId(TESTID);
    expect(el.getAttribute("role")).toBe("status");
    expect(el.getAttribute("aria-live")).toBe("polite");
    expect(
      screen.getByRole("button", { name: "Dismiss reconnect notice" }),
    ).toBeTruthy();
  });
});

describe("copy rules", () => {
  it("has no em dash, promises no date, and never says posting is down", async () => {
    mockAccounts([
      { id: "a1", platform: "INSTAGRAM", tokenExpired: true },
    ]);
    render(<ReconnectAccountsBanner />);
    const text = (await screen.findByTestId(TESTID)).textContent ?? "";

    expect(text).not.toContain("—"); // em dash
    expect(text).not.toMatch(/\b(hours|days|weeks|soon|shortly|tomorrow)\b/i);
    expect(text).not.toMatch(/posting is (down|paused|off)/i);
    // States what to do and why.
    expect(text).toMatch(/reconnect/i);
    expect(text).toMatch(/cannot publish/i);
    // Saved work remains, but a broken connection can prevent its publication.
    // Do not promise scheduled posts are unaffected beside “cannot publish”.
    expect(text).toMatch(/published videos and earnings are saved/i);
    expect(text).toMatch(/scheduled posts need a working connection to publish/i);
    expect(text).not.toMatch(/not affected/i);
    // The provider-migration claim is exactly what was wrong.
    expect(text).not.toMatch(/publishing partner/i);
  });

  it("keeps every word separated (no `20credits`-style run-together)", async () => {
    mockAccounts([
      { id: "a1", platform: "INSTAGRAM", tokenExpired: true },
      { id: "a2", platform: "TIKTOK", tokenExpired: true },
    ]);
    render(<ReconnectAccountsBanner />);
    // The MESSAGE, not the whole row. Ripple x Linear redesign: the shared
    // banner row (components/layout/BannerRow.tsx) puts controls beside the
    // copy — a dismiss X and, below `sm`, a "More" toggle — and a control
    // label butted against the last word reads to this regex exactly like a
    // stripped space. The rule being guarded is about COPY, so it reads copy.
    const text =
      (await screen.findByTestId(`${TESTID}-message`)).textContent ?? "";
    // A lowercase letter or digit immediately followed by an uppercase
    // letter is the signature of a stripped space between two interpolated
    // words. Brand names are legitimately camel-cased, so drop them first —
    // otherwise "TikTok" trips the check on its own "kT".
    const withoutBrands = text.replace(/TikTok|YouTube|RippleUGC/g, "X");
    expect(withoutBrands).not.toMatch(/[a-z0-9][A-Z]/);
  });
});

describe("platform naming", () => {
  it("spells TikTok and YouTube the way the app does, not Tiktok/Youtube", async () => {
    mockAccounts([
      { id: "a1", platform: "TIKTOK", tokenExpired: true },
      { id: "a2", platform: "YOUTUBE", tokenExpired: true },
    ]);
    render(<ReconnectAccountsBanner />);
    const text = (await screen.findByTestId(TESTID)).textContent ?? "";
    expect(text).toContain("TikTok and YouTube");
    expect(text).not.toContain("Tiktok");
    expect(text).not.toContain("Youtube");
  });
});
