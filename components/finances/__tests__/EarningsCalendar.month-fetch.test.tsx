// @vitest-environment jsdom
/**
 * Owner, 2026-10-19: "when I click arrows for months it refreshes all the
 * component ... it needs to just go to the next month". The card stays
 * mounted: the label moves at once and the grid is the NEW month's frame at
 * once with placeholders in every figure (owner, 2026-10-20: never month A's
 * figures under month B's label), loaded months come from cache, neighbours
 * are prefetched, a stale answer never paints over the selected month, the
 * grid is always six weeks (no height change), and a failed month is said
 * inside its own grid frame while the pager keeps working.
 */
import React from "react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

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
  return {
    AnimatePresence: ({ children }: { children: React.ReactNode }) => children,
    motion: new Proxy({}, { get: (_t, tag: string) => passthrough(tag) }),
  };
});

import { EarningsCalendar } from "@/components/finances/EarningsCalendar";
import { localMonthRange } from "@/lib/finances/earnings-calendar";

function json(body: unknown) {
  return {
    ok: true,
    json: async () => body,
  };
}

function payload(thisMonth: number, dealName: string) {
  return {
    earnings: [
      {
        campaignId: "deal-1",
        campaignName: dealName,
        description: "hook take",
        postedAt: "2026-08-03T14:00:00",
        totalViews: 412,
        basePay: 0,
        bonus: 0,
        totalEarned: thisMonth,
        tier: null,
        excluded: false,
      },
    ],
    campaignEarnings: [
      { campaignId: "deal-1", campaignName: dealName, bonusDelta: 0, totalEarned: thisMonth },
    ],
    summary: { totalEarned: thisMonth, avgPerVideo: thisMonth },
  };
}

const startOf = (m: string) => localMonthRange(m).start.toISOString();

/** The month reads (not the loss or projection reads) whose start is month `m`. */
function monthReads(fetchMock: ReturnType<typeof vi.fn>, m: string) {
  return fetchMock.mock.calls
    .map(([u]) => new URL(String(u), "http://localhost"))
    .filter(
      (u) =>
        !u.searchParams.has("lossRates") &&
        !u.searchParams.has("projGranularity") &&
        u.searchParams.get("start") === startOf(m),
    );
}

function deferred() {
  let resolve: (value: unknown) => void = () => undefined;
  const promise = new Promise((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

describe("EarningsCalendar month navigation", () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-08-25T18:00:00"));
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  /** Month reads by start; anything else (loss reads, other months) gets August. */
  function route(byMonth: Record<string, () => Promise<unknown>>) {
    fetchMock.mockImplementation((input: RequestInfo | URL) => {
      const url = new URL(String(input), "http://localhost");
      if (!url.searchParams.has("lossRates")) {
        for (const [m, fn] of Object.entries(byMonth)) {
          if (url.searchParams.get("start") === startOf(m)) return fn();
        }
      }
      return Promise.resolve(json(payload(99, "August Deal")));
    });
  }

  it("first load still shows the full loader", () => {
    fetchMock.mockImplementation(() => new Promise(() => undefined));
    render(<EarningsCalendar />);
    expect(screen.getByLabelText("Loading earnings calendar")).toBeTruthy();
  });

  it("draws the new month's frame at once, placeholders in every figure, no old figures", async () => {
    const july = deferred();
    route({ "2026-07": () => july.promise.then((b) => json(b)) });

    render(<EarningsCalendar />);
    await waitFor(() => expect(screen.getAllByText("$99.00").length).toBeGreaterThan(0));
    const sidePanel = screen.getByTestId("calendar-side-panel");
    const statRow = screen.getByTestId("calendar-stat-row");
    const grid = screen.getByRole("grid");
    expect(grid.children).toHaveLength(42);

    fireEvent.click(screen.getByRole("button", { name: "Previous month" }));

    // Label moves at once; nothing is swapped for a loader.
    expect(screen.getByText("Jul 2026")).toBeTruthy();
    expect(screen.queryByLabelText("Loading earnings calendar")).toBeNull();
    expect(screen.getByRole("grid")).toBe(grid);
    expect(screen.getByTestId("calendar-side-panel")).toBe(sidePanel);
    expect(screen.getByTestId("calendar-stat-row")).toBe(statRow);
    expect(grid.getAttribute("aria-busy")).toBe("true");
    // July's day layout, now: Jul 1 2026 is a Wednesday (3 leading blanks),
    // 31 days, and still six weeks of cells.
    const days = screen.getAllByRole("gridcell");
    expect(days).toHaveLength(31);
    expect(days[0].getAttribute("aria-label")).toMatch(/^2026-07-01/);
    expect(Array.from(grid.children).indexOf(days[0])).toBe(3);
    expect(grid.children).toHaveLength(42);
    // No August figure anywhere under the July label; every figure waits.
    expect(screen.queryByText("$99.00")).toBeNull();
    expect(screen.queryByText("August Deal")).toBeNull();
    expect(within(grid).getAllByTestId("figure-pending")).toHaveLength(31);
    expect(within(sidePanel).getAllByTestId("figure-pending").length).toBeGreaterThan(0);
    // Four values plus the Best day / Best week date hints.
    expect(within(statRow).getAllByTestId("figure-pending").length).toBe(6);

    await act(async () => {
      july.resolve(payload(12, "July Deal"));
    });
    await waitFor(() => expect(screen.getAllByText("$12.00").length).toBeGreaterThan(0));
    expect(screen.queryByText("$99.00")).toBeNull();
    expect(screen.getByRole("grid")).toBe(grid);
    expect(grid.getAttribute("aria-busy")).toBeNull();
    expect(screen.queryAllByTestId("figure-pending")).toHaveLength(0);
  });

  it("keeps six weeks of cells in a four-week month (no height change)", async () => {
    vi.setSystemTime(new Date("2026-03-10T18:00:00"));
    route({});
    render(<EarningsCalendar />);
    await waitFor(() => expect(screen.getByText("Mar 2026")).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: "Previous month" }));
    // Feb 2026: starts on a Sunday, 28 days, four rows of days.
    expect(screen.getByText("Feb 2026")).toBeTruthy();
    expect(screen.getAllByRole("gridcell")).toHaveLength(28);
    expect(screen.getByRole("grid").children).toHaveLength(42);
  });

  it("returns to a loaded month instantly, with no request", async () => {
    route({ "2026-07": () => Promise.resolve(json(payload(12, "July Deal"))) });

    render(<EarningsCalendar />);
    await waitFor(() => expect(screen.getByText("Aug 2026")).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: "Previous month" }));
    await waitFor(() => expect(screen.getAllByText("$12.00").length).toBeGreaterThan(0));

    const augustReads = monthReads(fetchMock, "2026-08").length;
    fireEvent.click(screen.getByRole("button", { name: "Next month" }));
    // Synchronous: no waitFor, no busy grid.
    expect(screen.getByText("Aug 2026")).toBeTruthy();
    expect(screen.getAllByText("$99.00").length).toBeGreaterThan(0);
    expect(screen.getByRole("grid").getAttribute("aria-busy")).toBeNull();
    expect(monthReads(fetchMock, "2026-08").length).toBe(augustReads);
    expect(augustReads).toBe(1);
  });

  it("prefetches the previous month after a month loads, never a future one", async () => {
    route({});
    render(<EarningsCalendar />);
    await waitFor(() => expect(screen.getByText("Aug 2026")).toBeTruthy());
    // No "not yet" assertion here: the prefetch runs on a 200ms idle timer, so a
    // loaded machine can fire it before the next line runs (a timing race).
    await waitFor(() => expect(monthReads(fetchMock, "2026-07").length).toBe(1));
    expect(monthReads(fetchMock, "2026-09").length).toBe(0);
  });

  it("never lets a slow answer for an older month replace the selected month", async () => {
    const july = deferred();
    route({
      "2026-07": () => july.promise.then((b) => json(b)),
      "2026-06": () => Promise.resolve(json(payload(7, "June Deal"))),
    });

    render(<EarningsCalendar />);
    await waitFor(() => expect(screen.getByText("Aug 2026")).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: "Previous month" }));
    fireEvent.click(screen.getByRole("button", { name: "Previous month" }));
    expect(screen.getByText("Jun 2026")).toBeTruthy();
    await waitFor(() => expect(screen.getAllByText("$7.00").length).toBeGreaterThan(0));

    await act(async () => {
      july.resolve(payload(12, "July Deal"));
    });
    expect(screen.getByText("Jun 2026")).toBeTruthy();
    expect(screen.getAllByText("$7.00").length).toBeGreaterThan(0);
    expect(screen.queryByText("$12.00")).toBeNull();
  });

  it("says a failed month inside the grid, without the old figures, and the arrows still work", async () => {
    route({
      "2026-07": () => Promise.resolve({ ok: false, json: async () => ({ error: "nope" }) }),
    });

    render(<EarningsCalendar />);
    await waitFor(() => expect(screen.getByText("Aug 2026")).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: "Previous month" }));

    await waitFor(() =>
      expect(screen.getByRole("alert").textContent).toMatch(/Failed to load calendar/),
    );
    expect(screen.getByText("Jul 2026")).toBeTruthy();
    expect(screen.getByRole("grid")).toBeTruthy();
    expect(screen.queryByText("$99.00")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Next month" }));
    expect(screen.getByText("Aug 2026")).toBeTruthy();
    expect(screen.getAllByText("$99.00").length).toBeGreaterThan(0);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  /** Loss reads carry one 1-a-day deal, so every month has a Money Lost figure. */
  function lossBody() {
    return {
      earnings: [],
      contentRows: [],
      dealTargets: [
        { campaignId: "deal-1", dailyVideos: 1, createdAt: "2026-01-01T09:00:00", archivedAt: null },
      ],
      platformAvgPerVideo: 5,
    };
  }
  const isLoss = (input: RequestInfo | URL) =>
    new URL(String(input), "http://localhost").searchParams.has("lossRates");

  it("holds the Lost row in place, labelled for the new month, with a placeholder until it lands", async () => {
    const july = deferred();
    fetchMock.mockImplementation((input: RequestInfo | URL) => {
      const url = new URL(String(input), "http://localhost");
      if (isLoss(input)) return Promise.resolve(json(lossBody()));
      if (url.searchParams.get("start") === startOf("2026-07")) return july.promise.then((b) => json(b));
      return Promise.resolve(json(payload(99, "August Deal")));
    });
    render(<EarningsCalendar />);
    // Aug 1-24 completed, one $5 miss each.
    await waitFor(() =>
      expect(screen.getByText("Lost this month").parentElement?.textContent).toBe(
        "Lost this month-$120.00",
      ),
    );

    fireEvent.click(screen.getByRole("button", { name: "Previous month" }));
    const row = screen.getByText("Lost in Jul 2026").parentElement as HTMLElement;
    expect(within(row).getByTestId("figure-pending")).toBeTruthy();
    expect(row.textContent).toBe("Lost in Jul 2026");
    expect(screen.queryByText("Lost this month")).toBeNull();

    await act(async () => {
      july.resolve(payload(12, "July Deal"));
    });
    await waitFor(() =>
      expect(screen.getByText("Lost in Jul 2026").parentElement?.textContent).toBe(
        "Lost in Jul 2026-$155.00",
      ),
    );
  });

  it("marks the side panel and stat row busy and drops today's nudge on a past month", async () => {
    const july = deferred();
    fetchMock.mockImplementation((input: RequestInfo | URL) => {
      const url = new URL(String(input), "http://localhost");
      if (isLoss(input)) return Promise.resolve(json(lossBody()));
      if (url.searchParams.get("start") === startOf("2026-07")) return july.promise.then((b) => json(b));
      return Promise.resolve(json(payload(99, "August Deal")));
    });
    render(<EarningsCalendar />);
    await waitFor(() => expect(screen.getByTestId("loss-nudge")).toBeTruthy());
    const nudge = screen.getByTestId("loss-nudge");
    expect(nudge.getAttribute("aria-hidden")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Previous month" }));
    expect(screen.getByText("Published today").closest("[aria-busy='true']")).toBeTruthy();
    expect(screen.getByText("Best day").closest("[aria-busy='true']")).toBeTruthy();
    // Today's nudge belongs to today's month only: gone on a past month.
    expect(nudge.isConnected).toBe(false);
    expect(screen.queryByTestId("loss-nudge")).toBeNull();
    // The pager itself is never dimmed.
    expect(screen.getByText("Jul 2026").closest("[aria-busy='true']")).toBeNull();
  });

  it("re-reads the shown month when the parent's data changes, old figures kept on screen", async () => {
    let august = 99;
    const next = deferred();
    fetchMock.mockImplementation((input: RequestInfo | URL) => {
      if (isLoss(input)) return Promise.resolve(json(lossBody()));
      const url = new URL(String(input), "http://localhost");
      if (url.searchParams.get("start") === startOf("2026-08") && august !== 99) {
        return next.promise.then((b) => json(b));
      }
      return Promise.resolve(json(payload(99, "August Deal")));
    });
    const { rerender } = render(<EarningsCalendar revision={{ v: 1 }} />);
    await waitFor(() => expect(screen.getAllByText("$99.00").length).toBeGreaterThan(0));
    expect(monthReads(fetchMock, "2026-08").length).toBe(1);

    august = 140;
    rerender(<EarningsCalendar revision={{ v: 2 }} />);
    await act(async () => {
      await Promise.resolve();
    });
    expect(monthReads(fetchMock, "2026-08").length).toBe(2);
    // Stale on screen, no loader, no placeholders while it revalidates.
    expect(screen.getAllByText("$99.00").length).toBeGreaterThan(0);
    expect(screen.queryByLabelText("Loading earnings calendar")).toBeNull();
    expect(screen.queryAllByTestId("figure-pending")).toHaveLength(0);

    await act(async () => {
      next.resolve(payload(140, "August Deal"));
    });
    await waitFor(() => expect(screen.getAllByText("$140.00").length).toBeGreaterThan(0));
  });

  it("reuses the month's loss read across a deal switch", async () => {
    fetchMock.mockImplementation((input: RequestInfo | URL) =>
      Promise.resolve(json(isLoss(input) ? lossBody() : payload(99, "August Deal"))),
    );
    const { rerender } = render(<EarningsCalendar campaignId="deal-1" />);
    await waitFor(() => expect(screen.getByText("Aug 2026")).toBeTruthy());
    const augustLoss = () =>
      fetchMock.mock.calls.filter(
        ([u]) => isLoss(u) && new URL(String(u), "http://localhost").searchParams.get("end") ===
          localMonthRange("2026-08").end.toISOString(),
      ).length;
    expect(augustLoss()).toBe(1);

    rerender(<EarningsCalendar campaignId="deal-2" />);
    await waitFor(() =>
      expect(
        fetchMock.mock.calls.some(([u]) =>
          String(u).includes("campaignId=deal-2"),
        ),
      ).toBe(true),
    );
    expect(augustLoss()).toBe(1);
  });

  it("aborts the read for a month the pager has already left", async () => {
    const signals: Record<string, AbortSignal | undefined> = {};
    fetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input), "http://localhost");
      if (!isLoss(input) && url.searchParams.get("start") === startOf("2026-07")) {
        signals.july = init?.signal ?? undefined;
        return new Promise(() => undefined);
      }
      if (!isLoss(input) && url.searchParams.get("start") === startOf("2026-06")) {
        return Promise.resolve(json(payload(7, "June Deal")));
      }
      return Promise.resolve(json(payload(99, "August Deal")));
    });
    render(<EarningsCalendar />);
    await waitFor(() => expect(screen.getByText("Aug 2026")).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: "Previous month" }));
    expect(signals.july?.aborted).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Previous month" }));
    expect(signals.july?.aborted).toBe(true);
    await waitFor(() => expect(screen.getAllByText("$7.00").length).toBeGreaterThan(0));
  });
});
