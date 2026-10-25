// @vitest-environment jsdom
/**
 * Page-level tests for the brand creator-detail page
 * (app/brand/creators/[id]/page.tsx) — the coach page composition (2026-10-23
 * ruling: identity → Videos → daily target calendar → Progress log | Reminders
 * → member-ops tabs, then the brand-only cards in their existing order) and
 * the matchVersion invalidation wiring:
 *
 *  - the matching library stays the brand's matching surface: it mounts inside
 *    its own Videos card; the old per-video ledger table, the standalone Video
 *    Matching summary card and the Manage Matching slideout are all GONE;
 *  - a change reported by the library (matches / irrelevant toggles / pay
 *    overrides, via onChanged) bumps matchVersion, which silently REFETCHES
 *    the page's own GET /api/brand/creators/[id] — the hero totals and
 *    earnings payload exclude flagged posts server-side, so keeping the
 *    initial payload would show stale numbers;
 *  - the same bump remounts the keyed sections (the combined Videos card and
 *    cadence) and feeds back into the library's refreshToken (silent list
 *    reload, NOT a remount).
 *
 * recharts, framer-motion (cached per tag — uncached proxy mocks remount
 * subtrees every render), next/navigation, toast and the heavy child
 * sections are mocked; the page logic, the identity block and the REAL
 * CreatorVideosCard run.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { Suspense } from "react";
import { render, screen, fireEvent, waitFor, within } from "@testing-library/react";

const state = vi.hoisted(() => ({
  toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() },
  cadenceMounts: { count: 0 },
  calendarMounts: { count: 0 },
  // Mutable so a case can put the page into a read-only "View as" session.
  impersonation: { readOnly: false },
  props: {} as Record<string, Record<string, unknown> | null>,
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

/** A stub that records its props under `name` and renders a marker. */
function echo(name: string) {
  return (props: Record<string, unknown>) => {
    state.props[name] = props;
    return <div data-testid={name} />;
  };
}

// Self-fetching coach cards with their own suites: stub them, but ECHO the
// props this page is responsible for wiring.
vi.mock("@/components/community/CreatorMemberOpsCard", () => ({
  CreatorMemberOpsCard: echo("member-ops"),
}));
vi.mock("@/components/org/ProgressLogTimeline", () => ({
  ProgressLogTimeline: echo("progress-log"),
}));
vi.mock("@/components/org/CreatorRemindersCard", () => ({
  CreatorRemindersCard: echo("reminders"),
}));
vi.mock("@/components/org/CreatorTargetCalendar", () => {
  const React = require("react");
  return {
    CreatorTargetCalendar: (props: Record<string, unknown>) => {
      state.props["target-calendar"] = props;
      // Counts mounts so the matchVersion-keyed remount can be pinned.
      React.useEffect(() => {
        state.calendarMounts.count += 1;
      }, []);
      return React.createElement("div", { "data-testid": "target-calendar" });
    },
  };
});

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
      return React.createElement("div", { "data-testid": "cadence" });
    },
  };
});
vi.mock("@/components/charts/CreatorDetailChartBand", () => ({
  MonthlyEarningsCard: echo("earnings"),
}));
vi.mock("@/components/brand/CreatorPayoutInfoCard", () => ({
  CreatorPayoutInfoCard: echo("payout-info"),
}));
vi.mock("@/components/brand/CreatorPaymentCustomizeCard", () => ({
  CreatorPaymentCustomizeCard: echo("pay-customise"),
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

// The REAL combined Videos card (the matchVersion regression below needs its
// fetch/seed behaviour), wrapped only to capture the props the page passes.
vi.mock("@/components/org/CreatorVideosCard", async () => {
  const React = require("react");
  const actual = await vi.importActual<typeof import("@/components/org/CreatorVideosCard")>(
    "@/components/org/CreatorVideosCard",
  );
  return {
    ...actual,
    CreatorVideosCard: (props: Record<string, unknown>) => {
      state.props.videos = props;
      return React.createElement(actual.CreatorVideosCard, props as never);
    },
  };
});

import BrandCreatorDetailPage from "@/app/brand/creators/[id]/page";

const CREATOR_ID = "creator-1";
const DETAIL_URL = `/api/brand/creators/${CREATOR_ID}`;
const TOP_VIDEOS_URL = `/api/brand/creators/${CREATOR_ID}/top-videos`;

/** Per-test payload overrides (connected accounts, deals). */
interface DetailOver {
  accounts?: { platform: string; username: string; needsReauth?: boolean }[];
  campaignOptions?: { id: string; name: string }[];
}

/** The page payload — first load reports 12K views, refetches report 7K. */
function detailPayload(totalViews: number, over: DetailOver = {}) {
  return {
    now: {
      status: null,
      tracker: { light: null, startDate: null, milestone: null, notes: null, phase: null },
      dayN: 30,
      roadmap: null,
      lastCheckIn: null,
      videosLast7d: 2,
      openAlerts: [],
    },
    creator: {
      id: CREATOR_ID,
      name: "Casey Creator",
      // The brand route still sends it; the page must never print it.
      email: "casey@example.com",
      image: null,
      username: "casey",
      joinedAt: "2026-01-01T00:00:00.000Z",
      totalViews,
      videoCount: 3,
      totalPaid: 100,
      platforms: ["INSTAGRAM", "TIKTOK"],
      connectedAccountCount: 2,
      publicProfileUrl: null,
      accounts: over.accounts ?? [
        { platform: "INSTAGRAM", username: "casey", profileUrl: null, needsReauth: false },
        { platform: "TIKTOK", username: "casey", profileUrl: null, needsReauth: false },
      ],
    },
    viewsOverTime: [],
    viewsPerPlatform: { instagram: totalViews, tiktok: 0 },
    earningsPerMonth: [{ month: "2026-09", earnings: 40 }],
    postFrequency: [],
    topVideos: [],
    campaignOptions: over.campaignOptions ?? [{ id: "camp-1", name: "Main Program" }],
  };
}

const EMPTY_PAGE = { videos: [], nextOffset: null, total: 0, range: "all" };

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
      if (method === "GET" && url.startsWith(TOP_VIDEOS_URL)) return ok(EMPTY_PAGE);
      if (url.startsWith("/api/org/member-statuses")) return ok({ statuses: [] });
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

function topVideosGetCount(calls: { url: string; method: string }[]) {
  return calls.filter((c) => c.method === "GET" && c.url.startsWith(TOP_VIDEOS_URL)).length;
}

beforeEach(() => {
  vi.clearAllMocks();
  state.cadenceMounts.count = 0;
  state.calendarMounts.count = 0;
  state.impersonation.readOnly = false;
  state.props = {};
});

describe("BrandCreatorDetailPage — connected accounts block", () => {
  // 2026-10-23 ruling: platforms and handles live ONLY in the identity
  // block's handle chips (the old header glyph row is gone), so each connected
  // platform's glyph appears once there.
  it("renders a YouTube glyph for a connected YouTube account", async () => {
    installFetch({
      accounts: [
        { platform: "INSTAGRAM", username: "casey" },
        { platform: "TIKTOK", username: "casey" },
        { platform: "YOUTUBE", username: "caseyyt" },
      ],
    });
    renderPage();

    expect(await screen.findByText("12.0K")).toBeInTheDocument();
    const identity = screen.getByTestId("creator-identity");
    expect(within(identity).getAllByLabelText("YouTube")).toHaveLength(1);
    expect(within(identity).getAllByLabelText("Instagram")).toHaveLength(1);
    expect(within(identity).getAllByLabelText("TikTok")).toHaveLength(1);
  });

  it("renders a Facebook glyph when a Facebook account is connected", async () => {
    installFetch({ accounts: [{ platform: "FACEBOOK", username: "caseyfb" }] });
    renderPage();

    expect(await screen.findByText("12.0K")).toBeInTheDocument();
    const identity = screen.getByTestId("creator-identity");
    expect(within(identity).getAllByLabelText("Facebook")).toHaveLength(1);
    expect(within(identity).queryByLabelText("YouTube")).not.toBeInTheDocument();
  });

  it("an account whose token lapsed reads Reconnect", async () => {
    installFetch({ accounts: [{ platform: "INSTAGRAM", username: "casey", needsReauth: true }] });
    renderPage();
    const chip = await screen.findByRole("link", { name: /casey on Instagram, needs reconnecting/ });
    expect(chip).toHaveTextContent("Reconnect");
  });
});

describe("BrandCreatorDetailPage — composition (2026-10-23 coach page)", () => {
  it("coaching blocks first, then the brand-only cards in their existing order", async () => {
    installFetch();
    renderPage();
    const identity = await screen.findByTestId("creator-identity");
    const order = [
      identity,
      screen.getByTestId("creator-videos-card"),
      screen.getByTestId("target-calendar"),
      screen.getByTestId("progress-log"),
      screen.getByTestId("reminders"),
      screen.getByTestId("member-ops"),
      screen.getByTestId("payout-info"),
      screen.getByTestId("pay-customise"),
      screen.getByTestId("matching-library-stub"),
      screen.getByTestId("earnings"),
      screen.getByTestId("cadence"),
    ];
    for (let i = 1; i < order.length; i++) {
      expect(
        order[i - 1].compareDocumentPosition(order[i]) & Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
    }
    expect(state.props.earnings?.earningsPerMonth).toEqual([{ month: "2026-09", earnings: 40 }]);
  });

  it("Progress log and Reminders are the two DIRECT children of one lg:grid-cols-2 row", async () => {
    installFetch();
    renderPage();
    const log = await screen.findByTestId("progress-log");
    const row = log.parentElement!;
    expect(row.className).toContain("lg:grid-cols-2");
    expect(Array.from(row.children)).toEqual([log, screen.getByTestId("reminders")]);
  });

  // 2026-10-23 ruling: the header card, the 4-tile stat strip (Total Paid
  // with it), the two views charts and the shared Top videos / Latest Posts
  // cards are retired on this page. Total views has ONE home.
  it("the retired blocks are gone and the creator's email is never printed", async () => {
    installFetch();
    const { container } = renderPage();
    expect(await screen.findByText("12.0K")).toBeInTheDocument();
    expect(screen.getAllByText("12.0K")).toHaveLength(1);
    for (const gone of [
      "Total Views",
      "Total Videos",
      "Total Paid",
      "Platforms",
      "Views over time",
      "Views by platform",
      "Top videos",
      "Latest Posts",
    ]) {
      expect(screen.queryByText(gone)).not.toBeInTheDocument();
    }
    expect(container.textContent).not.toContain("casey@example.com");
  });

  it("wires the combined Videos card to THIS creator on the brand route family", async () => {
    const { calls } = installFetch();
    renderPage();
    await screen.findByTestId("creator-videos-card");
    expect(state.props.videos).toMatchObject({
      creatorId: CREATOR_ID,
      orgKind: "brand",
      creatorName: "Casey Creator",
      campaignOptions: [{ id: "camp-1", name: "Main Program" }],
    });
    await waitFor(() => expect(topVideosGetCount(calls)).toBe(1));
    expect(calls.find((c) => c.url.startsWith(TOP_VIDEOS_URL))!.url).toContain("sort=recent");
    expect(calls.some((c) => c.url.includes("/latest-posts"))).toBe(false);
    expect(state.props["target-calendar"]).toMatchObject({ creatorId: CREATOR_ID, orgKind: "brand", refreshToken: 0 });
  });

  // 2026-10-25 (review leftover h): Total Paid went with the old stat strip.
  // It comes back ONCE, in the brand-only Payout Info card, from the route's
  // own figure (SENT + CONFIRMED payments), never in the money-free identity
  // block the community twin shares.
  it("hands the route's totalPaid to the Payout Info card, and nowhere else", async () => {
    installFetch();
    renderPage();
    expect(await screen.findByText("12.0K")).toBeInTheDocument();
    expect(state.props["payout-info"]).toEqual({ creatorId: CREATOR_ID, totalPaid: 100 });
    for (const [name, props] of Object.entries(state.props)) {
      if (name === "payout-info") continue;
      expect(Object.keys(props ?? {}), name).not.toContain("totalPaid");
    }
    expect(screen.getByTestId("creator-identity").textContent).not.toMatch(/\$|paid/i);
  });
});

describe("BrandCreatorDetailPage — View-as threads readOnly into every composer", () => {
  // Every writing block POSTs/PATCHes/DELETEs; under impersonation the
  // middleware 403s every one, so the page hands each the SAME readOnly flag.
  it.each([true, false])("readOnly=%s reaches every writing block", async (readOnly) => {
    state.impersonation.readOnly = readOnly;
    const { calls } = installFetch();
    renderPage();
    expect(await screen.findByText("12.0K")).toBeInTheDocument();
    for (const name of ["member-ops", "progress-log", "reminders", "videos", "target-calendar"]) {
      expect(state.props[name]?.readOnly, name).toBe(readOnly);
    }
    // Still this org's own route family, not the community twin's.
    expect(state.props["member-ops"]?.apiPrefix).toBe("/api/brand/creators");
    // The status picker: pill-only under View-as, so it never loads options.
    await waitFor(() =>
      expect(calls.some((c) => c.url.startsWith("/api/org/member-statuses"))).toBe(!readOnly),
    );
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

describe("BrandCreatorDetailPage — the matching library keeps its own card", () => {
  // Moved to the 2026-10-25 ruling (review leftover g): the coaching Videos
  // card owns "Videos", so the library's card is titled "Matching library"
  // (its own region name), and the page shows exactly one "Videos" heading.
  it("mounts the library inside its own card, titled Matching library (one surface, one header)", async () => {
    installFetch();
    renderPage();
    expect(await screen.findByText("12.0K")).toBeInTheDocument();

    const stub = screen.getByText("stub-matching-changed");
    const card = stub.closest(".surface-card");
    expect(card).not.toBeNull();
    // The SAME card carries the Matching library header, and nothing else.
    expect(within(card as HTMLElement).getByRole("heading", { name: "Matching library" })).toBeInTheDocument();
    expect(within(card as HTMLElement).queryByText("Videos")).not.toBeInTheDocument();
    expect(within(card as HTMLElement).queryByText(/match cross-platform copies/)).not.toBeInTheDocument();
    // One "Videos" title on the page: the coaching Videos card's.
    expect(screen.getAllByRole("heading", { name: "Videos" })).toHaveLength(1);
    expect(
      within(screen.getByTestId("creator-videos-card")).getByRole("heading", { name: "Videos" }),
    ).toBeInTheDocument();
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

    // Initial payload drives the hero (total views 12K), one cadence mount
    // and one Videos fetch.
    expect(await screen.findByText("12.0K")).toBeInTheDocument();
    await waitFor(() => {
      expect(state.cadenceMounts.count).toBe(1);
      expect(state.calendarMounts.count).toBe(1);
      expect(topVideosGetCount(calls)).toBe(1);
    });
    expect(detailGetCount(calls)).toBe(1);

    // Library-side changes (matches, irrelevant toggles, pay overrides)
    // arrive via its onChanged — the page refetches and the hero reflects
    // the exclusion, NOT the initial 12K payload.
    fireEvent.click(screen.getByText("stub-matching-changed"));

    expect(await screen.findByText("7.0K")).toBeInTheDocument();
    expect(screen.queryByText("12.0K")).not.toBeInTheDocument();
    expect(detailGetCount(calls)).toBeGreaterThanOrEqual(2);

    // The same matchVersion bump remounts the keyed cadence section and the
    // combined Videos card (its key carries matchVersion, as the Top videos
    // card's did), which refetches onto the post-exclusion rows.
    // Moved to the 2026-10-25 ruling (review leftover e): the target calendar
    // is NOT remounted (a remount reset it to the current month); it gets the
    // bump as refreshToken and refetches the month on screen in place.
    await waitFor(() => {
      expect(state.cadenceMounts.count).toBe(2);
      expect(topVideosGetCount(calls)).toBe(2);
      expect(state.props["target-calendar"]?.refreshToken).toBe(1);
    });
    expect(state.calendarMounts.count).toBe(1);
  });
});

// Ported 2026-10-23 from the BrandTopVideos version of this test: the
// combined CreatorVideosCard replaced Top videos on this page and inherits
// its matchVersion key, so the same silent-reload race must not blank it.
describe("BrandCreatorDetailPage — the Videos card survives a silent match-version reload (defect 1 regression)", () => {
  it("does NOT blank the loaded Videos grid when a library change silently refetches the page", async () => {
    // The race this pins: Mark Irrelevant (or match/unmatch/pay override)
    // bumps matchVersion → the Videos card REMOUNTS (matchVersion is in its
    // key) and fires its own fetch → THEN loadDetail({silent:true}) resolves
    // and re-renders that SAME remounted instance. That second re-render must
    // not be mistaken for a new query: on the Top videos card it was a fresh
    // seed literal that cancelled the in-flight load; here it would be a
    // fresh fetcher identity (the card refetches on a fetcher change), which
    // fires a second request whose result supersedes the first. Both
    // responses are held behind manually-resolved gates and released in an
    // EXPLICIT order — hero refetch first, remounted card's fetch second — so
    // the test is deterministic by construction.
    let resolveHeroRefetch: ((res: Response) => void) | null = null;
    const heroRefetchGate = new Promise<Response>((resolve) => {
      resolveHeroRefetch = resolve;
    });
    let resolveRemountedVideos: ((res: Response) => void) | null = null;
    const remountedVideosGate = new Promise<Response>((resolve) => {
      resolveRemountedVideos = resolve;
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
          shares: 0,
          saves: 0,
          platforms: ["INSTAGRAM"],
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
        if (method === "GET" && url.startsWith(TOP_VIDEOS_URL)) {
          topVideosCalls += 1;
          if (topVideosCalls === 1) return ok(defect1VideoPayload);
          // The remounted (post matchVersion-bump) instance's own mount
          // fetch — held open until the test explicitly releases it.
          return remountedVideosGate;
        }
        if (url.startsWith("/api/org/member-statuses")) return ok({ statuses: [] });
        return ok({ error: "unexpected" }, 500);
      },
    );
    vi.stubGlobal("fetch", fetchMock);

    renderPage();

    expect(await screen.findByText("12.0K")).toBeInTheDocument();
    const tile = { name: /DEFECT1 REGRESSION VIDEO/ };
    // The card's own mount fetch lands.
    expect(await screen.findByRole("button", tile)).toBeInTheDocument();

    // A library change bumps matchVersion: the card remounts (new key) and
    // fires its mount fetch again (topVideosCalls → 2, gated/pending).
    fireEvent.click(screen.getByText("stub-matching-changed"));
    await waitFor(() => {
      expect(topVideosCalls).toBe(2);
    });

    // Release the hero refetch FIRST: it re-renders the remounted, still
    // loading card — the same-instance re-render that must not refire.
    resolveHeroRefetch!(ok(detailPayload(7000)));
    expect(await screen.findByText("7.0K")).toBeInTheDocument();
    expect(screen.queryByText("12.0K")).not.toBeInTheDocument();

    // NOW release the remounted card's own pending fetch. Had the hero
    // re-render fired a third request, that one would own the grid and this
    // result would be discarded as stale.
    resolveRemountedVideos!(ok(defect1VideoPayload));
    expect(await screen.findByRole("button", tile)).toBeInTheDocument();
    expect(screen.queryByText("No videos yet")).not.toBeInTheDocument();
    expect(topVideosCalls).toBe(2);
  });
});
