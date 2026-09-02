// @vitest-environment jsdom
/**
 * Month / UGC Deal refetch must never paint month B's heading over month A's
 * numbers. A failed refetch must not keep the old model under the new label.
 */
import React from "react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";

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

describe("EarningsCalendar month and UGC Deal refetch", () => {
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

  it("does not label the next month with the previous month's numbers while refetching", async () => {
    let resolveJuly: ((value: unknown) => void) | undefined;
    const july = new Promise((resolve) => {
      resolveJuly = resolve;
    });
    const julyStart = localMonthRange("2026-07").start.toISOString();
    fetchMock.mockImplementation((input: RequestInfo | URL) => {
      const url = new URL(String(input), "http://localhost");
      if (url.searchParams.get("start") === julyStart) {
        return july.then((body) => json(body));
      }
      return Promise.resolve(json(payload(99, "August Deal")));
    });

    render(<EarningsCalendar />);
    await waitFor(() => {
      expect(screen.getByText("Aug 2026")).toBeTruthy();
    });
    expect(screen.getAllByText("$99.00").length).toBeGreaterThan(0);

    fireEvent.click(screen.getByRole("button", { name: "Previous month" }));

    await waitFor(() => {
      const julyHeading = screen.queryByText("Jul 2026");
      const augustMoney = screen.queryByText("$99.00");
      expect(Boolean(julyHeading) && Boolean(augustMoney)).toBe(false);
    });

    resolveJuly?.(payload(12, "July Deal"));
    await waitFor(() => {
      expect(screen.getByText("Jul 2026")).toBeTruthy();
    });
    expect(screen.getAllByText("$12.00").length).toBeGreaterThan(0);
    expect(screen.queryByText("$99.00")).toBeNull();
  });

  it("does not keep the old figures under a new month label when refetch fails", async () => {
    const julyStart = localMonthRange("2026-07").start.toISOString();
    fetchMock.mockImplementation((input: RequestInfo | URL) => {
      const url = new URL(String(input), "http://localhost");
      if (url.searchParams.get("start") === julyStart) {
        return Promise.resolve({ ok: false, json: async () => ({ error: "nope" }) });
      }
      return Promise.resolve(json(payload(99, "August Deal")));
    });

    render(<EarningsCalendar />);
    await waitFor(() => {
      expect(screen.getByText("Aug 2026")).toBeTruthy();
    });

    fireEvent.click(screen.getByRole("button", { name: "Previous month" }));

    await waitFor(() => {
      expect(screen.getByText(/Failed to load calendar/)).toBeTruthy();
    });
    expect(screen.queryByText("Jul 2026")).toBeNull();
    expect(screen.queryByText("$99.00")).toBeNull();
  });
});
