// @vitest-environment jsdom
/**
 * TrendingFormatsSection — the "Trending formats" block on the public
 * Inspiration page (/inspiration). The formats API
 * (GET /api/inspiration/trending-formats) returns the FULL published list
 * (no limit/offset support — see lib/inspiration/trending-formats.ts, which
 * filters in JS after the query), so pagination here is CLIENT-SIDE over the
 * already-fetched list: one fetch on mount/niche-change, then Prev/Next just
 * re-slices in memory (owner 2026-07-21: "a load limit of like five formats
 * and then add pages"; narrowed to FOUR 2026-08-20: "make the load limit of
 * this on the inspo page 4").
 *
 * Pinned:
 *  - Initial render caps at 4 formats even when more are loaded.
 *  - Prev/Next re-slice the SAME in-memory list — no extra fetch — with a
 *    1-based "X–Y of N" indicator, matching the house pager idiom from
 *    BrandTopVideosSection / LatestPostsSection.
 *  - Disabled states at both bounds; no pager at all when everything fits on
 *    one page (≤4 after the recency-window filter).
 *  - Switching the recency window (Week/Month/All) or the niche resets back
 *    to page 1.
 *  - Loading skeleton and error+retry states are unaffected by paging.
 */
import React from "react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { configure, render, screen, fireEvent } from "@testing-library/react";

// Two root causes were found for this file's CI flakes (2026-07-24), both
// fixed rather than papered over with a bigger timeout:
//
// 1. COMPONENT BUG (TrendingFormatsSection.tsx): the page-reset-to-1 logic
//    used to live in a `useEffect(() => setPageIndex(0), [formats,
//    recencyWindow])`. An effect fires in a SEPARATE commit, one render tick
//    after the new list/filter lands — so for one intervening commit the DOM
//    rendered the NEW list sliced at the STALE page index (e.g. switching
//    niche while on page 2 of a 12-item list briefly rendered items 6-8 of
//    the new 8-item list instead of 1-5). That extra effect-scheduling round
//    trip is what let CI's full-suite CPU contention stretch real-clock
//    findBy*/waitFor calls (waiting on the SECOND commit) past even a 10s
//    timeout. Fixed by resetting pageIndex DURING render (React's documented
//    "adjust state when a prop changes" pattern) so the reset lands in the
//    SAME commit as the triggering formats/recencyWindow change — no
//    stale-page flash, no extra commit for a slow scheduler to delay.
//
// 2. TEST DISCIPLINE: plain Prev/Next/tab clicks involve no fetch and no
//    timer — the resulting state update is 100% synchronous, flushed by the
//    time `fireEvent.click(...)` returns. Asserting on that result via
//    `await findByText`/`waitFor` was needlessly making a synchronous update
//    depend on a real-clock polling timeout, which — reproduced locally by
//    looping this file with `--sequence.shuffle` under artificial CPU load
//    (20 busy-loop processes fighting 15 cores), see PR description — can
//    still be exceeded even at 10s under enough contention (the same
//    scheduler-starvation signature CI hit). Those assertions now use plain
//    synchronous `getByText`/`getByLabelText` right after the click: nothing
//    to poll, nothing to time out. `findByText`/`waitFor` stay in place only
//    for assertions genuinely waiting on a fetch (initial mount, niche
//    change), where `asyncUtilTimeout` below is still real headroom.
configure({ asyncUtilTimeout: 10_000 });

// Cached per-tag passthrough — GlassCard/EmptyState use framer-motion, and an
// uncached Proxy mock would hand out a NEW component identity every render,
// remounting the format cards (and their thumbnail state) on every page nav.
vi.mock("framer-motion", () => {
  const cache = new Map<string, unknown>();
  const passthrough = (tag: string) => {
    if (!cache.has(tag)) {
      cache.set(
        tag,
        React.forwardRef((props: Record<string, unknown>, ref: unknown) => {
          const {
            initial: _i,
            animate: _a,
            exit: _e,
            transition: _t,
            whileTap: _wt,
            whileHover: _wh,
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

import { TrendingFormatsSection } from "@/components/inspiration/TrendingFormatsSection";
import type { TrendingFormatCardData } from "@/components/inspiration/TrendingFormatCard";

/** 1 day ago — safely inside every recency window ("week"/"month"/"all"). */
const RECENT_POSTED_AT = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();

/**
 * What the formats API actually returns: the card's data plus the format-level
 * recency stamp (`trendingSince` = lastTrendingAt ?? discoveredAt ?? createdAt,
 * resolved server-side in lib/inspiration/trending-formats.ts). Mirrors
 * `SectionFormat` in the component. Left OPTIONAL here so the existing
 * paging/state suites below keep exercising the payload shape a pre-column
 * deployment would send.
 */
type FormatPayload = TrendingFormatCardData & { trendingSince?: string | null };

function makeFormat(
  id: string,
  postedAt: string | null = RECENT_POSTED_AT,
  trendingSince?: string | null,
): FormatPayload {
  return {
    id,
    ...(trendingSince === undefined ? {} : { trendingSince }),
    name: `Format ${id}`,
    description: `Description for ${id}`,
    currentNicheIds: [],
    experimentalNicheIds: [],
    exampleVideos: [
      {
        id: `${id}-ev1`,
        platform: "INSTAGRAM",
        postUrl: `https://www.instagram.com/p/${id}/`,
        caption: "caption",
        thumbnailUrl: null,
        viewCount: 100,
        postedAt,
      },
    ],
  };
}

/** Mocks `fetch` for both endpoints the section calls: trending-formats + format-rankings,
 *  plus InlineVideoPlayer's own probe route (see InlineVideoPlayer.tsx's module doc) —
 *  resolved straight to "playable" so a clicked example-video tile's player reaches its
 *  working <video> state, exactly like the old synchronous-mount player did. */
function mockFetch(formats: FormatPayload[]) {
  return vi.fn(async (url: string) => {
    if (url.startsWith("/api/inspiration/trending-formats")) {
      return {
        ok: true,
        json: async () => ({ formats }),
      } as Response;
    }
    if (url.startsWith("/api/inspiration/format-rankings")) {
      return {
        ok: true,
        json: async () => ({ rankings: [] }),
      } as Response;
    }
    if (url.startsWith("/api/inspiration/video/") && url.includes("probe=1")) {
      return {
        ok: true,
        json: async () => ({ state: "playable", reason: "mirror" }),
      } as Response;
    }
    throw new Error(`Unexpected fetch: ${url}`);
  });
}

const defaultProps = {
  selectedNiche: null as string | null,
  selectedNicheName: null as string | null,
  nicheNames: {} as Record<string, string>,
};

beforeEach(() => {
  vi.stubGlobal("fetch", mockFetch([]));
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe("TrendingFormatsSection · initial page cap", () => {
  it("renders only the first 4 formats when more than 4 are loaded", async () => {
    const formats = Array.from({ length: 12 }, (_, i) => makeFormat(`f${i}`));
    vi.stubGlobal("fetch", mockFetch(formats));
    render(<TrendingFormatsSection {...defaultProps} />);

    expect(await screen.findByText("Format f0")).toBeInTheDocument();
    expect(screen.getByText("Format f3")).toBeInTheDocument();
    expect(screen.queryByText("Format f4")).toBeNull();
    expect(screen.queryByText("Format f11")).toBeNull();
  });

  it("shows the 1-based 'X–Y of N' indicator and Prev disabled on page 1", async () => {
    const formats = Array.from({ length: 12 }, (_, i) => makeFormat(`f${i}`));
    vi.stubGlobal("fetch", mockFetch(formats));
    render(<TrendingFormatsSection {...defaultProps} />);

    await screen.findByText("Format f0");
    expect(screen.getByLabelText("Trending formats page")).toHaveTextContent(
      "1–4 of 12",
    );
    expect(screen.getByText("Prev")).toBeDisabled();
    expect(screen.getByText("Next")).toBeEnabled();
  });

  it("no pager at all when the loaded list already fits on one page (≤4)", async () => {
    const formats = Array.from({ length: 3 }, (_, i) => makeFormat(`f${i}`));
    vi.stubGlobal("fetch", mockFetch(formats));
    render(<TrendingFormatsSection {...defaultProps} />);

    await screen.findByText("Format f0");
    expect(screen.queryByText("Prev")).toBeNull();
    expect(screen.queryByText("Next")).toBeNull();
    expect(screen.queryByLabelText("Trending formats page")).toBeNull();
  });
});

describe("TrendingFormatsSection · Prev/Next paging (client-side, no refetch)", () => {
  it('"Next" reveals the next 4 formats WITHOUT another fetch', async () => {
    const formats = Array.from({ length: 12 }, (_, i) => makeFormat(`f${i}`));
    const fetcher = mockFetch(formats);
    vi.stubGlobal("fetch", fetcher);
    render(<TrendingFormatsSection {...defaultProps} />);

    await screen.findByText("Format f0");
    const fetchCallsBefore = fetcher.mock.calls.length;

    fireEvent.click(screen.getByText("Next"));

    // Purely synchronous: the click's setPageIndex is flushed by the time
    // fireEvent.click returns (no fetch, no timer on this path), so a plain
    // getBy* is both correct AND immune to any real-clock timeout — unlike
    // findByText/waitFor, it can never fail from CPU contention alone (see
    // file-header comment).
    expect(screen.getByText("Format f4")).toBeInTheDocument();
    expect(screen.getByText("Format f7")).toBeInTheDocument();
    expect(screen.queryByText("Format f0")).toBeNull();
    expect(screen.queryByText("Format f8")).toBeNull();
    expect(screen.getByLabelText("Trending formats page")).toHaveTextContent(
      "5–8 of 12",
    );
    // No new network call — the page was already in memory.
    expect(fetcher.mock.calls.length).toBe(fetchCallsBefore);
  });

  it('a final partial page shows correctly and disables "Next"', async () => {
    const formats = Array.from({ length: 12 }, (_, i) => makeFormat(`f${i}`));
    vi.stubGlobal("fetch", mockFetch(formats));
    render(<TrendingFormatsSection {...defaultProps} />);

    await screen.findByText("Format f0");
    fireEvent.click(screen.getByText("Next"));
    // Synchronous click result — see comment above.
    screen.getByText("Format f4");
    fireEvent.click(screen.getByText("Next"));

    expect(screen.getByText("Format f10")).toBeInTheDocument();
    expect(screen.getByText("Format f11")).toBeInTheDocument();
    expect(screen.getByLabelText("Trending formats page")).toHaveTextContent(
      "9–12 of 12",
    );
    expect(screen.getByText("Next")).toBeDisabled();
    expect(screen.getByText("Prev")).toBeEnabled();
  });

  it('"Prev" steps back one page and re-disables at the first page', async () => {
    const formats = Array.from({ length: 12 }, (_, i) => makeFormat(`f${i}`));
    vi.stubGlobal("fetch", mockFetch(formats));
    render(<TrendingFormatsSection {...defaultProps} />);

    await screen.findByText("Format f0");
    fireEvent.click(screen.getByText("Next"));
    // Synchronous click result — see comment above.
    screen.getByText("Format f4");

    fireEvent.click(screen.getByText("Prev"));
    expect(screen.getByText("Format f0")).toBeInTheDocument();
    expect(screen.queryByText("Format f4")).toBeNull();
    expect(screen.getByLabelText("Trending formats page")).toHaveTextContent(
      "1–4 of 12",
    );
    expect(screen.getByText("Prev")).toBeDisabled();
  });
});

describe("TrendingFormatsSection · paging resets", () => {
  it("switching the recency window (Week/Month/All) resets back to page 1", async () => {
    // All 12 formats carry a recent postedAt so they pass every window filter —
    // only the FILTER changes, not the underlying dataset, isolating the reset
    // behavior from the filter's own logic.
    const formats = Array.from({ length: 12 }, (_, i) => makeFormat(`f${i}`));
    vi.stubGlobal("fetch", mockFetch(formats));
    render(<TrendingFormatsSection {...defaultProps} />);

    await screen.findByText("Format f0");
    fireEvent.click(screen.getByText("Next"));
    // Synchronous click result — see file-header comment.
    screen.getByText("Format f4");
    expect(screen.getByLabelText("Trending formats page")).toHaveTextContent(
      "5–8 of 12",
    );

    // Switch the recency tab — back to page 1 of the (still 12-item) filtered
    // list. The pageIndex reset now happens DURING render (component fix),
    // in the SAME commit as the recencyWindow change, so this click is also
    // synchronous — no waitFor needed, nothing to time out.
    fireEvent.click(screen.getByRole("tab", { name: "Week" }));
    expect(screen.getByLabelText("Trending formats page")).toHaveTextContent(
      "1–4 of 12",
    );
    expect(screen.getByText("Format f0")).toBeInTheDocument();
  });

  it("changing the selected niche (new fetch) resets back to page 1", async () => {
    const pageA = Array.from({ length: 12 }, (_, i) => makeFormat(`a${i}`));
    const pageB = Array.from({ length: 8 }, (_, i) => makeFormat(`b${i}`));
    const fetcher = vi.fn(async (url: string) => {
      if (url.startsWith("/api/inspiration/trending-formats")) {
        const formats = url.includes("nicheId=niche-b") ? pageB : pageA;
        return { ok: true, json: async () => ({ formats }) } as Response;
      }
      return { ok: true, json: async () => ({ rankings: [] }) } as Response;
    });
    vi.stubGlobal("fetch", fetcher);

    const { rerender } = render(<TrendingFormatsSection {...defaultProps} />);
    await screen.findByText("Format a0");
    fireEvent.click(screen.getByText("Next"));
    // Synchronous click result — see file-header comment.
    screen.getByText("Format a4");

    rerender(
      <TrendingFormatsSection
        {...defaultProps}
        selectedNiche="niche-b"
        selectedNicheName="Niche B"
      />,
    );

    // Genuinely async: this rerender kicks off a real fetch for niche-b.
    // Thanks to the component fix, the pageIndex reset lands in the SAME
    // commit as the new formats list (no separate effect round trip), so as
    // soon as "Format b0" is visible the pager text is guaranteed consistent
    // with it — no stale-page flash to race.
    expect(await screen.findByText("Format b0")).toBeInTheDocument();
    expect(screen.getByLabelText("Trending formats page")).toHaveTextContent(
      "1–4 of 8",
    );
  });
});

describe("TrendingFormatsSection · loading/error/empty states unaffected", () => {
  it("shows the skeleton grid before the fetch resolves (no pager)", () => {
    let resolveFetch!: (v: Response) => void;
    vi.stubGlobal(
      "fetch",
      vi.fn(
        () =>
          new Promise<Response>((resolve) => {
            resolveFetch = resolve;
          }),
      ),
    );
    const { container } = render(<TrendingFormatsSection {...defaultProps} />);
    expect(container.querySelector("[aria-hidden]")).not.toBeNull();
    expect(screen.queryByText("Prev")).toBeNull();
    // Resolve to avoid an unhandled-rejection warning after the test ends.
    resolveFetch({ ok: true, json: async () => ({ formats: [] }) } as Response);
  });

  it("shows the error+retry state on a failed fetch (no pager)", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        if (url.startsWith("/api/inspiration/trending-formats")) {
          return { ok: false, json: async () => ({}) } as Response;
        }
        return { ok: true, json: async () => ({ rankings: [] }) } as Response;
      }),
    );
    render(<TrendingFormatsSection {...defaultProps} />);
    expect(
      await screen.findByText("Failed to load trending formats"),
    ).toBeInTheDocument();
    expect(screen.queryByText("Prev")).toBeNull();
  });

  it("shows the empty state when no formats are published (no pager)", async () => {
    vi.stubGlobal("fetch", mockFetch([]));
    render(<TrendingFormatsSection {...defaultProps} />);
    expect(await screen.findByText("No formats published yet")).toBeInTheDocument();
    expect(screen.queryByText("Prev")).toBeNull();
  });
});

describe("TrendingFormatsSection · example-video tile opens the on-RippleUGC preview (owner: never link out)", () => {
  it("clicking an example-video tile opens the preview slide-out with an inline player, not a link to Instagram/TikTok", async () => {
    const formats = [makeFormat("f0")];
    vi.stubGlobal("fetch", mockFetch(formats));
    render(<TrendingFormatsSection {...defaultProps} />);

    await screen.findByText("Format f0");
    // The slide-out isn't mounted with visible content until a tile is
    // clicked.
    expect(screen.queryByTestId("inline-video-player")).toBeNull();

    fireEvent.click(
      screen.getByRole("button", { name: /play example video with/i }),
    );

    const video = await screen.findByTestId("inline-video-player");
    expect(video).toHaveAttribute(
      "src",
      expect.stringContaining(
        "/api/inspiration/video/f0-ev1/play?source=TRENDING_FORMAT_EXAMPLE",
      ),
    );
    // No external navigation affordance anywhere in the section once the
    // preview is open.
    expect(screen.queryByRole("link")).not.toBeInTheDocument();
  });
});

describe("TrendingFormatsSection · Week/Month measure format trendiness, not clip age", () => {
  /** 21 days ago — outside "week", inside "month". Mirrors production's real
   *  newest example-video postedAt on 2026-07-26 (2026-07-05). */
  const STALE_POSTED_AT = new Date(
    Date.now() - 21 * 24 * 60 * 60 * 1000,
  ).toISOString();
  /** 2 days ago — inside "week". */
  const RECENT_TRENDING_SINCE = new Date(
    Date.now() - 2 * 24 * 60 * 60 * 1000,
  ).toISOString();
  /** 60 days ago — outside every finite window. */
  const STALE_TRENDING_SINCE = new Date(
    Date.now() - 60 * 24 * 60 * 60 * 1000,
  ).toISOString();

  it("shows a format confirmed trending this week even when every example clip is old", async () => {
    // THE REPORTED BUG (owner, 2026-07-26: "for trending formats why are there
    // none this week?"). Production had 35 published formats, ZERO example
    // videos posted in the previous 7 days, and a format discovered the day
    // before. The old filter read only clip post dates, so "Week" was empty
    // while discovery was demonstrably working.
    const formats = [makeFormat("fresh", STALE_POSTED_AT, RECENT_TRENDING_SINCE)];
    vi.stubGlobal("fetch", mockFetch(formats));
    render(<TrendingFormatsSection {...defaultProps} />);

    await screen.findByText("Format fresh");

    // Synchronous tab click — no fetch, no timer. See file-header comment.
    fireEvent.click(screen.getByRole("tab", { name: "Week" }));
    expect(screen.getByText("Format fresh")).toBeInTheDocument();
    expect(screen.queryByText("No formats trending this week")).toBeNull();
  });

  it("still admits a format whose stamp is cold but which has a fresh example clip", async () => {
    // The secondary clause is genuinely additive, not legacy cruft: a format
    // that has not re-clustered recently but just picked up a fresh viral
    // exemplar is still trending in the sense a reader cares about.
    const formats = [
      makeFormat("revived", RECENT_POSTED_AT, STALE_TRENDING_SINCE),
    ];
    vi.stubGlobal("fetch", mockFetch(formats));
    render(<TrendingFormatsSection {...defaultProps} />);

    await screen.findByText("Format revived");

    fireEvent.click(screen.getByRole("tab", { name: "Week" }));
    expect(screen.getByText("Format revived")).toBeInTheDocument();
  });

  it("keeps the empty state honest when NEITHER signal is in the window", async () => {
    // Never pad the window with content that isn't trending — a genuinely
    // empty week must still say so.
    const formats = [makeFormat("cold", STALE_POSTED_AT, STALE_TRENDING_SINCE)];
    vi.stubGlobal("fetch", mockFetch(formats));
    render(<TrendingFormatsSection {...defaultProps} />);

    await screen.findByText("Format cold");

    fireEvent.click(screen.getByRole("tab", { name: "Week" }));
    expect(screen.getByText("No formats trending this week")).toBeInTheDocument();
    expect(screen.queryByText("Format cold")).toBeNull();

    // "All" still shows the full playbook — the filter hides, never deletes.
    fireEvent.click(screen.getByRole("tab", { name: "All" }));
    expect(screen.getByText("Format cold")).toBeInTheDocument();
  });

  it("separates the week and month windows on the format stamp alone", async () => {
    // 21 days: outside "week", inside "month" — proves the stamp is read
    // against the same WINDOW_DAYS table the clip clause uses, not hardcoded.
    const formats = [makeFormat("mid", null, STALE_POSTED_AT)];
    vi.stubGlobal("fetch", mockFetch(formats));
    render(<TrendingFormatsSection {...defaultProps} />);

    await screen.findByText("Format mid");

    fireEvent.click(screen.getByRole("tab", { name: "Week" }));
    expect(screen.getByText("No formats trending this week")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("tab", { name: "Month" }));
    expect(screen.getByText("Format mid")).toBeInTheDocument();
  });

  it("falls back to clip recency when the payload carries no stamp at all", async () => {
    // Back-compat: a cached/older API response has no `trendingSince`. The
    // section must not blank the section out — it degrades to the previous
    // example-video behaviour rather than excluding everything.
    const formats = [makeFormat("legacy", RECENT_POSTED_AT)];
    vi.stubGlobal("fetch", mockFetch(formats));
    render(<TrendingFormatsSection {...defaultProps} />);

    await screen.findByText("Format legacy");

    fireEvent.click(screen.getByRole("tab", { name: "Week" }));
    expect(screen.getByText("Format legacy")).toBeInTheDocument();
  });

  it("ignores an unparseable stamp instead of admitting the format", async () => {
    const formats = [makeFormat("garbage", STALE_POSTED_AT, "not-a-date")];
    vi.stubGlobal("fetch", mockFetch(formats));
    render(<TrendingFormatsSection {...defaultProps} />);

    await screen.findByText("Format garbage");

    fireEvent.click(screen.getByRole("tab", { name: "Week" }));
    expect(screen.getByText("No formats trending this week")).toBeInTheDocument();
  });
});

/**
 * Owner pass, 2026-08 (verbatim, over the Trending formats screenshot):
 * "remove mini text" — which on that screenshot is the "PLAYBOOK" eyebrow.
 * The word still appears legitimately in two EMPTY-STATE strings ("No format
 * playbook for X yet", "proven playbooks land here"), so this asserts the
 * eyebrow's exact standalone text rather than the substring.
 */
describe("TrendingFormatsSection · simplified header (owner: remove mini text)", () => {
  it("renders no 'Playbook' eyebrow", async () => {
    vi.stubGlobal("fetch", mockFetch([makeFormat("a")]));
    render(<TrendingFormatsSection {...defaultProps} />);
    await screen.findByText("Format a");
    expect(screen.queryByText("Playbook")).toBeNull();
  });

  /**
   * ⛔ 2026-08-31: HE DID ASK, and this assertion is inverted rather than
   * deleted. The owner sent one screenshot per section captioned *"remove
   * this subtext"* / *"same with this"*. The title stays and now carries the
   * section on its own; the sentence must not grow back.
   */
  it("renders the title, and NOT the supporting line under it", async () => {
    vi.stubGlobal("fetch", mockFetch([makeFormat("a")]));
    const { container } = render(<TrendingFormatsSection {...defaultProps} />);
    await screen.findByText("Format a");
    expect(container.textContent).toContain("Trending");
    expect(container.textContent).not.toContain(
      "Content formats and hooks that are working right now",
    );
  });
});
