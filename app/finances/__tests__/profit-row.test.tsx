// @vitest-environment jsdom
/**
 * Owner, 2026-10-19, on the Finances stat row: "whys there expenses? remove
 * that and margin". The Expenses and Margin stat cards are gone, and so is the
 * "· Margin X%" tail of each deal's profit line. Profit, Money Lost and the
 * expense entry section stay.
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

describe("/finances profit row", () => {
  it("shows Profit but no Expenses or Margin stat, and no Margin in deal lines", async () => {
    render(<FinancesExpensesHarness empty={false} />);

    const row = await screen.findByTestId("profit-summary", {}, { timeout: 5000 });
    expect(within(row).getByText("Profit")).toBeTruthy();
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
});
