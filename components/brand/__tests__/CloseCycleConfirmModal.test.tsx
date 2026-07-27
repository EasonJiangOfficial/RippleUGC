// @vitest-environment jsdom
/**
 * WISE-DESIGN-SPEC §4.1 — the close-confirm modal contract (b2 wiring of
 * resolveCloseCycleState). Covers the button label + enabled state + body copy for the
 * eight preview rows, the balance-blocked disabled state + Refresh-preview action, the
 * 409-drift re-preview copy, and the synchronous double-click single-POST guard.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { CloseCycleConfirmModal } from "@/components/brand/CloseCycleConfirmModal";

function baseProps(overrides: Record<string, unknown> = {}) {
  return {
    isOpen: true,
    cycleTotalOwed: 100,
    route: "WISE_BATCH" as const,
    wiseSplit: {
      wiseEligibleTotalCents: 10000,
      eligibleCount: 2,
      ineligibleCount: 0,
      digest: "d1",
      balanceState: "sufficient" as const,
      availableBalanceCents: 50000,
    },
    connectPreview: null,
    loading: false,
    previewError: false,
    driftMessage: null as string | null,
    closing: false,
    onRefreshPreview: vi.fn(),
    onConfirm: vi.fn(),
    onClose: vi.fn(),
    ...overrides,
  };
}

/** The primary CTA button (label varies by state). */
function ctaButton(): HTMLButtonElement {
  const byPay = screen.queryByRole("button", { name: /Close and Pay Cycle/i });
  const byClose = screen.queryByRole("button", { name: /^Close Cycle$/i });
  const btn = byPay ?? byClose;
  if (!btn) throw new Error("close CTA not found");
  return btn as HTMLButtonElement;
}

describe("CloseCycleConfirmModal — §4.1 contract", () => {
  beforeEach(() => vi.clearAllMocks());

  it("WISE_BATCH + sufficient balance → 'Close and Pay Cycle', ENABLED", () => {
    render(<CloseCycleConfirmModal {...baseProps()} />);
    const btn = screen.getByRole("button", { name: /Close and Pay Cycle/i });
    expect(btn).not.toBeDisabled();
    // Shows the sufficient-balance observation.
    expect(screen.getByText(/sufficient/i)).toBeTruthy();
  });

  it("WISE_BATCH + insufficient balance → 'Close and Pay Cycle', DISABLED + Refresh preview action", () => {
    const onRefreshPreview = vi.fn();
    render(
      <CloseCycleConfirmModal
        {...baseProps({
          wiseSplit: {
            wiseEligibleTotalCents: 10000,
            eligibleCount: 2,
            ineligibleCount: 0,
            balanceState: "insufficient",
            availableBalanceCents: 100,
          },
          onRefreshPreview,
        })}
      />,
    );
    const btn = screen.getByRole("button", { name: /Close and Pay Cycle/i });
    expect(btn).toBeDisabled();

    const refresh = screen.getByRole("button", { name: /Refresh preview/i });
    fireEvent.click(refresh);
    expect(onRefreshPreview).toHaveBeenCalledTimes(1);
  });

  it("WISE_BATCH + unknown balance → DISABLED (fail closed)", () => {
    render(
      <CloseCycleConfirmModal
        {...baseProps({
          wiseSplit: {
            wiseEligibleTotalCents: 10000,
            eligibleCount: 2,
            ineligibleCount: 0,
            balanceState: "unknown",
            availableBalanceCents: null,
          },
        })}
      />,
    );
    expect(
      screen.getByRole("button", { name: /Close and Pay Cycle/i }),
    ).toBeDisabled();
  });

  it("WISE_BATCH + zero eligible → 'Close Cycle', ENABLED (nobody paid now)", () => {
    render(
      <CloseCycleConfirmModal
        {...baseProps({
          wiseSplit: {
            wiseEligibleTotalCents: 0,
            eligibleCount: 0,
            ineligibleCount: 3,
            balanceState: "sufficient",
            availableBalanceCents: 50000,
          },
        })}
      />,
    );
    const btn = screen.getByRole("button", { name: /^Close Cycle$/i });
    expect(btn).not.toBeDisabled();
    expect(screen.queryByRole("button", { name: /Close and Pay Cycle/i })).toBeNull();
  });

  it("LEGACY_MANUAL → 'Close Cycle', ENABLED, states nobody is paid now", () => {
    render(
      <CloseCycleConfirmModal
        {...baseProps({ route: "LEGACY_MANUAL", wiseSplit: null })}
      />,
    );
    expect(screen.getByRole("button", { name: /^Close Cycle$/i })).not.toBeDisabled();
    expect(screen.getByText(/No creators will be paid now/i)).toBeTruthy();
  });

  it("CONNECT + positive debit → 'Close and Pay Cycle', ENABLED", () => {
    render(
      <CloseCycleConfirmModal
        {...baseProps({
          route: "CONNECT",
          wiseSplit: null,
          connectPreview: {
            breakdown: {
              creatorAmountCents: 9000,
              achFeeCents: 100,
              payoutFeesCents: 0,
              crossBorderFeesCents: 0,
              fxEstimateCents: 0,
            },
            totalDebitCents: 9100,
          },
        })}
      />,
    );
    expect(
      screen.getByRole("button", { name: /Close and Pay Cycle/i }),
    ).not.toBeDisabled();
  });

  it("preview loading → DISABLED", () => {
    render(
      <CloseCycleConfirmModal
        {...baseProps({ loading: true, route: null, wiseSplit: null })}
      />,
    );
    expect(ctaButton()).toBeDisabled();
  });

  it("preview error / unresolved route → 'Close and Pay Cycle', DISABLED, never auto-pay copy", () => {
    render(
      <CloseCycleConfirmModal
        {...baseProps({ previewError: true, route: null, wiseSplit: null })}
      />,
    );
    expect(
      screen.getByRole("button", { name: /Close and Pay Cycle/i }),
    ).toBeDisabled();
  });

  it("409 drift → shows the re-preview copy and DISABLES until a fresh preview", () => {
    render(
      <CloseCycleConfirmModal
        {...baseProps({ driftMessage: "The cycle changed since preview — review the updated totals." })}
      />,
    );
    expect(screen.getByText(/changed since preview/i)).toBeTruthy();
    // Even though the WISE_BATCH balance is sufficient, drift disables the CTA.
    expect(ctaButton()).toBeDisabled();
  });

  it("double-click fires onConfirm exactly ONCE (synchronous re-entrancy guard)", () => {
    let resolveConfirm: () => void = () => {};
    const onConfirm = vi.fn(
      () => new Promise<void>((r) => (resolveConfirm = r)),
    );
    render(<CloseCycleConfirmModal {...baseProps({ onConfirm })} />);
    const btn = screen.getByRole("button", { name: /Close and Pay Cycle/i });
    // Two synchronous clicks in the same tick (before any re-render disables it).
    fireEvent.click(btn);
    fireEvent.click(btn);
    expect(onConfirm).toHaveBeenCalledTimes(1);
    resolveConfirm();
  });
});

describe("CloseCycleConfirmModal — MIXED (per-creator rails)", () => {
  const mixedProps = (over: Record<string, unknown> = {}) =>
    baseProps({
      route: "MIXED" as const,
      connectPreview: {
        breakdown: {
          creatorAmountCents: 100_000,
          achFeeCents: 500,
          payoutFeesCents: 50,
          crossBorderFeesCents: 0,
          fxEstimateCents: 0,
        },
        totalDebitCents: 100_550,
        fundableCount: 2,
        planDigest: "cp1",
      },
      wiseSplit: {
        wiseEligibleTotalCents: 8_600,
        eligibleCount: 1,
        ineligibleCount: 0,
        digest: "w1",
        balanceState: "sufficient" as const,
        availableBalanceCents: 250_000,
      },
      railSummary: {
        wiseCount: 1,
        stripeCount: 2,
        manualCount: 3,
        autoOffCount: 1,
      },
      ...over,
    });

  beforeEach(() => vi.clearAllMocks());

  it("renders the split summary + both lanes; CTA 'Close and Pay Cycle' ENABLED when the Wise balance is sufficient", () => {
    render(<CloseCycleConfirmModal {...mixedProps()} />);
    expect(
      screen.getByText(
        "Paying 1 creator via Wise and 2 via Stripe; 3 remain for manual payout (1 with auto payout off).",
      ),
    ).toBeInTheDocument();
    // Wise-lane box + Connect fee box both render.
    expect(screen.getByText(/from your Wise balance now/)).toBeInTheDocument();
    expect(
      screen.getByText("Total debited from your bank"),
    ).toBeInTheDocument();
    const cta = ctaButton();
    expect(cta.textContent).toMatch(/Close and Pay Cycle/);
    expect(cta.disabled).toBe(false);
  });

  it("insufficient Wise balance BLOCKS the mixed close and names the WISE-lane amount (never the combined total)", () => {
    render(
      <CloseCycleConfirmModal
        {...mixedProps({
          wiseSplit: {
            wiseEligibleTotalCents: 8_600,
            eligibleCount: 1,
            ineligibleCount: 0,
            digest: "w1",
            balanceState: "insufficient" as const,
            availableBalanceCents: 4_000,
          },
        })}
      />,
    );
    expect(ctaButton().disabled).toBe(true);
    // "required" = the Wise-lane total ($86.00) — the ACH debit is NOT paid from
    // the Wise balance, so the combined figure ($1,091.50) must never appear here.
    expect(
      screen.getByText(/\$86\.00 required/),
    ).toBeInTheDocument();
    expect(screen.queryByText(/\$1,091\.50 required/)).not.toBeInTheDocument();
  });

  it("EMPTY wise lane on a mixed preview: an unknown balance must NOT block the Connect-only money", () => {
    render(
      <CloseCycleConfirmModal
        {...mixedProps({
          wiseSplit: {
            wiseEligibleTotalCents: 0,
            eligibleCount: 0,
            ineligibleCount: 1,
            digest: "w0",
            balanceState: "unknown" as const,
            availableBalanceCents: null,
          },
          railSummary: {
            wiseCount: 0,
            stripeCount: 2,
            manualCount: 1,
            autoOffCount: 0,
          },
        })}
      />,
    );
    const cta = ctaButton();
    expect(cta.textContent).toMatch(/Close and Pay Cycle/);
    expect(cta.disabled).toBe(false);
  });

  it("LEGACY_MANUAL with everyone auto-off names the toggle, not a false 'rail unavailable'", () => {
    render(
      <CloseCycleConfirmModal
        {...baseProps({
          route: "LEGACY_MANUAL" as const,
          wiseSplit: null,
          railSummary: {
            wiseCount: 0,
            stripeCount: 0,
            manualCount: 6,
            autoOffCount: 6,
            unsetCount: 0,
          },
        })}
      />,
    );
    expect(screen.getByText(/Auto payout is turned off\./)).toBeInTheDocument();
    expect(
      screen.queryByText(/currently unavailable/),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByText(/No payout method is set/),
    ).not.toBeInTheDocument();
  });

  it("LEGACY_MANUAL with everyone UNSET names 'no payout method set' (owner ruling, 2026-07-23) — not auto-off, not a false 'rail unavailable'", () => {
    render(
      <CloseCycleConfirmModal
        {...baseProps({
          route: "LEGACY_MANUAL" as const,
          wiseSplit: null,
          railSummary: {
            wiseCount: 0,
            stripeCount: 0,
            manualCount: 3,
            autoOffCount: 0,
            unsetCount: 3,
          },
        })}
      />,
    );
    expect(
      screen.getByText(/No payout method is set for these creators\./),
    ).toBeInTheDocument();
    expect(screen.queryByText(/Auto payout is turned off/)).not.toBeInTheDocument();
    expect(screen.queryByText(/currently unavailable/)).not.toBeInTheDocument();
    // The split summary itself uses the honest "(no payout method set)" copy.
    expect(
      screen.getByText("3 creators remain for manual payout (no payout method set)."),
    ).toBeInTheDocument();
  });

  it("LEGACY_MANUAL with a residual unnamed reason (no unset/auto-off dominates) falls back to the generic 'currently unavailable' copy, never naming one specific rail", () => {
    render(
      <CloseCycleConfirmModal
        {...baseProps({
          route: "LEGACY_MANUAL" as const,
          wiseSplit: null,
          railSummary: {
            wiseCount: 0,
            stripeCount: 0,
            manualCount: 2,
            autoOffCount: 0,
            unsetCount: 0,
          },
        })}
      />,
    );
    expect(
      screen.getByText(
        /Their chosen payout method is currently unavailable/,
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText(/Auto payout is turned off/)).not.toBeInTheDocument();
    expect(screen.queryByText(/No payout method is set/)).not.toBeInTheDocument();
  });
});
