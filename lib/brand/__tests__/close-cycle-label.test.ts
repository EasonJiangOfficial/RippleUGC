/**
 * Tests for the dynamic "Close Cycle" button label. The button should only
 * promise "+ Pay Creators" when closing the cycle actually auto-pays via Stripe
 * Connect — i.e. the global toggle is ON (funding-source probe OK) AND the brand
 * has an ACTIVE Connect funding source.
 */
import { describe, it, expect } from "vitest";
import {
  deriveConnectAutoPay,
  closeCycleButtonLabel,
  routeAutoPays,
  manualPayoutRemainderLine,
} from "@/lib/brand/close-cycle-label";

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

describe("closeCycleButtonLabel", () => {
  it("promises payment when Connect auto-pay is active", () => {
    expect(closeCycleButtonLabel(true)).toBe("Close Cycle + Pay Creators");
  });

  it("is the plain close label when auto-pay is not active (legacy manual payout)", () => {
    expect(closeCycleButtonLabel(false)).toBe("Close Cycle");
  });

  it("maps the two Connect-readiness signals end-to-end", () => {
    expect(
      closeCycleButtonLabel(deriveConnectAutoPay({ ok: true, status: "ACTIVE" })),
    ).toBe("Close Cycle + Pay Creators");
    expect(
      closeCycleButtonLabel(
        deriveConnectAutoPay({ ok: true, status: "NOT_STARTED" }),
      ),
    ).toBe("Close Cycle");
    expect(
      closeCycleButtonLabel(deriveConnectAutoPay({ ok: false })),
    ).toBe("Close Cycle");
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
      "Close Cycle + Pay Creators",
    );
    expect(closeCycleButtonLabel(routeAutoPays("LEGACY_MANUAL"))).toBe(
      "Close Cycle",
    );
  });
});

describe("manualPayoutRemainderLine (Codex F8)", () => {
  it("returns null when nobody falls to the manual lane", () => {
    expect(manualPayoutRemainderLine(0)).toBeNull();
    expect(manualPayoutRemainderLine(-3)).toBeNull();
    expect(manualPayoutRemainderLine(Number.NaN)).toBeNull();
  });

  it("renders the exact count and pluralization", () => {
    expect(manualPayoutRemainderLine(1)).toBe(
      "1 creator using other payout methods will remain for manual payout.",
    );
    expect(manualPayoutRemainderLine(4)).toBe(
      "4 creators using other payout methods will remain for manual payout.",
    );
  });
});
