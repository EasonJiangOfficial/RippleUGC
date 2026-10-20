// @vitest-environment jsdom
/**
 * Money Lost on the Finances calendar: the red day line, the "Lost this month"
 * stat, today's nudge, the page card, and the trailing-window read.
 */
import React from "react";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";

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

import {
  EarningsCalendar,
  EarningsCalendarView,
} from "@/components/finances/EarningsCalendar";
import { MoneyLostCard } from "@/components/finances/MoneyLostCard";
import { iconMeaningTint } from "@/lib/design/icon-meaning";
import {
  buildEarningsCalendar,
  localMonthRange,
  type DayLoss,
  type MonthLoss,
} from "@/lib/finances/earnings-calendar";

const NOW = new Date("2026-08-24T18:00:00");

function viewWith(loss: MonthLoss | null) {
  const model = buildEarningsCalendar({
    rows: [
      {
        campaignId: "deal-1",
        campaignName: "Glow",
        description: "clip",
        postedAt: "2026-08-03T14:00:00",
        totalViews: 400,
        basePay: 25,
        cpm: 0,
        bonus: 0,
        totalEarned: 25,
        tier: null,
        excluded: false,
      },
    ],
    lines: [],
    month: "2026-08",
    now: NOW,
    thisMonth: 25,
    avgPerVideo: 25,
    loss,
  });
  return render(
    <EarningsCalendarView
      model={model}
      month="2026-08"
      canPrev
      canNext={false}
      onPrev={() => undefined}
      onNext={() => undefined}
    />,
  );
}

function monthLoss(
  days: Record<string, DayLoss>,
  today: DayLoss | null = null,
): MonthLoss {
  const values = Object.values(days);
  return {
    days: new Map(Object.entries(days)),
    total: values.reduce((s, d) => s + d.amount, 0),
    missed: values.reduce((s, d) => s + d.missed, 0),
    today,
  };
}

describe("calendar day cell", () => {
  it("shows the loss as a negative dollar figure, for sight and assistive tech", () => {
    viewWith(monthLoss({ "2026-08-03": { missed: 2, amount: 52 } }));
    const cell = screen.getByRole("gridcell", { name: /2026-08-03/ });
    expect(cell.getAttribute("aria-label")).toBe("2026-08-03, $25, -$52 lost");
    expect(cell.textContent).toContain("$25");
    expect(cell.textContent).toContain("-$52");
  });

  it("never renders a missed count, even for a $0 estimate (owner 2026-10-19)", () => {
    viewWith(monthLoss({ "2026-08-04": { missed: 3, amount: 0 } }));
    const cell = screen.getByRole("gridcell", { name: /2026-08-04/ });
    expect(cell.getAttribute("aria-label")).toBe("2026-08-04, $0, -$0 lost");
    expect(cell.textContent).toContain("-$0");
    expect(document.body.textContent).not.toMatch(/missed/i);
  });

  it("tints a loss-only day red and leaves a paid day green", () => {
    viewWith(monthLoss({ "2026-08-04": { missed: 1, amount: 10 } }));
    const lossOnly = screen.getByRole("gridcell", { name: /2026-08-04/ }) as HTMLElement;
    expect(lossOnly.style.background).toContain("--color-danger");
    const paid = screen.getByRole("gridcell", { name: /2026-08-03/ }) as HTMLElement;
    expect(paid.style.background).toBe(iconMeaningTint("money", 16));
  });

  it("draws nothing lost on a day without a miss", () => {
    viewWith(monthLoss({}));
    expect(screen.queryAllByTestId("day-loss")).toHaveLength(0);
  });
});

describe("sidebar loss and today's nudge", () => {
  it("shows Lost this month as a negative and the live nudge", () => {
    viewWith(
      monthLoss({ "2026-08-04": { missed: 1, amount: 10.5 } }, { missed: 2, amount: 35 }),
    );
    expect(screen.getByText("Lost this month").parentElement?.textContent).toBe(
      "Lost this month-$10.50",
    );
    expect(screen.getByTestId("loss-nudge").textContent).toBe(
      "Post 2 more today or lose $35.00",
    );
  });

  it("hides the nudge once today's target is met", () => {
    viewWith(monthLoss({ "2026-08-04": { missed: 1, amount: 10 } }, null));
    expect(screen.queryByTestId("loss-nudge")).toBeNull();
  });

  it("hides the nudge when today's miss prices at $0", () => {
    viewWith(monthLoss({}, { missed: 2, amount: 0 }));
    expect(screen.queryByTestId("loss-nudge")).toBeNull();
  });

  it("shows Lost this month in dollars when every day priced at $0", () => {
    viewWith(monthLoss({ "2026-08-04": { missed: 3, amount: 0 } }));
    const stat = screen.getByText("Lost this month").parentElement?.textContent ?? "";
    expect(stat).toMatch(/^Lost this month-?\$0\.00$/);
    expect(stat).not.toMatch(/missed/i);
  });

  it("renders no loss stat when the model carries no targets (editor surface)", () => {
    viewWith(null);
    expect(screen.queryByText("Lost this month")).toBeNull();
  });
});

describe("MoneyLostCard", () => {
  it("states the month's loss plainly, in red, as a negative", () => {
    render(<MoneyLostCard now={NOW} loss={{ month: "2026-08", total: 1234.5, missed: 23 }} />);
    expect(screen.getByText("Money Lost")).toBeInTheDocument();
    const value = screen.getByText("-$1,234.50");
    expect(value.className).toContain("--color-danger");
    expect(
      screen.getByText(
        "Left on the table this month. Estimated from your average pay per video.",
      ),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "How money lost is estimated" })).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/missed|didn't post/i);
  });

  it("names a past month and shows dollars, never a count, at a $0 estimate", () => {
    render(<MoneyLostCard now={NOW} loss={{ month: "2026-07", total: 0, missed: 1 }} />);
    expect(screen.getByTestId("money-lost-card").textContent).not.toMatch(
      /missed|didn't post|\bvideos? you/i,
    );
    expect(screen.getByTestId("money-lost-card").textContent).toMatch(/\$0\.00/);
    expect(
      screen.getByText(
        "Left on the table in Jul 2026. Estimated from your average pay per video.",
      ),
    ).toBeInTheDocument();
  });

  it("reads as met, not red, with no miss", () => {
    render(<MoneyLostCard now={NOW} loss={{ month: "2026-08", total: 0, missed: 0 }} />);
    expect(screen.getByText("$0.00").className).not.toContain("--color-danger");
    expect(screen.getByText("Every daily video target met this month")).toBeInTheDocument();
  });
});

describe("EarningsCalendar loss read", () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOW);
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("reads the 30-day + month window (plus prior sums and Ripple's average) and reports the month's loss", async () => {
    const monthStart = localMonthRange("2026-08").start;
    fetchMock.mockImplementation((input: RequestInfo | URL) => {
      const url = new URL(String(input), "http://localhost");
      const isLoss = url.searchParams.get("lossRates") === "1";
      return Promise.resolve({
        ok: true,
        json: async () => ({
          earnings: [
            {
              campaignId: "deal-1",
              campaignName: "Glow",
              description: "clip",
              postedAt: "2026-07-30T14:00:00",
              totalViews: 400,
              basePay: 20,
              cpm: 0,
              bonus: 0,
              totalEarned: 20,
              tier: null,
              excluded: false,
            },
          ],
          contentRows: [],
          campaignEarnings: [],
          summary: { totalEarned: 0, avgPerVideo: 0 },
          ...(isLoss
            ? {
                dealTargets: [
                  {
                    campaignId: "deal-1",
                    dailyVideos: 1,
                    createdAt: "2026-07-01T09:00:00",
                    archivedAt: null,
                  },
                ],
                platformAvgPerVideo: 3,
              }
            : {}),
        }),
      });
    });
    const onLossChange = vi.fn();

    render(<EarningsCalendar onLossChange={onLossChange} />);

    await waitFor(() => {
      expect(onLossChange).toHaveBeenLastCalledWith({
        month: "2026-08",
        total: 23 * 20, // Aug 1-23 completed, 1 missed each at $20
        missed: 23,
      });
    });
    const urls = fetchMock.mock.calls.map(
      ([u]) => new URL(String(u), "http://localhost").searchParams,
    );
    expect(urls.map((q) => q.get("start"))).toContain(monthStart.toISOString());
    const lossUrl = urls.find((q) => q.get("lossRates") === "1");
    // Windowed, never all-time: older history arrives as server `priorRates`.
    expect(lossUrl?.get("start")).toBe(
      new Date(2026, 6, 3).toISOString(), // Aug 1 - 29 days
    );
    expect(lossUrl?.get("end")).toBe(localMonthRange("2026-08").end.toISOString());
    expect(screen.getByTestId("loss-nudge").textContent).toBe(
      "Post 1 more today or lose $20.00",
    );
  });

  it("paints the month before the loss read lands", async () => {
    let releaseLoss: () => void = () => {};
    fetchMock.mockImplementation((input: RequestInfo | URL) => {
      const url = new URL(String(input), "http://localhost");
      const body = {
        earnings: [],
        contentRows: [],
        campaignEarnings: [],
        summary: { totalEarned: 0 },
        dealTargets: [
          { campaignId: "deal-1", dailyVideos: 1, createdAt: "2026-07-01T09:00:00", archivedAt: null },
        ],
        platformAvgPerVideo: 5,
      };
      const res = { ok: true, json: async () => body };
      if (url.searchParams.get("lossRates") === "1") {
        return new Promise((r) => (releaseLoss = () => r(res)));
      }
      return Promise.resolve(res);
    });
    const onLossChange = vi.fn();
    render(<EarningsCalendar onLossChange={onLossChange} />);
    await waitFor(() => expect(screen.getByText("Aug 2026")).toBeTruthy());
    expect(screen.queryByText("Lost this month")).toBeNull();
    releaseLoss();
    await waitFor(() =>
      expect(onLossChange).toHaveBeenLastCalledWith({ month: "2026-08", total: 23 * 5, missed: 23 }),
    );
  });

  it("with a deal filter, reads every deal but prices only the filtered deal", async () => {
    fetchMock.mockImplementation(() =>
      Promise.resolve({
        ok: true,
        json: async () => ({
          earnings: [
            {
              campaignId: "deal-2",
              campaignName: "Other",
              description: "clip",
              postedAt: "2026-07-30T14:00:00",
              totalViews: 400,
              basePay: 40,
              cpm: 0,
              bonus: 0,
              totalEarned: 40,
              tier: null,
              excluded: false,
            },
          ],
          contentRows: [],
          campaignEarnings: [],
          summary: { totalEarned: 0 },
          dealTargets: [
            { campaignId: "deal-1", dailyVideos: 1, createdAt: "2026-07-01T09:00:00", archivedAt: null },
            { campaignId: "deal-2", dailyVideos: 3, createdAt: "2026-07-01T09:00:00", archivedAt: null },
          ],
          platformAvgPerVideo: 1,
        }),
      }),
    );
    const onLossChange = vi.fn();
    render(<EarningsCalendar campaignId="deal-1" onLossChange={onLossChange} />);
    // deal-1 only (1 a day), priced at the creator's cross-deal average ($40).
    await waitFor(() =>
      expect(onLossChange).toHaveBeenLastCalledWith({ month: "2026-08", total: 23 * 40, missed: 23 }),
    );
    const urls = fetchMock.mock.calls.map(
      ([u]) => new URL(String(u), "http://localhost").searchParams,
    );
    expect(urls.find((q) => q.get("lossRates") !== "1")?.get("campaignId")).toBe("deal-1");
    expect(urls.find((q) => q.get("lossRates") === "1")?.get("campaignId")).toBeNull();
  });

  it("still renders the calendar when the loss read fails", async () => {
    fetchMock.mockImplementation((input: RequestInfo | URL) => {
      const url = new URL(String(input), "http://localhost");
      if (url.searchParams.get("lossRates") === "1") {
        return Promise.resolve({ ok: false, json: async () => ({}) });
      }
      return Promise.resolve({
        ok: true,
        json: async () => ({ earnings: [], campaignEarnings: [], summary: { totalEarned: 0 } }),
      });
    });
    const onLossChange = vi.fn();
    render(<EarningsCalendar onLossChange={onLossChange} />);
    await waitFor(() => expect(screen.getByText("Aug 2026")).toBeTruthy());
    // The month and the loss reads land separately, and onLossChange fires only
    // once the month has SETTLED (the failed loss read included), so wait for it.
    await waitFor(() => expect(onLossChange).toHaveBeenLastCalledWith(null));
    expect(screen.queryByText("Lost this month")).toBeNull();
  });
});

describe("the estimate stays display-only (D3)", () => {
  it("app/finances/page.tsx hands the month's loss to the Money Lost card and nothing else", () => {
    const src = readFileSync(join(process.cwd(), "app/finances/page.tsx"), "utf8");
    const uses = src.split("\n").filter((l) => /\bmonthLoss\b/.test(l)).map((l) => l.trim());
    expect(uses).toEqual([
      "const [monthLoss, setMonthLoss] = useState<CalendarMonthLoss | null>(null);",
      '{incomeView === "current" && (profitStats.length > 0 || monthLoss) && (',
      "{monthLoss && <MoneyLostCard loss={monthLoss} />}",
    ]);
    // The CSV and the totals are built without it.
    expect(src).toMatch(/buildEarningsCsv\(filteredEarnings, data\?\.campaignEarnings \?\? \[\]\)/);
  });
});
