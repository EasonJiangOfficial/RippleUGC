// @vitest-environment jsdom
/**
 * Component tests for PostingCalendarSection (the brand dashboard's
 * month-by-month posting-calendar browser).
 *
 * Covers:
 *   - fetches the CURRENT UTC month on mount and renders the grid + title block
 *   - ‹ prev / next › navigation refetches the right month and CLAMPS to
 *     [firstActivityMonth, current month] (buttons disable at the edges)
 *   - footer stats render from the API payload
 *   - an empty month (zero-seeded days) renders the full grid — never blank
 *   - fetch failure shows an error + Retry, and Retry refetches
 *
 * `fetch` is mocked per-month; real component logic (nav state, clamping,
 * request wiring) runs. Date-dependent expectations derive from
 * `currentUtcMonthKey()` so the suite never goes stale.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  render,
  screen,
  fireEvent,
  waitFor,
  cleanup,
} from "@testing-library/react";
import { PostingCalendarSection } from "@/app/brand/dashboard/PostingCalendarSection";
import {
  currentUtcMonthKey,
  daysInUtcMonth,
  formatMonthHeading,
  prevMonthKey,
  type MonthCalendarData,
} from "@/lib/brand/posting-calendar";

const CURRENT = currentUtcMonthKey();
const PREV = prevMonthKey(CURRENT);

/** A full zero-seeded API payload for `month` with optional overrides. */
function monthBody(
  month: string,
  over: Partial<MonthCalendarData> = {},
): MonthCalendarData {
  const size = daysInUtcMonth(month);
  return {
    month,
    days: Array.from({ length: size }, (_, i) => ({
      date: `${month}-${String(i + 1).padStart(2, "0")}`,
      count: 0,
    })),
    firstActivityMonth: PREV,
    stats: { activeDays: 0, totalPosts: 0, peakDay: 0 },
    ...over,
  };
}

/** fetch mock answering each `?month=` request with a generated payload. */
function mockMonthFetch(over: (month: string) => Partial<MonthCalendarData>) {
  return vi.fn().mockImplementation(async (url: string) => {
    const month = new URL(url, "http://localhost").searchParams.get("month")!;
    return {
      ok: true,
      json: async () => monthBody(month, over(month)),
    } as Response;
  });
}

beforeEach(() => {
  vi.clearAllMocks();
});
afterEach(cleanup);

describe("PostingCalendarSection — initial load", () => {
  it("fetches the current UTC month and renders the title block + grid", async () => {
    const fetchMock = mockMonthFetch(() => ({}));
    vi.stubGlobal("fetch", fetchMock);
    render(<PostingCalendarSection />);

    // ONE title line — the subtitle used to repeat the ChartCard's own
    // "Month-by-month · all tracked history" subtitle and was dropped as
    // part of the calendar-compaction pass (owner: "does not have to be
    // that big").
    expect(screen.getByText("All Creators Videos Calendar")).toBeTruthy();

    await waitFor(() =>
      expect(screen.getByText(formatMonthHeading(CURRENT))).toBeTruthy(),
    );
    expect(fetchMock.mock.calls[0][0]).toBe(
      `/api/brand/posting-calendar?month=${CURRENT}`,
    );
    expect(screen.getAllByRole("gridcell")).toHaveLength(
      daysInUtcMonth(CURRENT),
    );
  });

  it("a `title` override reframes the heading (creator dashboard: 'Your Videos Calendar') with identical wiring", async () => {
    const fetchMock = mockMonthFetch(() => ({}));
    vi.stubGlobal("fetch", fetchMock);
    render(
      <PostingCalendarSection
        endpoint="/api/dashboard/posting-calendar"
        title="Your Videos Calendar"
      />,
    );

    expect(screen.getByText("Your Videos Calendar")).toBeTruthy();
    expect(screen.queryByText("All Creators Videos Calendar")).toBeNull();
    await waitFor(() =>
      expect(fetchMock.mock.calls[0][0]).toBe(
        `/api/dashboard/posting-calendar?month=${CURRENT}`,
      ),
    );
  });

  it("renders an empty month as a full all-zero grid (never blank)", async () => {
    vi.stubGlobal("fetch", mockMonthFetch(() => ({})));
    render(<PostingCalendarSection />);
    await waitFor(() =>
      expect(screen.getAllByRole("gridcell")).toHaveLength(
        daysInUtcMonth(CURRENT),
      ),
    );
    expect(
      screen
        .getAllByRole("gridcell")
        .every((c) => c.getAttribute("data-count") === "0"),
    ).toBe(true);
    expect(
      screen.getByText(`0 / ${daysInUtcMonth(CURRENT)} days`),
    ).toBeTruthy();
  });

  it("renders the footer stats from the API payload", async () => {
    vi.stubGlobal(
      "fetch",
      mockMonthFetch(() => ({
        stats: { activeDays: 8, totalPosts: 42, peakDay: 6 },
      })),
    );
    render(<PostingCalendarSection />);
    await waitFor(() =>
      expect(
        screen.getByText(`8 / ${daysInUtcMonth(CURRENT)} days`),
      ).toBeTruthy(),
    );
    expect(screen.getByText("42 posts")).toBeTruthy();
    expect(screen.getByText("6 posts")).toBeTruthy();
  });
});

describe("PostingCalendarSection — month navigation & clamping", () => {
  it("next › is disabled on the current month; ‹ prev steps back and refetches", async () => {
    const fetchMock = mockMonthFetch(() => ({}));
    vi.stubGlobal("fetch", fetchMock);
    render(<PostingCalendarSection />);
    await waitFor(() =>
      expect(screen.getByText(formatMonthHeading(CURRENT))).toBeTruthy(),
    );

    // Ceiling clamp: can't browse into the future.
    expect(screen.getByRole("button", { name: "Next month" })).toBeDisabled();

    // History exists one month back → prev enabled; clicking refetches it.
    const prev = screen.getByRole("button", { name: "Previous month" });
    expect(prev).not.toBeDisabled();
    fireEvent.click(prev);
    await waitFor(() =>
      expect(screen.getByText(formatMonthHeading(PREV))).toBeTruthy(),
    );
    expect(fetchMock.mock.calls.at(-1)?.[0]).toBe(
      `/api/brand/posting-calendar?month=${PREV}`,
    );
  });

  it("‹ prev is disabled once the first-activity month is displayed (floor clamp)", async () => {
    vi.stubGlobal("fetch", mockMonthFetch(() => ({})));
    render(<PostingCalendarSection />);
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: "Previous month" }),
      ).not.toBeDisabled(),
    );

    fireEvent.click(screen.getByRole("button", { name: "Previous month" }));
    await waitFor(() =>
      expect(screen.getByText(formatMonthHeading(PREV))).toBeTruthy(),
    );
    // Now ON firstActivityMonth — no nav before the org's tracked history.
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: "Previous month" }),
      ).toBeDisabled(),
    );
    // …and next › re-enables to walk forward again.
    expect(
      screen.getByRole("button", { name: "Next month" }),
    ).not.toBeDisabled();
  });

  it("‹ prev stays disabled when the org has no tracked history at all", async () => {
    vi.stubGlobal(
      "fetch",
      mockMonthFetch(() => ({ firstActivityMonth: null })),
    );
    render(<PostingCalendarSection />);
    await waitFor(() =>
      expect(screen.getByText(formatMonthHeading(CURRENT))).toBeTruthy(),
    );
    expect(
      screen.getByRole("button", { name: "Previous month" }),
    ).toBeDisabled();
    expect(screen.getByRole("button", { name: "Next month" })).toBeDisabled();
  });
});

describe("PostingCalendarSection — error & retry", () => {
  it("a failed month NAVIGATION keeps the shown month's grid + inline retry banner", async () => {
    // First request for PREV fails; everything else (incl. the retry) succeeds.
    let failedPrevOnce = false;
    const fetchMock = vi.fn().mockImplementation(async (url: string) => {
      const month = new URL(String(url), "http://localhost").searchParams.get(
        "month",
      )!;
      if (month === PREV && !failedPrevOnce) {
        failedPrevOnce = true;
        return {
          ok: false,
          json: async () => ({ error: "Month unavailable" }),
        } as Response;
      }
      return { ok: true, json: async () => monthBody(month) } as Response;
    });
    vi.stubGlobal("fetch", fetchMock);

    render(<PostingCalendarSection />);
    await waitFor(() =>
      expect(screen.getByText(formatMonthHeading(CURRENT))).toBeTruthy(),
    );

    fireEvent.click(screen.getByRole("button", { name: "Previous month" }));
    // The failure surfaces INLINE — the current month's grid stays visible
    // (never swapped for a full error panel), naming the month that failed.
    const banner = await screen.findByRole("alert");
    expect(banner.textContent).toContain(formatMonthHeading(PREV));
    expect(banner.textContent).toContain("Month unavailable");
    expect(screen.getByText(formatMonthHeading(CURRENT))).toBeTruthy();
    expect(screen.getAllByRole("gridcell")).toHaveLength(
      daysInUtcMonth(CURRENT),
    );

    // `month` rolled back to the shown month, so ‹ prev is still enabled and
    // the banner's Retry re-attempts the failed month — succeeding this time.
    fireEvent.click(screen.getByRole("button", { name: /Retry/i }));
    await waitFor(() =>
      expect(screen.getByText(formatMonthHeading(PREV))).toBeTruthy(),
    );
    expect(screen.queryByRole("alert")).toBeNull();
    expect(fetchMock.mock.calls.at(-1)?.[0]).toBe(
      `/api/brand/posting-calendar?month=${PREV}`,
    );
  });

  it("shows the error state, then Retry refetches and renders the grid", async () => {
    const good = mockMonthFetch(() => ({}));
    const fetchMock = vi
      .fn()
      // First load fails…
      .mockResolvedValueOnce({
        ok: false,
        json: async () => ({ error: "Calendar unavailable" }),
      } as Response)
      // …Retry succeeds.
      .mockImplementation(good);
    vi.stubGlobal("fetch", fetchMock);

    render(<PostingCalendarSection />);
    await waitFor(() =>
      expect(screen.getByText("Calendar unavailable")).toBeTruthy(),
    );
    expect(screen.queryAllByRole("gridcell")).toHaveLength(0);

    fireEvent.click(screen.getByRole("button", { name: /Retry/i }));
    await waitFor(() =>
      expect(screen.getAllByRole("gridcell")).toHaveLength(
        daysInUtcMonth(CURRENT),
      ),
    );
    expect(screen.queryByText("Calendar unavailable")).toBeNull();
  });
});
