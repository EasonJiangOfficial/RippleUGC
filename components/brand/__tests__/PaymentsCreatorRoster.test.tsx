// @vitest-environment jsdom
/**
 * Component tests for PaymentsCreatorRoster — the payments-page creator
 * roster: every program creator as a collapsible row scoped to one selected
 * pay cycle, expanding into the SHARED ManualMatchPanel (inline variant)
 * with the cycle's postedAt window.
 *
 * Covers:
 *  - one row per creator from GET /api/brand/pay-cycles/[id]/roster with the
 *    cycle payout total, handle chips, and payout status badge;
 *  - LAZY loading: no matching/videos fetch happens until a row is expanded;
 *    expanding fetches the brand matching family WINDOWED to the selected
 *    cycle (start/end on every list + the earnings URL);
 *  - cycle prop changes: refetches the roster for the new cycle window;
 *    frozen cycles show the locked copy and the frozen entry totals;
 *  - the #333 wiring stays intact inside the embedded panel: per-post
 *    unmatch DELETEs to the brand removeLink URL, Mark Irrelevant POSTs to
 *    the brand irrelevant URL (and the roster silently refetches after);
 *  - empty states: no creators → empty copy.
 *
 * framer-motion is mocked to CACHED plain elements (a fresh component
 * identity per render would remount the subtree); useImpersonation and
 * useToast are mocked module-level (the real ones need app-shell providers).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";

const state = vi.hoisted(() => ({
  readOnly: false,
  toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() },
}));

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
            layout,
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
    motion: new Proxy({}, { get: (_t, tag: string) => passthrough(String(tag)) }),
  };
});

vi.mock("@/components/ImpersonationBanner", () => ({
  useImpersonation: () => ({ readOnly: state.readOnly, viewingName: null }),
}));

vi.mock("@/lib/toast-context", () => ({
  useToast: () => state.toast,
}));

import { PaymentsCreatorRoster } from "@/components/brand/PaymentsCreatorRoster";

const OPEN_START = "2026-05-01T00:00:00.000Z";
const OPEN_END = "2026-06-01T00:00:00.000Z";
const CLOSED_START = "2026-04-01T00:00:00.000Z";
const CLOSED_END = "2026-05-01T00:00:00.000Z";

const CYCLES = [
  {
    id: "cycle-open",
    status: "OPEN",
    periodStart: OPEN_START,
    periodEnd: OPEN_END,
    campaign: { name: "Summer" },
  },
  {
    id: "cycle-closed",
    status: "CLOSED",
    periodStart: CLOSED_START,
    periodEnd: CLOSED_END,
    campaign: { name: "Summer" },
  },
];

const MATCH_BASE = "/api/brand/creators/creator-a/matching";

function rosterCreator(over: Partial<Record<string, unknown>> = {}) {
  return {
    id: "creator-a",
    name: "Alice",
    image: null,
    accounts: [
      { platform: "INSTAGRAM", username: "alice_ig" },
      { platform: "TIKTOK", username: "alice_tt" },
    ],
    videoCount: 2,
    totalViews: 120000,
    basePay: 50,
    bonusPay: 100,
    cpmPay: 0,
    totalPay: 100,
    payoutStatus: "UNPAID",
    hasEntry: false,
    // Per-creator rails (owner ruling, 2026-07-23 — no brand-level default):
    // this fixture's creator has EXPLICITLY chosen Stripe + auto payout ON —
    // effectiveRail is exactly `override`, never an inherited default.
    payoutRail: {
      override: "STRIPE_CONNECT",
      autoPayoutOverride: true,
      effectiveRail: "STRIPE_CONNECT",
      effectiveAutoPayout: true,
      warning: null,
    },
    // Read-only "how you get paid" display (owner directive, 2026-07-23 —
    // set on the creator side, never the brand's). Defaults to match the
    // fixture's STRIPE_CONNECT rail above.
    payoutMethod: { kind: "STRIPE_CONNECT", ready: true },
    ...over,
  };
}

function liveRoster() {
  return {
    cycle: { id: "cycle-open" },
    mode: "live",
    creators: [
      rosterCreator(),
      rosterCreator({
        id: "creator-b",
        name: "Bob",
        accounts: [{ platform: "TIKTOK", username: "bob_tt" }],
        videoCount: 1,
        totalViews: 5000,
        basePay: 25,
        bonusPay: 0,
        totalPay: 25,
      }),
    ],
  };
}

function frozenRoster() {
  return {
    cycle: { id: "cycle-closed" },
    mode: "frozen",
    creators: [
      rosterCreator({
        totalViews: 90000,
        basePay: 50,
        bonusPay: 30,
        totalPay: 80,
        payoutStatus: "PAID",
        hasEntry: true,
      }),
    ],
  };
}

/** One matched IG+TikTok group (the shared panel's Matched tab). */
function matchedPayload() {
  return {
    items: [
      {
        id: "uv-1",
        label: null,
        videoId: null,
        createdAt: "2026-05-02T00:00:00.000Z",
        platformPosts: [
          {
            linkId: "lk-ig",
            platformPostId: "pp-ig",
            platform: "INSTAGRAM",
            username: "ig_user",
            caption: "hello",
            mediaUrl: null,
            viewCount: 100,
            likeCount: 5,
            commentCount: 1,
            postedAt: "2026-05-02T00:00:00.000Z",
            manualOverride: false,
            markedIrrelevant: false,
          },
          {
            linkId: "lk-tt",
            platformPostId: "pp-tt",
            platform: "TIKTOK",
            username: "tt_user",
            caption: "hello",
            mediaUrl: null,
            viewCount: 250,
            likeCount: 9,
            commentCount: 2,
            postedAt: "2026-05-02T00:05:00.000Z",
            manualOverride: false,
            markedIrrelevant: false,
          },
        ],
        aggregated: {
          totalViews: 350,
          totalLikes: 14,
          totalComments: 3,
          platformCount: 2,
          postCount: 2,
        },
      },
    ],
    total: 1,
    page: 1,
    limit: 50,
  };
}

function unmatchedPayload() {
  return {
    items: [
      {
        id: "up-ig",
        platform: "INSTAGRAM",
        username: "ig_user",
        caption: "solo ig",
        mediaUrl: null,
        viewCount: 11,
        likeCount: 0,
        commentCount: 0,
        postedAt: "2026-05-03T00:00:00.000Z",
        hashStatus: "hashed",
        markedIrrelevant: false,
      },
    ],
    total: 1,
    page: 1,
    limit: 100,
  };
}

/** The windowed canonical earnings the panel's money UI consumes. */
function earningsPayload() {
  return {
    videos: [
      {
        earningId: "uv-1",
        unifiedVideoId: "uv-1",
        platforms: [{ postId: "pp-tt" }, { postId: "pp-ig" }],
        excluded: false,
        markedIrrelevant: false,
        attributedBonus: 15,
        attributedTotal: 40,
      },
      {
        earningId: "up-ig",
        unifiedVideoId: null,
        platforms: [{ postId: "up-ig" }],
        excluded: false,
        markedIrrelevant: false,
        attributedBonus: 0,
        attributedTotal: 35,
      },
    ],
    totalEarnings: 75,
  };
}

function installFetch() {
  const calls: { url: string; method: string; body: unknown }[] = [];
  const fetchMock = vi.fn(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      calls.push({
        url,
        method,
        body: init?.body ? JSON.parse(String(init.body)) : null,
      });
      const u = new URL(url, "http://localhost");
      const ok = (payload: unknown, status = 200) =>
        new Response(JSON.stringify(payload), { status });

      if (u.pathname === "/api/brand/pay-cycles/cycle-open/roster") {
        return ok(liveRoster());
      }
      if (u.pathname === "/api/brand/pay-cycles/cycle-closed/roster") {
        return ok(frozenRoster());
      }
      if (u.pathname === MATCH_BASE) return ok(matchedPayload());
      if (u.pathname === `${MATCH_BASE}/unmatched`) return ok(unmatchedPayload());
      if (u.pathname === "/api/brand/creators/creator-a/videos") {
        return ok(earningsPayload());
      }
      if (method === "DELETE" && u.pathname.startsWith(`${MATCH_BASE}/uv-1/link/`)) {
        return ok({ deleted: true, groupRemoved: true });
      }
      if (
        (method === "POST" || method === "DELETE") &&
        /\/api\/brand\/posts\/[^/]+\/irrelevant$/.test(u.pathname)
      ) {
        return ok({ success: true });
      }
      return ok({ error: "unexpected" }, 500);
    },
  );
  vi.stubGlobal("fetch", fetchMock);
  return { fetchMock, calls };
}

/** The window params actually sent on a recorded call. */
function windowOf(url: string): { start: string | null; end: string | null } {
  const u = new URL(url, "http://localhost");
  return {
    start: u.searchParams.get("start"),
    end: u.searchParams.get("end"),
  };
}

async function renderAndExpandAlice() {
  render(<PaymentsCreatorRoster cycle={CYCLES[0]} />);
  const aliceRow = await screen.findByRole("button", { name: /alice/i });
  fireEvent.click(aliceRow);
  // The embedded shared panel's Matched tab renders once its lists load.
  await waitFor(() => {
    expect(screen.getByText("@ig_user")).toBeInTheDocument();
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  state.readOnly = false;
  vi.spyOn(window, "confirm").mockReturnValue(true);
});

describe("PaymentsCreatorRoster — rows", () => {
  it("renders one collapsible row per creator with total, chips, and status", async () => {
    installFetch();
    render(<PaymentsCreatorRoster cycle={CYCLES[0]} />);

    expect(await screen.findByText("Alice")).toBeInTheDocument();
    expect(screen.getByText("Bob")).toBeInTheDocument();
    expect(screen.getByText("$100.00")).toBeInTheDocument();
    expect(screen.getByText("$25.00")).toBeInTheDocument();
    expect(screen.getByText("@alice_ig")).toBeInTheDocument();
    expect(screen.getByText("@alice_tt")).toBeInTheDocument();
    expect(screen.getAllByText("Unpaid").length).toBe(2);
    // Live-cycle framing for an OPEN cycle.
    expect(
      screen.getByText(/live owed totals for this open cycle/i),
    ).toBeInTheDocument();
  });

  it("renders the empty state without creators", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              cycle: { id: "cycle-open" },
              mode: "live",
              creators: [],
            }),
            { status: 200 },
          ),
      ),
    );
    render(<PaymentsCreatorRoster cycle={CYCLES[0]} />);
    expect(
      await screen.findByText(/no creators in your program yet/i),
    ).toBeInTheDocument();
  });

  it("labels the cycle window in UTC with the literal periodStart/periodEnd dates, not the raw local-tz shift", async () => {
    // Real bug (owner-reported, prod-confirmed): OPEN_START/OPEN_END are UTC
    // midnights (May 1 / Jun 1), and the old cycleOptionLabel rendered them
    // with date-fns `format(new Date(iso))` — local timezone, NOT UTC. This
    // pins the fixed header copy: the literal UTC calendar dates (May 1 /
    // Jun 1), never a local-tz-shifted Apr 30 / May 31. Literal-boundary
    // convention matches the app's other two UTC-safe pay-cycle displays
    // (formatCycleRange, fmtCycleLabel).
    installFetch();
    render(<PaymentsCreatorRoster cycle={CYCLES[0]} />);
    expect(
      await screen.findByText(/Owed by creator for May 1 to Jun 1, 2026/),
    ).toBeInTheDocument();
  });
});

describe("PaymentsCreatorRoster — lazy windowed expansion", () => {
  it("fetches NOTHING for a row until expanded, then loads the cycle-windowed panel", async () => {
    const { calls } = installFetch();
    render(<PaymentsCreatorRoster cycle={CYCLES[0]} />);
    await screen.findByText("Alice");

    // Collapsed roster = roster fetch ONLY — no matching/videos calls yet.
    expect(calls.every((c) => c.url.includes("/roster"))).toBe(true);

    fireEvent.click(screen.getByRole("button", { name: /alice/i }));
    await waitFor(() => {
      expect(screen.getByText("@ig_user")).toBeInTheDocument();
    });

    // Every panel list call is WINDOWED to the selected (open) cycle.
    const matched = calls.find((c) => new URL(c.url, "http://x").pathname === MATCH_BASE);
    const unmatched = calls.find((c) =>
      new URL(c.url, "http://x").pathname === `${MATCH_BASE}/unmatched`,
    );
    const earnings = calls.find((c) =>
      c.url.startsWith("/api/brand/creators/creator-a/videos"),
    );
    expect(matched).toBeDefined();
    expect(unmatched).toBeDefined();
    expect(earnings).toBeDefined();
    expect(windowOf(matched!.url)).toEqual({ start: OPEN_START, end: OPEN_END });
    expect(windowOf(unmatched!.url)).toEqual({ start: OPEN_START, end: OPEN_END });
    expect(windowOf(earnings!.url)).toEqual({ start: OPEN_START, end: OPEN_END });

    // The windowed canonical money renders: panel total + per-group chip.
    expect(screen.getByText("Total payout")).toBeInTheDocument();
    expect(screen.getByText("$75.00")).toBeInTheDocument();
    expect(screen.getByText("$40.00")).toBeInTheDocument();

    // The per-cycle payout breakdown strip for the creator ("Videos" appears in
    // BOTH the table header and the expanded strip since the table redesign).
    expect(screen.getAllByText("Videos").length).toBeGreaterThanOrEqual(2);
    expect(screen.getAllByText("120.0K").length).toBeGreaterThanOrEqual(1);
  });

  it("changing the cycle prop refetches the roster and uses the new window on expansion", async () => {
    const { calls } = installFetch();
    const { rerender } = render(<PaymentsCreatorRoster cycle={CYCLES[0]} />);
    const aliceRow = await screen.findByRole("button", { name: /alice/i });
    fireEvent.click(aliceRow);
    await waitFor(() => {
      expect(screen.getByText("@ig_user")).toBeInTheDocument();
    });

    rerender(<PaymentsCreatorRoster cycle={CYCLES[1]} />);

    // Roster refetch for the newly selected cycle + frozen framing copy.
    await waitFor(() => {
      expect(
        calls.some((c) =>
          c.url.includes("/api/brand/pay-cycles/cycle-closed/roster"),
        ),
      ).toBe(true);
    });
    expect(
      await screen.findByText(/amounts are locked from when this cycle closed/i),
    ).toBeInTheDocument();

    // Frozen entry totals + settled status on the collapsed row.
    expect(screen.getByText("$80.00")).toBeInTheDocument();
    expect(screen.getByText("Paid")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /alice/i }));

    // The expanded row loads its panel with the NEW (closed) window.
    await waitFor(() => {
      const windowedMatched = calls.filter(
        (c) => new URL(c.url, "http://x").pathname === MATCH_BASE,
      );
      const last = windowedMatched[windowedMatched.length - 1];
      expect(last).toBeDefined();
      expect(windowOf(last.url)).toEqual({
        start: CLOSED_START,
        end: CLOSED_END,
      });
    });
  });
});

describe("PaymentsCreatorRoster — out-of-order fetch guard", () => {
  it("a slow earlier roster response never overwrites a newer cycle's data", async () => {
    // Regression (Bugbot): rapid cycle switching fires overlapping roster
    // fetches; the OPEN cycle's slow response resolving AFTER the switch to
    // the CLOSED cycle must be discarded, not rendered.
    let resolveOpen: ((r: Response) => void) | undefined;
    const fetchMock = vi.fn(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const u = new URL(url, "http://localhost");
        const ok = (payload: unknown) =>
          new Response(JSON.stringify(payload), { status: 200 });
        if (u.pathname === "/api/brand/pay-cycles/cycle-open/roster") {
          // Hang the FIRST cycle's response until we release it manually.
          return new Promise<Response>((res) => {
            resolveOpen = res;
          });
        }
        if (u.pathname === "/api/brand/pay-cycles/cycle-closed/roster") {
          return ok(frozenRoster());
        }
        return ok({ error: "unexpected" });
      },
    );
    vi.stubGlobal("fetch", fetchMock);

    const { rerender } = render(<PaymentsCreatorRoster cycle={CYCLES[0]} />);
    // Switch to the closed cycle while the open cycle's roster is in flight.
    rerender(<PaymentsCreatorRoster cycle={CYCLES[1]} />);
    // The closed cycle's (frozen) roster renders.
    expect(await screen.findByText("$80.00")).toBeInTheDocument();

    // NOW the stale open-cycle response lands; it must be discarded.
    resolveOpen!(
      new Response(JSON.stringify(liveRoster()), { status: 200 }),
    );
    await waitFor(() => {
      expect(screen.getByText("$80.00")).toBeInTheDocument();
    });
    expect(
      screen.getByText(/amounts are locked from when this cycle closed/i),
    ).toBeInTheDocument();
  });
});

describe("PaymentsCreatorRoster — #333 wiring inside the embedded panel", () => {
  it("per-post unmatch DELETEs to the brand removeLink URL", async () => {
    const { calls } = installFetch();
    await renderAndExpandAlice();

    fireEvent.click(
      screen.getByRole("button", { name: /remove INSTAGRAM post from match/i }),
    );
    await waitFor(() => {
      expect(
        calls.some(
          (c) =>
            c.method === "DELETE" &&
            c.url.startsWith(`${MATCH_BASE}/uv-1/link/lk-ig`),
        ),
      ).toBe(true);
    });
  });

  it("Mark Irrelevant POSTs to the brand irrelevant URL and silently refreshes the roster", async () => {
    const { calls } = installFetch();
    await renderAndExpandAlice();
    const rosterCallsBefore = calls.filter((c) =>
      c.url.includes("/roster"),
    ).length;

    const toggles = screen.getAllByRole("button", { name: /mark irrelevant/i });
    fireEvent.click(toggles[0]);

    await waitFor(() => {
      expect(
        calls.some(
          (c) =>
            c.method === "POST" &&
            c.url === "/api/brand/posts/pp-ig/irrelevant",
        ),
      ).toBe(true);
    });
    // The roster totals refresh after the panel mutation (silent refetch).
    await waitFor(() => {
      expect(
        calls.filter((c) => c.url.includes("/roster")).length,
      ).toBeGreaterThan(rosterCallsBefore);
    });
  });

  it("read-only impersonation hides every mutating control in the embedded panel", async () => {
    state.readOnly = true;
    installFetch();
    await renderAndExpandAlice();

    expect(
      screen.queryByRole("button", { name: /remove .* post from match/i }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /mark irrelevant/i }),
    ).not.toBeInTheDocument();
  });
});

describe("PaymentsCreatorRoster — right cluster overflow hardening", () => {
  it("the connect + payout chip cluster carries flex-wrap (both chips present)", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const u = new URL(String(input), "http://localhost");
      if (u.pathname === "/api/brand/pay-cycles/cycle-open/roster") {
        return new Response(
          JSON.stringify({
            cycle: { id: "cycle-open" },
            mode: "live",
            creators: [
              rosterCreator({ connectStatus: "funded", payoutStatus: "PAID" }),
            ],
          }),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify({ error: "unexpected" }), {
        status: 500,
      });
    });
    vi.stubGlobal("fetch", fetchMock);

    render(<PaymentsCreatorRoster cycle={CYCLES[0]} />);

    const fundedChip = await screen.findByText("Funded");
    const paidChip = screen.getByText("Paid");

    // Both chips share the same right-hand cluster div.
    const cluster = fundedChip.closest(
      "div.flex.items-center, div.flex.flex-wrap",
    ) as HTMLElement;
    expect(cluster).toBeTruthy();
    expect(cluster.contains(paidChip)).toBe(true);
    expect(cluster.className).toMatch(/flex-wrap/);
    // shrink-0 would pin the cluster at single-line max-content width, so the
    // wrap could never engage — the cluster must be shrinkable for flex-wrap
    // to mean anything.
    expect(cluster.className).not.toMatch(/\bshrink-0\b/);
  });
});

describe("PaymentsCreatorRoster — per-creator payout warning precedence (owner)", () => {
  const warnFetch = (payoutRail: Record<string, unknown>) =>
    vi.fn(async (input: RequestInfo | URL) => {
      const u = new URL(String(input), "http://localhost");
      if (u.pathname === "/api/brand/pay-cycles/cycle-open/roster") {
        return new Response(
          JSON.stringify({
            cycle: { id: "cycle-open" },
            mode: "live",
            creators: [
              rosterCreator({
                connectStatus: "needs_onboarding",
                payoutRail,
              }),
            ],
          }),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify({ error: "unexpected" }), {
        status: 500,
      });
    });

  it("effective auto payout OFF + un-onboarded Stripe creator → ZERO provider warnings (just 'Manual payout')", async () => {
    vi.stubGlobal(
      "fetch",
      warnFetch({
        override: null,
        autoPayoutOverride: false,
        effectiveRail: "STRIPE_CONNECT",
        effectiveAutoPayout: false,
        // Server-side precedence: auto-off ⇒ warning is null.
        warning: null,
      }),
    );
    render(<PaymentsCreatorRoster cycle={CYCLES[0]} />);

    await screen.findByText("Alice");
    expect(screen.queryByText(/onboarding/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/will pay manually/i)).not.toBeInTheDocument();
    expect(screen.getByText("Manual payout")).toBeInTheDocument();
  });

  it("auto payout flips ON → the targeted Stripe-onboarding warning appears", async () => {
    vi.stubGlobal(
      "fetch",
      warnFetch({
        override: null,
        autoPayoutOverride: null,
        effectiveRail: "STRIPE_CONNECT",
        effectiveAutoPayout: true,
        warning: "STRIPE_NOT_ONBOARDED",
      }),
    );
    render(<PaymentsCreatorRoster cycle={CYCLES[0]} />);

    await screen.findByText("Alice");
    expect(
      screen.getByText("Stripe onboarding incomplete — will pay manually"),
    ).toBeInTheDocument();
    // The blanket pill stays gone even while the warning shows.
    expect(screen.queryByText("Needs onboarding")).not.toBeInTheDocument();
  });
});

describe("PaymentsCreatorRoster — payout method is READ-ONLY here (owner directive, 2026-07-23: set on the creator side)", () => {
  it("renders the creator's chosen method + readiness, with NO interactive selector and NO write path", async () => {
    const calls: Array<{ url: string }> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const u = new URL(String(input), "http://localhost");
        calls.push({ url: u.pathname });
        if (u.pathname === "/api/brand/pay-cycles/cycle-open/roster") {
          return new Response(
            JSON.stringify({
              cycle: { id: "cycle-open" },
              mode: "live",
              creators: [
                rosterCreator({
                  payoutMethod: { kind: "WISE", ready: true },
                }),
              ],
            }),
            { status: 200 },
          );
        }
        return new Response(JSON.stringify({ error: "unexpected" }), {
          status: 500,
        });
      }),
    );
    render(<PaymentsCreatorRoster cycle={CYCLES[0]} />);
    await screen.findByText("Alice");

    expect(screen.getByText("Wise")).toBeInTheDocument();
    expect(screen.getByText("Ready")).toBeInTheDocument();
    // No select/combobox for payout method anywhere on the row — the brand
    // has no server-side write path to it and the UI offers none either.
    expect(
      screen.queryByLabelText(/payout method for/i),
    ).not.toBeInTheDocument();
    expect(screen.queryByRole("combobox")).not.toBeInTheDocument();
    // Never touches the (now autoPayout-only) payout-rail endpoint on render.
    expect(
      calls.some((c) => c.url === "/api/brand/members/creator-a/payout-rail"),
    ).toBe(false);
  });

  it("a not-set method shows 'Awaiting creator setup' (brief: awaiting-creator-setup state)", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const u = new URL(String(input), "http://localhost");
        if (u.pathname === "/api/brand/pay-cycles/cycle-open/roster") {
          return new Response(
            JSON.stringify({
              cycle: { id: "cycle-open" },
              mode: "live",
              creators: [
                rosterCreator({ payoutMethod: { kind: null, ready: false } }),
              ],
            }),
            { status: 200 },
          );
        }
        return new Response(JSON.stringify({ error: "unexpected" }), {
          status: 500,
        });
      }),
    );
    render(<PaymentsCreatorRoster cycle={CYCLES[0]} />);
    await screen.findByText("Alice");
    expect(screen.getByText("Awaiting creator setup")).toBeInTheDocument();
  });

  it("a chosen-but-incomplete method shows 'Not set up yet'", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const u = new URL(String(input), "http://localhost");
        if (u.pathname === "/api/brand/pay-cycles/cycle-open/roster") {
          return new Response(
            JSON.stringify({
              cycle: { id: "cycle-open" },
              mode: "live",
              creators: [
                rosterCreator({
                  payoutMethod: { kind: "PAYPAL", ready: false },
                }),
              ],
            }),
            { status: 200 },
          );
        }
        return new Response(JSON.stringify({ error: "unexpected" }), {
          status: 500,
        });
      }),
    );
    render(<PaymentsCreatorRoster cycle={CYCLES[0]} />);
    await screen.findByText("Alice");
    expect(screen.getByText("PayPal")).toBeInTheDocument();
    expect(screen.getByText("Not set up yet")).toBeInTheDocument();
  });
});

describe("PaymentsCreatorRoster — auto-payout toggle (owner ruling 2026-07-23: brand-only control, independent of the creator's method choice)", () => {
  it("the auto-payout toggle PATCHes the explicit boolean directly — no brand default to differ from", async () => {
    const calls: Array<{ body: unknown }> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const u = new URL(String(input), "http://localhost");
        if (u.pathname === "/api/brand/pay-cycles/cycle-open/roster") {
          return new Response(
            JSON.stringify({
              cycle: { id: "cycle-open" },
              mode: "live",
              creators: [rosterCreator()],
            }),
            { status: 200 },
          );
        }
        if (u.pathname === "/api/brand/members/creator-a/payout-rail") {
          calls.push({
            body: init?.body ? JSON.parse(String(init.body)) : null,
          });
          return new Response(JSON.stringify({ ok: true }), { status: 200 });
        }
        return new Response(JSON.stringify({ error: "unexpected" }), {
          status: 500,
        });
      }),
    );
    render(<PaymentsCreatorRoster cycle={CYCLES[0]} />);
    await screen.findByText("Alice");

    // rosterCreator()'s default has effectiveAutoPayout true (own toggle ON) —
    // flipping it OFF PATCHes the plain boolean, never null.
    fireEvent.click(screen.getByRole("switch", { name: "Auto payout for Alice" }));
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0].body).toEqual({ autoPayout: false });
  });

  it("a creator with NO rail set ('Not set'): the auto-payout toggle is DISABLED, no warning, 'Manual payout' shows", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const u = new URL(String(input), "http://localhost");
        if (u.pathname === "/api/brand/pay-cycles/cycle-open/roster") {
          return new Response(
            JSON.stringify({
              cycle: { id: "cycle-open" },
              mode: "live",
              creators: [
                rosterCreator({
                  payoutRail: {
                    override: null,
                    autoPayoutOverride: null,
                    effectiveRail: null,
                    effectiveAutoPayout: false,
                    warning: null,
                  },
                  payoutMethod: { kind: null, ready: false },
                }),
              ],
            }),
            { status: 200 },
          );
        }
        return new Response(JSON.stringify({ error: "unexpected" }), {
          status: 500,
        });
      }),
    );
    render(<PaymentsCreatorRoster cycle={CYCLES[0]} />);
    await screen.findByText("Alice");

    expect(screen.getByText("Awaiting creator setup")).toBeInTheDocument();

    const toggle = screen.getByRole("switch", { name: "Auto payout for Alice" });
    expect(toggle).toBeDisabled();

    expect(screen.queryByText(/will pay manually/i)).not.toBeInTheDocument();
    expect(screen.getByText("Manual payout")).toBeInTheDocument();
  });
});
