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
import { render, screen, waitFor, within } from "@testing-library/react";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn(), prefetch: vi.fn() }),
  usePathname: () => "/finances",
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("@/lib/toast-context", () => ({
  useToast: () => ({ success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() }),
}));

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

  it("Auto Poster's plan counter is 'Uploads today', not a second 'today' video count", async () => {
    const { readFileSync } = await import("node:fs");
    const src = readFileSync("app/posts/create/page.tsx", "utf8");
    expect(src).toMatch(/>\s*Uploads today\s*</);
    expect(src).not.toMatch(/>\s*Videos today\s*</);
  });
});

