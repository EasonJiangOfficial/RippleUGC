// @vitest-environment jsdom
/**
 * Component tests for BrandOverviewSection — the range-filterable brand
 * Overview band (selector mechanics + tile rendering).
 *
 * Pinned:
 *  - Mounts with an all-time fetch and renders the five brand tiles (Videos ·
 *    Views · Qualified · Audience · Payouts) with per-platform IG/TT/YT chips;
 *    no CPM tile (owner: recomputes from the RANGED paid ÷ views). Qualified
 *    is brand-only (lib/brand/qualified-videos.ts) — no single campaign to
 *    gate on for the community lens.
 *  - Tile count == skeleton count == the grid's xl column count, for BOTH
 *    variants and with/without the optional `payouts` key.
 *  - Deltas render ONLY when the server returns them (trailing ranges); the
 *    all-time response shows static captions instead.
 *  - "Cycle ▾" lists the brand's pay cycles (current first, labeled by date
 *    range); picking one refetches with `range=cycle&cycleId=…`.
 *  - Custom needs BOTH dates — no fetch fires until start AND end are set.
 *  - Captions/pills describe the payload ON SCREEN (the range it was fetched
 *    for), never the freshly clicked tab; stale tiles read busy + dimmed while
 *    a new range loads or its inputs (custom dates) are incomplete.
 *  - A failed fetch shows the error + Retry, and Retry refetches.
 *
 * `fetch` is mocked per-test; framer-motion is mocked to plain elements so the
 * real component logic runs.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  render,
  screen,
  waitFor,
  fireEvent,
  within,
} from "@testing-library/react";
import { BrandOverviewSection } from "@/app/brand/dashboard/BrandOverviewSection";
import type { BrandOverviewData } from "@/lib/brand/overview-types";

vi.mock("framer-motion", () => {
  const React = require("react");
  const passthrough = (tag: string) =>
    React.forwardRef((props: Record<string, unknown>, ref: unknown) => {
      const { initial, animate, exit, transition, whileTap, ...rest } = props;
      return React.createElement(tag, { ...rest, ref });
    });
  return {
    AnimatePresence: ({ children }: { children: React.ReactNode }) => children,
    motion: new Proxy({}, { get: (_t, tag: string) => passthrough(tag) }),
  };
});

/**
 * The custom range's From/To fields are this repo's own calendar popover
 * (DateField → DateTimePicker) since owner 2026-08-24: *"for custom time on
 * dashboard use calendar component"*. Stubbed to a plain labelled input — the
 * same discipline CreatorRemindersCard's and MyTodosCard's suites use — so
 * these tests keep targeting the RANGE WIRING (which fetch fires, with what
 * bounds) rather than the picker's portal/animation internals. That the real
 * control is no longer a native `<input type="date">` is pinned separately, by
 * __tests__/components/RangeControls.custom-picker.component.test.tsx.
 */
vi.mock("@/components/ui/DateField", () => ({
  DateField: ({
    value,
    onChange,
    ariaLabel,
    disabled,
  }: {
    value: string;
    onChange: (v: string) => void;
    ariaLabel?: string;
    disabled?: boolean;
  }) => (
    <input
      aria-label={ariaLabel}
      value={value}
      disabled={disabled}
      onChange={(e) => onChange(e.target.value)}
    />
  ),
}));


const CYCLES: BrandOverviewData["cycles"] = [
  {
    id: "cycle-open",
    campaignName: "Launch",
    periodStart: "2026-06-01T00:00:00.000Z",
    periodEnd: "2026-06-14T00:00:00.000Z",
    status: "OPEN",
  },
  {
    id: "cycle-past",
    campaignName: "Launch",
    periodStart: "2026-05-15T00:00:00.000Z",
    periodEnd: "2026-05-31T00:00:00.000Z",
    status: "CLOSED",
  },
];

function overview(over: Partial<BrandOverviewData> = {}): BrandOverviewData {
  return {
    range: "all",
    start: null,
    end: null,
    cycleId: null,
    videos: {
      total: 12,
      byPlatform: { INSTAGRAM: 5, TIKTOK: 4, YOUTUBE: 3, FACEBOOK: 0 },
    },
    views: {
      total: 100_000,
      byPlatform: {
        INSTAGRAM: 60_000,
        TIKTOK: 30_000,
        YOUTUBE: 10_000,
        FACEBOOK: 0,
      },
    },
    qualifiedVideos: { total: 9, viewMinimum: 500 },
    audience: {
      total: 4_200,
      byPlatform: { INSTAGRAM: 3_000, TIKTOK: 1_000, YOUTUBE: 200, FACEBOOK: 0 },
    },
    payouts: { total: 750, paid: 500, pending: 250 },
    deltas: null,
    cycles: CYCLES,
    ...over,
  };
}

/** Install a fetch mock that resolves every call with `data` (200). */
function mockFetchOk(data: BrandOverviewData): ReturnType<typeof vi.fn> {
  const fn = vi.fn().mockResolvedValue({
    ok: true,
    json: async () => data,
  });
  vi.stubGlobal("fetch", fn);
  return fn;
}

/** The URL string of the `n`-th fetch call. */
function fetchUrl(fn: ReturnType<typeof vi.fn>, n: number): string {
  return String(fn.mock.calls[n][0]);
}

beforeEach(() => {
  vi.unstubAllGlobals();
});

describe("BrandOverviewSection · mount + tiles", () => {
  it("fetches all-time on mount and renders the five tiles with platform chips", async () => {
    const fetchMock = mockFetchOk(overview());
    render(<BrandOverviewSection />);

    await waitFor(() => expect(screen.getByText("Videos")).toBeInTheDocument());
    expect(fetchUrl(fetchMock, 0)).toBe("/api/brand/overview?range=all");

    for (const label of ["Videos", "Views", "Qualified", "Audience", "Payouts"]) {
      expect(screen.getByText(label)).toBeInTheDocument();
    }
    // Headline numbers.
    expect(screen.getByText("12")).toBeInTheDocument(); // videos
    expect(screen.getByText("100.0K")).toBeInTheDocument(); // views
    expect(screen.getByText("9")).toBeInTheDocument(); // qualified
    expect(screen.getByText("4.2K")).toBeInTheDocument(); // audience
    expect(screen.getByText("$750")).toBeInTheDocument(); // payouts total
    // Per-platform chips (views tile).
    expect(screen.getByLabelText("Instagram 60.0K")).toBeInTheDocument();
    expect(screen.getByLabelText("TikTok 30.0K")).toBeInTheDocument();
    expect(screen.getByLabelText("YouTube 10.0K")).toBeInTheDocument();
    // A zero-FB brand renders NO Facebook chip — the pre-FB chip row exactly.
    expect(screen.queryByLabelText(/^Facebook/)).toBeNull();
    // Payouts split chips.
    expect(screen.getByText("Paid $500")).toBeInTheDocument();
    expect(screen.getByText("Pending $250")).toBeInTheDocument();
  });

  it("Qualified tile states a passed view minimum when the campaign has one set", async () => {
    mockFetchOk(overview({ qualifiedVideos: { total: 9, viewMinimum: 500 } }));
    render(<BrandOverviewSection />);
    await waitFor(() => expect(screen.getByText("Videos")).toBeInTheDocument());
    expect(screen.getByText("passed the 500-view minimum")).toBeInTheDocument();
  });

  it("Qualified tile states explicitly that no minimum is set, rather than an unexplained count", async () => {
    mockFetchOk(overview({ qualifiedVideos: { total: 12, viewMinimum: 0 } }));
    render(<BrandOverviewSection />);
    await waitFor(() => expect(screen.getByText("Videos")).toBeInTheDocument());
    expect(
      screen.getByText("no view minimum set, every relevant video qualifies"),
    ).toBeInTheDocument();
  });

  it("Qualified tile degrades to 0 + the no-minimum caption when the payload omits qualifiedVideos (never NaN/undefined)", async () => {
    const { qualifiedVideos: _omit, ...rest } = overview();
    mockFetchOk(rest as unknown as BrandOverviewData);
    render(<BrandOverviewSection />);
    await waitFor(() => expect(screen.getByText("Videos")).toBeInTheDocument());
    const qualifiedTile = screen.getByText("Qualified").closest("[data-testid='stat-tile']");
    expect(qualifiedTile).not.toBeNull();
    expect(within(qualifiedTile as HTMLElement).getByText("0")).toBeInTheDocument();
    expect(
      screen.getByText("no view minimum set, every relevant video qualifies"),
    ).toBeInTheDocument();
  });

  it("does NOT render a Qualified tile on the community variant (no single campaign to gate on)", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({ ok: true, json: async () => communityOverview() }),
    );
    render(<BrandOverviewSection variant="community" />);
    await waitFor(() => expect(screen.getByText("Videos")).toBeInTheDocument());
    expect(screen.queryByText("Qualified")).toBeNull();
  });

  it("renders a Facebook chip on tiles whose FB split is non-zero (hand-checked)", async () => {
    mockFetchOk(
      overview({
        views: {
          total: 100_000,
          byPlatform: {
            INSTAGRAM: 60_000,
            TIKTOK: 30_000,
            YOUTUBE: 5_000,
            FACEBOOK: 5_000,
          },
        },
      }),
    );
    render(<BrandOverviewSection />);
    await waitFor(() => expect(screen.getByText("Videos")).toBeInTheDocument());
    // Views tile shows its FB chip; the FB-less videos/audience tiles don't.
    expect(screen.getByLabelText("Facebook 5.0K")).toBeInTheDocument();
    expect(screen.getAllByLabelText(/^Facebook/)).toHaveLength(1);
  });

  it("renders NO CPM tile — CPM lives in the payout calculations (owner)", async () => {
    mockFetchOk(overview());
    render(<BrandOverviewSection />);
    await waitFor(() => expect(screen.getByText("Videos")).toBeInTheDocument());
    expect(screen.queryByText("CPM")).toBeNull();
  });
});

describe("BrandOverviewSection · deltas", () => {
  it("all-time response (deltas null) shows static captions, no ▲/▼ pill", async () => {
    mockFetchOk(overview());
    render(<BrandOverviewSection />);
    await waitFor(() => expect(screen.getByText("Videos")).toBeInTheDocument());
    expect(screen.getByText("posted in range")).toBeInTheDocument();
    expect(screen.getByText("total reach in range")).toBeInTheDocument();
    expect(screen.queryByText(/vs\. prior/)).toBeNull();
  });

  it("a trailing-range response renders the delta pills + comparison caption", async () => {
    const fetchMock = mockFetchOk(
      overview({
        range: "week",
        deltas: {
          videos: { current: 2, previous: 1, deltaPct: 100, direction: "up" },
          views: {
            current: 1000,
            previous: 500,
            deltaPct: 100,
            direction: "up",
          },
        },
      }),
    );
    render(<BrandOverviewSection />);
    await waitFor(() => expect(screen.getByText("Videos")).toBeInTheDocument());

    fireEvent.click(screen.getByRole("button", { name: "Week" }));
    await waitFor(() =>
      expect(screen.getAllByText("vs. prior 7 days").length).toBe(2),
    );
    expect(fetchUrl(fetchMock, fetchMock.mock.calls.length - 1)).toBe(
      "/api/brand/overview?range=week",
    );
    // ▲ 100% pill (videos + views).
    expect(screen.getAllByText("100%").length).toBe(2);
  });
});

describe("BrandOverviewSection · cycle selector", () => {
  it("lists the brand's pay cycles (current first) and refetches scoped to the pick", async () => {
    const fetchMock = mockFetchOk(overview());
    render(<BrandOverviewSection />);
    await waitFor(() => expect(screen.getByText("Videos")).toBeInTheDocument());

    fireEvent.click(screen.getByRole("button", { name: /cycle/i }));
    const menu = await screen.findByRole("menu", { name: "Pay cycles" });
    expect(menu).toBeInTheDocument();

    const items = screen.getAllByRole("menuitem");
    expect(items).toHaveLength(2);
    // Current (OPEN) cycle first, labeled by its date range + Current badge.
    expect(items[0]).toHaveTextContent("Jun 1 to Jun 14, 2026");
    expect(items[0]).toHaveTextContent("Current");
    expect(items[1]).toHaveTextContent("May 15 to May 31, 2026");

    fireEvent.click(items[0]);
    await waitFor(() =>
      expect(fetchUrl(fetchMock, fetchMock.mock.calls.length - 1)).toBe(
        "/api/brand/overview?range=cycle&cycleId=cycle-open",
      ),
    );
    // The menu closed on selection.
    expect(screen.queryByRole("menu", { name: "Pay cycles" })).toBeNull();
  });

  it("shows an empty notice when the brand has no pay cycles yet", async () => {
    mockFetchOk(overview({ cycles: [] }));
    render(<BrandOverviewSection />);
    await waitFor(() => expect(screen.getByText("Videos")).toBeInTheDocument());
    fireEvent.click(screen.getByRole("button", { name: /cycle/i }));
    expect(await screen.findByText("No pay cycles yet")).toBeInTheDocument();
    expect(screen.queryAllByRole("menuitem")).toHaveLength(0);
  });
});

describe("BrandOverviewSection · custom range", () => {
  it("needs BOTH dates — no fetch until start and end are set", async () => {
    const fetchMock = mockFetchOk(overview());
    render(<BrandOverviewSection />);
    await waitFor(() => expect(screen.getByText("Videos")).toBeInTheDocument());
    const mountCalls = fetchMock.mock.calls.length;

    fireEvent.click(screen.getByRole("button", { name: "Custom" }));
    expect(
      screen.getByText(/Pick a start and end date/),
    ).toBeInTheDocument();
    // Switching to custom alone fires nothing.
    expect(fetchMock.mock.calls.length).toBe(mountCalls);

    fireEvent.change(screen.getByLabelText("Overview custom range start"), {
      target: { value: "2026-01-01" },
    });
    // Still only one bound — still no fetch.
    expect(fetchMock.mock.calls.length).toBe(mountCalls);

    fireEvent.change(screen.getByLabelText("Overview custom range end"), {
      target: { value: "2026-01-31" },
    });
    await waitFor(() =>
      expect(fetchUrl(fetchMock, fetchMock.mock.calls.length - 1)).toBe(
        "/api/brand/overview?range=custom&start=2026-01-01&end=2026-01-31",
      ),
    );
  });
});

/** The tiles grid (the [aria-busy] ancestor of the Videos tile). */
function tilesGrid(): HTMLElement {
  const grid = screen.getByText("Videos").closest("[aria-busy]");
  if (!(grid instanceof HTMLElement)) throw new Error("tiles grid not found");
  return grid;
}

describe("BrandOverviewSection · stale-range guard", () => {
  it("keeps captions on the DISPLAYED payload while a new range's fetch is in flight", async () => {
    let resolveWeek: (v: unknown) => void = () => {};
    const fn = vi
      .fn()
      .mockResolvedValueOnce({ ok: true, json: async () => overview() })
      .mockImplementationOnce(
        () =>
          new Promise((res) => {
            resolveWeek = res;
          }),
      );
    vi.stubGlobal("fetch", fn);

    render(<BrandOverviewSection />);
    await waitFor(() => expect(screen.getByText("Videos")).toBeInTheDocument());

    fireEvent.click(screen.getByRole("button", { name: "Week" }));
    // In flight: the all-time payload is still on screen — its static captions
    // must stay (no premature "vs. prior 7 days") and the grid reads busy.
    expect(screen.getByText("posted in range")).toBeInTheDocument();
    expect(screen.queryByText(/vs\. prior/)).toBeNull();
    expect(tilesGrid()).toHaveAttribute("aria-busy", "true");

    resolveWeek({
      ok: true,
      json: async () =>
        overview({
          range: "week",
          deltas: {
            videos: { current: 2, previous: 1, deltaPct: 100, direction: "up" },
            views: {
              current: 1000,
              previous: 500,
              deltaPct: 100,
              direction: "up",
            },
          },
        }),
    });
    await waitFor(() =>
      expect(screen.getAllByText("vs. prior 7 days").length).toBe(2),
    );
    expect(tilesGrid()).toHaveAttribute("aria-busy", "false");
  });

  it("custom with incomplete dates dims the stale tiles until both dates are set", async () => {
    const fetchMock = mockFetchOk(overview());
    render(<BrandOverviewSection />);
    await waitFor(() => expect(screen.getByText("Videos")).toBeInTheDocument());
    expect(tilesGrid()).toHaveAttribute("aria-busy", "false");

    // Custom tab without dates: no fetch fires, so the prior range's tiles
    // stay — they must read busy/dimmed beside the "pick dates" hint.
    fireEvent.click(screen.getByRole("button", { name: "Custom" }));
    expect(screen.getByText(/Pick a start and end date/)).toBeInTheDocument();
    expect(tilesGrid()).toHaveAttribute("aria-busy", "true");

    fireEvent.change(screen.getByLabelText("Overview custom range start"), {
      target: { value: "2026-01-01" },
    });
    expect(tilesGrid()).toHaveAttribute("aria-busy", "true");

    fireEvent.change(screen.getByLabelText("Overview custom range end"), {
      target: { value: "2026-01-31" },
    });
    await waitFor(() =>
      expect(fetchUrl(fetchMock, fetchMock.mock.calls.length - 1)).toContain(
        "range=custom",
      ),
    );
    await waitFor(() =>
      expect(tilesGrid()).toHaveAttribute("aria-busy", "false"),
    );
  });
});

/** Community payload: no cycles/cycleId keys, `members` instead. `payouts` is
 *  OPTIONAL here — the live leader-gated route always sends it, so the
 *  omitting variant below is the degraded-payload case. */
function communityOverview(
  over: { payouts?: { total: number; paid: number; pending: number } } = {},
) {
  const base = overview();
  return {
    range: base.range,
    start: base.start,
    end: base.end,
    videos: base.videos,
    views: base.views,
    audience: base.audience,
    members: { total: 7 },
    deltas: null,
    ...over,
  };
}

/** The grid holding the tiles (the [aria-busy] ancestor of any tile). */
function gridOf(el: HTMLElement): HTMLElement {
  const grid = el.closest("[aria-busy]");
  if (!(grid instanceof HTMLElement)) throw new Error("tiles grid not found");
  return grid;
}

/** The `xl:grid-cols-N` count DERIVED from the grid's own class list — never
 *  hardcoded, so the guard fails when the class and the tiles disagree. */
function xlColumnCount(grid: HTMLElement): number {
  const match = /xl:grid-cols-(\d+)/.exec(grid.className);
  if (!match) throw new Error(`no xl:grid-cols-* on "${grid.className}"`);
  return Number(match[1]);
}

describe("BrandOverviewSection · community variant", () => {
  it("fetches the COMMUNITY endpoint and renders Members · Videos · Views · Audience", async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => communityOverview(),
    });
    vi.stubGlobal("fetch", fetchMock);
    render(<BrandOverviewSection variant="community" />);

    await waitFor(() => expect(screen.getByText("Videos")).toBeInTheDocument());
    expect(String(fetchMock.mock.calls[0][0])).toBe(
      "/api/community/overview?range=all",
    );

    for (const label of ["Members", "Videos", "Views", "Audience"]) {
      expect(screen.getByText(label)).toBeInTheDocument();
    }
    // Roster headline + caption.
    expect(screen.getByText("7")).toBeInTheDocument();
    expect(screen.getByText("current roster")).toBeInTheDocument();
    // Community heading copy.
    expect(screen.getByText("Community at a glance")).toBeInTheDocument();
    expect(screen.queryByText("UGC Deal at a glance")).toBeNull();
  });

  // INVERTED (was "renders NO Payouts tile … no money anywhere"): the
  // leader-gated /api/community/overview route DOES carry a leader-only
  // payouts rollup and the band has rendered that tile ever since. What stays
  // money-free is the pay-CYCLE construct (no Cycle tab) and the member-facing
  // lens (which never mounts this section at all).
  it("renders the leader-only Payouts tile but still NO Cycle tab", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () =>
          communityOverview({ payouts: { total: 900, paid: 600, pending: 300 } }),
      }),
    );
    render(<BrandOverviewSection variant="community" />);
    await waitFor(() => expect(screen.getByText("Videos")).toBeInTheDocument());

    expect(screen.getByText("Payouts")).toBeInTheDocument();
    expect(screen.getByText("$900")).toBeInTheDocument();
    expect(screen.getByText("Paid $600")).toBeInTheDocument();
    expect(screen.getByText("Pending $300")).toBeInTheDocument();
    expect(screen.getByText("total earned by members")).toBeInTheDocument();
    // A pay CYCLE window is still a brand-only construct.
    expect(screen.queryByRole("button", { name: /cycle/i })).toBeNull();
  });

  it("renders a $0 Payouts tile when the payload omits payouts — the SAME degradation as brand (regression: the tile used to vanish and leave a hole in the 5-column grid)", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => communityOverview(),
      }),
    );
    render(<BrandOverviewSection variant="community" />);
    await waitFor(() => expect(screen.getByText("Videos")).toBeInTheDocument());

    expect(screen.getByText("Payouts")).toBeInTheDocument();
    expect(screen.getByText("$0")).toBeInTheDocument();
    expect(screen.getByText("Paid $0")).toBeInTheDocument();
    expect(screen.getByText("Pending $0")).toBeInTheDocument();
  });

  it("keeps the range tabs (All time · Day · Week · Month · Custom) working against the community endpoint", async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => communityOverview(),
    });
    vi.stubGlobal("fetch", fetchMock);
    render(<BrandOverviewSection variant="community" />);
    await waitFor(() => expect(screen.getByText("Videos")).toBeInTheDocument());

    fireEvent.click(screen.getByRole("button", { name: "Week" }));
    await waitFor(() =>
      expect(
        String(fetchMock.mock.calls[fetchMock.mock.calls.length - 1][0]),
      ).toBe("/api/community/overview?range=week"),
    );
  });
});

/**
 * The band draws its skeleton BEFORE the payload lands, so the skeleton count,
 * the settled tile count and the grid's `xl:grid-cols-N` must all be the same
 * number — otherwise the band re-flows on load and/or leaves an empty trailing
 * column. Regression: the community lens drew 5 skeletons in a 5-column grid
 * and then settled into 4 tiles whenever the payload omitted `payouts`.
 *
 * Every number here is DERIVED (skeletons counted from the DOM, columns parsed
 * off the grid's own class) — nothing is hardcoded, so the guard fails if any
 * one of the three drifts.
 */
describe("BrandOverviewSection · tile count == skeleton count == grid columns", () => {
  const CASES: ReadonlyArray<{
    name: string;
    variant?: "community";
    payload: () => unknown;
  }> = [
    { name: "brand", payload: () => overview() },
    {
      name: "community (payouts present)",
      variant: "community",
      payload: () =>
        communityOverview({ payouts: { total: 900, paid: 600, pending: 300 } }),
    },
    {
      name: "community (payouts MISSING — the degraded payload)",
      variant: "community",
      payload: () => communityOverview(),
    },
  ];

  for (const testCase of CASES) {
    it(`${testCase.name}: the three counts agree`, async () => {
      // 1. Loading branch — a fetch that never settles keeps the skeleton up.
      vi.stubGlobal(
        "fetch",
        vi.fn(() => new Promise(() => {})),
      );
      const loading = render(
        <BrandOverviewSection variant={testCase.variant} />,
      );
      const skeletonGrid = loading.getByLabelText("Loading overview");
      const skeletonCount = within(skeletonGrid).getAllByTestId(
        "overview-skeleton",
      ).length;
      const skeletonColumns = xlColumnCount(skeletonGrid);
      loading.unmount();

      // 2. Settled branch — same variant, real payload.
      vi.stubGlobal(
        "fetch",
        vi.fn().mockResolvedValue({ ok: true, json: async () => testCase.payload() }),
      );
      const settled = render(
        <BrandOverviewSection variant={testCase.variant} />,
      );
      await waitFor(() =>
        expect(settled.getByText("Videos")).toBeInTheDocument(),
      );
      // "stat-tile", not "overview-tile": the tile markup moved into the shared
      // components/org/StatTile.tsx so the member view could stop hand-rolling
      // its own copy of it. This band's appearance is unchanged.
      const tiles = settled.getAllByTestId("stat-tile");
      const tileColumns = xlColumnCount(gridOf(tiles[0]));

      expect(skeletonCount).toBe(tiles.length);
      expect(skeletonColumns).toBe(tiles.length);
      expect(tileColumns).toBe(tiles.length);
      // Sanity floor: the derivation is worthless if it counts nothing.
      expect(tiles.length).toBeGreaterThan(0);
    });
  }

  it("brand and community render the SAME tile count — community's Members headline offsets brand's Qualified tile", async () => {
    mockFetchOk(overview());
    const brand = render(<BrandOverviewSection />);
    await waitFor(() => expect(brand.getByText("Videos")).toBeInTheDocument());
    const brandTiles = brand.getAllByTestId("stat-tile").length;
    brand.unmount();

    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({ ok: true, json: async () => communityOverview() }),
    );
    const community = render(<BrandOverviewSection variant="community" />);
    await waitFor(() =>
      expect(community.getByText("Videos")).toBeInTheDocument(),
    );
    // SAME count, not one more: community trades brand's Qualified tile for
    // its Members roster headline. (This assertion read `brandTiles + 1` from
    // before Qualified existed, which contradicted both this test's own name
    // and the "no Qualified tile on community" test above.)
    expect(community.getAllByTestId("stat-tile").length).toBe(brandTiles);
  });
});

describe("BrandOverviewSection · errors", () => {
  it("surfaces a failed fetch with Retry, and Retry refetches", async () => {
    const fn = vi
      .fn()
      .mockResolvedValueOnce({
        ok: false,
        status: 500,
        json: async () => ({ error: "Server exploded" }),
      })
      .mockResolvedValue({ ok: true, json: async () => overview() });
    vi.stubGlobal("fetch", fn);

    render(<BrandOverviewSection />);
    expect(await screen.findByText("Server exploded")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /retry/i }));
    await waitFor(() => expect(screen.getByText("Videos")).toBeInTheDocument());
    expect(screen.queryByText("Server exploded")).toBeNull();
  });
});
