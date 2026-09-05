// @vitest-environment jsdom
/**
 * Step 1 of the UGC deal wizard says, out loud, that normal posting costs no
 * credits.
 *
 * Owner, 2026-09-05: *"Does it mention in the UI anywhere that normal posting
 * doesn't cost credits? Like on the app side"*, then *"But I usually see Deal
 * Wizard at it"* and *"I mean for the wizzard add it"*.
 *
 * ⛔ THE POINT IS THE SHARED COMPONENT. The deal page, the compose rail and
 * /credits already said it; the wizard is the FOURTH surface and it mounts the
 * one existing note (`NormalRailWarmupNote`) rather than a fourth sentence, so
 * the four cannot drift. That is what these assertions are really pinning: the
 * note's own testid, and the credit clause that lives in that one component.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen } from "@testing-library/react";

const mockUseCreditBalance = vi.fn();
vi.mock("@/components/credits/use-credit-balance", () => ({
  useCreditBalance: () => mockUseCreditBalance(),
  credits: (n: number) => `${n} credits`,
}));

import { StepFulfilment } from "@/components/campaigns/wizard/StepFulfilment";

const NOTE = "fulfilment-normal-warmup-note";

beforeEach(() => {
  mockUseCreditBalance.mockReturnValue({
    balance: { metered: true, plan: "PRO", postCostCredits: 0.5 },
    loading: false,
  });
});

function renderStep(value: "NORMAL" | "BOOSTED" | null) {
  return render(
    <StepFulfilment value={value} onChange={vi.fn()} onNext={vi.fn()} />,
  );
}

describe("StepFulfilment — the normal rail's note", () => {
  it("renders the note under Normal, and says it costs no credits", () => {
    renderStep("NORMAL");

    const note = screen.getByTestId(NOTE);
    expect(note.textContent).toContain("costs no credits");
    expect(note.textContent).toContain("auto-warm-up is not included");
  });

  it("renders NO note under Boosted", () => {
    renderStep("BOOSTED");

    expect(screen.queryByTestId(NOTE)).toBeNull();
  });

  it("says nothing about credits to a creator outside the credit system", () => {
    // Spec Q8 — LITE never sees credit copy, not even a zero.
    mockUseCreditBalance.mockReturnValue({
      balance: { metered: false, plan: "LITE" },
      loading: false,
    });
    renderStep("NORMAL");

    const note = screen.getByTestId(NOTE);
    expect(note.textContent).not.toMatch(/credit/i);
    // The warm-up ADVICE is not gated with it: it is why the note exists.
    expect(note.textContent).toContain("auto-warm-up is not included");
  });
});
