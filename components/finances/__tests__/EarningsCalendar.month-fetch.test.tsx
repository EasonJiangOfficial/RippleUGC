// @vitest-environment jsdom
/**
 * Owner, 2026-10-19: "when I click arrows for months it refreshes all the
 * component ... it needs to just go to the next month". The card stays
 * mounted: the label moves at once, the last month stays dimmed in the grid
 * until the new one lands, loaded months come from cache, neighbours are
 * prefetched, a stale answer never paints over the selected month, and a
 * failed month is said inside the grid while the pager keeps working.
 */
import React from "react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";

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

/** The month reads (not the loss reads) whose start is month `m`. */
function monthReads(fetchMock: ReturnType<typeof vi.fn>, m: string) {
  return fetchMock.mock.calls
    .map(([u]) => new URL(String(u), "http://localhost"))
    .filter((u) => !u.searchParams.has("lossRates") && u.searchParams.get("start") === startOf(m));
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

  it("keeps the card mounted and the old grid dimmed until the new month resolves", async () => {
    const july = deferred();
    route({ "2026-07": () => july.promise.then((b) => json(b)) });

    render(<EarningsCalendar />);
    await waitFor(() => expect(screen.getByText("Aug 2026")).toBeTruthy());
    const sidePanelStat = screen.getByText("This month");
    const grid = screen.getByRole("grid");

    fireEvent.click(screen.getByRole("button", { name: "Previous month" }));

    // Label moves at once; nothing is swapped for a loader.
    expect(screen.getByText("Jul 2026")).toBeTruthy();
    expect(screen.queryByLabelText("Loading earnings calendar")).toBeNull();
    expect(screen.getByText("This month")).toBe(sidePanelStat);
    expect(screen.getByRole("grid")).toBe(grid);
    expect(grid.getAttribute("aria-busy")).toBe("true");
    expect(screen.getAllByText("$99.00").length).toBeGreaterThan(0);

    await act(async () => {
      july.resolve(payload(12, "July Deal"));
    });
    await waitFor(() => expect(screen.getAllByText("$12.00").length).toBeGreaterThan(0));
    expect(screen.queryByText("$99.00")).toBeNull();
    expect(screen.getByRole("grid")).toBe(grid);
    expect(grid.getAttribute("aria-busy")).toBeNull();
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
    expect(monthReads(fetchMock, "2026-07").length).toBe(0);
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
});
