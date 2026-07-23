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
    chosenPayoutMethod: "WISE",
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
