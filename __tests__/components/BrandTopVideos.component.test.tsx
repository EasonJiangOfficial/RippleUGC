// @vitest-environment jsdom
/**
 * Brand dashboard — interactive Top-Videos card (range tabs + custom date
 * picker + Prev/Next PAGE pagination). Lives standalone in
 * app/brand/dashboard/BrandTopVideosSection (rendered side-by-side with Top
 * Creators on the brand page); ContentSection keeps only the community grid.
 *
 * Pinned:
 *  - The control renders the Day/Week/Month/All time/Custom tabs and fetches the
 *    selected range (replacing the grid), passing the right `range` to the fetcher.
 *  - PAGE-BASED pagination (owner 2026-07-21, replaces "Show more"): "Next"
 *    REPLACES the page via the server `nextOffset` cursor, "Prev" steps back
 *    one fixed-size page, a 1-based "X–Y of N" indicator sits between them,
 *    and rank numbers continue across pages.
 *  - The Custom tab reveals From/To date inputs and only fetches once BOTH dates
 *    are set.
 *  - CONTROLLED RANGE (creator dashboard): `controlledRange` hides the card's
 *    range tabs + picker; a prop change refetches page 0 with the parent's
 *    window; the sort toggle stays card-owned.
 *  - The COMMUNITY ContentSection (no fetcher) is byte-for-byte unchanged — it
 *    renders the static top-N grid and NONE of the new controls.
 *  - A brand WITHOUT a fetcher also keeps the static grid (props are additive).
 *
 * recharts + framer-motion are stubbed to inert passthroughs (jsdom has no SVG
 * layout); we assert on the plain DOM chrome + the fetcher interactions.
 */
import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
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

vi.mock("framer-motion", () => ({
  motion: new Proxy(
    {},
    {
      get:
        (_t, tag: string) =>
        ({
          children,
          ...rest
        }: {
          children?: React.ReactNode;
          [k: string]: unknown;
        }) => {
          const {
            initial: _i,
            animate: _a,
            transition: _tr,
            whileHover: _wh,
            whileTap: _wt,
            exit: _e,
            ...dom
          } = rest as Record<string, unknown>;
          return React.createElement(tag, dom, children);
        },
    },
  ),
}));

import { ContentSection } from "@/app/community/dashboard/charts/ContentSection";
import {
  BrandTopVideos,
  EMPTY_TOP_VIDEOS,
} from "@/app/brand/dashboard/BrandTopVideosSection";
import type { FetchTopVideos } from "@/app/brand/dashboard/BrandTopVideosSection";
import type {
  ContentData,
  TopVideo,
  TopVideosPage,
} from "@/lib/community/dashboard-types";
import { NO_VIEW_READING } from "@/lib/format-views";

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


function video(id: string, views = 1000): TopVideo {
  return {
    postId: `row-${id}`,
    platformPostId: id,
    platform: "INSTAGRAM",
    thumbnailUrl: null,
    permalinkUrl: null,
    caption: id,
    views,
    likes: 0,
    comments: 0,
    creatorId: "c-a",
    creatorName: "Alice",
    username: "alice_ig",
    creatorEmail: "alice@example.com",
    postedAt: "2026-06-01T00:00:00.000Z",
  };
}

function content(initial: TopVideo[]): ContentData {
  return {
    topVideos: initial,
    platformViews: [
      { platform: "INSTAGRAM", views: 1000, videos: 2, pct: 100 },
      { platform: "TIKTOK", views: 0, videos: 0, pct: 0 },
      { platform: "YOUTUBE", views: 0, videos: 0, pct: 0 },
    ],
    viewDistribution: [{ label: "1K–10K", min: 1000, max: 10000, count: 2 }],
    platformVideos: [
      { platform: "INSTAGRAM", videos: 2, pct: 100 },
      { platform: "TIKTOK", videos: 0, pct: 0 },
      { platform: "YOUTUBE", videos: 0, pct: 0 },
    ],
    totalVideosDeduped: 2,
  };
}

function page(
  videos: TopVideo[],
  nextOffset: number | null,
  total: number,
  range: TopVideosPage["range"] = "all",
): TopVideosPage {
  return { videos, nextOffset, total, range };
}

/**
 * The brand ranked row renders the caption on its own line (exact text). The
 * matcher also tolerates the legacy `"<caption> · <date>"` grid format so the
 * helpers don't care which layout a future variant renders.
 */
const captionMatcher = (caption: string) => (content: string) =>
  content === caption || content.startsWith(`${caption} · `);

function findCaption(caption: string) {
  return screen.findByText(captionMatcher(caption));
}
function getCaption(caption: string) {
  return screen.getByText(captionMatcher(caption));
}
function queryCaption(caption: string) {
  return screen.queryByText(captionMatcher(caption));
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("ContentSection · brand interactive Top Videos", () => {
  it("renders the Day/Week/Month/All time/Custom range tabs", () => {
    const fetcher: FetchTopVideos = vi.fn(async () => page([], null, 0));
    render(
      <BrandTopVideos
        initialVideos={[video("a")]}
        fetchTopVideos={fetcher}
      />,
    );
    const group = screen.getByRole("group", { name: "Top videos range" });
    expect(within(group).getByText("Day")).toBeInTheDocument();
    expect(within(group).getByText("Week")).toBeInTheDocument();
    expect(within(group).getByText("Month")).toBeInTheDocument();
    expect(within(group).getByText("All time")).toBeInTheDocument();
    expect(within(group).getByText("Custom")).toBeInTheDocument();
  });

  it("shows the baked-in payload videos before any fetch (no blank flash)", () => {
    const fetcher: FetchTopVideos = vi.fn(async () => page([], null, 0));
    render(
      <BrandTopVideos
        initialVideos={[video("baked-a"), video("baked-b")]}
        fetchTopVideos={fetcher}
      />,
    );
    expect(getCaption("baked-a")).toBeInTheDocument();
    expect(getCaption("baked-b")).toBeInTheDocument();
    // No fetch on the initial all-time render (reuses the payload).
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("renders the ranked-row identity block: rank, @handle, email, platform, likes", () => {
    const fetcher: FetchTopVideos = vi.fn(async () => page([], null, 0));
    render(
      <BrandTopVideos
        initialVideos={[video("only-one", 12_500)]}
        fetchTopVideos={fetcher}
      />,
    );
    // Rank number (plain, not a medal) + @handle headline + email line —
    // scoped to the ROW (the platform donut legend also says "Instagram").
    const rankEl = screen.getByLabelText("rank 1");
    expect(rankEl).toHaveTextContent("1");
    const row = within(rankEl.closest("li")!);
    expect(row.getByText("@alice_ig")).toBeInTheDocument();
    expect(row.getByText("alice@example.com")).toBeInTheDocument();
    // Platform byline + metric block (views value + label + likes line).
    expect(row.getByText("Instagram")).toBeInTheDocument();
    expect(row.getByText("12.5K")).toBeInTheDocument();
    expect(row.getByText("views")).toBeInTheDocument();
    expect(row.getByText("0 likes")).toBeInTheDocument();
  });

  it("falls back to the creator name as the headline when the row has no handle", () => {
    const fetcher: FetchTopVideos = vi.fn(async () => page([], null, 0));
    const v = { ...video("legacy"), username: null };
    render(
      <BrandTopVideos
        initialVideos={[v]}
        fetchTopVideos={fetcher}
      />,
    );
    expect(screen.getByText("Alice")).toBeInTheDocument();
  });

  it("suppresses the age for an epoch postedAt (missing date) instead of '56 years ago'", () => {
    const fetcher: FetchTopVideos = vi.fn(async () => page([], null, 0));
    const v = { ...video("no-date"), postedAt: "1970-01-01T00:00:00.000Z" };
    render(
      <BrandTopVideos
        initialVideos={[v]}
        fetchTopVideos={fetcher}
      />,
    );
    const row = within(screen.getByLabelText("rank 1").closest("li")!);
    expect(row.queryByText(/years ago/)).toBeNull();
    // A real date still renders the age line (sibling check via the platform
    // byline staying intact).
    expect(row.getByText("Instagram")).toBeInTheDocument();
  });

  it("selecting a range fetches that range and REPLACES the grid", async () => {
    const fetcher = vi.fn<FetchTopVideos>(async ({ range }) =>
      page([video(`${range}-1`)], null, 1, range),
    );
    render(
      <BrandTopVideos
        initialVideos={[video("baked-a")]}
        fetchTopVideos={fetcher}
      />,
    );
    fireEvent.click(screen.getByText("Week"));
    await waitFor(() =>
      expect(fetcher).toHaveBeenCalledWith(
        expect.objectContaining({ range: "week", offset: 0 }),
      ),
    );
    // The week result replaces the baked-in payload.
    expect(await findCaption("week-1")).toBeInTheDocument();
    expect(queryCaption("baked-a")).toBeNull();
  });

  it('"Next" loads the next page via the server cursor and REPLACES the page; "Prev" steps back', async () => {
    const fetcher = vi.fn<FetchTopVideos>(async ({ offset }) =>
      offset === 0
        ? page([video("p0")], 1, 2)
        : page([video("p1")], null, 2),
    );
    render(
      <BrandTopVideos
        initialVideos={[video("p0")]}
        fetchTopVideos={fetcher}
      />,
    );
    // The baked-in payload has 1 video → "Next" is offered (probes the server).
    const next = await screen.findByText("Next");
    fireEvent.click(next);
    await waitFor(() =>
      expect(fetcher).toHaveBeenCalledWith(
        expect.objectContaining({ offset: 1, range: "all" }),
      ),
    );
    // Page REPLACED (not appended) and the rank continues across pages.
    expect(await findCaption("p1")).toBeInTheDocument();
    expect(queryCaption("p0")).toBeNull();
    expect(screen.getByLabelText("rank 2")).toBeInTheDocument();
    // Indicator reflects the 1-based slice; cursor exhausted → Next disabled.
    expect(screen.getByLabelText("Top videos page")).toHaveTextContent(
      "2–2 of 2",
    );
    expect(screen.getByText("Next")).toBeDisabled();

    // Prev returns to page 0 (offset 0) and re-enables Next.
    fireEvent.click(screen.getByText("Prev"));
    await waitFor(() =>
      expect(fetcher).toHaveBeenLastCalledWith(
        expect.objectContaining({ offset: 0, range: "all" }),
      ),
    );
    expect(await findCaption("p0")).toBeInTheDocument();
    expect(queryCaption("p1")).toBeNull();
    expect(screen.getByLabelText("Top videos page")).toHaveTextContent(
      "1–1 of 2",
    );
    expect(screen.getByText("Prev")).toBeDisabled();
  });

  it("the Custom tab reveals From/To inputs and only fetches once BOTH dates are set", async () => {
    const fetcher = vi.fn<FetchTopVideos>(async () => page([video("custom-1")], null, 1, "custom"));
    render(
      <BrandTopVideos
        initialVideos={[video("baked-a")]}
        fetchTopVideos={fetcher}
      />,
    );
    fireEvent.click(screen.getByText("Custom"));
    expect(screen.getByLabelText("Custom range start")).toBeInTheDocument();
    expect(screen.getByLabelText("Custom range end")).toBeInTheDocument();

    // Only the start date → no fetch yet. Re-query each time: a re-render can
    // swap the underlying DOM node, so a captured reference goes stale.
    fireEvent.change(screen.getByLabelText("Custom range start"), {
      target: { value: "2026-01-01" },
    });
    expect(fetcher).not.toHaveBeenCalled();

    // Both dates set → fetch fires with the custom range + bounds.
    fireEvent.change(screen.getByLabelText("Custom range end"), {
      target: { value: "2026-01-31" },
    });
    await waitFor(() =>
      expect(fetcher).toHaveBeenCalledWith(
        expect.objectContaining({
          range: "custom",
          start: "2026-01-01",
          end: "2026-01-31",
          offset: 0,
        }),
      ),
    );
    expect(await findCaption("custom-1")).toBeInTheDocument();
  });

  it("surfaces a retry affordance when the fetch fails", async () => {
    const fetcher = vi
      .fn<FetchTopVideos>()
      .mockRejectedValueOnce(new Error("boom"))
      .mockResolvedValueOnce(page([video("recovered")], null, 1, "week"));
    render(
      <BrandTopVideos
        initialVideos={[video("baked-a")]}
        fetchTopVideos={fetcher}
      />,
    );
    fireEvent.click(screen.getByText("Week"));
    expect(await screen.findByText("boom")).toBeInTheDocument();
    fireEvent.click(screen.getByText("Retry"));
    expect(await findCaption("recovered")).toBeInTheDocument();
  });

  it("an INITIAL-load (range switch) failure shows the full-card error and wipes the grid", async () => {
    // BUG-2 guard (initial half): the first/range-switch load owns the card, so
    // on failure it's correct to replace everything with the error + Retry.
    const fetcher = vi
      .fn<FetchTopVideos>()
      .mockRejectedValue(new Error("initial-failed"));
    render(
      <BrandTopVideos
        initialVideos={[video("baked-a")]}
        fetchTopVideos={fetcher}
      />,
    );
    fireEvent.click(screen.getByText("Week"));
    expect(await screen.findByText("initial-failed")).toBeInTheDocument();
    // Full-card error → the baked grid is gone and there's no pager.
    expect(queryCaption("baked-a")).toBeNull();
    expect(screen.queryByText("Next")).toBeNull();
  });

  it('a failed "Next" (page navigation) KEEPS the visible page + shows an INLINE error, not the full-card error', async () => {
    // BUG-2 guard (navigation half): a pager failure must not wipe the videos
    // already on screen. Page 0 loads two videos with a live cursor; the
    // "Next" navigation then rejects.
    const fetcher = vi
      .fn<FetchTopVideos>()
      .mockImplementationOnce(async () => page([video("p0a"), video("p0b")], 2, 5))
      .mockRejectedValueOnce(new Error("nav-failed"));
    render(
      <BrandTopVideos
        initialVideos={[video("baked-a")]}
        fetchTopVideos={fetcher}
      />,
    );
    // Switch range to load a real first page with a cursor (offset 0).
    fireEvent.click(screen.getByText("Week"));
    expect(await findCaption("p0a")).toBeInTheDocument();
    expect(getCaption("p0b")).toBeInTheDocument();

    // Navigation fails.
    fireEvent.click(await screen.findByText("Next"));
    expect(await screen.findByText("nav-failed")).toBeInTheDocument();

    // The previously-loaded page is STILL visible (not wiped by a full-card error).
    expect(getCaption("p0a")).toBeInTheDocument();
    expect(getCaption("p0b")).toBeInTheDocument();
    // The inline error is an alert (not the full-card layout); pager still offered.
    expect(screen.getByRole("alert")).toHaveTextContent("nav-failed");
    expect(screen.getByText("Next")).toBeInTheDocument();
  });

  it('the inline "Next" error clears and navigates on retry', async () => {
    const fetcher = vi
      .fn<FetchTopVideos>()
      .mockImplementationOnce(async () => page([video("p0a")], 1, 3))
      .mockRejectedValueOnce(new Error("nav-failed"))
      .mockImplementationOnce(async () => page([video("p1a")], null, 3));
    render(
      <BrandTopVideos
        initialVideos={[video("baked-a")]}
        fetchTopVideos={fetcher}
      />,
    );
    fireEvent.click(screen.getByText("Week"));
    expect(await findCaption("p0a")).toBeInTheDocument();

    fireEvent.click(await screen.findByText("Next"));
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("nav-failed");

    // Retry the navigation from the inline affordance — it lands on the page
    // the failed click targeted (offset 1), replacing page 0.
    fireEvent.click(within(alert).getByText("Retry"));
    expect(await findCaption("p1a")).toBeInTheDocument();
    expect(queryCaption("p0a")).toBeNull();
    // Inline error cleared; cursor exhausted so Next is disabled.
    expect(screen.queryByText("nav-failed")).toBeNull();
    expect(screen.getByText("Next")).toBeDisabled();
  });

  it("reconciles when the PARENT passes a NEW seed: grid shows the new videos and the cursor resets", async () => {
    // Bugbot guard: a dashboard refresh / trend-window reload refetches and hands
    // down a fresh `content.topVideos`. The grid must swap to the new seed (not
    // stay frozen on the stale one) and the pagination cursor must reset to the
    // new page 0 — without the default "all" view firing a redundant fetch.
    const fetcher = vi.fn<FetchTopVideos>(async ({ offset }) =>
      // The reconciled "all" seed has 1 video, so the first "Next" probes
      // offset 1 against the NEW dataset.
      offset === 0
        ? page([video("fresh-a")], 1, 2)
        : page([video("fresh-b")], null, 2),
    );

    const stale = content([video("stale-a"), video("stale-b")]);
    const { rerender } = render(
      <BrandTopVideos
        initialVideos={stale.topVideos}
        fetchTopVideos={fetcher}
      />,
    );
    // Old seed on screen, no fetch yet (all-time reuses the payload).
    expect(getCaption("stale-a")).toBeInTheDocument();
    expect(getCaption("stale-b")).toBeInTheDocument();
    expect(fetcher).not.toHaveBeenCalled();

    // Parent refetch → a brand-new `content` object with a brand-new topVideos
    // array reference (a single-item fresh page 0).
    const fresh = content([video("fresh-a")]);
    rerender(
      <BrandTopVideos
        initialVideos={fresh.topVideos}
        fetchTopVideos={fetcher}
      />,
    );

    // Grid swapped to the new seed; the stale videos are gone.
    expect(await findCaption("fresh-a")).toBeInTheDocument();
    expect(queryCaption("stale-a")).toBeNull();
    expect(queryCaption("stale-b")).toBeNull();
    // Still no fetch — the reconciled seed IS the default page 0 (mount-guard re-armed).
    expect(fetcher).not.toHaveBeenCalled();

    // The cursor reset to the new seed's length: "Next" now probes offset 1
    // and pages within the FRESH dataset (proving the cursor wasn't left stale).
    fireEvent.click(await screen.findByText("Next"));
    await waitFor(() =>
      expect(fetcher).toHaveBeenCalledWith(
        expect.objectContaining({ offset: 1, range: "all" }),
      ),
    );
    expect(await findCaption("fresh-b")).toBeInTheDocument();
    // Page-based: the new page REPLACES the previous one.
    expect(queryCaption("fresh-a")).toBeNull();
  });

  it('a same-seed re-render after "Next" does NOT reset the visible page', async () => {
    // The reconcile must key on the seed's IDENTITY, not run on every re-render —
    // otherwise an ordinary parent re-render (same `topVideos` reference) would
    // clobber the page the user just navigated to.
    const fetcher = vi.fn<FetchTopVideos>(async ({ offset }) =>
      offset === 0 ? page([video("p0")], 1, 2) : page([video("p1")], null, 2),
    );

    // Hold a STABLE content reference so a re-render passes the SAME seed identity.
    const stable = content([video("p0")]);
    const { rerender } = render(
      <BrandTopVideos
        initialVideos={stable.topVideos}
        fetchTopVideos={fetcher}
      />,
    );

    // Navigate to the next page.
    fireEvent.click(await screen.findByText("Next"));
    expect(await findCaption("p1")).toBeInTheDocument();
    expect(queryCaption("p0")).toBeNull();

    // Parent re-renders with the SAME content (e.g. an unrelated state change).
    rerender(
      <BrandTopVideos
        initialVideos={stable.topVideos}
        fetchTopVideos={fetcher}
      />,
    );

    // The navigated page survives — the reconcile did NOT reset to page 0.
    expect(getCaption("p1")).toBeInTheDocument();
    expect(queryCaption("p0")).toBeNull();
    expect(screen.getByLabelText("Top videos page")).toHaveTextContent(
      "2–2 of 2",
    );
  });

  // Defect 1 regression (independent-review finding, ported from a standalone
  // repro at repro.test.tsx). The creator-detail pages
  // (app/brand/creators/[id]/page.tsx, app/community/creators/[id]/page.tsx)
  // don't bake any TopVideo-shaped payload server-side — this card does its
  // own mount fetch, so they seed with an empty array and used to pass a
  // fresh `initialVideos={[]}` LITERAL. A literal has a NEW array identity on
  // every parent render; the reconcile effect above is deliberately keyed on
  // identity (see "a same-seed re-render after Next does NOT reset the
  // visible page" above), so it could not tell that repeated `[]` apart from
  // a genuine new parent payload. The traced failure: a brand user clicks
  // Mark Irrelevant / match / unmatch / pay-override on the page → a silent
  // `loadDetail({ silent: true })` resolves and calls `setData` → the parent
  // re-renders → a brand-new `[]` reference reaches this card → the
  // reconcile fires → the already-loaded grid is blanked, the in-flight load
  // is cancelled, and the sort/campaign filter resets, with nothing left to
  // trigger a refetch (the range/sort/campaign effect's deps don't include
  // `initialVideos`). Fixed by both call sites sharing the single
  // `EMPTY_TOP_VIDEOS` reference exported above instead of an inline `[]` —
  // this pins that a SHARED reference reconciles as a same-seed re-render,
  // not a new payload.
  it("a shared EMPTY_TOP_VIDEOS reference survives an unrelated parent re-render (defect 1 regression)", async () => {
    const fetcher = vi.fn<FetchTopVideos>(async () =>
      page([video("hero-loaded")], null, 1),
    );

    const { rerender } = render(
      <BrandTopVideos
        initialVideos={EMPTY_TOP_VIDEOS}
        fetchTopVideos={fetcher}
        scopeLabel="from this creator"
      />,
    );

    // Empty seed always fetches its own page 0 (see the effect's "an EMPTY
    // seed ... still needs a first fetch" comment).
    expect(await findCaption("hero-loaded")).toBeInTheDocument();
    expect(fetcher).toHaveBeenCalledTimes(1);

    // Unrelated parent re-render passing the exact SAME EMPTY_TOP_VIDEOS
    // reference — exactly what a silent matchVersion-triggered reload on the
    // real creator-detail pages now hands down.
    rerender(
      <BrandTopVideos
        initialVideos={EMPTY_TOP_VIDEOS}
        fetchTopVideos={fetcher}
        scopeLabel="from this creator"
      />,
    );

    // The already-loaded grid must survive: no blank, no cancelled load, and
    // no redundant re-fetch beyond the original mount fetch.
    expect(getCaption("hero-loaded")).toBeInTheDocument();
    expect(screen.queryByText("No videos in this range")).not.toBeInTheDocument();
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("documents WHY a fresh `[]` literal must not be used: a brand-new empty array every render DOES blank the grid", async () => {
    // This is the pre-fix shape (the bug repro): each render hands the card a
    // DIFFERENT empty-array identity, exactly like the inline
    // `initialVideos={[]}` literal the two call sites used to pass. The
    // reconcile effect is deliberately identity-based (documented above), so
    // it cannot distinguish this from a genuine new parent payload and blanks
    // the grid. This test pins that CONTRACT (why callers must share one
    // stable reference) rather than asserting a bug — the fix lives at the
    // call sites (EMPTY_TOP_VIDEOS), not in this reconcile behavior.
    const fetcher = vi.fn<FetchTopVideos>(async () =>
      page([video("hero-loaded")], null, 1),
    );

    const { rerender } = render(
      <BrandTopVideos
        initialVideos={[]}
        fetchTopVideos={fetcher}
        scopeLabel="from this creator"
      />,
    );
    expect(await findCaption("hero-loaded")).toBeInTheDocument();

    // Unrelated parent re-render with a BRAND-NEW `[]` literal (new identity).
    rerender(
      <BrandTopVideos
        initialVideos={[]}
        fetchTopVideos={fetcher}
        scopeLabel="from this creator"
      />,
    );

    expect(queryCaption("hero-loaded")).toBeNull();
    expect(
      await screen.findByText("No videos in this range"),
    ).toBeInTheDocument();
  });
});

describe("BrandTopVideos · sort toggle (Views ↓ / Newest ↓)", () => {
  it("renders the segmented sort control with Views active by default, no fetch", () => {
    const fetcher: FetchTopVideos = vi.fn(async () => page([], null, 0));
    render(
      <BrandTopVideos initialVideos={[video("baked-a")]} fetchTopVideos={fetcher} />,
    );
    const group = screen.getByRole("group", { name: "Top videos sort" });
    expect(within(group).getByText("Views ↓")).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(within(group).getByText("Newest ↓")).toHaveAttribute(
      "aria-pressed",
      "false",
    );
    // The default views+all view reuses the baked-in payload — no fetch.
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('selecting "Newest ↓" refetches page 0 with sort: "recent" and REPLACES the grid', async () => {
    const fetcher = vi.fn<FetchTopVideos>(async ({ sort }) =>
      page([video(`${sort}-1`)], null, 1),
    );
    render(
      <BrandTopVideos initialVideos={[video("baked-a")]} fetchTopVideos={fetcher} />,
    );
    fireEvent.click(screen.getByText("Newest ↓"));
    await waitFor(() =>
      expect(fetcher).toHaveBeenCalledWith(
        expect.objectContaining({ sort: "recent", range: "all", offset: 0 }),
      ),
    );
    expect(await findCaption("recent-1")).toBeInTheDocument();
    expect(queryCaption("baked-a")).toBeNull();
  });

  it('switching back to "Views ↓" refetches page 0 with sort: "views"', async () => {
    const fetcher = vi.fn<FetchTopVideos>(async ({ sort }) =>
      page([video(`${sort}-1`)], null, 1),
    );
    render(
      <BrandTopVideos initialVideos={[video("baked-a")]} fetchTopVideos={fetcher} />,
    );
    fireEvent.click(screen.getByText("Newest ↓"));
    expect(await findCaption("recent-1")).toBeInTheDocument();

    fireEvent.click(screen.getByText("Views ↓"));
    await waitFor(() =>
      expect(fetcher).toHaveBeenLastCalledWith(
        expect.objectContaining({ sort: "views", offset: 0 }),
      ),
    );
    expect(await findCaption("views-1")).toBeInTheDocument();
  });

  it("range switches and page navigation both carry the ACTIVE sort", async () => {
    const fetcher = vi.fn<FetchTopVideos>(async ({ offset }) =>
      offset === 0 ? page([video("p0")], 1, 2) : page([video("p1")], null, 2),
    );
    render(
      <BrandTopVideos initialVideos={[video("baked-a")]} fetchTopVideos={fetcher} />,
    );
    fireEvent.click(screen.getByText("Newest ↓"));
    expect(await findCaption("p0")).toBeInTheDocument();

    // Range switch under the recent sort keeps sort: "recent".
    fireEvent.click(screen.getByText("Week"));
    await waitFor(() =>
      expect(fetcher).toHaveBeenLastCalledWith(
        expect.objectContaining({ range: "week", sort: "recent", offset: 0 }),
      ),
    );

    // The pager also keeps the sort (stable pagination per sort).
    fireEvent.click(await screen.findByText("Next"));
    await waitFor(() =>
      expect(fetcher).toHaveBeenLastCalledWith(
        expect.objectContaining({ sort: "recent", offset: 1 }),
      ),
    );
    expect(await findCaption("p1")).toBeInTheDocument();
  });

  it("the sort toggle is DISABLED while the custom range is missing a date (no label drift)", async () => {
    const fetcher = vi.fn<FetchTopVideos>(async ({ sort }) =>
      page([video(`${sort}-1`)], null, 1),
    );
    render(
      <BrandTopVideos initialVideos={[video("baked-a")]} fetchTopVideos={fetcher} />,
    );
    // Custom tab without dates: the refetch effect early-returns, so the sort
    // toggle must be inert — otherwise it flips the "Newest posts" label while
    // the grid keeps the prior range's views ranking.
    fireEvent.click(screen.getByText("Custom"));
    const newest = screen.getByText("Newest ↓");
    expect(newest).toBeDisabled();
    fireEvent.click(newest);
    expect(newest).toHaveAttribute("aria-pressed", "false");
    expect(screen.getByText(/Most-viewed posts/)).toBeInTheDocument();
    expect(fetcher).not.toHaveBeenCalled();

    // Both dates set → fetch fires and the toggle re-enables.
    fireEvent.change(screen.getByLabelText("Custom range start"), {
      target: { value: "2026-01-01" },
    });
    fireEvent.change(screen.getByLabelText("Custom range end"), {
      target: { value: "2026-01-31" },
    });
    await waitFor(() =>
      expect(fetcher).toHaveBeenCalledWith(
        expect.objectContaining({ range: "custom", sort: "views" }),
      ),
    );
    await waitFor(() => expect(screen.getByText("Newest ↓")).toBeEnabled());
  });

  it("a parent seed reconcile resets the sort to the default Views", async () => {
    const fetcher = vi.fn<FetchTopVideos>(async ({ sort }) =>
      page([video(`${sort}-1`)], null, 1),
    );
    const { rerender } = render(
      <BrandTopVideos initialVideos={[video("stale-a")]} fetchTopVideos={fetcher} />,
    );
    fireEvent.click(screen.getByText("Newest ↓"));
    expect(await findCaption("recent-1")).toBeInTheDocument();

    // Parent refetch hands down a NEW seed → card resets to all-time + Views
    // and reuses the seed without fetching.
    fetcher.mockClear();
    rerender(
      <BrandTopVideos initialVideos={[video("fresh-a")]} fetchTopVideos={fetcher} />,
    );
    expect(await findCaption("fresh-a")).toBeInTheDocument();
    expect(
      within(screen.getByRole("group", { name: "Top videos sort" })).getByText(
        "Views ↓",
      ),
    ).toHaveAttribute("aria-pressed", "true");
    expect(fetcher).not.toHaveBeenCalled();
  });
});

describe("BrandTopVideos · controlledRange (creator dashboard page-level selector)", () => {
  it("hides the card's range tabs + custom picker; the sort toggle stays", () => {
    const fetcher: FetchTopVideos = vi.fn(async () => page([], null, 0));
    render(
      <BrandTopVideos
        initialVideos={[video("seed-a")]}
        fetchTopVideos={fetcher}
        controlledRange={{ range: "all" }}
      />,
    );
    expect(
      screen.queryByRole("group", { name: "Top videos range" }),
    ).toBeNull();
    expect(screen.queryByLabelText("Custom range start")).toBeNull();
    expect(
      screen.getByRole("group", { name: "Top videos sort" }),
    ).toBeInTheDocument();
    // Seed reused for the mount window — no fetch.
    expect(getCaption("seed-a")).toBeInTheDocument();
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("reuses the seed at mount even for a NON-all controlled window (URL-restored range)", () => {
    const fetcher: FetchTopVideos = vi.fn(async () => page([], null, 0));
    render(
      <BrandTopVideos
        initialVideos={[video("seed-a")]}
        fetchTopVideos={fetcher}
        controlledRange={{
          range: "custom",
          start: "2026-07-14T12:00:00.000Z",
          end: "2026-07-21T12:00:00.000Z",
        }}
      />,
    );
    // The parent contracts the seed IS page 0 of the window it passed.
    expect(getCaption("seed-a")).toBeInTheDocument();
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("a controlled window CHANGE refetches page 0 with the new bounds and replaces the grid", async () => {
    const fetcher = vi.fn<FetchTopVideos>(async ({ range }) =>
      page([video(`${range}-1`)], null, 1, range),
    );
    // STABLE seed reference across rerenders — the creator page keeps its
    // seed state untouched on a range switch (a new reference would be a
    // reconcile, which resets the card instead).
    const seed = [video("seed-a")];
    const { rerender } = render(
      <BrandTopVideos
        initialVideos={seed}
        fetchTopVideos={fetcher}
        controlledRange={{ range: "all" }}
      />,
    );
    expect(fetcher).not.toHaveBeenCalled();

    // Page-level pill switch → the parent maps it onto a custom window.
    rerender(
      <BrandTopVideos
        initialVideos={seed}
        fetchTopVideos={fetcher}
        controlledRange={{
          range: "custom",
          start: "2026-01-01",
          end: "2026-01-31",
        }}
      />,
    );
    await waitFor(() =>
      expect(fetcher).toHaveBeenCalledWith(
        expect.objectContaining({
          range: "custom",
          start: "2026-01-01",
          end: "2026-01-31",
          offset: 0,
          sort: "views",
        }),
      ),
    );
    expect(await findCaption("custom-1")).toBeInTheDocument();
    expect(queryCaption("seed-a")).toBeNull();
  });

  it("a controlled custom window missing a bound does NOT fetch (keeps the current rows)", () => {
    const fetcher: FetchTopVideos = vi.fn(async () => page([], null, 0));
    const seed = [video("seed-a")];
    const { rerender } = render(
      <BrandTopVideos
        initialVideos={seed}
        fetchTopVideos={fetcher}
        controlledRange={{ range: "all" }}
      />,
    );
    rerender(
      <BrandTopVideos
        initialVideos={seed}
        fetchTopVideos={fetcher}
        controlledRange={{ range: "custom", start: "2026-01-01" }}
      />,
    );
    expect(fetcher).not.toHaveBeenCalled();
    expect(getCaption("seed-a")).toBeInTheDocument();
  });
});

describe("BrandTopVideos · click-throughs to the live post", () => {
  function renderRow(v: TopVideo) {
    const fetcher: FetchTopVideos = vi.fn(async () => page([], null, 0));
    render(<BrandTopVideos initialVideos={[v]} fetchTopVideos={fetcher} />);
    return within(screen.getByLabelText("rank 1").closest("li")!);
  }

  it("links the THUMBNAIL and the PLATFORM CHIP to the Instagram reel (new tab)", () => {
    const row = renderRow(video("ig-post-1"));
    const thumb = row.getByRole("link", {
      name: "Open this post on its platform",
    });
    expect(thumb).toHaveAttribute(
      "href",
      "https://www.instagram.com/reel/ig-post-1/",
    );
    expect(thumb).toHaveAttribute("target", "_blank");
    expect(thumb).toHaveAttribute("rel", "noopener noreferrer");

    const chip = row.getByRole("link", { name: "Open this post on Instagram" });
    expect(chip).toHaveAttribute(
      "href",
      "https://www.instagram.com/reel/ig-post-1/",
    );
    expect(chip).toHaveAttribute("target", "_blank");
    expect(chip).toHaveAttribute("rel", "noopener noreferrer");
  });

  it("a TikTok row links through the @handle video URL", () => {
    const row = renderRow({
      ...video("tt-post-9"),
      platform: "TIKTOK",
      username: "alice_tt",
    });
    expect(
      row.getByRole("link", { name: "Open this post on TikTok" }),
    ).toHaveAttribute(
      "href",
      "https://www.tiktok.com/@alice_tt/video/tt-post-9",
    );
  });

  it("YouTube and Facebook rows link their canonical post URLs", () => {
    const fetcher: FetchTopVideos = vi.fn(async () => page([], null, 0));
    render(
      <BrandTopVideos
        initialVideos={[
          { ...video("yt-id-1", 2), platform: "YOUTUBE" },
          { ...video("fb-id-1", 1), platform: "FACEBOOK" },
        ]}
        fetchTopVideos={fetcher}
      />,
    );
    expect(
      screen.getByRole("link", { name: "Open this post on YouTube" }),
    ).toHaveAttribute("href", "https://youtu.be/yt-id-1");
    expect(
      screen.getByRole("link", { name: "Open this post on Facebook" }),
    ).toHaveAttribute("href", "https://www.facebook.com/reel/fb-id-1");
  });

  it("a TikTok row with NO stored handle renders NON-LINKS (no broken @-less URL)", () => {
    const row = renderRow({
      ...video("tt-legacy"),
      platform: "TIKTOK",
      username: null,
    });
    // Neither the thumbnail nor the platform chip is an anchor…
    expect(row.queryAllByRole("link")).toHaveLength(0);
    // …but the row chrome still renders (platform byline + creator fallback).
    expect(row.getByText("TikTok")).toBeInTheDocument();
    expect(row.getByText("Alice")).toBeInTheDocument();
  });

  it("a stored permalink WINS over construction on the thumbnail and the chip", () => {
    const row = renderRow({
      ...video("18354684430209500"), // numeric Graph id — unconstructible
      permalinkUrl: "https://www.instagram.com/reel/DAbCd123xYz/",
    });
    expect(
      row.getByRole("link", { name: "Open this post on its platform" }),
    ).toHaveAttribute("href", "https://www.instagram.com/reel/DAbCd123xYz/");
    expect(
      row.getByRole("link", { name: "Open this post on Instagram" }),
    ).toHaveAttribute("href", "https://www.instagram.com/reel/DAbCd123xYz/");
  });

  it("numeric IG id with NO permalink: thumbnail + chip are NON-LINKS, never the profile page", () => {
    // Owner: "it should go to the video, not just the platform" — the old
    // behavior sent this exact case to the creator's IG profile.
    const row = renderRow(video("18354684430209500"));
    expect(
      row.queryByRole("link", { name: "Open this post on its platform" }),
    ).toBeNull();
    expect(
      row.queryByRole("link", { name: "Open this post on Instagram" }),
    ).toBeNull();
    // The creator-page destination lives on the @handle instead.
    expect(
      row.getByRole("link", { name: "Open @alice_ig's Instagram profile" }),
    ).toHaveAttribute("href", "https://www.instagram.com/alice_ig/");
  });

  it("the @handle headline links to the creator's platform profile (new tab)", () => {
    const row = renderRow(video("ig-post-1"));
    const handle = row.getByRole("link", {
      name: "Open @alice_ig's Instagram profile",
    });
    expect(handle).toHaveAttribute("href", "https://www.instagram.com/alice_ig/");
    expect(handle).toHaveAttribute("target", "_blank");
    expect(handle).toHaveAttribute("rel", "noopener noreferrer");
    expect(handle).toHaveTextContent("@alice_ig");
    // The post affordances still point at the VIDEO, not the profile.
    expect(
      row.getByRole("link", { name: "Open this post on its platform" }),
    ).toHaveAttribute("href", "https://www.instagram.com/reel/ig-post-1/");
  });
});

describe("ContentSection · community + un-wired brand UNCHANGED", () => {
  it("community variant renders the static grid and NONE of the new controls", () => {
    render(<ContentSection content={content([video("a"), video("b")])} />);
    // Static grid present.
    expect(getCaption("a")).toBeInTheDocument();
    expect(getCaption("b")).toBeInTheDocument();
    // Original community subtitle intact.
    expect(
      screen.getByText("Most-viewed posts across the community"),
    ).toBeInTheDocument();
    // No range tabs / show-more / custom inputs.
    expect(screen.queryByRole("group", { name: "Top videos range" })).toBeNull();
    expect(screen.queryByText("Show more")).toBeNull();
    expect(screen.queryByLabelText("Custom range start")).toBeNull();
  });

  it("brand variant renders NO in-band top-videos card (it lives beside Top Creators on the page)", () => {
    render(<ContentSection content={content([video("a")])} variant="brand" />);
    expect(queryCaption("a")).toBeNull();
    expect(screen.queryByText("Top videos")).toBeNull();
    // Two platform donuts sit in this band (not a combined Views | Videos card).
    expect(screen.getByText("Views by platform")).toBeInTheDocument();
    expect(screen.getByText("Videos by platform")).toBeInTheDocument();
  });
});

describe("per-post view count — never-measured reading", () => {
  const MISSING: ReadonlyArray<number | null | undefined> = [0, null, undefined];

  it("BrandTopVideos ranked row renders a dash, never the digit 0", () => {
    const fetcher: FetchTopVideos = vi.fn(async () => page([], null, 0));
    for (const missing of MISSING) {
      const v = { ...video("unmeasured"), views: missing as unknown as number };
      const { unmount } = render(
        <BrandTopVideos initialVideos={[v]} fetchTopVideos={fetcher} />,
      );
      const row = within(screen.getByLabelText("rank 1").closest("li")!);
      const shown = (row.getByText("views").previousElementSibling?.textContent ?? "").trim();
      expect(shown).toBe(NO_VIEW_READING);
      expect(shown).not.toBe("0");
      expect(shown).not.toMatch(/\d/);
      // Likes keep their own formatter: a zero there is a real reading.
      expect(row.getByText("0 likes")).toBeInTheDocument();
      unmount();
    }
  });

  it("ContentSection community tile renders a dash, never the digit 0", () => {
    for (const missing of MISSING) {
      const v = { ...video("unmeasured"), views: missing as unknown as number };
      const { container, unmount } = render(
        <ContentSection content={content([v])} />,
      );
      expect(getCaption("unmeasured")).toBeInTheDocument();
      const eye = container.querySelector(".lucide-eye");
      expect(eye, "community tile view icon missing").not.toBeNull();
      const shown = (eye!.parentElement?.textContent ?? "").trim();
      expect(shown).toBe(NO_VIEW_READING);
      expect(shown).not.toBe("0");
      expect(shown).not.toMatch(/\d/);
      const heart = container.querySelector(".lucide-heart");
      expect(heart, "community tile likes icon missing").not.toBeNull();
      expect((heart!.parentElement?.textContent ?? "").trim()).toBe("0");
      unmount();
    }
  });
});
