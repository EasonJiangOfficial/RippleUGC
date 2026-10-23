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

/** The month reads (they carry the projection; not the loss reads) whose start is month `m`. */
function monthReads(fetchMock: ReturnType<typeof vi.fn>, m: string) {
  return fetchMock.mock.calls
    .map(([u]) => new URL(String(u), "http://localhost"))
    .filter(
      (u) =>
        !u.searchParams.has("lossRates") &&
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
    // Aug 2026 starts on a Saturday: six weeks.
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
    // 31 days, five weeks (no blank sixth row), stretched to the same height.
    const days = screen.getAllByRole("gridcell");
    expect(days).toHaveLength(31);
    expect(days[0].getAttribute("aria-label")).toMatch(/^2026-07-01/);
    expect(Array.from(grid.children).indexOf(days[0])).toBe(3);
    expect(grid.children).toHaveLength(35);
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

  it("draws only the month's own weeks, stretched to one fixed height (no blank row, no height change)", async () => {
    vi.setSystemTime(new Date("2026-03-10T18:00:00"));
    route({});
    render(<EarningsCalendar />);
    await waitFor(() => expect(screen.getByText("Mar 2026")).toBeTruthy());
    const grid = screen.getByRole("grid");
    // Mar 2026: starts on a Sunday, 31 days, five weeks.
    expect(grid.children).toHaveLength(35);
    expect(grid.style.gridTemplateRows).toBe("repeat(5, 1fr)");
    const height = grid.style.minHeight;
    expect(height).toBe("462px");
    fireEvent.click(screen.getByRole("button", { name: "Previous month" }));
    // Feb 2026: starts on a Sunday, 28 days, four rows of days and no pads.
    expect(screen.getByText("Feb 2026")).toBeTruthy();
    expect(screen.getAllByRole("gridcell")).toHaveLength(28);
    expect(grid.children).toHaveLength(28);
    expect(grid.style.gridTemplateRows).toBe("repeat(4, 1fr)");
    expect(grid.style.minHeight).toBe(height);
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

  // Review F7 (2026-10-20, round 3): the old figures are PRE-EDIT, so the
  // re-read draws the month as pending (placeholders), never the stale
  // numbers with no busy state. Still no full-card loader.
  it("re-reads the shown month when the parent's data changes, pending (not stale) until it lands", async () => {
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
    // Pre-edit figures are not shown; placeholders mark it busy; no loader.
    expect(screen.queryAllByText("$99.00")).toHaveLength(0);
    expect(screen.queryByLabelText("Loading earnings calendar")).toBeNull();
    expect(screen.queryAllByTestId("figure-pending").length).toBeGreaterThan(0);
    expect(screen.getByTestId("calendar-stat-row").getAttribute("aria-busy")).toBe("true");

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

  // ═══ Failure paths (review findings, 2026-10-20) ═══════════════════════
  const fail = () => Promise.resolve({ ok: false, json: async () => ({ error: "nope" }) });

  it("a failed re-read of a cached month shows its error frame, never the full loader", async () => {
    let failAugust = false;
    fetchMock.mockImplementation((input: RequestInfo | URL) => {
      const url = new URL(String(input), "http://localhost");
      if (
        failAugust &&
        !url.searchParams.has("lossRates") &&
        url.searchParams.get("start") === startOf("2026-08")
      ) {
        return fail();
      }
      return Promise.resolve(json(payload(99, "August Deal")));
    });
    const { rerender } = render(<EarningsCalendar revision={{ v: 1 }} />);
    await waitFor(() => expect(screen.getAllByText("$99.00").length).toBeGreaterThan(0));
    failAugust = true;
    rerender(<EarningsCalendar revision={{ v: 2 }} />);
    await waitFor(() => expect(screen.getByRole("alert")).toBeTruthy());
    expect(screen.queryByLabelText("Loading earnings calendar")).toBeNull();
    expect(screen.getByRole("button", { name: "Previous month" })).toBeTruthy();
    expect(screen.queryByText("$99.00")).toBeNull();
  });

  it("a failed month invents no figure: every side-panel and stat-row value is a dash", async () => {
    route({ "2026-08": fail });
    render(<EarningsCalendar />);
    await waitFor(() => expect(screen.getByRole("alert")).toBeTruthy());
    const panel = screen.getByTestId("calendar-side-panel");
    const row = screen.getByTestId("calendar-stat-row");
    for (const el of [panel, row]) {
      expect(el.textContent).not.toMatch(/\$0\.00|No paid day yet|No deal earnings|No 7-day stretch/);
    }
    expect(screen.getByText("Published today").nextElementSibling?.textContent).toBe("—");
    expect(screen.getByText("Avg / video").nextElementSibling?.textContent).toBe("—");
    for (const label of ["Best day", "Best week", "Projected income", "Income earned so far"]) {
      expect(screen.getByText(label).nextElementSibling?.textContent).toBe("—");
    }
  });

  it("after a failed first month, an arrow keeps the card (and focus) while the next month loads", async () => {
    const july = deferred();
    route({ "2026-08": fail, "2026-07": () => july.promise.then((b) => json(b)) });
    render(<EarningsCalendar />);
    await waitFor(() => expect(screen.getByRole("alert")).toBeTruthy());
    const prev = screen.getByRole("button", { name: "Previous month" });
    prev.focus();
    fireEvent.click(prev);
    expect(screen.getByText("Jul 2026")).toBeTruthy();
    expect(screen.queryByLabelText("Loading earnings calendar")).toBeNull();
    expect(prev.isConnected).toBe(true);
    expect(document.activeElement).toBe(prev);
    await act(async () => {
      july.resolve(payload(12, "July Deal"));
    });
    await waitFor(() => expect(screen.getAllByText("$12.00").length).toBeGreaterThan(0));
  });

  it("unmounting aborts every read still in flight", async () => {
    const signals: AbortSignal[] = [];
    fetchMock.mockImplementation((_input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.signal) signals.push(init.signal);
      return new Promise(() => undefined);
    });
    const { unmount } = render(<EarningsCalendar />);
    // Review F1/F2/F5: the projection rides the month read, so there is no
    // third read that could outlive the unmount (or a revision).
    expect(signals.length).toBe(2); // month (with its projection), loss
    unmount();
    expect(signals.every((sig) => sig.aborted)).toBe(true);
  });

  it("today's rows stay about today on a past month", async () => {
    const today = {
      ...payload(99, "August Deal"),
      contentRows: [
        {
          campaignId: "deal-1",
          campaignName: "August Deal",
          description: "today's take",
          postedAt: "2026-08-25T09:00:00",
          totalViews: 730,
          basePay: 0,
          bonus: 0,
          totalEarned: 0,
          tier: null,
          excluded: false,
        },
      ],
    };
    const july = deferred();
    fetchMock.mockImplementation((input: RequestInfo | URL) => {
      const url = new URL(String(input), "http://localhost");
      if (!url.searchParams.has("lossRates") && url.searchParams.get("start") === startOf("2026-07")) {
        return july.promise.then((b) => json(b));
      }
      return Promise.resolve(json(today));
    });
    render(<EarningsCalendar />);
    await waitFor(() =>
      expect(screen.getByText("Published today").nextElementSibling?.textContent).toBe("1"),
    );
    fireEvent.click(screen.getByRole("button", { name: "Previous month" }));
    // At once (July still loading) and after it lands: today's figures, not "—".
    expect(screen.getByText("Published today").nextElementSibling?.textContent).toBe("1");
    expect(screen.getByText("Views today").nextElementSibling?.textContent).toBe("730");
    await act(async () => {
      july.resolve(payload(12, "July Deal"));
    });
    await waitFor(() => expect(screen.getAllByText("$12.00").length).toBeGreaterThan(0));
    expect(screen.getByText("Published today").nextElementSibling?.textContent).toBe("1");
    expect(screen.getByText("Views today").nextElementSibling?.textContent).toBe("730");
  });

  it("a single deal equal to the month's total is not listed again; two deals are", async () => {
    route({});
    const { unmount } = render(<EarningsCalendar />);
    await waitFor(() => expect(screen.getAllByText("$99.00").length).toBeGreaterThan(0));
    expect(screen.queryByText("By UGC Deal")).toBeNull();
    expect(screen.queryByText("August Deal")).toBeNull();
    unmount();

    const two = payload(99, "August Deal");
    two.campaignEarnings = [
      { campaignId: "deal-1", campaignName: "August Deal", bonusDelta: 0, totalEarned: 60 },
      { campaignId: "deal-2", campaignName: "Second Deal", bonusDelta: 0, totalEarned: 39 },
    ];
    fetchMock.mockImplementation(() => Promise.resolve(json(two)));
    render(<EarningsCalendar />);
    await waitFor(() => expect(screen.getByText("Second Deal")).toBeTruthy());
    expect(screen.getByText("By UGC Deal")).toBeTruthy();
  });

  it("the Lost row's icon tile takes the loss red, not the money green", async () => {
    fetchMock.mockImplementation((input: RequestInfo | URL) =>
      Promise.resolve(json(isLoss(input) ? lossBody() : payload(99, "August Deal"))),
    );
    render(<EarningsCalendar />);
    await waitFor(() => expect(screen.getByText("Lost this month")).toBeTruthy());
    const rowEl = screen.getByText("Lost this month").closest("[title]") as HTMLElement;
    const tile = within(rowEl).getByTestId("loss-tile");
    expect(tile.getAttribute("style")).toContain("--color-danger");
  });

  // ═══ Review fixes (2026-10-20, second round) ═════════════════════════════
  // Review round 3 F4 (2026-10-20): below lg the held slots were visible
  // dead bands, so a settled month holds nothing and the deal list sizes to
  // its rows there (fixed height from lg only).
  it("a settled month holds no invisible slots; the deal list is fixed-height from lg only", async () => {
    const two = payload(99, "August Deal");
    two.campaignEarnings = [
      { campaignId: "deal-1", campaignName: "August Deal", bonusDelta: 0, totalEarned: 60 },
      { campaignId: "deal-2", campaignName: "Second Deal", bonusDelta: 0, totalEarned: 39 },
    ];
    fetchMock.mockImplementation((input: RequestInfo | URL) => {
      const url = new URL(String(input), "http://localhost");
      if (isLoss(input)) return Promise.resolve(json(lossBody()));
      // July: a solo deal (its list is not drawn).
      if (url.searchParams.get("start") === startOf("2026-07")) return Promise.resolve(json(payload(12, "July Deal")));
      return Promise.resolve(json(two));
    });
    render(<EarningsCalendar />);
    await waitFor(() => expect(screen.getByTestId("loss-nudge")).toBeTruthy());
    const listClasses = screen.getByTestId("deal-list").className.split(/\s+/);
    expect(listClasses).toContain("lg:h-[5.5rem]");
    expect(listClasses).toContain("max-h-[5.5rem]");
    expect(listClasses).not.toContain("h-[5.5rem]");
    expect(screen.queryByTestId("loss-nudge-hold")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Previous month" }));
    await waitFor(() => expect(screen.getAllByText("$12.00").length).toBeGreaterThan(0));
    await waitFor(() => expect(screen.getByText("Lost in Jul 2026").parentElement?.textContent).toMatch(/\$/));
    // No nudge on a past month, and no invisible slot for it.
    expect(screen.queryByTestId("loss-nudge")).toBeNull();
    expect(screen.queryByTestId("loss-nudge-hold")).toBeNull();
    // The solo deal's list is not drawn, and no space is held for it.
    expect(screen.queryByTestId("deal-list")).toBeNull();
    expect(screen.queryByTestId("deals-hold")).toBeNull();
  });

  it("while the current month is pending after a deal switch, the held nudge carries no other scope's amount", async () => {
    const deal2 = deferred();
    fetchMock.mockImplementation((input: RequestInfo | URL) => {
      if (isLoss(input)) return Promise.resolve(json(lossBody()));
      if (String(input).includes("campaignId=deal-2")) return deal2.promise.then((b) => json(b));
      return Promise.resolve(json(payload(99, "August Deal")));
    });
    const { rerender } = render(<EarningsCalendar campaignId="deal-1" />);
    await waitFor(() => expect(screen.getByTestId("loss-nudge").textContent).toContain("$5.00"));
    rerender(<EarningsCalendar campaignId="deal-2" />);
    const hold = screen.getByTestId("loss-nudge-hold");
    expect(hold.className.split(/\s+/)).toContain("invisible");
    expect(hold.className).not.toContain("lg:hidden");
    expect(hold.textContent).not.toContain("$5.00");
    expect(screen.queryByTestId("loss-nudge")).toBeNull();
  });

  it("the next arrow into the current month stays focusable (aria-disabled) and the month label is announced", async () => {
    route({ "2026-07": () => Promise.resolve(json(payload(12, "July Deal"))) });
    render(<EarningsCalendar />);
    await waitFor(() => expect(screen.getByText("Aug 2026")).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: "Previous month" }));
    const next = screen.getByRole("button", { name: "Next month" });
    next.focus();
    fireEvent.click(next);
    expect(screen.getByText("Aug 2026")).toBeTruthy();
    expect(next.hasAttribute("disabled")).toBe(false);
    expect(next.getAttribute("aria-disabled")).toBe("true");
    expect(document.activeElement).toBe(next);
    // An aria-disabled arrow does nothing.
    fireEvent.click(next);
    expect(screen.getByText("Aug 2026")).toBeTruthy();
    expect(screen.getByText("Aug 2026").getAttribute("aria-live")).toBe("polite");
  });

  it("the Finances mount draws no By UGC Deal list (the page's own per-deal card is its home)", async () => {
    const two = payload(99, "August Deal");
    two.campaignEarnings = [
      { campaignId: "deal-1", campaignName: "August Deal", bonusDelta: 0, totalEarned: 60 },
      { campaignId: "deal-2", campaignName: "Second Deal", bonusDelta: 0, totalEarned: 39 },
    ];
    fetchMock.mockImplementation(() => Promise.resolve(json(two)));
    render(<EarningsCalendar variant="finances" />);
    await waitFor(() => expect(screen.getAllByText("$99.00").length).toBeGreaterThan(0));
    expect(screen.queryByText("By UGC Deal")).toBeNull();
    expect(screen.queryByText("Second Deal")).toBeNull();
    expect(screen.queryByTestId("deals-hold")).toBeNull();
  });

  // ═══ Review round 3 (2026-10-20) ═════════════════════════════════════════
  it("F7: after a revision the carried-over loss estimate and nudge wait for the new read", async () => {
    let lossDone = true;
    const nextLoss = deferred();
    fetchMock.mockImplementation((input: RequestInfo | URL) => {
      if (isLoss(input)) {
        return lossDone ? Promise.resolve(json(lossBody())) : nextLoss.promise.then((b) => json(b));
      }
      return Promise.resolve(json(payload(99, "August Deal")));
    });
    const { rerender } = render(<EarningsCalendar revision={1} />);
    await waitFor(() => expect(screen.getByTestId("loss-nudge")).toBeTruthy());
    lossDone = false;
    rerender(<EarningsCalendar revision={2} />);
    await waitFor(() => expect(screen.getAllByText("$99.00").length).toBeGreaterThan(0));
    // The month landed, the loss has not: no pre-edit -$120.00, no nudge.
    const lost = screen.getByText("Lost this month").parentElement as HTMLElement;
    expect(lost.textContent).not.toContain("$120.00");
    expect(within(lost).getByTestId("figure-pending")).toBeTruthy();
    expect(screen.queryByTestId("loss-nudge")).toBeNull();
    await act(async () => {
      nextLoss.resolve(lossBody());
    });
    await waitFor(() => expect(screen.getByTestId("loss-nudge")).toBeTruthy());
  });

  it("F7b: a past month's Avg row names its month, like Lost and By UGC Deal", async () => {
    route({ "2026-07": () => Promise.resolve(json(payload(12, "July Deal"))) });
    render(<EarningsCalendar />);
    await waitFor(() => expect(screen.getByText("Avg / video")).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: "Previous month" }));
    await waitFor(() => expect(screen.getByText("Avg / video in Jul 2026")).toBeTruthy());
    expect(screen.queryByText("Avg / video")).toBeNull();
  });

  it("F6b: a day's header wraps, so the count never runs into the cell border at 390", async () => {
    route({});
    render(<EarningsCalendar />);
    await waitFor(() => expect(screen.getAllByText("$99.00").length).toBeGreaterThan(0));
    const cell = screen.getByRole("gridcell", { name: /^2026-08-03/ });
    const header = cell.firstElementChild as HTMLElement;
    expect(header.className.split(/\s+/)).toContain("flex-wrap");
  });

  it("F5b: the loss estimate says it includes CPM and bonuses; the projection says base pay only", async () => {
    fetchMock.mockImplementation((input: RequestInfo | URL) =>
      Promise.resolve(json(isLoss(input) ? lossBody() : payload(99, "August Deal"))),
    );
    render(<EarningsCalendar />);
    await waitFor(() => expect(screen.getByText("Lost this month")).toBeTruthy());
    const rowEl = screen.getByText("Lost this month").closest("[title]") as HTMLElement;
    expect(rowEl.getAttribute("title")).toMatch(/CPM and bonuses included/);
    expect(rowEl.getAttribute("title")).toMatch(/base pay only/);
  });

  it("N2: after a revision, today's rows on a month two back wait for the current month's re-read, never a dash", async () => {
    const today = {
      ...payload(99, "August Deal"),
      contentRows: [
        { campaignId: "deal-1", campaignName: "August Deal", description: "today's take", postedAt: "2026-08-25T09:00:00", totalViews: 730, basePay: 0, bonus: 0, totalEarned: 0, tier: null, excluded: false },
      ],
    };
    let augustReread: ReturnType<typeof deferred> | null = null;
    fetchMock.mockImplementation((input: RequestInfo | URL) => {
      const url = new URL(String(input), "http://localhost");
      const start = url.searchParams.get("start");
      if (!isLoss(input) && start === startOf("2026-06")) return Promise.resolve(json(payload(12, "June Deal")));
      if (!isLoss(input) && start === startOf("2026-08") && augustReread) {
        return augustReread.promise.then((b) => json(b));
      }
      return Promise.resolve(json(today));
    });
    const { rerender } = render(<EarningsCalendar revision={1} />);
    await waitFor(() =>
      expect(screen.getByText("Published today").nextElementSibling?.textContent).toBe("1"),
    );
    fireEvent.click(screen.getByRole("button", { name: "Previous month" }));
    fireEvent.click(screen.getByRole("button", { name: "Previous month" }));
    await waitFor(() => expect(screen.getAllByText("$12.00").length).toBeGreaterThan(0));
    const before = monthReads(fetchMock, "2026-08").length;

    augustReread = deferred();
    rerender(<EarningsCalendar revision={2} />);
    await waitFor(() => expect(screen.getAllByText("$12.00").length).toBeGreaterThan(0));
    // The current month is re-read without a visit; until it lands, busy.
    expect(monthReads(fetchMock, "2026-08").length).toBe(before + 1);
    const views = screen.getByText("Views today").nextElementSibling as HTMLElement;
    const posts = screen.getByText("Published today").nextElementSibling as HTMLElement;
    expect(views.textContent).not.toBe("—");
    expect(posts.textContent).not.toBe("—");
    expect(within(posts).getByTestId("figure-pending")).toBeTruthy();
    await act(async () => {
      augustReread!.resolve(today);
    });
    await waitFor(() => expect(posts.textContent).toBe("1"));
    expect(views.textContent).toBe("730");
    expect(screen.getByText("Jun 2026")).toBeTruthy();
  });

  it("M1: the stat row is 2x2 on a phone and four across from lg, with tighter cards below sm", async () => {
    route({});
    render(<EarningsCalendar />);
    await waitFor(() => expect(screen.getAllByText("$99.00").length).toBeGreaterThan(0));
    const row = screen.getByTestId("calendar-stat-row");
    const cls = row.className.split(/\s+/);
    expect(cls).toContain("grid-cols-2");
    expect(cls).not.toContain("grid-cols-1");
    expect(cls).toContain("lg:grid-cols-4");
    const card = row.firstElementChild as HTMLElement;
    expect(card.className.split(/\s+/)).toEqual(expect.arrayContaining(["p-3", "sm:p-5"]));
    // Review F1/F2 (2026-10-20): below sm every slot has a fixed height. The
    // figure is ONE line (never a mid-digit wrap), its font sized to its own
    // length against the card's width; the label and hint reserve lines.
    expect(card.className).toContain("[container-type:inline-size]");
    const label = card.children[0] as HTMLElement;
    expect(label.className.split(/\s+/)).toEqual(expect.arrayContaining(["min-h-[2lh]", "sm:min-h-0"]));
    const value = card.children[1] as HTMLElement;
    const vcls = value.className.split(/\s+/);
    expect(vcls).toEqual(expect.arrayContaining(["whitespace-nowrap", "sm:truncate"]));
    expect(vcls).not.toContain("break-words");
    expect(vcls).not.toContain("truncate");
    expect(value.style.getPropertyValue("--chars")).toBe(String(value.textContent!.length));
    // The hint wraps on a phone (never cut) inside its reserved lines.
    const hint = card.children[2] as HTMLElement;
    expect(hint.className.split(/\s+/)).toEqual(
      expect.arrayContaining(["break-words", "min-h-[2lh]", "sm:min-h-0", "sm:truncate"]),
    );
    expect(hint.className.split(/\s+/)).not.toContain("truncate");
  });
});
