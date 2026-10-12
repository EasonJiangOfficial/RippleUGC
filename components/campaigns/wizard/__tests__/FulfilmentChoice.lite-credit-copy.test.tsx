// @vitest-environment jsdom
/**
 * SPEC Q8 ON THE ONE SCREEN THAT NAMES CREDITS TO EVERYBODY.
 *
 * Step 1 of the UGC deal wizard already told a creator that normal posting is
 * free and costs no credits — twice, in the "No credits, ever" chip and in
 * `PLAN_RAILS_SUMMARY`'s closing sentence — and it told a LITE creator too.
 * Lite is OUTSIDE the credit system, so it must never read credit copy, not
 * even a zero.
 *
 * These assertions pin the gate, not the wording: a metered plan still gets
 * both strings, an unmetered plan gets neither, and the warm-up facts that
 * decide the choice are gated with neither.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen } from "@testing-library/react";

const mockUseCreditBalance = vi.fn();
vi.mock("@/components/credits/use-credit-balance", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/components/credits/use-credit-balance")>()),
  useCreditBalance: () => mockUseCreditBalance(),
  credits: (n: number) => `${n} credits`,
}));

import { FulfilmentChoice } from "@/components/campaigns/wizard/FulfilmentChoice";

beforeEach(() => {
  mockUseCreditBalance.mockReset();
});

function renderFor(balance: unknown, loading = false) {
  mockUseCreditBalance.mockReturnValue({ balance, loading });
  return render(<FulfilmentChoice value="NORMAL" onChange={() => {}} />);
}

describe("FulfilmentChoice — who is shown credit copy", () => {
  it("names credits to a creator inside the credit system", () => {
    const { container } = renderFor({ metered: true, plan: "MAX", postCostCredits: 0.5 });

    expect(screen.getByTestId("normal-no-credits")).toBeInTheDocument();
    expect(container.textContent).toContain("Credits are only for hands-on posting");
  });

  it("says nothing about credits to a LITE creator", () => {
    const { container } = renderFor({ metered: false, plan: "LITE" });

    expect(screen.queryByTestId("normal-no-credits")).toBeNull();
    expect(container.textContent).not.toMatch(/credit/i);
    // The facts that decide the choice are NOT gated with the price.
    expect(container.textContent).toContain("Non-phone posting is free on every plan");
    expect(container.textContent).toContain("It is not warmed up first.");
  });

  it("shows no credit copy while the balance is still loading", () => {
    // The other order would flash credit copy at the creator who must not read
    // it, which is the failure this gate exists to prevent.
    const { container } = renderFor(null, true);

    expect(screen.queryByTestId("normal-no-credits")).toBeNull();
    expect(container.textContent).not.toMatch(/credit/i);
  });
});
