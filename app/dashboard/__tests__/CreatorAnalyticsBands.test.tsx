// @vitest-environment jsdom
/**
 * CreatorAnalyticsBands / EarningsOverTimeCard — the brand/community chart
 * PRIMITIVES reused (not the `ContentSection` wrapper), split into two
 * independently-mounted, independently-fetching pieces so
 * `app/dashboard/page.tsx` can place them in different rows (layout
 * restructure, owner: "there are still these weird gaps" — pairing a card of
 * very different natural height with a tall stack kept leaving gaps no
 * matter which card got moved where).
 *
 * Pins:
 *  - `CreatorAnalyticsBands` fetches GET /api/dashboard/analytics-bands
 *    ?window=all and renders "Views by platform" sharing a row with "Videos
 *    by platform" and "View distribution" — three cards, all the shared
 *    `ChartCard` at the same fixed height (the pattern already proven
 *    gap-free elsewhere in this app). NO "Earnings over time" here (it lives
 *    in `EarningsOverTimeCard`, mounted next to the Engagement stat card
 *    instead) and NO Posting-cadence card (owner correction, 2026-07-23:
 *    "posting cadence and posting consistency are basically the same
 *    thing… get rid of [cadence] on the creator side" — it duplicated the
 *    existing ConsistencyHeatmap widget).
 *  - `EarningsOverTimeCard` independently fetches the SAME endpoint and
 *    renders only the Earnings-over-time chart.
 *  - A failed payload load shows the error + Retry recovers, for both.
 *
 * RANGE WIRING (owner bug: "the pie chart components and the new components
 * are not really changing when the time range is changing… they appear
 * stuck on their default window"): both pieces accept `range`/`rangePending`
 * — `app/dashboard/page.tsx`'s own `win`/`customPending`, forwarded
 * verbatim. Pinned below:
 *  - no `range` prop (the page's "All time" default) → the OLD hardcoded
 *    `?window=all` call (regression pin — covered by the
 *    existing "fetches the analytics-bands payload…" tests above too, which
 *    still assert the exact `?window=all` URL with zero props passed).
 *  - a `range` prop on mount → `?from=&to=` instead of `?window=`.
 *  - a RANGE CHANGE on an already-mounted card → a SECOND fetch with the NEW
 *    from/to (mutation-sensitive: unwiring `range` from the effect's
 *    dependency list fails this).
 *  - `rangePending` → no refetch; keeps whatever data is already on screen.
 */
import React from "react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  render,
  screen,
  fireEvent,
  waitFor,
  within,
} from "@testing-library/react";

vi.mock("recharts", () => {
  const Passthrough = ({ children }: { children?: React.ReactNode }) =>
    React.createElement("div", null, children);
  const names = [
    "ResponsiveContainer",
    "BarChart",
    "Bar",
    "XAxis",
    "YAxis",
    "CartesianGrid",
    "Tooltip",
    "Cell",
    "PieChart",
    "Pie",
    "AreaChart",
    "Area",
    "LineChart",
    "Line",
    "Legend",
  ];
  return Object.fromEntries(names.map((n) => [n, Passthrough]));
});

vi.mock("framer-motion", () => {
  const cache = new Map<string, unknown>();
  const passthrough = (tag: string) => {
    if (!cache.has(tag)) {
      cache.set(
        tag,
        React.forwardRef((props: Record<string, unknown>, ref: unknown) => {
          const { initial, animate, exit, transition, whileHover, whileTap, ...rest } =
            props;
          return React.createElement(tag, { ...rest, ref });
        }),
      );
    }
    return cache.get(tag);
  };
  // EngagementCard (the third mount of the shared hook, rendered below) needs
  // AnimatedNumber's motion values; nothing here asserts their animation.
  function useMotionValue(initial: number) {
    return { set: () => {}, get: () => initial, on: () => () => {} };
  }
  return {
    AnimatePresence: ({ children }: { children: React.ReactNode }) => children,
    motion: new Proxy({}, { get: (_t, tag: string) => passthrough(tag) }),
    useMotionValue,
    useSpring: (v: unknown) => v,
  };
});

import {
  BANDS_JOIN_WINDOW_MS,
  CreatorAnalyticsBands,
  EarningsOverTimeCard,
  forgetAnalyticsBands,
} from "@/app/dashboard/CreatorAnalyticsBands";
import { EngagementCard } from "@/app/dashboard/EngagementCard";

/** Zero-seeded 3-day series stubs (shape-faithful, minimal). */
const bandsPayload = {
  trends: {
    window: "30d",
    cadence: [
      { date: "2026-07-19", posts: 1 },
      { date: "2026-07-20", posts: 0 },
      { date: "2026-07-21", posts: 2 },
    ],
    viewsByPlatform: [
      {
        date: "2026-07-19",
        INSTAGRAM: 412,
        TIKTOK: 0,
        YOUTUBE: 0,
        FACEBOOK: 0,
        total: 412,
      },
      {
        date: "2026-07-20",
        INSTAGRAM: 0,
        TIKTOK: 0,
        YOUTUBE: 0,
        FACEBOOK: 0,
        total: 0,
      },
      {
        date: "2026-07-21",
        INSTAGRAM: 0,
        TIKTOK: 0,
        YOUTUBE: 0,
        FACEBOOK: 0,
        total: 0,
      },
    ],
    earnings: [
      { date: "2026-07-19", earnings: 12 },
      { date: "2026-07-20", earnings: 0 },
      { date: "2026-07-21", earnings: 30 },
    ],
    engagementRate: [],
    newMembers: [],
  },
  content: {
    topVideos: [],
    platformViews: [
      { platform: "INSTAGRAM", views: 1000, videos: 2, pct: 67 },
      { platform: "TIKTOK", views: 500, videos: 1, pct: 33 },
      { platform: "YOUTUBE", views: 0, videos: 0, pct: 0 },
      { platform: "FACEBOOK", views: 0, videos: 0, pct: 0 },
    ],
    viewDistribution: [
      { label: "0", min: 0, max: 1, count: 0 },
      { label: "1-100", min: 1, max: 100, count: 1 },
    ],
    platformVideos: [
      { platform: "INSTAGRAM", videos: 2, pct: 67 },
      { platform: "TIKTOK", videos: 1, pct: 33 },
      { platform: "YOUTUBE", videos: 0, pct: 0 },
      { platform: "FACEBOOK", videos: 0, pct: 0 },
    ],
    totalVideosDeduped: 3,
  },
};

function mockFetch() {
  return vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.startsWith("/api/dashboard/analytics-bands")) {
      return new Response(JSON.stringify(bandsPayload), { status: 200 });
    }
    // NOT /api/dashboard/posting-calendar — the creator dashboard has no
    // Posting-cadence card anymore, so nothing should ever request it. A
    // stray request here fails loudly instead of being silently served.
    throw new Error(`Unexpected fetch: ${url}`);
  });
}

beforeEach(() => {
  // Each test is its own dashboard load: nothing shared from the last one.
  forgetAnalyticsBands();
  vi.stubGlobal("fetch", mockFetch());
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("CreatorAnalyticsBands", () => {
  it("fetches the analytics-bands payload and renders Views by platform + Videos by platform + View distribution — Chart | Calendar on each platform card, NO extra day-grid block, NO Earnings, NO Posting-cadence card", async () => {
    render(<CreatorAnalyticsBands />);

    // No Posting-cadence card, no month-calendar browser (owner: the creator
    // already has ConsistencyHeatmap — the ported Cadence card was a dupe).
    expect(await screen.findByText("Views by platform")).toBeInTheDocument();
    expect(screen.queryByText("Posting cadence")).toBeNull();
    expect(screen.queryByText("Your Videos Calendar")).toBeNull();
    expect(
      screen.queryByRole("group", { name: "Cadence view" }),
    ).toBeNull();

    // The platform-mix trio shares its row under a "Platform mix" heading.
    // "Earnings over time" moved OUT of this band entirely — it's
    // EarningsOverTimeCard's job now (below), next to Engagement.
    expect(screen.getByText("Platform mix")).toBeInTheDocument();
    expect(screen.queryByText("Earnings over time")).toBeNull();
    expect(screen.getByText("Videos by platform")).toBeInTheDocument();
    expect(screen.getByText("View distribution")).toBeInTheDocument();
    expect(screen.queryByText("Posts by day")).toBeNull();
    expect(screen.queryByText("Views by day")).toBeNull();
    expect(
      within(screen.getByRole("group", { name: "Views by platform view" })).getByRole("button", { name: "Calendar" }),
    ).toBeInTheDocument();
    expect(
      within(screen.getByRole("group", { name: "Videos by platform view" })).getByRole("button", { name: "Calendar" }),
    ).toBeInTheDocument();
    expect(screen.queryByRole("group", { name: "Platform mix" })).toBeNull();
    expect(screen.queryByRole("group", { name: "Day metric" })).toBeNull();
    expect(screen.queryByText("Top videos")).toBeNull();

    // Wiring: exactly ONE fetch, the bands payload — no calendar endpoint,
    // no brand/community leakage.
    await waitFor(() =>
      expect(vi.mocked(fetch).mock.calls.length).toBeGreaterThan(0),
    );
    const urls = vi.mocked(fetch).mock.calls.map((c) => String(c[0]));
    expect(urls).toEqual(["/api/dashboard/analytics-bands?window=all"]);
  });

  it("a failed payload load shows the error and Retry recovers", async () => {
    const failing = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ error: "boom" }), { status: 500 }),
      )
      .mockImplementation(mockFetch());
    vi.stubGlobal("fetch", failing);

    render(<CreatorAnalyticsBands />);
    expect(await screen.findByText("boom")).toBeInTheDocument();

    fireEvent.click(screen.getByText("Retry"));
    expect(await screen.findByText("Views by platform")).toBeInTheDocument();
  });

  it("switches each platform card to Calendar without a second fetch", async () => {
    render(<CreatorAnalyticsBands />);
    expect(await screen.findByText("Views by platform")).toBeInTheDocument();
    expect(screen.getByText("Videos by platform")).toBeInTheDocument();
    fireEvent.click(
      within(screen.getByRole("group", { name: "Views by platform view" })).getByRole("button", { name: "Calendar" }),
    );
    expect(screen.getByText("Views per day · selected dates")).toBeInTheDocument();
    expect(screen.getByRole("grid")).toBeInTheDocument();
    fireEvent.click(
      within(screen.getByRole("group", { name: "Videos by platform view" })).getByRole("button", { name: "Calendar" }),
    );
    expect(screen.getByText("Posts per day · selected dates")).toBeInTheDocument();
    expect(screen.getAllByRole("grid").length).toBe(2);
    expect(screen.queryByText("Posts by day")).toBeNull();
    const urls = vi.mocked(fetch).mock.calls.map((c) => String(c[0]));
    expect(urls).toEqual(["/api/dashboard/analytics-bands?window=all"]);
  });
});

describe("EarningsOverTimeCard", () => {
  it("independently fetches the analytics-bands payload and renders ONLY the Earnings-over-time chart", async () => {
    render(<EarningsOverTimeCard />);

    expect(await screen.findByText("Earnings over time")).toBeInTheDocument();
    // ⛔ AND NO SUBTITLE UNDER IT. Owner, 2026-09-01: *"accured pay and
    // earnings over time yeah get rid of it"*. This used to assert the line
    // was PRESENT; it now asserts it is gone, because the range selector above
    // the card and the chart's own date axis already say which window this is.
    expect(screen.queryByText(/Accrued per day/)).toBeNull();
    // Nothing from the band this card no longer belongs to.
    expect(screen.queryByText("Views by platform")).toBeNull();
    expect(screen.queryByText("Videos by platform")).toBeNull();
    expect(screen.queryByText("View distribution")).toBeNull();
    expect(screen.queryByText("Posts by day")).toBeNull();

    await waitFor(() =>
      expect(vi.mocked(fetch).mock.calls.length).toBeGreaterThan(0),
    );
    const urls = vi.mocked(fetch).mock.calls.map((c) => String(c[0]));
    expect(urls).toEqual(["/api/dashboard/analytics-bands?window=all"]);
  });

  it("a failed payload load shows the error and Retry recovers", async () => {
    const failing = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ error: "boom" }), { status: 500 }),
      )
      .mockImplementation(mockFetch());
    vi.stubGlobal("fetch", failing);

    render(<EarningsOverTimeCard />);
    expect(await screen.findByText("boom")).toBeInTheDocument();

    fireEvent.click(screen.getByText("Retry"));
    expect(await screen.findByText("Earnings over time")).toBeInTheDocument();
  });
});

/** Pull the query string off the Nth fetch call. */
function qsOf(callIndex = 0): string {
  const url = String(vi.mocked(fetch).mock.calls[callIndex][0]);
  return url.split("?")[1] ?? "";
}

const juneWindow = {
  from: "2026-06-01T00:00:00.000Z",
  to: "2026-06-07T00:00:00.000Z",
};
const julyWindow = {
  from: "2026-07-01T00:00:00.000Z",
  to: "2026-07-07T00:00:00.000Z",
};

describe("EarningsOverTimeCard — range wiring", () => {
  it("a range prop threads through to the fetch, and the span is NOT reprinted as a subtitle", async () => {
    render(<EarningsOverTimeCard range={juneWindow} earningsSpan="last 7 days" />);
    await screen.findByText("Earnings over time");
    await waitFor(() => expect(vi.mocked(fetch).mock.calls.length).toBe(1));

    const qs = qsOf();
    expect(qs).toContain("from=2026-06-01T00%3A00%3A00.000Z");
    expect(qs).toContain("to=2026-06-07T00%3A00%3A00.000Z");
    expect(qs).not.toContain("window=");
    // ⛔ THE SUBTITLE IS GONE. Owner, 2026-09-01: *"accured pay and earnings
    // over time yeah get rid of it"*. This used to read the span back off
    // `Accrued per day · last 7 days`; on a card WITH data the span now has
    // no rendered home at all, which is the point — the range selector above
    // the card and the chart's date axis already say which window this is.
    expect(screen.queryByText(/Accrued per day/)).toBeNull();
    expect(screen.queryByText(/last 7 days/)).toBeNull();
  });

  it("earningsSpan still reaches the ONE place that needs it: a blank card", async () => {
    // The prop was not made dead by deleting the subtitle. An empty card has
    // to say WHICH window came back empty, and nothing else on it can.
    const zeroed = {
      ...bandsPayload,
      trends: {
        ...bandsPayload.trends,
        earnings: bandsPayload.trends.earnings.map((p) => ({
          ...p,
          earnings: 0,
        })),
      },
    };
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify(zeroed), { status: 200 })),
    );

    render(<EarningsOverTimeCard range={juneWindow} earningsSpan="last 7 days" />);
    await screen.findByText("Earnings over time");
    expect(await screen.findByText(/last 7 days/)).toBeInTheDocument();
    expect(screen.queryByText(/Accrued per day/)).toBeNull();
  });

  it("MUTATION-SENSITIVE: a range change on an already-mounted card refetches with the new window", async () => {
    const { rerender } = render(<EarningsOverTimeCard range={juneWindow} />);
    await screen.findByText("Earnings over time");
    await waitFor(() => expect(vi.mocked(fetch).mock.calls.length).toBe(1));
    expect(qsOf(0)).toContain("to=2026-06-07T00%3A00%3A00.000Z");

    rerender(<EarningsOverTimeCard range={julyWindow} />);

    await waitFor(() => expect(vi.mocked(fetch).mock.calls.length).toBe(2));
    const secondQs = qsOf(1);
    expect(secondQs).toContain("from=2026-07-01T00%3A00%3A00.000Z");
    expect(secondQs).toContain("to=2026-07-07T00%3A00%3A00.000Z");
  });

  it("rangePending skips the refetch — keeps the current data on screen instead of re-requesting", async () => {
    const { rerender } = render(<EarningsOverTimeCard range={juneWindow} />);
    await screen.findByText("Earnings over time");
    await waitFor(() => expect(vi.mocked(fetch).mock.calls.length).toBe(1));

    rerender(<EarningsOverTimeCard range={null} rangePending />);

    // Give any stray effect a tick to fire, then assert it never did.
    await new Promise((r) => setTimeout(r, 20));
    expect(vi.mocked(fetch).mock.calls.length).toBe(1);
    // The card is still on screen — no stale-blank flash while pending.
    expect(screen.getByText("Earnings over time")).toBeInTheDocument();
  });
});

describe("CreatorAnalyticsBands — range wiring", () => {
  it("a range prop present on mount sends from/to instead of a window key", async () => {
    render(<CreatorAnalyticsBands range={juneWindow} />);
    await screen.findByText("Views by platform");
    await waitFor(() => expect(vi.mocked(fetch).mock.calls.length).toBe(1));

    const qs = qsOf();
    expect(qs).toContain("from=2026-06-01T00%3A00%3A00.000Z");
    expect(qs).toContain("to=2026-06-07T00%3A00%3A00.000Z");
    expect(qs).not.toContain("window=");
  });

  it("MUTATION-SENSITIVE: a range change refetches with the new window", async () => {
    const { rerender } = render(<CreatorAnalyticsBands range={juneWindow} />);
    await screen.findByText("Views by platform");
    await waitFor(() => expect(vi.mocked(fetch).mock.calls.length).toBe(1));

    rerender(<CreatorAnalyticsBands range={julyWindow} />);

    await waitFor(() => expect(vi.mocked(fetch).mock.calls.length).toBe(2));
    const secondQs = qsOf(1);
    expect(secondQs).toContain("from=2026-07-01T00%3A00%3A00.000Z");
    expect(secondQs).toContain("to=2026-07-07T00%3A00%3A00.000Z");
  });

  it("rangePending skips the refetch — keeps the current data on screen instead of re-requesting", async () => {
    const { rerender } = render(<CreatorAnalyticsBands range={juneWindow} />);
    await screen.findByText("Views by platform");
    await waitFor(() => expect(vi.mocked(fetch).mock.calls.length).toBe(1));

    rerender(<CreatorAnalyticsBands range={null} rangePending />);

    await new Promise((r) => setTimeout(r, 20));
    expect(vi.mocked(fetch).mock.calls.length).toBe(1);
    expect(screen.getByText("Views by platform")).toBeInTheDocument();
  });
});

describe("REGRESSION: \"All time\" is not a 30-day window", () => {
  it("the no-range mount asks the endpoint for ALL TIME, never window=30d", async () => {
    // The owner's report: the selector said "All time" while the card said
    // "last 30 days" — because this exact fetch hardcoded a 30-day window
    // for the All-time selection. Both mounts of the shared hook are pinned.
    render(<EarningsOverTimeCard />);
    await screen.findByText("Earnings over time");
    await waitFor(() =>
      expect(vi.mocked(fetch).mock.calls.length).toBeGreaterThan(0),
    );

    const qs = qsOf();
    expect(qs).not.toContain("window=30d");
    expect(qs).toContain("window=all");
  });

  it("the bands trio's no-range mount does the same", async () => {
    render(<CreatorAnalyticsBands />);
    await screen.findByText("Views by platform");
    await waitFor(() =>
      expect(vi.mocked(fetch).mock.calls.length).toBeGreaterThan(0),
    );

    const qs = qsOf();
    expect(qs).not.toContain("window=30d");
    expect(qs).toContain("window=all");
  });
});

/**
 * "View distribution" is the ONE card in the trio that writes its own empty
 * copy instead of going through `chartEmptyCopy`, so it needs its own pin for
 * the distinction that module exists to protect: "nothing in these dates" and
 * "nothing has EVER been published" are different facts.
 *
 * The bug this pins: one sentence served both, ending "in the {span}". With
 * All time selected `earningsSpanLabel("all")` is "all-time range", so a
 * creator who had never posted was told to widen a range that is already as
 * wide as it goes.
 */
describe("View distribution empty state", () => {
  /** All-zero histogram + a chosen lifetime context. */
  function emptyHistPayload(lastPostedAt: string | null) {
    return {
      ...bandsPayload,
      trends: { ...bandsPayload.trends, lifetime: { lastPostedAt } },
      content: {
        ...bandsPayload.content,
        viewDistribution: [
          { label: "0", min: 0, max: 1, count: 0 },
          { label: "1-100", min: 1, max: 100, count: 0 },
        ],
      },
    };
  }

  function mountWith(lastPostedAt: string | null) {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(JSON.stringify(emptyHistPayload(lastPostedAt)), {
            status: 200,
          }),
      ),
    );
    return render(<CreatorAnalyticsBands span="all-time range" />);
  }

  it("never published: names no date range, because no range would fill the card", async () => {
    mountWith(null);
    expect(
      await screen.findByText(
        "This sorts your posts into view-count buckets. It needs at least one published post.",
      ),
    ).toBeInTheDocument();
    expect(
      screen.queryByText(
        "This sorts your posts into view-count buckets. It needs at least one post in the all-time range.",
      ),
    ).toBeNull();
  });

  it("published, just not in these dates: names the span, which IS the reason", async () => {
    mountWith("2026-07-12T09:30:00.000Z");
    expect(
      await screen.findByText(
        "This sorts your posts into view-count buckets. It needs at least one post in the all-time range.",
      ),
    ).toBeInTheDocument();
  });
});

/**
 * ONE request per dashboard load (2026-11-16 data-architecture audit, R6).
 * The page mounts three consumers of `useAnalyticsBandsData` for the same
 * window: EngagementCard, EarningsOverTimeCard and CreatorAnalyticsBands. They
 * used to send three identical GETs, 13 SQL each. They now share the request,
 * and each still owns its loading, error and Retry.
 */
describe("one shared analytics-bands request", () => {
  const bandsUrls = () =>
    vi.mocked(fetch).mock.calls.map((c) => String(c[0]));

  function threeMounts(range: { from: string; to: string } | null = null) {
    return (
      <>
        <EngagementCard
          totalViews={1}
          totalLikes={0}
          totalComments={0}
          totalEarnings={0}
          range={range}
        />
        <EarningsOverTimeCard range={range} />
        <CreatorAnalyticsBands range={range} />
      </>
    );
  }

  it("the three dashboard mounts send ONE request on load, and one per range change", async () => {
    const { rerender } = render(threeMounts());
    expect(await screen.findByText("Views by platform")).toBeInTheDocument();
    expect(screen.getByText("Earnings over time")).toBeInTheDocument();
    expect(bandsUrls()).toEqual(["/api/dashboard/analytics-bands?window=all"]);

    rerender(threeMounts(juneWindow));
    await waitFor(() => expect(bandsUrls()).toHaveLength(2));
    // Give any stray per-card refetch a tick to fire, then assert none did.
    await new Promise((r) => setTimeout(r, 20));
    expect(bandsUrls()).toHaveLength(2);
    expect(qsOf(1)).toContain("from=2026-06-01T00%3A00%3A00.000Z");
  });

  it("StrictMode (as Next's app router runs it) still sends ONE request on load", async () => {
    // StrictMode mounts, unmounts and remounts every effect. The shared entry
    // must survive that cleanup, or each consumer re-requests.
    render(<React.StrictMode>{threeMounts()}</React.StrictMode>);
    expect(await screen.findByText("Views by platform")).toBeInTheDocument();
    await new Promise((r) => setTimeout(r, 20));
    expect(bandsUrls()).toHaveLength(1);
  });

  it("Retry after a failure starts a NEW request, per card, and never joins a retry that hangs", async () => {
    let n = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(() => {
        n += 1;
        if (n === 1) {
          return Promise.resolve(
            new Response(JSON.stringify({ error: "boom" }), { status: 500 }),
          );
        }
        if (n === 2) return new Promise<Response>(() => {}); // hangs forever
        return Promise.resolve(
          new Response(JSON.stringify(bandsPayload), { status: 200 }),
        );
      }),
    );

    render(
      <>
        <EarningsOverTimeCard />
        <CreatorAnalyticsBands />
      </>,
    );
    // One shared load failed; each card shows its OWN error and Retry.
    const [earningsRetry] = await screen.findAllByText("Retry");
    expect(screen.getAllByText("boom")).toHaveLength(2);
    expect(fetch).toHaveBeenCalledTimes(1);

    // The Earnings card's retry is a new request (#2), which hangs.
    fireEvent.click(earningsRetry);
    expect(fetch).toHaveBeenCalledTimes(2);

    // The bands card's retry must not wait on #2: it sends #3 and renders.
    fireEvent.click(screen.getByText("Retry"));
    expect(fetch).toHaveBeenCalledTimes(3);
    expect(await screen.findByText("Views by platform")).toBeInTheDocument();
    // The Earnings card is still on its own hung retry, not on #3's data.
    expect(screen.queryByText("Earnings over time")).toBeNull();
  });

  it("a card that mounts after the shared request already SUCCEEDED, inside the window, reuses it (the next/dynamic cards commit ~300 ms late)", async () => {
    const t0 = Date.now();
    const clock = vi.spyOn(Date, "now").mockReturnValue(t0);
    try {
      render(
        <EngagementCard
          totalViews={1}
          totalLikes={0}
          totalComments={0}
          totalEarnings={0}
        />,
      );
      expect(fetch).toHaveBeenCalledTimes(1);
      // Let that request settle before the late mounts arrive.
      await new Promise((r) => setTimeout(r, 20));

      clock.mockReturnValue(t0 + 300);
      render(
        <>
          <EarningsOverTimeCard />
          <CreatorAnalyticsBands />
        </>,
      );
      expect(await screen.findByText("Views by platform")).toBeInTheDocument();
      expect(screen.getByText("Earnings over time")).toBeInTheDocument();
      expect(fetch).toHaveBeenCalledTimes(1);
    } finally {
      clock.mockRestore();
    }
  });

  it("forgetAnalyticsBands (the dashboard's manual Refresh) makes the next load ask the server again", async () => {
    render(<EarningsOverTimeCard key="before" />);
    expect(await screen.findByText("Earnings over time")).toBeInTheDocument();
    expect(fetch).toHaveBeenCalledTimes(1);

    forgetAnalyticsBands();
    render(<CreatorAnalyticsBands />);
    expect(await screen.findByText("Views by platform")).toBeInTheDocument();
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("a load that starts after the join window does not wait on a request that hung", async () => {
    const mayWindow = {
      from: "2026-05-01T00:00:00.000Z",
      to: "2026-05-07T00:00:00.000Z",
    };
    const fetchMock = vi
      .fn()
      .mockImplementationOnce(() => new Promise<Response>(() => {}))
      .mockImplementation(mockFetch());
    vi.stubGlobal("fetch", fetchMock);
    const t0 = Date.now();
    const clock = vi.spyOn(Date, "now").mockReturnValue(t0);
    try {
      render(<EarningsOverTimeCard range={mayWindow} />);
      render(<EarningsOverTimeCard range={mayWindow} />);
      expect(fetchMock).toHaveBeenCalledTimes(1); // inside the window: joined

      clock.mockReturnValue(t0 + BANDS_JOIN_WINDOW_MS);
      render(<CreatorAnalyticsBands range={mayWindow} />);
      expect(fetchMock).toHaveBeenCalledTimes(2); // after it: its own request
      expect(await screen.findByText("Views by platform")).toBeInTheDocument();
    } finally {
      clock.mockRestore();
    }
  });

  it("unmounting a card mid-request leaves the other mounts intact, and a failure after every unmount is not unhandled", async () => {
    const settle: Array<(r: Response) => void> = [];
    const fetchMock = vi.fn(
      () => new Promise<Response>((resolve) => settle.push(resolve)),
    );
    vi.stubGlobal("fetch", fetchMock);
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const earnings = render(<EarningsOverTimeCard />);
      const bands = render(<CreatorAnalyticsBands />);
      expect(fetchMock).toHaveBeenCalledTimes(1);

      earnings.unmount();
      settle[0](new Response(JSON.stringify(bandsPayload), { status: 200 }));
      expect(await screen.findByText("Views by platform")).toBeInTheDocument();
      expect(screen.queryByText("Earnings over time")).toBeNull();

      // Every mount gone before a FAILED request settles: nothing throws,
      // nothing is left unhandled, and the next load is a new request.
      bands.unmount();
      const again = render(<CreatorAnalyticsBands range={julyWindow} />);
      expect(fetchMock).toHaveBeenCalledTimes(2);
      again.unmount();
      settle[1](new Response(JSON.stringify({ error: "boom" }), { status: 500 }));
      await new Promise((r) => setTimeout(r, 20));
      render(<CreatorAnalyticsBands range={julyWindow} />);
      expect(fetchMock).toHaveBeenCalledTimes(3);
      settle[2](new Response(JSON.stringify(bandsPayload), { status: 200 }));
      expect(await screen.findByText("Views by platform")).toBeInTheDocument();
      expect(consoleError).not.toHaveBeenCalled();
    } finally {
      consoleError.mockRestore();
    }
  });
});
