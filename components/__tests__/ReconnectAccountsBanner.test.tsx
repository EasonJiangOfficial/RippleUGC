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
import { render, screen, waitFor, fireEvent } from "@testing-library/react";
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
    // The reassurance is load-bearing: flagging a row changes NOTHING about
    // work already scheduled, published or earned (the publish path never
    // reads this predicate), so the banner must say so.
    expect(text).toMatch(/scheduled posts/i);
    expect(text).toMatch(/not affected/i);
    // The provider-migration claim is exactly what was wrong.
    expect(text).not.toMatch(/publishing partner/i);
  });

  it("keeps every word separated (no `20credits`-style run-together)", async () => {
    mockAccounts([
      { id: "a1", platform: "INSTAGRAM", tokenExpired: true },
      { id: "a2", platform: "TIKTOK", tokenExpired: true },
    ]);
    render(<ReconnectAccountsBanner />);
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

/**
 * THE NEW COPY (2026-08-20). Two different classes of row now reach this
 * banner — a RETIRED-provider row (OUTSTAND, dead because we stopped
 * publishing through it) and a live-aggregator or direct row (dead because a
 * credential actually broke) — so the old sentence, "that connection stopped
 * working", is false for half of them. The copy names the CONSEQUENCE
 * instead, and it has to do so in both the singular and the plural branch.
 */
describe("copy after the retired-provider change", () => {
  it("does not claim the connection 'stopped working' — false for a retired row", async () => {
    mockAccounts([{ id: "a1", platform: "INSTAGRAM", tokenExpired: true }]);
    render(<ReconnectAccountsBanner />);
    const text = (await screen.findByTestId(TESTID)).textContent ?? "";
    expect(text).not.toMatch(/stopped working/i);
  });

  it("names the consequence in the singular", async () => {
    mockAccounts([{ id: "a1", platform: "INSTAGRAM", tokenExpired: true }]);
    render(<ReconnectAccountsBanner />);
    const text = (await screen.findByTestId(TESTID)).textContent ?? "";
    expect(text).toContain("We cannot publish to it until you connect it again.");
  });

  it("names the consequence in the plural too", async () => {
    // The plural branch is a SEPARATE string literal, so it can rot on its own
    // — and four creators have several retired rows each, which makes plural
    // the common case for this change rather than the rare one.
    mockAccounts([
      { id: "a1", platform: "INSTAGRAM", tokenExpired: true },
      { id: "a2", platform: "TIKTOK", tokenExpired: true },
    ]);
    render(<ReconnectAccountsBanner />);
    const text = (await screen.findByTestId(TESTID)).textContent ?? "";
    expect(text).toContain(
      "We cannot publish to them until you connect them again.",
    );
  });

  it("enumerates what is NOT affected instead of a vague reassurance", async () => {
    // "Everything else stays exactly as it is" was unfalsifiable. The publish
    // path never reads this predicate, so the specific list is a claim we can
    // and do verify (worker/index.ts, lib/posts/retry-publish.ts).
    mockAccounts([{ id: "a1", platform: "INSTAGRAM", tokenExpired: true }]);
    render(<ReconnectAccountsBanner />);
    const text = (await screen.findByTestId(TESTID)).textContent ?? "";
    for (const promise of [
      "campaigns",
      "drafts",
      "scheduled posts",
      "published videos",
      "earnings",
    ]) {
      expect(text.toLowerCase()).toContain(promise);
    }
    expect(text).not.toMatch(/everything else stays/i);
  });
});

/**
 * COUNTING AND LISTING. The headline interpolates a COUNT of stale rows and a
 * DEDUPED list of platforms, which are two different numbers. Retiring a whole
 * provider is what makes them diverge in production: the ten OUTSTAND rows sit
 * across four creators, several of whom hold more than one account on the same
 * platform.
 */
describe("the headline count and platform list", () => {
  it("counts ROWS but lists each platform once", async () => {
    mockAccounts([
      { id: "a1", platform: "INSTAGRAM", tokenExpired: true },
      { id: "a2", platform: "INSTAGRAM", tokenExpired: true },
    ]);
    render(<ReconnectAccountsBanner />);
    const text = (await screen.findByTestId(TESTID)).textContent ?? "";
    expect(text).toContain("Reconnect your 2 social accounts (Instagram).");
  });

  it("joins three or more platforms with commas and a final 'and'", async () => {
    mockAccounts([
      { id: "a1", platform: "INSTAGRAM", tokenExpired: true },
      { id: "a2", platform: "TIKTOK", tokenExpired: true },
      { id: "a3", platform: "YOUTUBE", tokenExpired: true },
    ]);
    render(<ReconnectAccountsBanner />);
    const text = (await screen.findByTestId(TESTID)).textContent ?? "";
    expect(text).toContain("Instagram, TikTok, and YouTube");
  });

  it("title-cases an unmapped platform rather than shouting the enum", async () => {
    mockAccounts([{ id: "a1", platform: "SNAPCHAT", tokenExpired: true }]);
    render(<ReconnectAccountsBanner />);
    const text = (await screen.findByTestId(TESTID)).textContent ?? "";
    expect(text).toContain("Reconnect your Snapchat account.");
  });
});

/**
 * WHO IS COUNTED. `tokenExpired === true` is a strict identity check on a
 * field the API may or may not send. Loosening it to a truthy test would put
 * this banner in front of every creator with a connected account, which is the
 * failure mode #1396 already shipped once.
 */
describe("which rows count as stale", () => {
  it("ignores a row with no tokenExpired field at all", async () => {
    mockAccounts([{ id: "a1", platform: "INSTAGRAM" }]);
    const { container } = render(<ReconnectAccountsBanner />);
    await waitFor(() => expect(global.fetch).toHaveBeenCalled());
    expect(container.firstChild).toBeNull();
  });

  it("ignores a truthy-but-not-true value", async () => {
    mockAccounts([
      { id: "a1", platform: "INSTAGRAM", tokenExpired: "true" },
      { id: "a2", platform: "TIKTOK", tokenExpired: 1 },
    ]);
    const { container } = render(<ReconnectAccountsBanner />);
    await waitFor(() => expect(global.fetch).toHaveBeenCalled());
    expect(container.firstChild).toBeNull();
  });
});

describe("dismissal", () => {
  it("hides the banner for the rest of the page view", async () => {
    mockAccounts([{ id: "a1", platform: "INSTAGRAM", tokenExpired: true }]);
    render(<ReconnectAccountsBanner />);
    await screen.findByTestId(TESTID);
    fireEvent.click(
      screen.getByRole("button", { name: "Dismiss reconnect notice" }),
    );
    await waitFor(() => expect(screen.queryByTestId(TESTID)).toBeNull());
  });
});
