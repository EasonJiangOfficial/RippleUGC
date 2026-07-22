/**
 * WISE-DESIGN-SPEC.md 2.3 / 4.1 / 7.1 — CTA copy contract for the close-cycle
 * button and confirm modal.
 *
 * Codex G2 regression: the button used to read "Close Cycle + Pay Creators"
 * for every auto-pay-eligible route. The contract is now exactly
 * "Close and Pay Cycle" when ready, "Close Cycle" otherwise — never the old
 * string, anywhere.
 */
import { describe, it, expect } from "vitest";
import {
  deriveConnectAutoPay,
  closeCycleButtonLabel,
  routeAutoPays,
  routeAutoPaysWithAmounts,
  manualPayoutRemainderLine,
  resolveCloseCycleState,
  type CloseCycleStateInput,
} from "@/lib/brand/close-cycle-label";

const OLD_BUG_STRING = "Close Cycle + Pay Creators";

describe("deriveConnectAutoPay", () => {
  it("true only when the probe is OK AND status is ACTIVE", () => {
    expect(deriveConnectAutoPay({ ok: true, status: "ACTIVE" })).toBe(true);
  });

  it("false when the global toggle is OFF (probe not OK / 404)", () => {
    // Endpoint 404s when the admin toggle is OFF — even a stale ACTIVE body.
    expect(deriveConnectAutoPay({ ok: false, status: "ACTIVE" })).toBe(false);
  });

  it("false when the brand has no live Connect funding source", () => {
    for (const status of [
      "NOT_STARTED",
      "PENDING",
      "VERIFYING",
      "FAILED",
      "DISABLED",
      null,
      undefined,
    ]) {
      expect(deriveConnectAutoPay({ ok: true, status })).toBe(false);
    }
  });
});

describe("closeCycleButtonLabel (Codex G2 fix)", () => {
  it('is exactly "Close and Pay Cycle" when auto-pay is active', () => {
    expect(closeCycleButtonLabel(true)).toBe("Close and Pay Cycle");
  });

  it('is exactly "Close Cycle" when auto-pay is not active (legacy manual payout)', () => {
    expect(closeCycleButtonLabel(false)).toBe("Close Cycle");
  });

  it("maps the two Connect-readiness signals end-to-end", () => {
    expect(
      closeCycleButtonLabel(deriveConnectAutoPay({ ok: true, status: "ACTIVE" })),
    ).toBe("Close and Pay Cycle");
    expect(
      closeCycleButtonLabel(
        deriveConnectAutoPay({ ok: true, status: "NOT_STARTED" }),
      ),
    ).toBe("Close Cycle");
    expect(
      closeCycleButtonLabel(deriveConnectAutoPay({ ok: false })),
    ).toBe("Close Cycle");
  });

  it("never returns the retired Codex G2 string for any boolean input", () => {
    expect(closeCycleButtonLabel(true)).not.toBe(OLD_BUG_STRING);
    expect(closeCycleButtonLabel(false)).not.toBe(OLD_BUG_STRING);
  });
});

describe("routeAutoPays (Codex F7)", () => {
  it("Connect and Wise-batch routes auto-pay", () => {
    expect(routeAutoPays("CONNECT")).toBe(true);
    expect(routeAutoPays("WISE_BATCH")).toBe(true);
  });

  it("the legacy/manual route does NOT auto-pay", () => {
    expect(routeAutoPays("LEGACY_MANUAL")).toBe(false);
  });

  it("a WISE_BATCH-routed brand's label reflects the resolved route (regression)", () => {
    // The bug: the label keyed on Connect autopay only, so a WISE_BATCH brand saw
    // the plain "Close Cycle" while the modal promised auto-pay.
    expect(closeCycleButtonLabel(routeAutoPays("WISE_BATCH"))).toBe(
      "Close and Pay Cycle",
    );
    expect(closeCycleButtonLabel(routeAutoPays("LEGACY_MANUAL"))).toBe(
      "Close Cycle",
    );
  });
});

// §4.1 row 5 (wave-2.5 addendum item 9): the auto-pay signal must fold in the previewed
// AMOUNTS so a zero-eligible / zero-debit close renders the truthful "Close Cycle".
describe("routeAutoPaysWithAmounts (§4.1 row 5 — zero-eligible / zero-debit truthfulness)", () => {
  it("WISE_BATCH auto-pays only with ≥1 eligible creator", () => {
    expect(
      routeAutoPaysWithAmounts("WISE_BATCH", { eligibleCount: 2, totalDebitCents: 0 }),
    ).toBe(true);
    // Zero eligible ⇒ nobody is paid ⇒ NOT an auto-pay close.
    expect(
      routeAutoPaysWithAmounts("WISE_BATCH", { eligibleCount: 0, totalDebitCents: 0 }),
    ).toBe(false);
  });

  it("CONNECT auto-pays only with a positive total debit", () => {
    expect(
      routeAutoPaysWithAmounts("CONNECT", { eligibleCount: 0, totalDebitCents: 10_131 }),
    ).toBe(true);
    // Zero debit ⇒ no fundable creator ⇒ NOT an auto-pay close.
    expect(
      routeAutoPaysWithAmounts("CONNECT", { eligibleCount: 0, totalDebitCents: 0 }),
    ).toBe(false);
  });

  it("LEGACY_MANUAL never auto-pays regardless of amounts", () => {
    expect(
      routeAutoPaysWithAmounts("LEGACY_MANUAL", {
        eligibleCount: 5,
        totalDebitCents: 9_999,
      }),
    ).toBe(false);
  });

  it("the button label is truthful for the zero-eligible / zero-debit cases", () => {
    // Both the WISE zero-eligible and CONNECT zero-debit closes render "Close Cycle".
    expect(
      closeCycleButtonLabel(
        routeAutoPaysWithAmounts("WISE_BATCH", { eligibleCount: 0, totalDebitCents: 0 }),
      ),
    ).toBe("Close Cycle");
    expect(
      closeCycleButtonLabel(
        routeAutoPaysWithAmounts("CONNECT", { eligibleCount: 0, totalDebitCents: 0 }),
      ),
    ).toBe("Close Cycle");
    // A real WISE payout still reads "Close and Pay Cycle".
    expect(
      closeCycleButtonLabel(
        routeAutoPaysWithAmounts("WISE_BATCH", { eligibleCount: 3, totalDebitCents: 0 }),
      ),
    ).toBe("Close and Pay Cycle");
  });
});

describe("manualPayoutRemainderLine (Codex F8)", () => {
  it("returns null when nobody falls to the manual lane", () => {
    expect(manualPayoutRemainderLine(0)).toBeNull();
    expect(manualPayoutRemainderLine(-3)).toBeNull();
    expect(manualPayoutRemainderLine(Number.NaN)).toBeNull();
  });

  it("renders the exact count and pluralization (singular)", () => {
    expect(manualPayoutRemainderLine(1)).toBe(
      "1 creator using other payout methods will remain for manual payout.",
    );
  });

  it("renders the exact count and pluralization (plural)", () => {
    expect(manualPayoutRemainderLine(4)).toBe(
      "4 creators using other payout methods will remain for manual payout.",
    );
  });
});

describe("resolveCloseCycleState (WISE-DESIGN-SPEC 4.1 table)", () => {
  const base: CloseCycleStateInput = {
    route: null,
    eligibleCount: 0,
    totalDebitCents: 0,
    previewError: false,
  };

  it("LEGACY_MANUAL -> Close Cycle, enabled, body states no creators paid now", () => {
    const result = resolveCloseCycleState({
      ...base,
      route: "LEGACY_MANUAL",
      eligibleCount: 3,
      totalDebitCents: 5000,
    });
    expect(result).toEqual({
      label: "Close Cycle",
      enabled: true,
      bodyCopyKey: "legacyManual",
    });
  });

  it("CONNECT, totalDebitCents > 0 -> Close and Pay Cycle, enabled", () => {
    const result = resolveCloseCycleState({
      ...base,
      route: "CONNECT",
      eligibleCount: 5,
      totalDebitCents: 12345,
    });
    expect(result).toEqual({
      label: "Close and Pay Cycle",
      enabled: true,
      bodyCopyKey: "connectReady",
    });
  });

  it("WISE_BATCH, eligibleCount > 0, balanceState=sufficient -> Close and Pay Cycle, enabled", () => {
    const result = resolveCloseCycleState({
      ...base,
      route: "WISE_BATCH",
      eligibleCount: 2,
      totalDebitCents: 1000,
      balanceState: "sufficient",
    });
    expect(result).toEqual({
      label: "Close and Pay Cycle",
      enabled: true,
      bodyCopyKey: "wiseSufficient",
    });
  });

  it("WISE_BATCH, balanceState=insufficient -> Close and Pay Cycle, DISABLED", () => {
    const result = resolveCloseCycleState({
      ...base,
      route: "WISE_BATCH",
      eligibleCount: 2,
      totalDebitCents: 1000,
      balanceState: "insufficient",
    });
    expect(result).toEqual({
      label: "Close and Pay Cycle",
      enabled: false,
      bodyCopyKey: "wiseInsufficientOrUnknown",
    });
  });

  it("WISE_BATCH, balanceState=unknown -> Close and Pay Cycle, DISABLED", () => {
    const result = resolveCloseCycleState({
      ...base,
      route: "WISE_BATCH",
      eligibleCount: 2,
      totalDebitCents: 1000,
      balanceState: "unknown",
    });
    expect(result).toEqual({
      label: "Close and Pay Cycle",
      enabled: false,
      bodyCopyKey: "wiseInsufficientOrUnknown",
    });
  });

  it("WISE_BATCH with balanceState omitted fails closed (treated as unknown)", () => {
    const result = resolveCloseCycleState({
      ...base,
      route: "WISE_BATCH",
      eligibleCount: 2,
      totalDebitCents: 1000,
    });
    expect(result.enabled).toBe(false);
    expect(result.bodyCopyKey).toBe("wiseInsufficientOrUnknown");
  });

  it("WISE_BATCH, eligibleCount=0 -> Close Cycle, enabled (zero-eligible)", () => {
    const result = resolveCloseCycleState({
      ...base,
      route: "WISE_BATCH",
      eligibleCount: 0,
      totalDebitCents: 0,
      balanceState: "sufficient",
    });
    expect(result).toEqual({
      label: "Close Cycle",
      enabled: true,
      bodyCopyKey: "zeroEligible",
    });
  });

  it("CONNECT, totalDebitCents=0 -> Close Cycle, enabled (zero-eligible)", () => {
    const result = resolveCloseCycleState({
      ...base,
      route: "CONNECT",
      eligibleCount: 3,
      totalDebitCents: 0,
    });
    expect(result).toEqual({
      label: "Close Cycle",
      enabled: true,
      bodyCopyKey: "zeroEligible",
    });
  });

  it("preview error -> Close and Pay Cycle DISABLED, never auto-pay copy", () => {
    const result = resolveCloseCycleState({
      ...base,
      route: "WISE_BATCH",
      eligibleCount: 5,
      totalDebitCents: 5000,
      balanceState: "sufficient",
      previewError: true,
    });
    expect(result).toEqual({
      label: "Close and Pay Cycle",
      enabled: false,
      bodyCopyKey: "previewError",
    });
  });

  it("unresolved route (null) -> Close and Pay Cycle DISABLED, never auto-pay copy", () => {
    const result = resolveCloseCycleState({
      ...base,
      route: null,
      eligibleCount: 5,
      totalDebitCents: 5000,
    });
    expect(result).toEqual({
      label: "Close and Pay Cycle",
      enabled: false,
      bodyCopyKey: "previewError",
    });
  });

  it("never returns the retired Codex G2 string for any resolved state", () => {
    const routes: Array<CloseCycleStateInput["route"]> = [
      "CONNECT",
      "WISE_BATCH",
      "LEGACY_MANUAL",
      null,
    ];
    const balanceStates: Array<CloseCycleStateInput["balanceState"]> = [
      "sufficient",
      "insufficient",
      "unknown",
      undefined,
    ];
    for (const route of routes) {
      for (const balanceState of balanceStates) {
        for (const previewError of [true, false]) {
          for (const eligibleCount of [0, 5]) {
            for (const totalDebitCents of [0, 1000]) {
              const result = resolveCloseCycleState({
                route,
                eligibleCount,
                totalDebitCents,
                balanceState,
                previewError,
              });
              expect(result.label).not.toBe(OLD_BUG_STRING);
              expect(["Close Cycle", "Close and Pay Cycle"]).toContain(
                result.label,
              );
            }
          }
        }
      }
    }
  });
});
