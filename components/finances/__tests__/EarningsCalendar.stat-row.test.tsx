// @vitest-environment jsdom
/**
 * Owner, 2026-10-19: "instead of paid days and top video show projected
 * income and income earned so far". The stat row under the grid is Best day,
 * Best week, Projected income, Income earned so far. Projected income is the
 * route's month projection (the Finances page's own function) for the
 * DISPLAYED month; earned is that month's total. A failed projection is "—"
 * in its card only.
 */
import React from "react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";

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
import { earnings as enEarnings } from "@/lib/i18n/en/earnings";

const json = (body: unknown) => ({ ok: true, json: async () => body });

function month(total: number) {
  return {
    earnings: [],
    campaignEarnings: [],
    summary: { totalEarned: total, avgPerVideo: 0 },
  };
}

/** The card whose label is `label`. */
function card(label: string): HTMLElement {
  return screen.getByText(label).parentElement as HTMLElement;
}

describe("EarningsCalendar stat row", () => {
  const fetchMock = vi.fn();
  /** month → earned total, projected total (or "fail"). */
  let byMonth: Record<string, { earned: number; projected: number | "fail" }>;

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-08-25T18:00:00"));
    byMonth = {
      "2026-08": { earned: 120, projected: 840 },
      "2026-07": { earned: 300, projected: 930 },
    };
    fetchMock.mockReset();
    fetchMock.mockImplementation((input: RequestInfo | URL) => {
      const q = new URL(String(input), "http://localhost").searchParams;
      if (q.get("lossRates") === "1") return Promise.resolve(json({}));
      const m = Object.keys(byMonth).find(
        (k) => q.get("start") === localMonthRange(k).start.toISOString(),
      );
      const row = m ? byMonth[m] : { earned: 0, projected: 0 };
      if (q.get("projGranularity") === "month") {
        // No projection block in the payload: the card says "—".
        if (row.projected === "fail") return Promise.resolve(json(month(row.earned)));
        return Promise.resolve(
          json({ ...month(row.earned), projection: { totals: { projected: row.projected, maxPosts: 30 } } }),
        );
      }
      return Promise.resolve(json(month(row.earned)));
    });
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("shows Best day, Best week, Projected income, Income earned so far; no Paid days or Top video", async () => {
    render(<EarningsCalendar />);
    await waitFor(() => expect(within(card("Projected income")).getByText("$840.00")).toBeTruthy());
    expect(screen.getByText("Best day")).toBeTruthy();
    expect(screen.getByText("Best week")).toBeTruthy();
    expect(within(card("Income earned so far")).getByText("$120.00")).toBeTruthy();
    expect(screen.getByText("Base pay only, at your daily targets")).toBeTruthy();
    // No hint that only restates "Income earned so far": its line is blank
    // (held so the card keeps its height).
    expect(card("Income earned so far").children[2].textContent).toBe("\u00a0");
    expect(screen.queryByText("Earned this month so far")).toBeNull();
    expect(screen.queryByText("Paid days")).toBeNull();
    expect(screen.queryByText("Top video")).toBeNull();
  });

  it("asks the route for the month projection over the displayed month's full bounds", async () => {
    render(<EarningsCalendar campaignId="deal-1" />);
    await waitFor(() => expect(within(card("Projected income")).getByText("$840.00")).toBeTruthy());
    const proj = fetchMock.mock.calls
      .map(([u]) => new URL(String(u), "http://localhost").searchParams)
      .find((q) => q.get("projGranularity") === "month")!;
    const { start, end } = localMonthRange("2026-08");
    expect(proj.get("projStart")).toBe(start.toISOString());
    expect(proj.get("projEnd")).toBe(end.toISOString());
    expect(proj.get("campaignId")).toBe("deal-1");
    expect(fetchMock.mock.calls).toHaveLength(2);
    for (const [url] of fetchMock.mock.calls) {
      expect(new URL(String(url), "http://localhost").searchParams.get("activeDeals")).toBe("1");
    }
  });

  it("month navigation updates both cards without reloading the card", async () => {
    render(<EarningsCalendar />);
    await waitFor(() => expect(within(card("Projected income")).getByText("$840.00")).toBeTruthy());
    const grid = screen.getByRole("grid");

    fireEvent.click(screen.getByRole("button", { name: "Previous month" }));
    expect(screen.queryByLabelText("Loading earnings calendar")).toBeNull();

    await waitFor(() => expect(within(card("Projected for Jul 2026")).getByText("$930.00")).toBeTruthy());
    expect(within(card("Earned in Jul 2026")).getByText("$300.00")).toBeTruthy();
    expect(screen.getByText("Base pay only, at your daily targets")).toBeTruthy();
    expect(screen.getByRole("grid")).toBe(grid);
  });

  // ═══ One home per figure (owner, 2026-10-20) ═══════════════════════════
  it("renders no figure twice: no side-panel This month, stat row exactly the four owner cards", async () => {
    render(<EarningsCalendar />);
    await waitFor(() => expect(within(card("Projected income")).getByText("$840.00")).toBeTruthy());
    const row = screen.getByTestId("calendar-stat-row");
    const labels = Array.from(row.children).map((c) => c.querySelector("p")?.textContent);
    expect(labels).toEqual(["Best day", "Best week", "Projected income", "Income earned so far"]);
    const panel = screen.getByTestId("calendar-side-panel");
    expect(within(panel).queryByText("This month")).toBeNull();
    // The month's earned total appears once on the whole card.
    expect(screen.getAllByText("$120.00")).toHaveLength(1);
  });

  it("the Finances mount drops Avg / video (its top row has Avg per Video); Auto Poster keeps it", async () => {
    const { unmount } = render(<EarningsCalendar variant="finances" />);
    await waitFor(() => expect(within(card("Projected income")).getByText("$840.00")).toBeTruthy());
    expect(screen.queryByText("Avg / video")).toBeNull();
    unmount();
    render(<EarningsCalendar />);
    await waitFor(() => expect(within(card("Projected income")).getByText("$840.00")).toBeTruthy());
    expect(screen.getByText("Avg / video")).toBeTruthy();
  });

  it("names the month in a label only when it is not the current month", async () => {
    render(<EarningsCalendar />);
    // Current month: the pager already names it, so no label repeats it.
    await waitFor(() => expect(within(card("Income earned so far")).getByText("$120.00")).toBeTruthy());
    expect(screen.getByText("By UGC Deal")).toBeTruthy();
    expect(screen.queryByText(/Aug 2026/)?.textContent).toBe("Aug 2026"); // the pager only
    expect(screen.getAllByText(/Aug 2026/)).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "Previous month" }));
    await waitFor(() => expect(within(card("Earned in Jul 2026")).getByText("$300.00")).toBeTruthy());
    expect(screen.getByText("By UGC Deal in Jul 2026")).toBeTruthy();
    expect(screen.getByText("Projected for Jul 2026")).toBeTruthy();
    expect(screen.queryByText("Income earned so far")).toBeNull();
    expect(screen.queryByText("Projected income")).toBeNull();
    expect(screen.queryByText(/this month|so far/i)).toBeNull();
  });

  it("with tabs, the title is read out but not drawn below sm; orphaned keys are gone", async () => {
    const { unmount } = render(<EarningsCalendar overTime={<div />} />);
    await waitFor(() => expect(within(card("Projected income")).getByText("$840.00")).toBeTruthy());
    expect(screen.getByText("Earnings calendar").className).toBe("sr-only sm:not-sr-only");
    // ...and neither is its icon: no orphan glyph beside the tabs (review B-F4).
    const header = screen.getByText("Earnings calendar").closest("h3")!.parentElement!.parentElement!;
    expect(header.querySelector("svg")!.getAttribute("class")).toMatch(/(^|\s)hidden sm:block/);
    unmount();
    // No tabs (Auto Poster): the title fits, drawn as is.
    render(<EarningsCalendar />);
    await waitFor(() => expect(within(card("Projected income")).getByText("$840.00")).toBeTruthy());
    expect(screen.getByText("Earnings calendar").tagName).toBe("H3");
    const plainHeader = screen.getByText("Earnings calendar").parentElement!.parentElement!;
    expect(plainHeader.querySelector("svg")!.getAttribute("class") ?? "").not.toMatch(/(^|\s)hidden(\s|$)/);
    for (const k of [
      "calendar.subtitle",
      "calendar.legend",
      "calendar.earned.hint",
      "calendar.earned.hintPast",
    ]) {
      expect(k in enEarnings).toBe(false);
    }
  });

  it("a failed projection is a dash in that card only", async () => {
    byMonth["2026-08"].projected = "fail";
    render(<EarningsCalendar />);
    await waitFor(() => expect(within(card("Income earned so far")).getByText("$120.00")).toBeTruthy());
    await waitFor(() =>
      expect(
        fetchMock.mock.calls.some(([u]) => String(u).includes("projGranularity=month")),
      ).toBe(true),
    );
    expect(within(card("Projected income")).getByText("—")).toBeTruthy();
    // A dash carries no "if you hit..." under it (review B-F7).
    expect(screen.queryByText("Base pay only, at your daily targets")).toBeNull();
    expect(card("Projected income").children[2].textContent).toBe("\u00a0");
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByRole("grid")).toBeTruthy();
  });

  it("one read per month carries the projection (review F1/F2/F5: no second read to race or outlive)", async () => {
    render(<EarningsCalendar />);
    await waitFor(() => expect(within(card("Projected income")).getByText("$840.00")).toBeTruthy());
    const august = fetchMock.mock.calls
      .map(([u]) => new URL(String(u), "http://localhost").searchParams)
      .filter(
        (q) => !q.has("lossRates") && q.get("start") === localMonthRange("2026-08").start.toISOString(),
      );
    expect(august).toHaveLength(1);
    expect(august[0].get("projGranularity")).toBe("month");
  });

  it("Best day keeps its hint line with no best day, so the card's height holds (review F9)", async () => {
    render(<EarningsCalendar />);
    await waitFor(() => expect(within(card("Projected income")).getByText("$840.00")).toBeTruthy());
    expect(within(card("Best day")).getByText("No paid day yet")).toBeTruthy();
    expect(card("Best day").children).toHaveLength(3);
  });

  it("an empty month puts its empty copy in the hint and a one-line dash in the figure (review F1)", async () => {
    render(<EarningsCalendar />);
    await waitFor(() => expect(within(card("Projected income")).getByText("$840.00")).toBeTruthy());
    const [, value, hint] = Array.from(card("Best day").children) as HTMLElement[];
    expect(value.textContent).toBe("—");
    expect(value.style.getPropertyValue("--chars")).toBe("1");
    expect(hint.textContent).toBe("No paid day yet");
    // Projected's hint is three lines at 360, so it reserves three; the
    // others reserve two.
    const projectedHint = card("Projected income").children[2] as HTMLElement;
    expect(projectedHint.className.split(/\s+/)).toContain("min-h-[3lh]");
    expect(hint.className.split(/\s+/)).toContain("min-h-[2lh]");
  });
});
