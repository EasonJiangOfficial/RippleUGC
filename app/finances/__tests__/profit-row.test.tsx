// @vitest-environment jsdom
/**
 * Owner, 2026-10-19, on the Finances stat row: "whys there expenses? remove
 * that and margin". The Expenses and Margin stat cards are gone, and so is the
 * "· Margin X%" tail of each deal's profit line.
 *
 * Owner, 2026-10-20: "dont have ui repeating same info multiple times". One
 * home per figure: no "This Month" top card (the calendar's "Income earned so
 * far" is the month's home), no lone Money Lost block (the calendar's "Lost
 * this month" is), and the calendar on /finances drops its Avg / video (the
 * top row's "Avg per Video" is). Profit sits in the top row, not alone below.
 */
import React from "react";
import { describe, it, expect, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn(), prefetch: vi.fn() }),
  usePathname: () => "/finances",
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("@/lib/toast-context", () => ({
  useToast: () => ({ success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() }),
}));

import { localMonthKey, localMonthRange } from "@/lib/finances/earnings-calendar";
import { FinancesExpensesHarness } from "@/app/review/harness/finances-expenses/FinancesExpensesHarness";

describe("/finances summary row", () => {
  it("shows Profit but no Expenses or Margin stat, and no Margin in deal lines", async () => {
    render(<FinancesExpensesHarness empty={false} />);

    const row = await screen.findByTestId("summary-row", {}, { timeout: 5000 });
    await waitFor(() => expect(within(row).getByText("Profit")).toBeTruthy());
    expect(within(row).queryByText("Expenses")).toBeNull();
    expect(within(row).queryByText("Margin")).toBeNull();

    await waitFor(() => expect(screen.getAllByTestId("deal-profit").length).toBeGreaterThan(0));
    for (const line of screen.getAllByTestId("deal-profit")) {
      expect(line.textContent).toContain("Expenses");
      expect(line.textContent).toContain("Profit");
      expect(line.textContent).not.toMatch(/Margin/);
    }

    // The expense entry section is untouched.
    expect(screen.getByRole("button", { name: /add expense/i })).toBeTruthy();
  });

  it("Current lens: one home per figure (no This Month card, no Money Lost block, no calendar Avg / video)", async () => {
    render(<FinancesExpensesHarness empty={false} />);
    const row = await screen.findByTestId("summary-row", {}, { timeout: 5000 });
    await waitFor(() => expect(within(row).getByText("Profit")).toBeTruthy());
    const labels = Array.from(row.querySelectorAll("span.text-xs")).map((el) => el.textContent);
    expect(labels).toEqual(["Total Earned", "Avg per Video", "Total Videos", "Profit"]);
    expect(screen.queryByTestId("profit-summary")).toBeNull();
    expect(screen.queryByTestId("money-lost-card")).toBeNull();
    expect(screen.queryByText("Money Lost")).toBeNull();

    // The calendar has landed (its stat row), and carries no Avg / video.
    await waitFor(() => expect(screen.getByTestId("calendar-stat-row")).toBeTruthy(), { timeout: 5000 });
    await waitFor(() => expect(screen.queryAllByTestId("figure-pending")).toHaveLength(0), { timeout: 5000 });
    expect(screen.queryByText("Avg / video")).toBeNull();
    expect(screen.getByText("Avg per Video")).toBeTruthy();
    expect(within(screen.getByTestId("calendar-side-panel")).queryByText("This month")).toBeNull();
  });

  it("three cards (no Profit) sit three across from sm, never one alone on a row", async () => {
    render(<FinancesExpensesHarness empty={false} privateExpenses />);
    const row = await screen.findByTestId("summary-row", {}, { timeout: 5000 });
    await waitFor(() => expect(within(row).getByText("Total Videos")).toBeTruthy());
    expect(within(row).queryByText("Profit")).toBeNull();
    expect(row.children).toHaveLength(3);
    expect(row.className).toContain("sm:grid-cols-3");
    expect(row.className).not.toContain("sm:grid-cols-2");
  });

  it("Auto Poster's plan counter reads as a limit, never a second 'today' count", async () => {
    const { readFileSync } = await import("node:fs");
    const src = readFileSync("app/posts/create/page.tsx", "utf8");
    // Review B-F5: "Uploads today 0" read as the calendar's "Published today 0".
    expect(src).toMatch(/>\s*Upload limit\s*</);
    expect(src).toMatch(/counter\.unlimited \? "Unlimited" : `\$\{counter\.label\} used`/);
    expect(src).not.toMatch(/>\s*(Videos|Uploads) today\s*</);
  });

  it("a Time-period switch does not re-read the calendar (revision moves only on a data change)", async () => {
    render(<FinancesExpensesHarness empty={false} />);
    await waitFor(() => expect(screen.getByTestId("calendar-stat-row")).toBeTruthy(), { timeout: 5000 });
    await waitFor(() => expect(screen.queryAllByTestId("figure-pending")).toHaveLength(0), { timeout: 5000 });
    const shownStart = localMonthRange(localMonthKey()).start.toISOString();
    const spy = vi.spyOn(window, "fetch");
    const calendarReads = () =>
      spy.mock.calls.filter(([u]) => {
        const q = new URL(String(u), "http://localhost").searchParams;
        // The SHOWN month (idle neighbour prefetches are not re-reads).
        return q.has("end") && !q.has("lossRates") && q.get("start") === shownStart;
      }).length;
    const pageReads = () =>
      spy.mock.calls.filter(([u]) => {
        const q = new URL(String(u), "http://localhost").searchParams;
        return String(u).startsWith("/api/finances?") && !q.has("end");
      }).length;
    fireEvent.click(screen.getByRole("button", { name: /All Time/ }));
    fireEvent.click(screen.getByRole("button", { name: "This Year" }));
    // The page stays mounted (no full-page loader), and the top cards wait
    // instead of showing All Time's figures under "This Year".
    expect(screen.getByTestId("calendar-stat-row")).toBeTruthy();
    expect(screen.getAllByTestId("stat-pending").length).toBeGreaterThan(0);
    await waitFor(() => expect(pageReads()).toBe(1));
    await waitFor(() => expect(screen.getByRole("button", { name: /This Year/ })).toBeTruthy());
    // Let any revision effect run.
    await new Promise((r) => setTimeout(r, 50));
    expect(calendarReads()).toBe(0);
    spy.mockRestore();
  });

  it("Projected lens: the top cards name the period, so they never read as the calendar's month cards", async () => {
    render(<FinancesExpensesHarness empty={false} />);
    await screen.findByTestId("summary-row", {}, { timeout: 5000 });
    fireEvent.click(within(screen.getByRole("group", { name: "Income view" })).getByRole("button", { name: "Projected" }));
    const row = screen.getByTestId("summary-row");
    await waitFor(() => expect(within(row).getByText("Projected · All Time")).toBeTruthy());
    expect(within(row).getByText("Earned · All Time")).toBeTruthy();
    expect(screen.queryByText("Projected Earnings")).toBeNull();
    expect(screen.queryByText("Current Earned")).toBeNull();
  });
});

