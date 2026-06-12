// @vitest-environment jsdom
/**
 * Page-level tests for the brand creator-detail page
 * (app/brand/creators/[id]/page.tsx) — pinning the matchVersion invalidation
 * wiring around "Mark Irrelevant":
 *
 *  - an irrelevant mark from the REAL Earnings-by-Video table (the
 *    CreatorVideoBreakdown child runs for real) bumps matchVersion, which
 *    silently REFETCHES the page's own GET /api/brand/creators/[id] — the
 *    hero totals and charts payload exclude flagged posts server-side, so
 *    keeping the initial payload would show stale numbers;
 *  - the keyed sections (cadence) remount on the same bump;
 *  - a change reported by the inline matching library (stubbed) refetches
 *    the page payload too — library-side matches / irrelevant toggles / pay
 *    overrides arrive via the same onChanged → matchVersion path;
 *  - the standalone Video Matching card + Manage Matching slideout are GONE
 *    (the library mounts inline inside the combined Videos card).
 *
 * recharts, framer-motion (cached per tag — uncached proxy mocks remount
 * subtrees every render), next/navigation, toast and the heavy child
 * sections are mocked; the page logic + CreatorVideoBreakdown run for real.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { Suspense } from "react";
import {
  render,
  screen,
  fireEvent,
  waitFor,
  within,
} from "@testing-library/react";

const state = vi.hoisted(() => ({
  toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() },
  cadenceMounts: { count: 0 },
}));

// framer-motion → plain elements. The passthrough is CACHED per tag — a new
// component identity per render would remount every GlassCard subtree on each
// page re-render (loops of refetches, lost child state).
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

// recharts is jsdom-hostile (ResponsiveContainer needs layout) — stub it.
vi.mock("recharts", () => {
  const React = require("react");
  const Box = ({ children }: { children?: React.ReactNode }) =>
    React.createElement("div", null, children);
  const Nothing = () => null;
  return {
    ResponsiveContainer: Box,
    AreaChart: Box,
    BarChart: Box,
    Area: Nothing,
    Bar: Nothing,
    XAxis: Nothing,
    YAxis: Nothing,
    CartesianGrid: Nothing,
    Tooltip: Nothing,
  };
});

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn() }),
}));

vi.mock("@/lib/toast-context", () => ({
  useToast: () => state.toast,
}));

// Button (inside the real CreatorVideoBreakdown) consults this context.
vi.mock("@/components/ImpersonationBanner", () => ({
  useImpersonation: () => ({ readOnly: false, viewingName: null }),
}));

// Heavy, separately-tested children → stubs. The cadence stub counts mounts
// so the keyed remount on matchVersion can be pinned; the matching-library
// stub surfaces its onChanged (so the library-side path can be exercised)
// and exposes its refreshToken (so the page → library reload wiring can be
// pinned). The REAL inline library (shared ManualMatchPanel, brand endpoint
// family, irrelevant + override wiring) is covered by its own component
// suite (components/brand/__tests__/BrandVideoMatchingSection.test.tsx).
vi.mock("@/components/charts/CreatorCadenceSection", () => {
  const React = require("react");
  return {
    CreatorCadenceSection: () => {
      React.useEffect(() => {
        state.cadenceMounts.count += 1;
      }, []);
      return null;
    },
  };
});
vi.mock("@/components/brand/BrandVideoMatchingSection", () => {
  const React = require("react");
  return {
    BrandMatchingLibrary: (props: {
      onChanged?: () => void;
      refreshToken?: number;
    }) =>
      React.createElement(
        "button",
        {
          type: "button",
          "data-testid": "matching-library-stub",
          "data-refresh-token": String(props.refreshToken ?? ""),
          onClick: () => props.onChanged?.(),
        },
        "stub-matching-changed",
      ),
  };
});

import BrandCreatorDetailPage from "@/app/brand/creators/[id]/page";

const CREATOR_ID = "creator-1";
const DETAIL_URL = `/api/brand/creators/${CREATOR_ID}`;

/** Per-test payload overrides (connected platforms, top videos). */
interface DetailOver {
  platforms?: string[];
  topVideos?: unknown[];
}

/** The page payload — first load reports 12K views, refetches report 7K. */
function detailPayload(totalViews: number, over: DetailOver = {}) {
  return {
    creator: {
      id: CREATOR_ID,
      name: "Casey Creator",
      email: "casey@example.com",
      image: null,
      username: "casey",
      joinedAt: "2026-01-01T00:00:00.000Z",
      totalViews,
      videoCount: 3,
      totalPaid: 100,
      platforms: over.platforms ?? ["INSTAGRAM", "TIKTOK"],
      connectedAccountCount: 2,
    },
    viewsOverTime: [],
    viewsPerPlatform: { instagram: totalViews, tiktok: 0 },
    earningsPerMonth: [],
    postFrequency: [],
    topVideos: over.topVideos ?? [],
  };
}

/** One breakdown row so the REAL table renders its Mark Irrelevant verb. */
function breakdownPayload() {
  return {
    videos: [
      {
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
        basePay: 25,
        bonusPay: 0,
        totalPay: 25,
        attributedBonus: 0,
        attributedTotal: 25,
      },
    ],
    totalEarnings: 25,
    bonus: { amount: 0, mode: "REPLACE", basePay: 25, totalViews: 5000 },
    rate: {
      paymentPerVideo: 25,
      basePayMinViews: 1000,
      viewBonusMode: "REPLACE",
      currency: "USD",
    },
  };
}

/** URL-routed fetch mock for everything the page tree requests. */
function installFetch(over: DetailOver = {}) {
  const calls: { url: string; method: string }[] = [];
  let detailCalls = 0;
  const fetchMock = vi.fn(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      calls.push({ url, method });
      const ok = (payload: unknown, status = 200) =>
        new Response(JSON.stringify(payload), { status });

      if (method === "GET" && url === DETAIL_URL) {
        detailCalls += 1;
        // First load: 12K hero views. Any refetch: 7K (the server now
        // excludes the freshly-flagged post) — a stale page keeps 12K.
        return ok(detailPayload(detailCalls === 1 ? 12000 : 7000, over));
      }
      if (method === "GET" && url === `${DETAIL_URL}/payout-info`) {
        return ok({ method: null });
      }
      if (method === "GET" && url === `${DETAIL_URL}/videos`) {
        return ok(breakdownPayload());
      }
      if (
        (method === "POST" || method === "DELETE") &&
        /\/api\/brand\/posts\/[^/]+\/irrelevant$/.test(url)
      ) {
        return ok({ success: true });
      }
      return ok({ error: "unexpected" }, 500);
    },
  );
  vi.stubGlobal("fetch", fetchMock);
  return { calls };
}

/** React 19 `use()` reads an instrumented fulfilled promise synchronously. */
function fulfilledParams(id: string): Promise<{ id: string }> {
  const value = { id };
  return Object.assign(Promise.resolve(value), {
    status: "fulfilled",
    value,
  });
}

function renderPage() {
  return render(
    <Suspense fallback={null}>
      <BrandCreatorDetailPage params={fulfilledParams(CREATOR_ID)} />
    </Suspense>,
  );
}

function detailGetCount(calls: { url: string; method: string }[]) {
  return calls.filter((c) => c.method === "GET" && c.url === DETAIL_URL).length;
}

beforeEach(() => {
  vi.clearAllMocks();
  state.cadenceMounts.count = 0;
});

describe("BrandCreatorDetailPage — connected accounts block", () => {
  it("renders a YouTube glyph for a connected YouTube account", async () => {
    installFetch({
      platforms: ["INSTAGRAM", "TIKTOK", "YOUTUBE"],
    });
    renderPage();

    expect(await screen.findByText("12.0K")).toBeInTheDocument();
    // One glyph in the header accounts block; the old header rendered ONLY
    // IG/TikTok, leaving a connected YouTube account invisible to the brand.
    // (The standalone Top Videos table was absorbed into the Video Ledger,
    // which is mocked out on this page test.)
    expect(screen.getAllByLabelText("YouTube")).toHaveLength(1);
    expect(screen.getAllByLabelText("Instagram")).toHaveLength(1);
    expect(screen.getAllByLabelText("TikTok")).toHaveLength(1);
  });

  it("does NOT render the old standalone Top Videos section (absorbed by the ledger)", async () => {
    installFetch({ platforms: ["INSTAGRAM"] });
    renderPage();
    expect(await screen.findByText("12.0K")).toBeInTheDocument();
    expect(screen.queryByText("Top Videos")).not.toBeInTheDocument();
  });

  it("renders a Facebook glyph when a Facebook account is connected", async () => {
    installFetch({ platforms: ["FACEBOOK"] });
    renderPage();

    expect(await screen.findByText("12.0K")).toBeInTheDocument();
    expect(screen.getAllByLabelText("Facebook")).toHaveLength(1);
    expect(screen.queryByLabelText("YouTube")).not.toBeInTheDocument();
  });
});

describe("BrandCreatorDetailPage — combined Videos card", () => {
  it("mounts the matching library INSIDE the ledger's card (one surface, not two stacked cards)", async () => {
    installFetch();
    renderPage();
    expect(await screen.findByText("12.0K")).toBeInTheDocument();
    // The REAL ledger table is up (the stubbed matching library rides inside
    // it via the page's matchingSlot wiring).
    await screen.findByRole("button", { name: /mark irrelevant/i });

    const stub = screen.getByText("stub-matching-changed");
    const card = stub.closest(".surface-card");
    expect(card).not.toBeNull();
    // The SAME card carries the Videos header and the ledger table.
    expect(within(card as HTMLElement).getByText("Videos")).toBeInTheDocument();
    expect(within(card as HTMLElement).getByRole("table")).toBeInTheDocument();
  });

  it("the standalone Video Matching card + Manage Matching slideout trigger are GONE", async () => {
    installFetch();
    renderPage();
    expect(await screen.findByText("12.0K")).toBeInTheDocument();
    await screen.findByRole("button", { name: /mark irrelevant/i });

    // The old summary card's affordances must not exist anywhere on the page.
    expect(
      screen.queryByRole("button", { name: /manage matching/i }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /view matches/i }),
    ).not.toBeInTheDocument();
    expect(screen.queryByText("Video Matching")).not.toBeInTheDocument();
  });

  it("a ledger-side change bumps the library's refreshToken (table → library reload wiring)", async () => {
    installFetch();
    renderPage();
    expect(await screen.findByText("12.0K")).toBeInTheDocument();

    const stub = await screen.findByTestId("matching-library-stub");
    expect(stub.getAttribute("data-refresh-token")).toBe("0");

    // Flag the only video from the REAL ledger table — the page bumps
    // matchVersion, which it passes to the library as refreshToken so the
    // library silently reloads its lists.
    fireEvent.click(
      await screen.findByRole("button", { name: /mark irrelevant/i }),
    );
    await waitFor(() => {
      expect(
        screen
          .getByTestId("matching-library-stub")
          .getAttribute("data-refresh-token"),
      ).toBe("1");
    });
  });
});

describe("BrandCreatorDetailPage — irrelevant toggles invalidate the WHOLE page", () => {
  it("a Mark Irrelevant from the earnings table refetches the hero payload and remounts keyed sections", async () => {
    const { calls } = installFetch();
    renderPage();

    // Initial payload drives the hero (Total Views 12K) + one cadence mount.
    expect(await screen.findByText("12.0K")).toBeInTheDocument();
    await waitFor(() => {
      expect(state.cadenceMounts.count).toBe(1);
    });
    expect(detailGetCount(calls)).toBe(1);

    // Flag the only video from the REAL Earnings-by-Video table.
    fireEvent.click(
      await screen.findByRole("button", { name: /mark irrelevant/i }),
    );

    // The page-level GET refetches and the hero reflects the exclusion —
    // NOT the initial 12K payload.
    expect(await screen.findByText("7.0K")).toBeInTheDocument();
    expect(screen.queryByText("12.0K")).not.toBeInTheDocument();
    expect(detailGetCount(calls)).toBeGreaterThanOrEqual(2);

    // The same matchVersion bump remounts the keyed cadence section.
    await waitFor(() => {
      expect(state.cadenceMounts.count).toBe(2);
    });
  });

  it("a change reported by the inline matching library refetches the hero payload too", async () => {
    const { calls } = installFetch();
    renderPage();

    expect(await screen.findByText("12.0K")).toBeInTheDocument();

    // Library-side changes (matches, card irrelevant toggles, pay overrides)
    // arrive via its onChanged — same matchVersion path, same page refetch.
    fireEvent.click(screen.getByText("stub-matching-changed"));

    expect(await screen.findByText("7.0K")).toBeInTheDocument();
    expect(detailGetCount(calls)).toBeGreaterThanOrEqual(2);
  });
});
