// @vitest-environment jsdom
/**
 * ReconnectAccountsBanner — the Post for Me -> Outstand "reconnect your
 * accounts" notice.
 *
 * The behaviours that must hold, in order of how badly a regression would
 * hurt:
 *
 *   1. BEFORE THE CUTOVER IT SHOWS NOTHING, and does not even call
 *      /api/accounts. Today's production state is `cutover={false}`, so an
 *      accidental render or fetch here is a live defect on every page.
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

describe("before the cutover", () => {
  it("renders nothing and never fetches", async () => {
    const fetchMock = mockAccounts([
      { id: "a1", platform: "INSTAGRAM", needsProviderReconnect: true },
    ]);
    const { container } = render(<ReconnectAccountsBanner cutover={false} />);
    await waitFor(() => expect(fetchMock).not.toHaveBeenCalled());
    expect(container.firstChild).toBeNull();
    expect(screen.queryByTestId(TESTID)).toBeNull();
  });
});

describe("after the cutover", () => {
  it("shows for a creator whose account is still on the old provider", async () => {
    mockAccounts([
      { id: "a1", platform: "INSTAGRAM", needsProviderReconnect: true },
    ]);
    render(<ReconnectAccountsBanner cutover={true} />);
    const el = await screen.findByTestId(TESTID);
    expect(el.textContent).toContain("Reconnect your Instagram account.");
    expect(el.textContent).toContain("Reconnect now");
  });

  it("names the count and the platforms when several are stale", async () => {
    mockAccounts([
      { id: "a1", platform: "INSTAGRAM", needsProviderReconnect: true },
      { id: "a2", platform: "TIKTOK", needsProviderReconnect: true },
    ]);
    render(<ReconnectAccountsBanner cutover={true} />);
    const el = await screen.findByTestId(TESTID);
    expect(el.textContent).toContain("Reconnect your 2 social accounts");
    expect(el.textContent).toContain("Instagram and TikTok");
  });

  it("shows NOTHING for a creator who has already reconnected", async () => {
    mockAccounts([
      { id: "a1", platform: "INSTAGRAM", needsProviderReconnect: false },
      { id: "a2", platform: "TIKTOK", needsProviderReconnect: false },
    ]);
    const { container } = render(<ReconnectAccountsBanner cutover={true} />);
    await waitFor(() => expect(global.fetch).toHaveBeenCalled());
    expect(container.firstChild).toBeNull();
  });

  it("shows NOTHING for a creator with no connected accounts", async () => {
    mockAccounts([]);
    const { container } = render(<ReconnectAccountsBanner cutover={true} />);
    await waitFor(() => expect(global.fetch).toHaveBeenCalled());
    expect(container.firstChild).toBeNull();
  });

  it("fails quiet when /api/accounts errors", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("offline")));
    const { container } = render(<ReconnectAccountsBanner cutover={true} />);
    await waitFor(() => expect(global.fetch).toHaveBeenCalled());
    expect(container.firstChild).toBeNull();
  });

  it("links to the accounts surface, not a dead route", async () => {
    mockAccounts([
      { id: "a1", platform: "INSTAGRAM", needsProviderReconnect: true },
    ]);
    render(<ReconnectAccountsBanner cutover={true} />);
    const link = await screen.findByRole("link", { name: /reconnect now/i });
    expect(link.getAttribute("href")).toContain("/posts/create");
  });

  it("is announced politely and offers a labelled dismiss control", async () => {
    mockAccounts([
      { id: "a1", platform: "INSTAGRAM", needsProviderReconnect: true },
    ]);
    render(<ReconnectAccountsBanner cutover={true} />);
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
      { id: "a1", platform: "INSTAGRAM", needsProviderReconnect: true },
    ]);
    render(<ReconnectAccountsBanner cutover={true} />);
    const text = (await screen.findByTestId(TESTID)).textContent ?? "";

    expect(text).not.toContain("—"); // em dash
    expect(text).not.toMatch(/\b(hours|days|weeks|soon|shortly|tomorrow)\b/i);
    expect(text).not.toMatch(/posting is (down|paused|off)/i);
    // States what to do and why.
    expect(text).toMatch(/reconnect/i);
    expect(text).toMatch(/new publishing partner/i);
  });

  it("keeps every word separated (no `20credits`-style run-together)", async () => {
    mockAccounts([
      { id: "a1", platform: "INSTAGRAM", needsProviderReconnect: true },
      { id: "a2", platform: "TIKTOK", needsProviderReconnect: true },
    ]);
    render(<ReconnectAccountsBanner cutover={true} />);
    const text = (await screen.findByTestId(TESTID)).textContent ?? "";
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
      { id: "a1", platform: "TIKTOK", needsProviderReconnect: true },
      { id: "a2", platform: "YOUTUBE", needsProviderReconnect: true },
    ]);
    render(<ReconnectAccountsBanner cutover={true} />);
    const text = (await screen.findByTestId(TESTID)).textContent ?? "";
    expect(text).toContain("TikTok and YouTube");
    expect(text).not.toContain("Tiktok");
    expect(text).not.toContain("Youtube");
  });
});
