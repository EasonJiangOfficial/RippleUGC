// @vitest-environment jsdom
/**
 * Review round 3 (2026-10-20). The page stays mounted while a Time-period or
 * deal switch reads, so it must never show one selection's figures under
 * another's label:
 *   - F1: overlapping switches. Only the LATEST read may write the page.
 *   - F2: while a switch reads, every data-driven section is marked busy.
 *   - F3: a failed switch shows nothing from the old payload, just a retry.
 *   - F4: on This Month the calendar's month cards are the only home of
 *     earned and projected (no top-card repeat).
 *   - F7: a mutation re-reads the calendar even when the page read fails.
 */
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { startOfMonth, startOfYear } from "date-fns";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn(), prefetch: vi.fn() }),
  usePathname: () => "/finances",
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("@/lib/toast-context", () => ({
  useToast: () => ({ success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() }),
}));

import FinancesPage from "@/app/finances/page";
import { localMonthKey, localMonthRange } from "@/lib/finances/earnings-calendar";

function payload(avg: number) {
  return {
    summary: { totalEarned: avg * 100, thisMonth: 0, avgPerVideo: avg, totalVideos: 100 },
    earnings: [],
    contentRows: [],
    campaignEarnings: [
      { campaignId: "d1", campaignName: `Deal at ${avg}`, videoCount: 1, totalViews: 10, basePay: avg, cpm: 0, bonus: 0, bonusMode: "REPLACE", bonusDelta: 0, totalEarned: avg },
    ],
    campaigns: [{ id: "d1", name: "Deal" }],
    projection: { granularity: "all", byCampaign: [], buckets: [], totals: { projected: avg * 1000, maxPosts: 10 } },
  };
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const later = <T,>(ms: number, v: T) => new Promise<T>((r) => setTimeout(() => r(v), ms));

type PageReply = { delay: number; status?: number; avg: number };
let pageReplies: { all: PageReply; year: PageReply; month: PageReply };
let fetchSpy: ReturnType<typeof vi.fn>;

beforeEach(() => {
  pageReplies = {
    all: { delay: 0, avg: 1.11 },
    year: { delay: 0, avg: 2.22 },
    month: { delay: 0, avg: 3.33 },
  };
  fetchSpy = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.startsWith("/api/finances/expenses")) return json({ expenses: [] });
    if (url.startsWith("/api/campaigns")) return json([]);
    if (url.startsWith("/api/dashboard") && init?.method === "POST") return json({ updated: 1 });
    if (url.startsWith("/api/finances?")) {
      const q = new URL(url, "http://t").searchParams;
      // The calendar's own reads carry an end: answer at once.
      if (q.has("end")) return json(payload(9.99));
      const start = q.get("start");
      const now = new Date();
      const r =
        start === startOfYear(now).toISOString()
          ? pageReplies.year
          : start === startOfMonth(now).toISOString()
            ? pageReplies.month
            : pageReplies.all;
      return later(r.delay, r.status && r.status >= 400 ? json({ error: "x" }, r.status) : json(payload(r.avg)));
    }
    return json({});
  });
  window.fetch = fetchSpy as unknown as typeof fetch;
});
afterEach(() => vi.restoreAllMocks());

async function mounted() {
  render(<FinancesPage />);
  const row = await screen.findByTestId("summary-row", {}, { timeout: 5000 });
  await waitFor(() => expect(row.textContent).toContain("$1.11"));
  return row;
}
function pick(current: RegExp, option: string) {
  fireEvent.click(screen.getByRole("button", { name: current }));
  fireEvent.click(screen.getByRole("button", { name: option }));
}

describe("/finances refetch states", () => {
  it("F1: a slow older read landing last never overwrites the newer selection", async () => {
    await mounted();
    pageReplies.year = { delay: 250, avg: 2.22 };
    pageReplies.month = { delay: 10, avg: 3.33 };
    pick(/All Time/, "This Year");
    pick(/This Year/, "This Month");
    await waitFor(() => expect(screen.getByTestId("summary-row").textContent).toContain("$3.33"));
    await new Promise((r) => setTimeout(r, 400));
    const row = screen.getByTestId("summary-row");
    expect(row.textContent).toContain("$3.33");
    expect(row.textContent).not.toContain("$2.22");
    expect(screen.queryAllByTestId("stat-pending")).toHaveLength(0);
    expect(screen.getByRole("button", { name: /This Month/ })).toBeTruthy();
  });

  it("F1: the first read's finally does not clear the busy state while the newer read is out", async () => {
    await mounted();
    pageReplies.year = { delay: 10, avg: 2.22 };
    pageReplies.month = { delay: 300, avg: 3.33 };
    pick(/All Time/, "This Year");
    pick(/This Year/, "This Month");
    await new Promise((r) => setTimeout(r, 100));
    expect(screen.getAllByTestId("stat-pending").length).toBeGreaterThan(0);
    expect(screen.getByTestId("summary-row").textContent).not.toContain("$2.22");
  });

  it("F2: while a switch reads, the per-deal card and the table are marked busy too", async () => {
    await mounted();
    expect(screen.getByTestId("deal-summary-region").getAttribute("aria-busy")).toBeNull();
    pageReplies.year = { delay: 300, avg: 2.22 };
    pick(/All Time/, "This Year");
    expect(screen.getByTestId("deal-summary-region").getAttribute("aria-busy")).toBe("true");
    expect(screen.getByTestId("earnings-table-region").getAttribute("aria-busy")).toBe("true");
    expect(screen.getByTestId("deal-summary-region").className).toContain("opacity-50");
    await waitFor(() =>
      expect(screen.getByTestId("deal-summary-region").getAttribute("aria-busy")).toBeNull(),
    );
    expect(screen.getByText("Deal at 2.22")).toBeTruthy();
  });

  it("F3: a failed switch shows no figure from the old payload under the new label", async () => {
    await mounted();
    pageReplies.year = { delay: 0, status: 500, avg: 0 };
    pick(/All Time/, "This Year");
    const alert = await screen.findByTestId("selection-unavailable");
    expect(within(alert).getByRole("button", { name: "Try again" })).toBeTruthy();
    const row = screen.getByTestId("summary-row");
    expect(row.textContent).not.toContain("$1.11");
    expect(row.textContent).toContain("—");
    expect(screen.queryByText("Deal at 1.11")).toBeNull();
    expect(screen.queryByTestId("earnings-table-region")).toBeNull();
    // Retry lands the new selection.
    pageReplies.year = { delay: 0, avg: 2.22 };
    fireEvent.click(within(alert).getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(screen.getByTestId("summary-row").textContent).toContain("$2.22"));
    expect(screen.queryByTestId("selection-unavailable")).toBeNull();
  });

  it("F4: on This Month the top row drops the cards the calendar's month cards already show", async () => {
    await mounted();
    pick(/All Time/, "This Month");
    const row = screen.getByTestId("summary-row");
    await waitFor(() => expect(row.textContent).toContain("$3.33"));
    const labels = () => Array.from(row.querySelectorAll("span.text-xs")).map((el) => el.textContent);
    expect(labels()).not.toContain("Total Earned");
    expect(labels()).toContain("Avg per Video");
    fireEvent.click(within(screen.getByRole("group", { name: "Income view" })).getByRole("button", { name: "Projected" }));
    await waitFor(() => expect(labels()).toContain("Max Posts"));
    expect(labels().some((l) => /^(Projected|Earned) · /.test(l ?? ""))).toBe(false);
    expect(row.className).toContain("sm:grid-cols-2");
    expect(row.className).not.toContain("lg:grid-cols-4");
    // Any other period keeps them (the calendar does not show that scope).
    pick(/This Month/, "This Year");
    await waitFor(() => expect(labels()).toContain("Projected · This Year"));
  });

  it("F7: a successful mutation re-reads the calendar even when the page read fails", async () => {
    await mounted();
    await waitFor(() => expect(screen.getByTestId("calendar-stat-row")).toBeTruthy(), { timeout: 5000 });
    // The SHOWN month only (idle neighbour prefetches are not re-reads).
    const shownStart = localMonthRange(localMonthKey()).start.toISOString();
    const calendarReads = () =>
      fetchSpy.mock.calls.filter(([u]) => {
        const q = new URL(String(u), "http://t").searchParams;
        return (
          String(u).startsWith("/api/finances?") &&
          q.has("end") &&
          !q.has("lossRates") &&
          q.get("start") === shownStart
        );
      }).length;
    await new Promise((r) => setTimeout(r, 400));
    const before = calendarReads();
    pageReplies.all = { delay: 0, status: 500, avg: 0 };
    fireEvent.click(screen.getByRole("button", { name: /Refresh Views/ }));
    expect(before).toBe(1);
    await waitFor(() => expect(calendarReads()).toBe(2));
  });
});
