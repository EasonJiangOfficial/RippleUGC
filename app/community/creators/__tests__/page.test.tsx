// @vitest-environment jsdom
/**
 * Component tests for the community creators page CreatorCard footer — the
 * ui-card-overflow hardening. The footer action row (Analytics + View as +
 * Remove) previously used a non-wrapping flex row that could overflow past
 * the card border on narrow grid columns (see docs/plans + investigator
 * findings for this unit). Locks the CLASS CONTRACT (jsdom cannot measure
 * layout): the footer carries `flex-wrap` and still renders all three
 * actions, with Remove hidden while impersonating (read-only).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor, fireEvent } from "@testing-library/react";

vi.mock("framer-motion", () => {
  const React = require("react");
  const cache = new Map<string, unknown>();
  const passthrough = (tag: string) => {
    if (!cache.has(tag)) {
      cache.set(
        tag,
        React.forwardRef((props: Record<string, unknown>, ref: unknown) => {
          const { initial, animate, exit, transition, whileTap, whileHover, ...rest } =
            props;
          return React.createElement(tag, { ...rest, ref });
        }),
      );
    }
    return cache.get(tag);
  };
  return {
    AnimatePresence: ({ children }: { children: React.ReactNode }) => children,
    motion: new Proxy({}, { get: (_t, tag: string) => passthrough(tag) }),
  };
});

const { routerPush } = vi.hoisted(() => ({ routerPush: vi.fn() }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: routerPush }),
}));

vi.mock("@/lib/toast-context", () => ({
  useToast: () => ({ error: vi.fn(), success: vi.fn() }),
}));

const { readOnly } = vi.hoisted(() => ({ readOnly: { value: false } }));
vi.mock("@/components/ImpersonationBanner", () => ({
  useImpersonation: () => ({ readOnly: readOnly.value }),
}));

vi.mock("@/components/community/CommunityInviteCard", () => ({
  CommunityInviteCard: () => <div data-testid="invite-card" />,
}));

vi.mock("@/components/brand/RemoveCreatorDialog", () => ({
  RemoveCreatorDialog: () => null,
}));

import CommunityCreatorsPage from "@/app/community/creators/page";

function creatorRow(over: Record<string, unknown> = {}) {
  return {
    creatorId: "c1",
    name: "Alice",
    image: null,
    totalViews: 1000,
    videoCount: 3,
    brandCount: 1,
    brands: ["Acme"],
    campaigns: ["Launch"],
    campaignCount: 1,
    platforms: ["tiktok"],
    connectedAccountCount: 1,
    about: { headline: null, bio: null },
    accounts: [],
    portfolioUrl: null,
    deals: [],
    ...over,
  };
}

function mockFetch(creators: unknown[]) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => ({
      ok: true,
      json: async () => ({ creators }),
    })),
  );
}

describe("CommunityCreatorsPage · CreatorCard footer overflow hardening", () => {
  beforeEach(() => {
    vi.unstubAllGlobals();
  });

  it("footer row carries flex-wrap and renders Analytics + View as + Remove", async () => {
    mockFetch([creatorRow()]);
    render(<CommunityCreatorsPage />);

    const analyticsBtn = await screen.findByRole("button", {
      name: /analytics/i,
    });
    const viewAsBtn = screen.getByRole("button", { name: /view as/i });
    const removeBtn = screen.getByRole("button", { name: /remove alice/i });

    const footer = analyticsBtn.closest("div")!;
    expect(footer.className).toMatch(/flex-wrap/);
    expect(footer.contains(viewAsBtn)).toBe(true);
    expect(footer.contains(removeBtn)).toBe(true);
  });

  it("hides Remove while impersonating (read-only) but keeps Analytics + View as, still flex-wrap", async () => {
    readOnly.value = true;
    mockFetch([creatorRow()]);
    render(<CommunityCreatorsPage />);

    const analyticsBtn = await screen.findByRole("button", {
      name: /analytics/i,
    });
    const footer = analyticsBtn.closest("div")!;
    expect(footer.className).toMatch(/flex-wrap/);
    expect(screen.getByRole("button", { name: /view as/i })).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /remove alice/i }),
    ).not.toBeInTheDocument();
    readOnly.value = false;
  });
});

/**
 * Connected-account chips — collapse behind a click. Owner + community
 * leader Jomar report: a creator with 20+ accounts rendered every chip
 * (huge wall). Collapsed by default the card shows a compact platform-icon
 * + count summary; clicking the summary (a real <button aria-expanded>)
 * reveals the full @handle chip list. The toggle lives inside the card's
 * existing "role=link" onClick-to-navigate wrapper, so it must
 * stopPropagation like the other inner controls (status picker, portfolio
 * link, footer actions) — asserted below via the hoisted routerPush mock.
 */
describe("CommunityCreatorsPage · connected-account chips collapse", () => {
  beforeEach(() => {
    vi.unstubAllGlobals();
    routerPush.mockClear();
    readOnly.value = false;
  });

  function manyAccounts() {
    const ig = Array.from({ length: 5 }, (_, i) => ({
      platform: "INSTAGRAM",
      username: `ig${i + 1}`,
      profileUrl: null,
    }));
    const tt = Array.from({ length: 6 }, (_, i) => ({
      platform: "TIKTOK",
      username: `tt${i + 1}`,
      profileUrl: null,
    }));
    const yt = Array.from({ length: 3 }, (_, i) => ({
      platform: "YOUTUBE",
      username: `yt${i + 1}`,
      profileUrl: null,
    }));
    return [...ig, ...tt, ...yt];
  }

  it("collapses to a platform-icon + count summary and hides individual handles", async () => {
    mockFetch([creatorRow({ accounts: manyAccounts() })]);
    render(<CommunityCreatorsPage />);

    const toggle = await screen.findByRole("button", {
      name: /show connected accounts for alice/i,
    });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");

    // Compact summary text is visible…
    expect(screen.getByText(/IG ×5/)).toBeTruthy();
    expect(screen.getByText(/TT ×6/)).toBeTruthy();
    expect(screen.getByText(/YT ×3/)).toBeTruthy();
    expect(screen.getByText(/14 accounts/)).toBeTruthy();

    // …but none of the 14 individual @handle chips render yet.
    expect(screen.queryByText("@ig1")).toBeNull();
    expect(screen.queryByText("@tt1")).toBeNull();
    expect(screen.queryByText("@yt1")).toBeNull();
  });

  it("reveals every handle chip on click, and the toggle label flips to Hide", async () => {
    mockFetch([creatorRow({ accounts: manyAccounts() })]);
    render(<CommunityCreatorsPage />);

    const toggle = await screen.findByRole("button", {
      name: /show connected accounts for alice/i,
    });
    fireEvent.click(toggle);

    // ⚠️ findBy*, not a synchronous read. The click's state update is not
    // guaranteed to have flushed by the time fireEvent returns, so
    // `expect(toggle.getAttribute("aria-expanded")).toBe("true")` on the next
    // line was a race: it passed on most orderings and failed on others. Wave 1
    // deleted a test FILE, which reshuffled the run order and made it fail —
    // the deletion did not break this, it only exposed it. React was already
    // warning about the unwrapped update in the same run.
    const flipped = await screen.findByRole("button", {
      name: /hide connected accounts for alice/i,
    });
    expect(flipped).toBe(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");

    for (const handle of [
      "@ig1", "@ig2", "@ig3", "@ig4", "@ig5",
      "@tt1", "@tt2", "@tt3", "@tt4", "@tt5", "@tt6",
      "@yt1", "@yt2", "@yt3",
    ]) {
      expect(screen.getByText(handle)).toBeTruthy();
    }

    // Clicking again collapses it back.
    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByText("@ig1")).toBeNull();
  });

  it("does not navigate to the analytics page when the toggle is clicked (stopPropagation)", async () => {
    mockFetch([creatorRow({ accounts: manyAccounts() })]);
    render(<CommunityCreatorsPage />);

    const toggle = await screen.findByRole("button", {
      name: /show connected accounts for alice/i,
    });
    fireEvent.click(toggle);
    expect(routerPush).not.toHaveBeenCalled();
  });

  it("keeps status picker, footer Analytics/View as/Remove all working with accounts present", async () => {
    mockFetch([creatorRow({ accounts: manyAccounts() })]);
    render(<CommunityCreatorsPage />);

    await screen.findByRole("button", {
      name: /show connected accounts for alice/i,
    });

    expect(screen.getByRole("button", { name: /analytics/i })).toBeTruthy();
    expect(screen.getByRole("button", { name: /view as/i })).toBeTruthy();
    expect(screen.getByRole("button", { name: /remove alice/i })).toBeTruthy();

    // The footer's own actions still stopPropagation and never fire the
    // toggle or the card nav.
    fireEvent.click(screen.getByRole("button", { name: /analytics/i }));
    expect(routerPush).toHaveBeenCalledWith("/community/creators/c1");
  });

  it("renders no toggle at all for a creator with zero connected accounts", async () => {
    mockFetch([creatorRow({ accounts: [] })]);
    render(<CommunityCreatorsPage />);

    await screen.findByRole("button", { name: /analytics/i });
    expect(
      screen.queryByRole("button", { name: /connected accounts for alice/i }),
    ).toBeNull();
  });
});

/**
 * Progress-log freshness indicator — sourced from the roster embed's
 * `latestEntry` (no extra fetch per card). Three states per the spec: today
 * (green dot), stale ≥3d (amber), and never (dim, no icon).
 */
describe("CommunityCreatorsPage · CreatorCard progress-log freshness", () => {
  beforeEach(() => {
    vi.unstubAllGlobals();
    readOnly.value = false;
  });

  it("shows 'Logged today' when the latest entry is today's UTC day", async () => {
    const today = new Date().toISOString().slice(0, 10);
    mockFetch([
      creatorRow({
        latestEntry: {
          authorRole: "MEMBER",
          entryDate: `${today}T00:00:00.000Z`,
          bodyPreview: "Posted a reel",
        },
      }),
    ]);
    render(<CommunityCreatorsPage />);
    expect(await screen.findByText("Logged today")).toBeInTheDocument();
  });

  it("shows an amber 'Last update Nd ago' once stale (≥3 days)", async () => {
    const stale = new Date(Date.now() - 5 * 86_400_000).toISOString();
    mockFetch([
      creatorRow({
        latestEntry: {
          authorRole: "LEADER",
          entryDate: stale,
          bodyPreview: "Checked in",
        },
      }),
    ]);
    render(<CommunityCreatorsPage />);
    const chip = await screen.findByText(/Last update 5d ago/i);
    // Stale = the warning token (theme-flipping), not a literal amber.
    expect(chip.className).toContain("--color-warning");
  });

  it("shows 'No updates yet' when the member has never posted", async () => {
    mockFetch([creatorRow({ latestEntry: null })]);
    render(<CommunityCreatorsPage />);
    expect(await screen.findByText("No updates yet")).toBeInTheDocument();
  });
});
