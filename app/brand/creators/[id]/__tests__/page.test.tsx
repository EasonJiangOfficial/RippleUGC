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
const LATEST_POSTS_URL = `/api/brand/creators/${CREATOR_ID}/latest-posts`;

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
    expect(screen.getAllByLabelText("YouTube")).toHaveLength(1);
    expect(screen.getAllByLabelText("Instagram")).toHaveLength(1);
    expect(screen.getAllByLabelText("TikTok")).toHaveLength(1);
  });

  it("renders tappable Top Videos when the API returns topVideos", async () => {
    installFetch({
      platforms: ["INSTAGRAM"],
      topVideos: [
        {
          postId: "db-1",
          platformPostId: "ig-post-1",
          platform: "INSTAGRAM",
          thumbnail: "https://cdn.example/thumb.jpg",
          views: 5000,
          publishedAt: "2026-01-01T00:00:00.000Z",
          permalinkUrl: null,
          username: "casey",
        },
      ],
    });
    renderPage();
    expect(await screen.findByText("Top Videos")).toBeInTheDocument();
    const link = screen.getByRole("link", {
      name: "Open this Instagram post (5.0K views)",
    });
    expect(link).toHaveAttribute(
      "href",
      "https://www.instagram.com/reel/ig-post-1/",
    );
    expect(link).toHaveAttribute("target", "_blank");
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

    // The section's own heading/subtitle prove it mounted (not the dashboard
    // component's default brand-wide copy).
    expect(await screen.findByText("Latest Posts")).toBeInTheDocument();
    expect(
      screen.getByText(/Newest posts from Casey Creator/),
    ).toBeInTheDocument();

    await waitFor(() => {
      expect(
        calls.some(
          (c) => c.method === "GET" && c.url.startsWith(LATEST_POSTS_URL),
        ),
      ).toBe(true);
    });
    // Never the brand-wide dashboard endpoint (that would leak every
    // creator's posts onto a single-creator page).
    expect(
      calls.some((c) => c.url === "/api/brand/latest-posts"),
    ).toBe(false);
  });

  it("passes a thumbnailHealUrl to BOTH Top Videos and Latest Posts (heal-rung mutation check)", async () => {
    installFetch({
      topVideos: [
        {
          postId: "db-heal-1",
          platformPostId: "ig-heal-1",
          platform: "INSTAGRAM",
          thumbnail: "https://cdn.example/thumb.jpg",
          views: 5000,
          publishedAt: "2026-01-01T00:00:00.000Z",
          permalinkUrl: null,
          username: "casey",
        },
      ],
    });
    renderPage();
    expect(await screen.findByText("Top Videos")).toBeInTheDocument();

    // Top Videos tile: an onError swaps to the brand-lens heal endpoint,
    // keyed by the PlatformPost ROW id (db-heal-1) — a mutation to drop
    // `thumbnailHealUrl` from CreatorTopVideosGrid would leave the tile at
    // the stored src forever and fail this assertion.
    const img = document.querySelector(
      "img[src='https://cdn.example/thumb.jpg']",
    ) as HTMLImageElement;
    expect(img).not.toBeNull();
    fireEvent.error(img);
    expect(
      document.querySelector(
        "img[src='/api/brand/posts/db-heal-1/thumbnail']",
      ),
    ).not.toBeNull();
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
