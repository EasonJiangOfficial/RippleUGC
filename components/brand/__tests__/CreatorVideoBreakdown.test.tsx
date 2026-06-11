// @vitest-environment jsdom
/**
 * Component tests for CreatorVideoBreakdown — the brand creator-detail page's
 * combined "Videos" card (ledger table + the Video Matching segment passed
 * in via `matchingSlot`).
 *
 * Covers:
 *  - the combined card: the matching slot renders inside the SAME card as
 *    the ledger (one .surface-card), in loaded AND empty states;
 *  - informative empty states: campaignAccountCount 0 → "has not connected
 *    any accounts to your campaign"; >0 with zero videos → "No videos synced
 *    yet"; a failed load → an explicit error line;
 *  - the "Mark Irrelevant" surface on top of the Match/Unmatch controls:
 *    a normal row shows the red 🚫 action (POSTs to
 *    /api/brand/posts/[id]/irrelevant); a flagged row STAYS listed (muted,
 *    red "Irrelevant" badge, $0 pay, Undo-only); Undo sends DELETE;
 *  - OPTIMISTIC irrelevant toggling: the row dims and its attributed money
 *    leaves the visible total BEFORE the request resolves; a failed request
 *    reverts the snapshot;
 *  - per-platform chips with per-platform view counts on group rows;
 *  - the Pay column showing the canonical attributedTotal (incl. the
 *    video's bonus share) and the footer total;
 *  - show-more paging (PAGE_SIZE rows first, then more).
 *
 * framer-motion (via Button) is exercised for real in jsdom; useToast and
 * useImpersonation are mocked module-level (they need app-shell providers).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  render,
  screen,
  fireEvent,
  waitFor,
  within,
} from "@testing-library/react";

const state = vi.hoisted(() => ({
  toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() },
  impersonation: { readOnly: false, viewingName: null as string | null },
}));

// framer-motion → plain elements (motion.* are passthrough tags), CACHED per
// tag so re-renders never remount subtrees (an uncached Proxy mints a NEW
// component type per render, remounting the whole card — which detaches the
// click-to-edit input mid-interaction and silently breaks controlled-input
// tests).
vi.mock("framer-motion", () => {
  const React = require("react");
  const cache = new Map<string, unknown>();
  const passthrough = (tag: string) => {
    if (!cache.has(tag)) {
      cache.set(
        tag,
        React.forwardRef((props: Record<string, unknown>, ref: unknown) => {
          const {
            initial,
            animate,
            exit,
            transition,
            whileTap,
            whileHover,
            ...rest
          } = props;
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

vi.mock("@/lib/toast-context", () => ({
  useToast: () => state.toast,
}));
// Button + the click-to-edit pay surface consult the impersonation context
// to disable mutations. Dynamic so individual tests can flip readOnly.
vi.mock("@/components/ImpersonationBanner", () => ({
  useImpersonation: () => state.impersonation,
}));

import { CreatorVideoBreakdown } from "@/components/brand/CreatorVideoBreakdown";

const CREATOR_ID = "creator-1";
const VIDEOS_URL = `/api/brand/creators/${CREATOR_ID}/videos`;

/** One breakdown video row as the API returns it. */
function video(over: Partial<Record<string, unknown>> = {}) {
  return {
    earningId: "pp-1",
    unifiedVideoId: null,
    platforms: [
      {
        postId: "pp-1",
        platform: "TIKTOK",
        views: 5000,
        postedAt: "2026-05-01T00:00:00.000Z",
        thumbnail: null,
      },
    ],
    bestPlatform: "TIKTOK",
    views: 5000,
    postedAt: "2026-05-01T00:00:00.000Z",
    excluded: false,
    markedIrrelevant: false,
    hasOverride: false,
    onCampaign: true,
    basePay: 25,
    bonusPay: 0,
    totalPay: 25,
    attributedBonus: 0,
    attributedTotal: 25,
    ...over,
  };
}

function breakdownPayload(
  videos: unknown[],
  totalEarnings = 25,
  campaignAccountCount = 1,
  visibleAccountCount = campaignAccountCount,
) {
  return {
    videos,
    totalEarnings,
    bonus: { amount: 0, mode: "REPLACE", basePay: 25, totalViews: 5000 },
    rate: {
      paymentPerVideo: 25,
      basePayMinViews: 1000,
      viewBonusMode: "REPLACE",
      currency: "USD",
    },
    campaignAccountCount,
    visibleAccountCount,
  };
}

/** URL-routed fetch mock: the breakdown GET + the four mutation verbs. */
function installFetch(videos: unknown[]) {
  const calls: { url: string; method: string; body?: unknown }[] = [];
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    calls.push({
      url,
      method,
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
    });
    const ok = (payload: unknown, status = 200) =>
      new Response(JSON.stringify(payload), { status });

    if (method === "GET" && url === VIDEOS_URL) {
      return ok(breakdownPayload(videos));
    }
    if (
      /\/api\/brand\/posts\/[^/]+\/(irrelevant|match|unmatch|override)$/.test(
        url,
      )
    ) {
      return ok({ success: true });
    }
    return ok({ error: "unexpected" }, 500);
  });
  vi.stubGlobal("fetch", fetchMock);
  return { calls };
}

beforeEach(() => {
  vi.clearAllMocks();
  state.impersonation = { readOnly: false, viewingName: null };
});

describe("CreatorVideoBreakdown — Mark Irrelevant", () => {
  it("a normal row shows the action and POSTs to the irrelevant endpoint", async () => {
    const { calls } = installFetch([video()]);
    render(<CreatorVideoBreakdown creatorId={CREATOR_ID} />);

    const mark = await screen.findByRole("button", {
      name: /mark irrelevant/i,
    });
    // The pay-only controls coexist with the new verb on a normal row.
    expect(
      screen.getByRole("button", { name: /unmatch/i }),
    ).toBeInTheDocument();

    fireEvent.click(mark);
    await waitFor(() => {
      expect(
        calls.some(
          (c) =>
            c.method === "POST" && c.url === "/api/brand/posts/pp-1/irrelevant",
        ),
      ).toBe(true);
    });
    // The breakdown reloads after the mutation.
    expect(
      calls.filter((c) => c.method === "GET" && c.url === VIDEOS_URL).length,
    ).toBeGreaterThan(1);
  });

  it("a flagged row stays listed with badge + $0 and Undo as the only action", async () => {
    installFetch([
      video({ markedIrrelevant: true, totalPay: 25 }), // server zeroes pay; UI must too
    ]);
    render(<CreatorVideoBreakdown creatorId={CREATOR_ID} />);

    // The row does NOT vanish — red badge + muted row instead.
    expect(await screen.findByText("Irrelevant")).toBeInTheDocument();
    // Pay renders $0 regardless of the row's nominal totalPay.
    expect(screen.getByText("$0.00")).toBeInTheDocument();
    // Undo is the ONLY action: no Match/Unmatch toggle on a disowned video.
    expect(screen.getByRole("button", { name: /undo/i })).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /unmatch/i }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /mark irrelevant/i }),
    ).not.toBeInTheDocument();
  });

  it("Undo sends DELETE to the irrelevant endpoint", async () => {
    const { calls } = installFetch([video({ markedIrrelevant: true })]);
    render(<CreatorVideoBreakdown creatorId={CREATOR_ID} />);

    fireEvent.click(await screen.findByRole("button", { name: /undo/i }));
    await waitFor(() => {
      expect(
        calls.some(
          (c) =>
            c.method === "DELETE" &&
            c.url === "/api/brand/posts/pp-1/irrelevant",
        ),
      ).toBe(true);
    });
  });
});

describe("CreatorVideoBreakdown — sort toggle", () => {
  it("Most viewed re-sorts by views; Top earning restores the canonical order", async () => {
    // Earnings order (server): high-pay/low-views first. Views order flips it.
    installFetch([
      video({ earningId: "e-pay", views: 100, attributedTotal: 50 }),
      video({ earningId: "e-views", views: 9000, attributedTotal: 5 }),
    ]);
    render(<CreatorVideoBreakdown creatorId={CREATOR_ID} />);
    await screen.findByRole("group", { name: /sort videos/i });

    // Identify the two data rows by their distinct attributed money.
    const rowOrder = () =>
      screen
        .getAllByRole("row")
        .filter(
          (r) =>
            r.textContent?.includes("$50.00") ||
            r.textContent?.includes("$5.00"),
        )
        .map((r) => (r.textContent?.includes("$50.00") ? "pay" : "views"));

    expect(rowOrder()).toEqual(["pay", "views"]);
    fireEvent.click(screen.getByRole("button", { name: /most viewed/i }));
    expect(rowOrder()).toEqual(["views", "pay"]);
    fireEvent.click(screen.getByRole("button", { name: /top earning/i }));
    expect(rowOrder()).toEqual(["pay", "views"]);
  });
});

describe("CreatorVideoBreakdown — finding regressions", () => {
  it("Top earning sorts by attributed pay, not the API order", async () => {
    // API order is postedAt desc: low-pay row first. "Top earning" must
    // re-rank by pay.
    installFetch([
      video({ earningId: "e-low", views: 50, attributedTotal: 5 }),
      video({ earningId: "e-high", views: 10, attributedTotal: 80 }),
    ]);
    render(<CreatorVideoBreakdown creatorId={CREATOR_ID} />);
    await screen.findByRole("group", { name: /sort videos/i });
    const moneyRows = () =>
      screen
        .getAllByRole("row")
        .filter(
          (r) =>
            r.textContent?.includes("$80.00") ||
            r.textContent?.includes("$5.00"),
        )
        .map((r) => (r.textContent?.includes("$80.00") ? "high" : "low"));
    expect(moneyRows()).toEqual(["high", "low"]);
  });

  it("clearing an override never shows standard-rate with custom money", async () => {
    // The standard amount is unknown client-side; on clear the row must keep
    // its current (override) money + busy state until the reconcile reload,
    // never an optimistic hasOverride=false with the stale custom amount.
    let resolveReload: ((r: Response) => void) | undefined;
    let patched = false;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      if (method === "GET" && url === VIDEOS_URL) {
        if (!patched) {
          return new Response(
            JSON.stringify(
              breakdownPayload(
                [video({ hasOverride: true, attributedTotal: 99, totalPay: 99 })],
                99,
              ),
            ),
            { status: 200 },
          );
        }
        // Post-clear canonical numbers arrive only when we release them.
        return new Promise<Response>((res) => {
          resolveReload = res;
        });
      }
      if (method === "PATCH" && /\/override$/.test(url)) {
        patched = true;
        return new Response(JSON.stringify({ success: true }), { status: 200 });
      }
      return new Response("{}", { status: 500 });
    });
    vi.stubGlobal("fetch", fetchMock);

    render(<CreatorVideoBreakdown creatorId={CREATOR_ID} />);
    const reset = await screen.findByRole("button", {
      name: /reset to standard/i,
    });
    fireEvent.click(reset);

    // Mid-flight: the custom badge has NOT optimistically vanished while the
    // money still shows the override.
    await waitFor(() => expect(patched).toBe(true));
    expect(screen.getAllByText("$99.00").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Custom").length).toBeGreaterThan(0);

    resolveReload!(
      new Response(
        JSON.stringify(
          breakdownPayload(
            [video({ hasOverride: false, attributedTotal: 25, totalPay: 25 })],
            25,
          ),
        ),
        { status: 200 },
      ),
    );
    await waitFor(() =>
      expect(screen.getAllByText("$25.00").length).toBeGreaterThan(0),
    );
    expect(screen.queryByText("Custom")).not.toBeInTheDocument();
  });
});

describe("CreatorVideoBreakdown — reload race guard", () => {
  it("defers a refreshToken reload while an irrelevant request is in flight", async () => {
    // Regression (Bugbot): a matching-panel refreshToken reload landing while
    // the irrelevant POST is pending used to replace the optimistic state
    // with PRE-flag server rows. The reload must be deferred until the
    // mutation settles, then run once.
    let resolvePost: ((r: Response) => void) | undefined;
    let flagged = false;
    const calls: { url: string; method: string }[] = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      calls.push({ url, method });
      if (method === "GET" && url === VIDEOS_URL) {
        return new Response(
          JSON.stringify(
            breakdownPayload(
              [video({ markedIrrelevant: flagged })],
              flagged ? 0 : 25,
            ),
          ),
          { status: 200 },
        );
      }
      if (method === "POST" && /\/irrelevant$/.test(url)) {
        return new Promise<Response>((res) => {
          resolvePost = res;
        });
      }
      return new Response("{}", { status: 500 });
    });
    vi.stubGlobal("fetch", fetchMock);

    const { rerender } = render(
      <CreatorVideoBreakdown creatorId={CREATOR_ID} refreshToken={0} />,
    );
    fireEvent.click(
      await screen.findByRole("button", { name: /mark irrelevant/i }),
    );

    const getsBefore = calls.filter((c) => c.method === "GET").length;
    rerender(<CreatorVideoBreakdown creatorId={CREATOR_ID} refreshToken={1} />);
    // Deferred: no new GET while the POST is pending, optimistic dim stands.
    expect(calls.filter((c) => c.method === "GET").length).toBe(getsBefore);

    flagged = true;
    resolvePost!(new Response(JSON.stringify({ success: true }), { status: 200 }));
    // Both the deferred reload and the reconcile fetch may run; what matters
    // is that fetching RESUMES and the row ends (and stays) flagged.
    await waitFor(() =>
      expect(calls.filter((c) => c.method === "GET").length).toBeGreaterThan(
        getsBefore,
      ),
    );
    await screen.findByRole("button", { name: /undo/i });
  });
});

describe("CreatorVideoBreakdown — platform glyphs", () => {
  it("renders the YouTube brand mark for a YOUTUBE row (not the generic video glyph)", async () => {
    installFetch([
      video({
        earningId: "pp-yt",
        platforms: [
          {
            postId: "pp-yt",
            platform: "YOUTUBE",
            views: 900,
            postedAt: "2026-05-01T00:00:00.000Z",
            thumbnail: null,
          },
        ],
        bestPlatform: "YOUTUBE",
      }),
    ]);
    const { container } = render(
      <CreatorVideoBreakdown creatorId={CREATOR_ID} />,
    );
    await screen.findByRole("button", { name: /mark irrelevant/i });

    const wrap = container.querySelector('span[title="YOUTUBE"]');
    expect(wrap).not.toBeNull();
    // The YouTube mark carries its fixed brand-red fill…
    expect(wrap!.querySelector('path[fill="#FF0000"]')).not.toBeNull();
    // …NOT the generic lucide Video fallback the old switch fell through to.
    expect(wrap!.querySelector("svg.lucide-video")).toBeNull();
  });
});

describe("CreatorVideoBreakdown — platform chips + canonical pay display", () => {
  it("renders one chip per platform copy carrying THAT platform's views", async () => {
    installFetch([
      video({
        earningId: "uv-1",
        unifiedVideoId: "uv-1",
        platforms: [
          {
            postId: "pp-tt",
            platform: "TIKTOK",
            views: 8000,
            postedAt: "2026-05-01T00:00:00.000Z",
            thumbnail: null,
          },
          {
            postId: "pp-ig",
            platform: "INSTAGRAM",
            views: 2000,
            postedAt: "2026-05-01T00:00:00.000Z",
            thumbnail: null,
          },
        ],
        views: 8000,
      }),
    ]);
    const { container } = render(
      <CreatorVideoBreakdown creatorId={CREATOR_ID} />,
    );
    await screen.findByRole("button", { name: /mark irrelevant/i });

    const tt = container.querySelector('span[title="TIKTOK"]');
    const ig = container.querySelector('span[title="INSTAGRAM"]');
    expect(tt?.textContent).toContain("8.0K");
    expect(ig?.textContent).toContain("2.0K");
  });

  it("Pay shows the attributedTotal (incl. the video's bonus share), not the raw own pay", async () => {
    installFetch([
      video({ attributedBonus: 75, attributedTotal: 100, totalPay: 25 }),
    ]);
    render(<CreatorVideoBreakdown creatorId={CREATOR_ID} />);
    await screen.findByRole("button", { name: /mark irrelevant/i });

    expect(screen.getByText("$100.00")).toBeInTheDocument();
    expect(screen.getByText(/incl\. \$75\.00 bonus/)).toBeInTheDocument();
  });
});

describe("CreatorVideoBreakdown — show more", () => {
  function manyVideos(n: number) {
    return Array.from({ length: n }, (_, i) =>
      video({
        earningId: `pp-${i}`,
        platforms: [
          {
            postId: `pp-${i}`,
            platform: "TIKTOK",
            views: 5000,
            postedAt: "2026-05-01T00:00:00.000Z",
            thumbnail: null,
          },
        ],
      }),
    );
  }

  it("renders the first 10 rows, then reveals more on Show more", async () => {
    installFetch(manyVideos(12));
    render(<CreatorVideoBreakdown creatorId={CREATOR_ID} />);
    await screen.findByText("Showing 10 of 12 videos");

    expect(
      screen.getAllByRole("button", { name: /mark irrelevant/i }),
    ).toHaveLength(10);

    fireEvent.click(screen.getByRole("button", { name: /show more/i }));
    expect(
      screen.getAllByRole("button", { name: /mark irrelevant/i }),
    ).toHaveLength(12);
    expect(screen.queryByText(/Showing \d+ of/)).not.toBeInTheDocument();
  });
});

describe("CreatorVideoBreakdown — optimistic irrelevant toggling", () => {
  it("dims the row and drops its money from the total BEFORE the request resolves", async () => {
    let resolvePost: ((r: Response) => void) | null = null;
    const okJson = (payload: unknown) =>
      new Response(JSON.stringify(payload), { status: 200 });
    let flagged = false;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const method = init?.method ?? "GET";
        if (method === "GET" && url === VIDEOS_URL) {
          // After the flag lands the server zeroes the money.
          return okJson(
            flagged
              ? breakdownPayload(
                  [
                    video({
                      markedIrrelevant: true,
                      attributedTotal: 0,
                      totalPay: 0,
                    }),
                  ],
                  0,
                )
              : breakdownPayload([video()]),
          );
        }
        if (method === "POST" && /irrelevant$/.test(url)) {
          return new Promise<Response>((res) => {
            resolvePost = res;
          });
        }
        return okJson({ error: "unexpected" });
      }),
    );

    render(<CreatorVideoBreakdown creatorId={CREATOR_ID} />);
    fireEvent.click(
      await screen.findByRole("button", { name: /mark irrelevant/i }),
    );

    // The POST is still pending — the UI must already show the flagged state
    // and the description total must already exclude the row's $25.
    expect(await screen.findByText("Irrelevant")).toBeInTheDocument();
    expect(screen.getByText("$0.00", { selector: "p span" })).toBeInTheDocument();
    expect(resolvePost).not.toBeNull();

    // Resolve; the silent reconcile fetch lands the canonical numbers.
    flagged = true;
    resolvePost!(okJson({ success: true, markedIrrelevant: true }));
    await waitFor(() => {
      expect(state.toast.success).toHaveBeenCalled();
    });
    expect(screen.getByText("Irrelevant")).toBeInTheDocument();
  });

  it("reverts the optimistic state when the request fails", async () => {
    let failPost: ((r: Response) => void) | null = null;
    const okJson = (payload: unknown) =>
      new Response(JSON.stringify(payload), { status: 200 });
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const method = init?.method ?? "GET";
        if (method === "GET" && url === VIDEOS_URL) {
          return okJson(breakdownPayload([video()]));
        }
        if (method === "POST" && /irrelevant$/.test(url)) {
          return new Promise<Response>((res) => {
            failPost = res;
          });
        }
        return okJson({ error: "unexpected" });
      }),
    );

    render(<CreatorVideoBreakdown creatorId={CREATOR_ID} />);
    fireEvent.click(
      await screen.findByRole("button", { name: /mark irrelevant/i }),
    );

    // Optimistic flag lands while the POST is still pending.
    expect(await screen.findByText("Irrelevant")).toBeInTheDocument();
    expect(
      screen.getByText("$0.00", { selector: "p span" }),
    ).toBeInTheDocument();

    // The request fails — the snapshot is restored and the brand is told.
    failPost!(new Response(JSON.stringify({ error: "nope" }), { status: 500 }));
    await waitFor(() => {
      expect(state.toast.error).toHaveBeenCalled();
    });
    expect(screen.queryByText("Irrelevant")).not.toBeInTheDocument();
    // The row's $25 is back in the description total.
    expect(
      screen.getByText("$25.00", { selector: "p span" }),
    ).toBeInTheDocument();
  });
});

describe("CreatorVideoBreakdown — informative empty states", () => {
  /** Fetch stub returning an EMPTY ledger with a chosen account count. */
  function installEmptyFetch(campaignAccountCount: number) {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(
            JSON.stringify(breakdownPayload([], 0, campaignAccountCount)),
            { status: 200 },
          ),
      ),
    );
  }

  it("0 campaign accounts → explains the creator has not connected to THIS campaign", async () => {
    // The cross-brand privacy guard working as designed: accounts on the
    // creator's own personal campaigns are invisible here, so the card must
    // explain the zero instead of a bare "No videos".
    installEmptyFetch(0);
    render(
      <CreatorVideoBreakdown creatorId={CREATOR_ID} creatorName="Casey Creator" />,
    );
    expect(
      await screen.findByText(
        "Casey Creator has not connected any accounts to your campaign yet. Videos appear once they connect an account on your campaign.",
      ),
    ).toBeInTheDocument();
  });

  it("falls back to a neutral subject when no creator name is passed", async () => {
    installEmptyFetch(0);
    render(<CreatorVideoBreakdown creatorId={CREATOR_ID} />);
    expect(
      await screen.findByText(/^This creator has not connected any accounts/),
    ).toBeInTheDocument();
  });

  it("accounts attached but zero synced posts → sync-pending copy", async () => {
    installEmptyFetch(2);
    render(
      <CreatorVideoBreakdown creatorId={CREATOR_ID} creatorName="Casey Creator" />,
    );
    expect(
      await screen.findByText(
        "No videos synced yet. New accounts sync their history automatically; check back shortly.",
      ),
    ).toBeInTheDocument();
    expect(
      screen.queryByText(/has not connected any accounts/),
    ).not.toBeInTheDocument();
  });

  it("a failed load shows an explicit error line, never a misleading empty state", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("{}", { status: 500 })),
    );
    render(<CreatorVideoBreakdown creatorId={CREATOR_ID} />);
    expect(
      await screen.findByText(/Could not load this creator's videos/),
    ).toBeInTheDocument();
    expect(screen.queryByText(/No videos synced/)).not.toBeInTheDocument();
    expect(
      screen.queryByText(/has not connected any accounts/),
    ).not.toBeInTheDocument();
  });
});

describe("CreatorVideoBreakdown — combined card (matchingSlot)", () => {
  it("renders the matching slot inside the SAME card as the ledger table", async () => {
    installFetch([video()]);
    const { container } = render(
      <CreatorVideoBreakdown
        creatorId={CREATOR_ID}
        matchingSlot={<div data-testid="matching-slot">slot</div>}
      />,
    );
    await screen.findByRole("button", { name: /mark irrelevant/i });

    // ONE card shell housing BOTH the table and the matching segment — the
    // two stacked cards are gone.
    const cards = container.querySelectorAll(".surface-card");
    expect(cards).toHaveLength(1);
    const card = cards[0] as HTMLElement;
    expect(within(card).getByText("Videos")).toBeInTheDocument();
    expect(within(card).getByRole("table")).toBeInTheDocument();
    expect(within(card).getByTestId("matching-slot")).toBeInTheDocument();
  });

  it("keeps the matching slot reachable in the empty state too", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(JSON.stringify(breakdownPayload([], 0, 0)), {
            status: 200,
          }),
      ),
    );
    const { container } = render(
      <CreatorVideoBreakdown
        creatorId={CREATOR_ID}
        matchingSlot={<div data-testid="matching-slot">slot</div>}
      />,
    );
    await screen.findByText(/has not connected any accounts/);
    const cards = container.querySelectorAll(".surface-card");
    expect(cards).toHaveLength(1);
    expect(
      within(cards[0] as HTMLElement).getByTestId("matching-slot"),
    ).toBeInTheDocument();
  });
});

describe("CreatorVideoBreakdown — page-level invalidation (onChanged)", () => {
  it("fires onChanged after a successful mark AND after a successful undo", async () => {
    // The flag changes page-LEVEL data (hero totals, charts, cadence), not
    // just this table — the page wires onChanged to its matchVersion bump.
    const { calls } = installFetch([video()]);
    const onChanged = vi.fn();
    render(
      <CreatorVideoBreakdown creatorId={CREATOR_ID} onChanged={onChanged} />,
    );

    fireEvent.click(
      await screen.findByRole("button", { name: /mark irrelevant/i }),
    );
    await waitFor(() => {
      expect(onChanged).toHaveBeenCalledTimes(1);
    });
    // The toggle still reloads its own table BEFORE notifying the page.
    expect(
      calls.filter((c) => c.method === "GET" && c.url === VIDEOS_URL).length,
    ).toBeGreaterThan(1);
  });

  it("does NOT fire onChanged when the toggle fails", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const method = init?.method ?? "GET";
        if (method === "GET" && url === VIDEOS_URL) {
          return new Response(JSON.stringify(breakdownPayload([video()])), {
            status: 200,
          });
        }
        return new Response(JSON.stringify({ error: "nope" }), { status: 500 });
      }),
    );
    const onChanged = vi.fn();
    render(
      <CreatorVideoBreakdown creatorId={CREATOR_ID} onChanged={onChanged} />,
    );

    fireEvent.click(
      await screen.findByRole("button", { name: /mark irrelevant/i }),
    );
    await waitFor(() => {
      expect(state.toast.error).toHaveBeenCalled();
    });
    expect(onChanged).not.toHaveBeenCalled();
  });
});

describe("CreatorVideoBreakdown — member visibility (off-campaign rows)", () => {
  function personalRow(over: Partial<Record<string, unknown>> = {}) {
    return video({
      earningId: "pp-personal",
      onCampaign: false,
      excluded: false,
      markedIrrelevant: false,
      hasOverride: false,
      basePay: 0,
      totalPay: 0,
      attributedBonus: 0,
      attributedTotal: 0,
      platforms: [
        {
          postId: "pp-personal",
          platform: "TIKTOK",
          views: 7000,
          postedAt: "2026-05-02T00:00:00.000Z",
          thumbnail: null,
        },
      ],
      ...over,
    });
  }

  it("renders a neutral tag instead of money and NO verbs on a personal row", async () => {
    installFetch([video(), personalRow()]);
    render(<CreatorVideoBreakdown creatorId={CREATOR_ID} />);
    await screen.findByText("Not on your campaign");

    // Exactly one set of verbs — the on-campaign row's. The personal row
    // carries no Mark Irrelevant, no Match/Unmatch, no Split.
    expect(
      screen.getAllByRole("button", { name: /mark irrelevant/i }),
    ).toHaveLength(1);
    expect(screen.getAllByRole("button", { name: /unmatch/i })).toHaveLength(1);
    // The personal row's pay cell holds the tag, not a dollar amount: the
    // only row money on screen is the paid row's editable $25.00.
    expect(
      screen.getAllByTitle("Click to set a custom amount for this video"),
    ).toHaveLength(1);
  });

  it("shows the not-payable hint when EVERY row is off-campaign", async () => {
    installFetch([personalRow()]);
    render(<CreatorVideoBreakdown creatorId={CREATOR_ID} />);
    expect(
      await screen.findByText(
        "Showing their public content. None of it is on your campaign yet, so nothing is payable.",
      ),
    ).toBeInTheDocument();
    // The table still renders the personal row (visible, just not payable).
    expect(screen.getByText("Not on your campaign")).toBeInTheDocument();
  });

  it("does NOT show the hint when at least one row is on the campaign", async () => {
    installFetch([video(), personalRow()]);
    render(<CreatorVideoBreakdown creatorId={CREATOR_ID} />);
    await screen.findByText("Not on your campaign");
    expect(
      screen.queryByText(/Showing their public content/),
    ).not.toBeInTheDocument();
  });
});

describe("CreatorVideoBreakdown — empty-state matrix (visibleAccountCount)", () => {
  function installEmpty(campaignAccounts: number, visibleAccounts: number) {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(
            JSON.stringify(
              breakdownPayload([], 0, campaignAccounts, visibleAccounts),
            ),
            { status: 200 },
          ),
      ),
    );
  }

  it("0 visible accounts → the not-connected explanation", async () => {
    installEmpty(0, 0);
    render(
      <CreatorVideoBreakdown creatorId={CREATOR_ID} creatorName="Casey Creator" />,
    );
    expect(
      await screen.findByText(/has not connected any accounts/),
    ).toBeInTheDocument();
  });

  it("0 campaign accounts but personal accounts visible → sync-pending copy, NOT not-connected", async () => {
    // The member has personal accounts (visible now) whose posts haven't
    // synced/landed — the old lens would have wrongly said "not connected".
    installEmpty(0, 2);
    render(
      <CreatorVideoBreakdown creatorId={CREATOR_ID} creatorName="Casey Creator" />,
    );
    expect(
      await screen.findByText(/No videos synced yet/),
    ).toBeInTheDocument();
    expect(
      screen.queryByText(/has not connected any accounts/),
    ).not.toBeInTheDocument();
  });
});

describe("CreatorVideoBreakdown — click-to-edit pay override", () => {
  const amountButton = () =>
    screen.getByTitle("Click to set a custom amount for this video");
  const editorInput = () =>
    screen.getByLabelText("Custom pay amount") as HTMLInputElement;

  it("click → inline input prefilled with the current amount; Enter PATCHes the override", async () => {
    const { calls } = installFetch([video({ attributedTotal: 25 })]);
    render(<CreatorVideoBreakdown creatorId={CREATOR_ID} />);
    await screen.findByRole("button", { name: /mark irrelevant/i });

    fireEvent.click(amountButton());
    const input = editorInput();
    expect(input.value).toBe("25.00");

    fireEvent.change(input, { target: { value: "40.5" } });
    fireEvent.keyDown(input, { key: "Enter" });

    await waitFor(() => {
      expect(
        calls.some(
          (c) =>
            c.method === "PATCH" &&
            c.url === "/api/brand/posts/pp-1/override" &&
            JSON.stringify(c.body) === JSON.stringify({ override: 40.5 }),
        ),
      ).toBe(true);
    });
    // Silent reconcile reload after the save.
    expect(
      calls.filter((c) => c.method === "GET" && c.url === VIDEOS_URL).length,
    ).toBeGreaterThan(1);
    expect(state.toast.success).toHaveBeenCalled();
  });

  it("blur also saves", async () => {
    const { calls } = installFetch([video()]);
    render(<CreatorVideoBreakdown creatorId={CREATOR_ID} />);
    await screen.findByRole("button", { name: /mark irrelevant/i });

    fireEvent.click(amountButton());
    fireEvent.change(editorInput(), { target: { value: "12" } });
    fireEvent.blur(editorInput());

    await waitFor(() => {
      expect(
        calls.some(
          (c) =>
            c.method === "PATCH" &&
            JSON.stringify(c.body) === JSON.stringify({ override: 12 }),
        ),
      ).toBe(true);
    });
  });

  it("Escape cancels without a PATCH", async () => {
    const { calls } = installFetch([video()]);
    render(<CreatorVideoBreakdown creatorId={CREATOR_ID} />);
    await screen.findByRole("button", { name: /mark irrelevant/i });

    fireEvent.click(amountButton());
    fireEvent.change(editorInput(), { target: { value: "999" } });
    fireEvent.keyDown(editorInput(), { key: "Escape" });

    expect(screen.queryByLabelText("Custom pay amount")).not.toBeInTheDocument();
    expect(calls.some((c) => c.method === "PATCH")).toBe(false);
    // The original amount is back.
    expect(amountButton()).toHaveTextContent("$25.00");
  });

  it("an UNCHANGED value commits as a no-op (no accidental pin on click-away)", async () => {
    const { calls } = installFetch([video()]);
    render(<CreatorVideoBreakdown creatorId={CREATOR_ID} />);
    await screen.findByRole("button", { name: /mark irrelevant/i });

    fireEvent.click(amountButton());
    fireEvent.blur(editorInput());
    expect(calls.some((c) => c.method === "PATCH")).toBe(false);
  });

  it("rejects an invalid amount with a toast and no PATCH", async () => {
    const { calls } = installFetch([video()]);
    render(<CreatorVideoBreakdown creatorId={CREATOR_ID} />);
    await screen.findByRole("button", { name: /mark irrelevant/i });

    fireEvent.click(amountButton());
    fireEvent.change(editorInput(), { target: { value: "-5" } });
    fireEvent.keyDown(editorInput(), { key: "Enter" });

    expect(state.toast.error).toHaveBeenCalledWith(
      "Enter a valid amount of $0.00 or more",
    );
    expect(calls.some((c) => c.method === "PATCH")).toBe(false);
  });

  it("updates the row money and the total OPTIMISTICALLY before the PATCH resolves", async () => {
    let resolvePatch: ((r: Response) => void) | null = null;
    const okJson = (payload: unknown) =>
      new Response(JSON.stringify(payload), { status: 200 });
    let overridden = false;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const method = init?.method ?? "GET";
        if (method === "GET" && url === VIDEOS_URL) {
          return okJson(
            overridden
              ? breakdownPayload(
                  [
                    video({
                      hasOverride: true,
                      totalPay: 100,
                      attributedTotal: 100,
                    }),
                  ],
                  100,
                )
              : breakdownPayload([video()]),
          );
        }
        if (method === "PATCH" && /override$/.test(url)) {
          return new Promise<Response>((res) => {
            resolvePatch = res;
          });
        }
        return okJson({ error: "unexpected" });
      }),
    );

    render(<CreatorVideoBreakdown creatorId={CREATOR_ID} />);
    await screen.findByRole("button", { name: /mark irrelevant/i });

    fireEvent.click(amountButton());
    fireEvent.change(editorInput(), { target: { value: "100" } });
    fireEvent.keyDown(editorInput(), { key: "Enter" });

    // PATCH still pending — the row already shows $100, the Custom badge,
    // and the description total moved 25 → 100.
    expect(await screen.findByText("Custom")).toBeInTheDocument();
    expect(
      screen.getByText("$100.00", { selector: "p span" }),
    ).toBeInTheDocument();
    expect(resolvePatch).not.toBeNull();

    overridden = true;
    resolvePatch!(okJson({ success: true, override: 100 }));
    await waitFor(() => {
      expect(state.toast.success).toHaveBeenCalled();
    });
    expect(screen.getByText("Custom")).toBeInTheDocument();
  });

  it("reverts the optimistic state when the PATCH fails", async () => {
    let failPatch: ((r: Response) => void) | null = null;
    const okJson = (payload: unknown) =>
      new Response(JSON.stringify(payload), { status: 200 });
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const method = init?.method ?? "GET";
        if (method === "GET" && url === VIDEOS_URL) {
          return okJson(breakdownPayload([video()]));
        }
        if (method === "PATCH" && /override$/.test(url)) {
          return new Promise<Response>((res) => {
            failPatch = res;
          });
        }
        return okJson({ error: "unexpected" });
      }),
    );

    render(<CreatorVideoBreakdown creatorId={CREATOR_ID} />);
    await screen.findByRole("button", { name: /mark irrelevant/i });

    fireEvent.click(amountButton());
    fireEvent.change(editorInput(), { target: { value: "100" } });
    fireEvent.keyDown(editorInput(), { key: "Enter" });
    expect(await screen.findByText("Custom")).toBeInTheDocument();

    failPatch!(new Response(JSON.stringify({ error: "nope" }), { status: 500 }));
    await waitFor(() => {
      expect(state.toast.error).toHaveBeenCalled();
    });
    // Snapshot restored: no badge, the $25 total is back.
    expect(screen.queryByText("Custom")).not.toBeInTheDocument();
    expect(
      screen.getByText("$25.00", { selector: "p span" }),
    ).toBeInTheDocument();
  });

  it("an overridden row shows the Custom badge; Reset to standard PATCHes null", async () => {
    const { calls } = installFetch([
      video({ hasOverride: true, totalPay: 80, attributedTotal: 80 }),
    ]);
    render(<CreatorVideoBreakdown creatorId={CREATOR_ID} />);
    await screen.findByText("Custom");

    fireEvent.click(
      screen.getByRole("button", { name: /reset to standard pay/i }),
    );
    await waitFor(() => {
      expect(
        calls.some(
          (c) =>
            c.method === "PATCH" &&
            c.url === "/api/brand/posts/pp-1/override" &&
            JSON.stringify(c.body) === JSON.stringify({ override: null }),
        ),
      ).toBe(true);
    });
    expect(state.toast.success).toHaveBeenCalled();
  });

  it("defers a refreshToken reload while an override PATCH is in flight", async () => {
    let resolvePatch: ((r: Response) => void) | undefined;
    const calls: { url: string; method: string }[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const method = init?.method ?? "GET";
        calls.push({ url, method });
        if (method === "GET" && url === VIDEOS_URL) {
          return new Response(JSON.stringify(breakdownPayload([video()])), {
            status: 200,
          });
        }
        if (method === "PATCH" && /override$/.test(url)) {
          return new Promise<Response>((res) => {
            resolvePatch = res;
          });
        }
        return new Response("{}", { status: 500 });
      }),
    );

    const { rerender } = render(
      <CreatorVideoBreakdown creatorId={CREATOR_ID} refreshToken={0} />,
    );
    await screen.findByRole("button", { name: /mark irrelevant/i });
    fireEvent.click(amountButton());
    fireEvent.change(editorInput(), { target: { value: "60" } });
    fireEvent.keyDown(editorInput(), { key: "Enter" });

    const getsBefore = calls.filter((c) => c.method === "GET").length;
    rerender(<CreatorVideoBreakdown creatorId={CREATOR_ID} refreshToken={1} />);
    // Deferred: no new GET while the PATCH is pending.
    expect(calls.filter((c) => c.method === "GET").length).toBe(getsBefore);

    resolvePatch!(
      new Response(JSON.stringify({ success: true }), { status: 200 }),
    );
    await waitFor(() =>
      expect(calls.filter((c) => c.method === "GET").length).toBeGreaterThan(
        getsBefore,
      ),
    );
  });

  it("read-only impersonation: the amount is not clickable and no editor opens", async () => {
    state.impersonation = { readOnly: true, viewingName: "Member" };
    installFetch([video()]);
    render(<CreatorVideoBreakdown creatorId={CREATOR_ID} />);
    // The row amount renders as plain text (description + row + footer all
    // show $25.00 — any of them loading proves the table rendered).
    await screen.findAllByText("$25.00");
    // No click-to-edit affordance at all while read-only.
    expect(
      screen.queryByTitle("Click to set a custom amount for this video"),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByLabelText("Custom pay amount"),
    ).not.toBeInTheDocument();
  });

  it("excluded and irrelevant rows are not editable", async () => {
    installFetch([
      video({ earningId: "e-x", excluded: true }),
      video({
        earningId: "e-irr",
        markedIrrelevant: true,
        platforms: [
          {
            postId: "pp-irr",
            platform: "TIKTOK",
            views: 100,
            postedAt: "2026-05-01T00:00:00.000Z",
            thumbnail: null,
          },
        ],
      }),
    ]);
    render(<CreatorVideoBreakdown creatorId={CREATOR_ID} />);
    await screen.findByText("Irrelevant");
    expect(
      screen.queryByTitle("Click to set a custom amount for this video"),
    ).not.toBeInTheDocument();
  });
});
