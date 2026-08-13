// @vitest-environment jsdom
/**
 * Page-level tests for the brand creator-detail page
 * (app/brand/creators/[id]/page.tsx) — pinning the Videos surface and the
 * matchVersion invalidation wiring:
 *
 *  - the matching library is THE Videos surface (owner: "the matching
 *    library should just be that"): it mounts inside the page's own Videos
 *    card; the old per-video ledger table, the standalone Video Matching
 *    summary card and the Manage Matching slideout are all GONE;
 *  - a change reported by the library (matches / irrelevant toggles / pay
 *    overrides, via onChanged) bumps matchVersion, which silently REFETCHES
 *    the page's own GET /api/brand/creators/[id] — the hero totals and
 *    charts payload exclude flagged posts server-side, so keeping the
 *    initial payload would show stale numbers;
 *  - the same bump remounts the keyed sections (cadence) and feeds back into
 *    the library's refreshToken (silent list reload, NOT a remount).
 *
 * recharts, framer-motion (cached per tag — uncached proxy mocks remount
 * subtrees every render), next/navigation, toast and the heavy child
 * sections are mocked; the page logic runs for real.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { Suspense } from "react";
import { render, screen, fireEvent, waitFor, within } from "@testing-library/react";

const state = vi.hoisted(() => ({
  toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() },
  cadenceMounts: { count: 0 },
  // Mutable so a case can put the page into a read-only "View as" session.
  impersonation: { readOnly: false },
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
    PieChart: Box,
    Pie: Box,
    Area: Nothing,
    Bar: Nothing,
    Cell: Nothing,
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

vi.mock("@/components/ImpersonationBanner", () => ({
  useImpersonation: () => ({
    readOnly: state.impersonation.readOnly,
    viewingName: null,
  }),
}));

// The tabbed member-ops card self-fetches four route families and has its own
// suites — stub it, but ECHO the props this page is responsible for wiring.
const memberOpsProps = vi.hoisted(
  () => ({ current: null as Record<string, unknown> | null }),
);
vi.mock("@/components/community/CreatorMemberOpsCard", () => ({
  CreatorMemberOpsCard: (props: Record<string, unknown>) => {
    memberOpsProps.current = props;
    return null;
  },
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
vi.mock("@/components/charts/CreatorDetailChartBand", () => ({
  CreatorDetailChartBand: () => null,
}));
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

const topVideosProps = vi.hoisted(
  () => ({ current: null as Record<string, unknown> | null }),
);
// Defect-1 regression guard: this used to stub BrandTopVideos out entirely
// (a bare `<div>Top videos</div>`), so the page-level suite never actually
// exercised the card's seed-reconcile effect — exactly the bug in
// BrandTopVideosSection's `initialVideos` identity check that this page's
// inline `initialVideos={[]}` (now a stable EMPTY_TOP_VIDEOS reference, see
// the component) used to trip. Delegate to the REAL component (still
// capturing props for the other prop-plumbing assertions below) so a
// regression there fails here too, not just in the component's own suite.
vi.mock("@/app/brand/dashboard/BrandTopVideosSection", async () => {
  const React = require("react");
  const actual = await vi.importActual<
    typeof import("@/app/brand/dashboard/BrandTopVideosSection")
  >("@/app/brand/dashboard/BrandTopVideosSection");
  return {
    ...actual,
    BrandTopVideos: (props: Record<string, unknown>) => {
      topVideosProps.current = props;
      return React.createElement(
        "div",
        { "data-testid": "top-videos" },
        React.createElement(actual.BrandTopVideos, props as never),
      );
    },
  };
});

const latestPostsProps = vi.hoisted(
  () => ({ current: null as Record<string, unknown> | null }),
);
vi.mock("@/app/brand/dashboard/LatestPostsSection", () => {
  const React = require("react");
  return {
    LatestPostsSection: (props: Record<string, unknown>) => {
      latestPostsProps.current = props;
      return React.createElement(
        "div",
        { "data-testid": "latest-posts" },
        "Latest Posts",
        props.subtitle
          ? React.createElement("span", null, String(props.subtitle))
          : null,
      );
    },
  };
});

import BrandCreatorDetailPage from "@/app/brand/creators/[id]/page";

const CREATOR_ID = "creator-1";
const DETAIL_URL = `/api/brand/creators/${CREATOR_ID}`;
const LATEST_POSTS_URL = `/api/brand/creators/${CREATOR_ID}/latest-posts`;
const TOP_VIDEOS_URL = `/api/brand/creators/${CREATOR_ID}/top-videos`;

/** Per-test payload overrides (connected platforms, top videos). */
interface DetailOver {
  platforms?: string[];
  topVideos?: unknown[];
  campaignOptions?: { id: string; name: string }[];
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
    campaignOptions: over.campaignOptions ?? [
      { id: "camp-1", name: "Main Program" },
    ],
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
      if (method === "GET" && url.startsWith(LATEST_POSTS_URL)) {
        return ok({ posts: [], nextOffset: null, total: 0 });
      }
      if (method === "GET" && url.startsWith(TOP_VIDEOS_URL)) {
        return ok({ videos: [], nextOffset: null, total: 0, range: "all" });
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
  state.impersonation.readOnly = false;
  topVideosProps.current = null;
  latestPostsProps.current = null;
  memberOpsProps.current = null;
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
    expect(screen.getAllByLabelText("YouTube")).toHaveLength(1);
    expect(screen.getAllByLabelText("Instagram")).toHaveLength(1);
    expect(screen.getAllByLabelText("TikTok")).toHaveLength(1);
  });

  it("mounts SHARED BrandTopVideos + LatestPostsSection side by side with campaign options", async () => {
    installFetch({ platforms: ["INSTAGRAM"] });
    renderPage();
    expect(await screen.findByTestId("top-videos")).toBeInTheDocument();
    expect(screen.getByTestId("latest-posts")).toBeInTheDocument();
    expect(topVideosProps.current?.campaignOptions).toEqual([
      { id: "camp-1", name: "Main Program" },
    ]);
    expect(latestPostsProps.current?.campaignOptions).toEqual([
      { id: "camp-1", name: "Main Program" },
    ]);
    expect(typeof topVideosProps.current?.fetchTopVideos).toBe("function");
    expect(typeof latestPostsProps.current?.fetchLatestPosts).toBe("function");
    expect(typeof topVideosProps.current?.thumbnailHealUrl).toBe("function");
  });

  it("renders a Facebook glyph when a Facebook account is connected", async () => {
    installFetch({ platforms: ["FACEBOOK"] });
    renderPage();

    expect(await screen.findByText("12.0K")).toBeInTheDocument();
    expect(screen.getAllByLabelText("Facebook")).toHaveLength(1);
    expect(screen.queryByLabelText("YouTube")).not.toBeInTheDocument();
  });
});

describe("BrandCreatorDetailPage — Latest posts block (owner: recent posts alongside top posts)", () => {
  it("renders the SHARED LatestPostsSection, scoped to this creator's per-creator endpoint", async () => {
    const { calls } = installFetch();
    renderPage();
    expect(await screen.findByText("12.0K")).toBeInTheDocument();
    expect(await screen.findByTestId("latest-posts")).toBeInTheDocument();
    expect(
      screen.getByText(/Newest posts from Casey Creator/),
    ).toBeInTheDocument();

    const fetchLp = latestPostsProps.current?.fetchLatestPosts as (args: {
      offset: number;
      limit: number;
    }) => Promise<unknown>;
    await fetchLp({ offset: 0, limit: 5 });
    await waitFor(() => {
      expect(
        calls.some(
          (c) => c.method === "GET" && c.url.startsWith(LATEST_POSTS_URL),
        ),
      ).toBe(true);
    });
    expect(
      calls.some((c) => c.url === "/api/brand/latest-posts"),
    ).toBe(false);
  });

  it("passes a thumbnailHealUrl to BOTH Top Videos and Latest Posts (heal-rung mutation check)", async () => {
    installFetch();
    renderPage();
    expect(await screen.findByTestId("top-videos")).toBeInTheDocument();
    const tvHeal = topVideosProps.current?.thumbnailHealUrl as (
      id: string,
    ) => string;
    const lpHeal = latestPostsProps.current?.thumbnailHealUrl as (
      id: string,
    ) => string;
    expect(tvHeal("db-heal-1")).toBe("/api/brand/posts/db-heal-1/thumbnail");
    expect(lpHeal("db-heal-1")).toBe("/api/brand/posts/db-heal-1/thumbnail");
  });
});

describe("BrandCreatorDetailPage — View-as threads readOnly into the member-ops card", () => {
  // The card mounts To-dos / Weekly goals / Notes, all of which POST/PATCH/
  // DELETE. Under impersonation the middleware 403s every one of them, so the
  // page must hand the card the SAME readOnly flag it already hands the
  // progress log — the community twin does the identical thing.
  it("passes readOnly=true during a read-only View-as session", async () => {
    state.impersonation.readOnly = true;
    installFetch();
    renderPage();
    expect(await screen.findByText("12.0K")).toBeInTheDocument();
    expect(memberOpsProps.current?.readOnly).toBe(true);
  });

  it("passes readOnly=false in a normal leader session (the guard can fail)", async () => {
    installFetch();
    renderPage();
    expect(await screen.findByText("12.0K")).toBeInTheDocument();
    expect(memberOpsProps.current?.readOnly).toBe(false);
    // Still this org's own route family, not the community twin's.
    expect(memberOpsProps.current?.apiPrefix).toBe("/api/brand/creators");
  });
});

describe("BrandCreatorDetailPage — per-creator digest control relocated", () => {
  it("no longer renders CreatorDigestToggleCard (removed, owner decision 2026-07-16)", async () => {
    const { calls } = installFetch();
    renderPage();
    expect(await screen.findByText("12.0K")).toBeInTheDocument();

    // The card's own copy — if it ever regresses back onto this page, this
    // text is exactly what would reappear.
    expect(screen.queryByText("Daily Discord digest")).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /send test digest now/i }),
    ).not.toBeInTheDocument();
    // The card's own GET (the only remaining trace it would leave behind)
    // was never issued.
    expect(calls.some((c) => c.url.endsWith("/digest"))).toBe(false);
  });
});

describe("BrandCreatorDetailPage — the matching library IS the Videos surface", () => {
  it("mounts the library inside the page's Videos card (one surface, one header)", async () => {
    installFetch();
    renderPage();
    expect(await screen.findByText("12.0K")).toBeInTheDocument();

    const stub = screen.getByText("stub-matching-changed");
    const card = stub.closest(".surface-card");
    expect(card).not.toBeNull();
    // The SAME card carries the Videos header.
    expect(within(card as HTMLElement).getByText("Videos")).toBeInTheDocument();
  });

  it("the old ledger table, Video Matching card and Manage Matching slideout are GONE", async () => {
    installFetch();
    renderPage();
    expect(await screen.findByText("12.0K")).toBeInTheDocument();

    // No per-video ledger table anywhere on the page (the library renders
    // its own card lists, not a table).
    expect(screen.queryByRole("table")).not.toBeInTheDocument();
    expect(screen.queryByText(/earnings by video/i)).not.toBeInTheDocument();
    // The old summary card's affordances must not exist anywhere either.
    expect(
      screen.queryByRole("button", { name: /manage matching/i }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /view matches/i }),
    ).not.toBeInTheDocument();
    expect(screen.queryByText("Video Matching")).not.toBeInTheDocument();
  });

  it("a library change bumps the library's refreshToken (silent reload, not a remount)", async () => {
    installFetch();
    renderPage();
    expect(await screen.findByText("12.0K")).toBeInTheDocument();

    const stub = await screen.findByTestId("matching-library-stub");
    expect(stub.getAttribute("data-refresh-token")).toBe("0");

    // The library's onChanged bumps matchVersion, which the page passes back
    // as refreshToken so the library silently reloads its lists alongside
    // the page-level refetch.
    fireEvent.click(stub);
    await waitFor(() => {
      expect(
        screen
          .getByTestId("matching-library-stub")
          .getAttribute("data-refresh-token"),
      ).toBe("1");
    });
  });
});

describe("BrandCreatorDetailPage — library changes invalidate the WHOLE page", () => {
  it("an onChanged from the library refetches the hero payload and remounts keyed sections", async () => {
    const { calls } = installFetch();
    renderPage();

    // Initial payload drives the hero (Total Views 12K) + one cadence mount.
    expect(await screen.findByText("12.0K")).toBeInTheDocument();
    await waitFor(() => {
      expect(state.cadenceMounts.count).toBe(1);
    });
    expect(detailGetCount(calls)).toBe(1);

    // Library-side changes (matches, irrelevant toggles, pay overrides)
    // arrive via its onChanged — the page refetches and the hero reflects
    // the exclusion, NOT the initial 12K payload.
    fireEvent.click(screen.getByText("stub-matching-changed"));

    expect(await screen.findByText("7.0K")).toBeInTheDocument();
    expect(screen.queryByText("12.0K")).not.toBeInTheDocument();
    expect(detailGetCount(calls)).toBeGreaterThanOrEqual(2);

    // The same matchVersion bump remounts the keyed cadence section.
    await waitFor(() => {
      expect(state.cadenceMounts.count).toBe(2);
    });
  });
});

describe("BrandCreatorDetailPage — Top Videos survives a silent match-version reload (defect 1 regression)", () => {
  it("does NOT blank the loaded Top Videos grid when a library change silently refetches the page", async () => {
    // Traced failure this pins: Mark Irrelevant (or match/unmatch/pay
    // override) bumps matchVersion → loadDetail({silent:true}) resolves and
    // calls setData → the page re-renders → BrandTopVideos re-renders with
    // the SAME `EMPTY_TOP_VIDEOS` seed reference (fixed) — before the fix
    // this was a fresh `[]` LITERAL every render, which the seed-reconcile
    // effect misread as a genuine new parent payload, bumped the card's
    // requestIdRef (to discard any in-flight load from the "old" seed) and
    // reset sort/campaign/range to their already-current defaults (a no-op
    // that leaves nothing to trigger a fresh fetch).
    //
    // matchVersion is baked into this card's `key`, so the bump ALSO
    // remounts it once (its own legitimate re-fetch) BEFORE the page's own
    // silent hero refetch (loadDetail({silent:true})) resolves and
    // re-renders that SAME (post-remount) instance with a fresh
    // `initialVideos` reference — that second, same-instance re-render is
    // what the bug misreads as a new payload. Both the hero refetch AND the
    // remounted card's own top-videos fetch are driven by the same mocked
    // `fetch`, so leaving them to resolve on their natural promise-microtask
    // order made this test flake (it depends on which one happens to settle
    // first, and a mocked `Response`/`json()` chain has enough microtask
    // hops that either order is plausible on a given run). Both are
    // therefore held open behind manually-resolved gates below and released
    // in an EXPLICIT order — hero refetch first, remounted card's own fetch
    // second — which is deterministic BY CONSTRUCTION and pins the exact
    // "cancels any in-flight load" mechanism the reconcile effect's own
    // comment describes: pre-fix, releasing the hero gate first bumps
    // requestIdRef, so when the remounted card's own (later-released) fetch
    // resolves, its captured reqId no longer matches and the result is
    // silently discarded — the grid never recovers. Post-fix, the identity
    // check never fires (same `EMPTY_TOP_VIDEOS` reference both times), so
    // requestIdRef is never touched and the remounted card's own fetch
    // resolves normally regardless of release order.
    let resolveHeroRefetch: ((res: Response) => void) | null = null;
    const heroRefetchGate = new Promise<Response>((resolve) => {
      resolveHeroRefetch = resolve;
    });
    let resolveRemountedTopVideos: ((res: Response) => void) | null = null;
    const remountedTopVideosGate = new Promise<Response>((resolve) => {
      resolveRemountedTopVideos = resolve;
    });
    let detailCalls = 0;
    let topVideosCalls = 0;
    const ok = (payload: unknown, status = 200) =>
      new Response(JSON.stringify(payload), { status });
    const defect1VideoPayload = {
      videos: [
        {
          postId: "post-1",
          platformPostId: "ig-1",
          platform: "INSTAGRAM",
          thumbnailUrl: null,
          permalinkUrl: null,
          caption: "DEFECT1 REGRESSION VIDEO",
          views: 500,
          likes: 3,
          comments: 0,
          creatorId: CREATOR_ID,
          creatorName: "Casey Creator",
          username: "casey",
          creatorEmail: "casey@example.com",
          postedAt: "2026-07-01T00:00:00.000Z",
        },
      ],
      nextOffset: null,
      total: 1,
      range: "all",
    };
    const fetchMock = vi.fn(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const method = init?.method ?? "GET";
        if (method === "GET" && url === DETAIL_URL) {
          detailCalls += 1;
          if (detailCalls === 1) return ok(detailPayload(12000));
          // The silent matchVersion-driven hero refetch — held open until
          // the test explicitly releases it.
          return heroRefetchGate;
        }
        if (method === "GET" && url === `${DETAIL_URL}/payout-info`) {
          return ok({ method: null });
        }
        if (method === "GET" && url.startsWith(LATEST_POSTS_URL)) {
          return ok({ posts: [], nextOffset: null, total: 0 });
        }
        if (method === "GET" && url.startsWith(TOP_VIDEOS_URL)) {
          topVideosCalls += 1;
          if (topVideosCalls === 1) return ok(defect1VideoPayload);
          // The remounted (post matchVersion-bump) instance's own mount
          // fetch — held open until the test explicitly releases it.
          return remountedTopVideosGate;
        }
        return ok({ error: "unexpected" }, 500);
      },
    );
    vi.stubGlobal("fetch", fetchMock);

    renderPage();

    expect(await screen.findByText("12.0K")).toBeInTheDocument();
    // The card's own mount fetch (empty seed → always fetches) lands.
    expect(await screen.findByText(/DEFECT1 REGRESSION VIDEO/)).toBeInTheDocument();

    // Same trigger as the sibling "invalidate the WHOLE page" test: a
    // library change bumps matchVersion. This synchronously remounts
    // BrandTopVideos (new key) and fires its mount effect — which calls
    // fetchTopVideos again (topVideosCalls → 2, now gated/pending).
    fireEvent.click(screen.getByText("stub-matching-changed"));
    await waitFor(() => {
      expect(topVideosCalls).toBe(2);
    });

    // Release the hero refetch FIRST. This re-renders the (already
    // remounted, still-loading) BrandTopVideos instance with a fresh
    // `initialVideos` reference — the exact same-instance re-render the
    // seed-reconcile identity check must not misread as a new payload.
    resolveHeroRefetch!(ok(detailPayload(7000)));
    expect(await screen.findByText("7.0K")).toBeInTheDocument();
    expect(screen.queryByText("12.0K")).not.toBeInTheDocument();

    // NOW release the remounted instance's own pending fetch. Pre-fix, the
    // reconcile effect (triggered by the hero refetch above) already bumped
    // requestIdRef, so this result is discarded as stale and the grid never
    // recovers — the assertion below is the one that catches it.
    resolveRemountedTopVideos!(ok(defect1VideoPayload));
    expect(await screen.findByText(/DEFECT1 REGRESSION VIDEO/)).toBeInTheDocument();
    expect(screen.queryByText("No videos in this range")).not.toBeInTheDocument();
  });
});
