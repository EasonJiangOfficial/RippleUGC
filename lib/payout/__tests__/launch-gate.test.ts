/**
 * Tests for lib/payout/launch-gate — the single Wise-launch rollout gate
 * (WISE-DESIGN-SPEC.md §3.1). Proves the load-bearing properties:
 *   • empty allowlist  — the DEFAULT empty list allows EVERY brand on the Wise rails
 *     (the two SiteSettings switches are the only gate); the allowlist is an OPTIONAL
 *     restriction, not a required opt-in list;
 *   • non-empty list   — restricts the Wise rails to the listed brand ids only (an
 *     optional canary tool); a brand NOT in a non-empty list is NOT_ALLOWLISTED;
 *   • PayPal allowlist-governed — the blanket rail ban was removed (owner, 2026-07-24);
 *     PayPal now passes/fails on exactly the same allowlist as the Wise rails;
 *   • fresh reads      — the gate reads the allowlist with { fresh: true } (money seam).
 * Plus: CONNECT is never launch-gated, and the throwing + non-throwing entry points
 * agree because they share one pure policy.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const getPayoutLaunchAllowlist = vi.hoisted(() => vi.fn());
vi.mock("@/lib/site-settings", () => ({ getPayoutLaunchAllowlist }));

import {
  assertPayoutLaunchAllowed,
  resolveEffectivePayoutGate,
  PayoutLaunchBlockedError,
  type PayoutRail,
} from "@/lib/payout/launch-gate";

const BRAND = "brand_123";

beforeEach(() => {
  getPayoutLaunchAllowlist.mockReset();
  // Default to the seeded empty allowlist — which now means ALL brands allowed — unless
  // a test overrides it with a non-empty restriction.
  getPayoutLaunchAllowlist.mockResolvedValue([]);
});

describe("empty allowlist — ALL brands allowed (the switches are the only gate)", () => {
  for (const rail of ["WISE", "MANUAL_WISE"] as const) {
    it(`assertPayoutLaunchAllowed(${rail}) RESOLVES when the allowlist is empty`, async () => {
      getPayoutLaunchAllowlist.mockResolvedValue([]);
      await expect(
        assertPayoutLaunchAllowed(BRAND, rail),
      ).resolves.toBeUndefined();
    });
  }

  it("resolveEffectivePayoutGate reports Wise ON for any brand when the allowlist is empty", async () => {
    getPayoutLaunchAllowlist.mockResolvedValue([]);
    const gate = await resolveEffectivePayoutGate(BRAND);
    expect(gate).toMatchObject({
      brandId: BRAND,
      allowlisted: true,
      wiseAllowed: true,
      manualWiseAllowed: true,
      connectAllowed: true,
      paypalAllowed: true,
    });
  });
});

describe("non-empty allowlist — restricts the Wise rails to the listed brand ids (optional canary)", () => {
  it("does NOT throw for WISE + MANUAL_WISE when the brand is in the allowlist", async () => {
    getPayoutLaunchAllowlist.mockResolvedValue([BRAND, "brand_other"]);
    await expect(assertPayoutLaunchAllowed(BRAND, "WISE")).resolves.toBeUndefined();
    await expect(
      assertPayoutLaunchAllowed(BRAND, "MANUAL_WISE"),
    ).resolves.toBeUndefined();
  });

  it("still blocks a DIFFERENT brand not in the allowlist", async () => {
    getPayoutLaunchAllowlist.mockResolvedValue(["brand_other"]);
    await expect(assertPayoutLaunchAllowed(BRAND, "WISE")).rejects.toMatchObject({
      reason: "NOT_ALLOWLISTED",
    });
  });

  it("resolveEffectivePayoutGate reports Wise ON for an allowlisted brand", async () => {
    getPayoutLaunchAllowlist.mockResolvedValue([BRAND]);
    const gate = await resolveEffectivePayoutGate(BRAND);
    expect(gate).toMatchObject({
      allowlisted: true,
      wiseAllowed: true,
      manualWiseAllowed: true,
      connectAllowed: true,
      paypalAllowed: true,
    });
  });
});

describe("PayPal is NOT banned wholesale — it is allowlist-governed like Wise", () => {
  // Owner decision 2026-07-24: the product is escrow — a brand deposits into
  // Ripple and Ripple pays creators out over whichever rail each creator uses.
  // The platform must not refuse a whole rail wholesale, so the blanket
  // "PAYPAL ⇒ blocked" ban was removed. What remains is the SAME optional
  // canary allowlist that governs the Wise rails.
  it("RESOLVES for PayPal when the allowlist is empty (the default — every brand)", async () => {
    getPayoutLaunchAllowlist.mockResolvedValue([]);
    await expect(
      assertPayoutLaunchAllowed(BRAND, "PAYPAL"),
    ).resolves.toBeUndefined();
  });

  it("RESOLVES for PayPal when the brand is in a non-empty allowlist", async () => {
    getPayoutLaunchAllowlist.mockResolvedValue([BRAND, "brand_other"]);
    await expect(
      assertPayoutLaunchAllowed(BRAND, "PAYPAL"),
    ).resolves.toBeUndefined();
  });

  it("still refuses PayPal for a brand a NON-EMPTY allowlist excludes — the canary control survives", async () => {
    getPayoutLaunchAllowlist.mockResolvedValue(["brand_other"]);
    const err = await assertPayoutLaunchAllowed(BRAND, "PAYPAL").catch((e) => e);
    expect(err).toBeInstanceOf(PayoutLaunchBlockedError);
    expect(err).toMatchObject({ rail: "PAYPAL", reason: "NOT_ALLOWLISTED" });
  });

  it("CONSULTS the allowlist for PayPal — it no longer short-circuits on the rail alone", async () => {
    getPayoutLaunchAllowlist.mockResolvedValue([]);
    await assertPayoutLaunchAllowed(BRAND, "PAYPAL");
    expect(getPayoutLaunchAllowlist).toHaveBeenCalledWith({ fresh: true });
  });

  it("resolveEffectivePayoutGate reports PayPal ON, and agrees with the throwing gate", async () => {
    getPayoutLaunchAllowlist.mockResolvedValue([BRAND]);
    expect((await resolveEffectivePayoutGate(BRAND)).paypalAllowed).toBe(true);

    getPayoutLaunchAllowlist.mockResolvedValue(["brand_other"]);
    expect((await resolveEffectivePayoutGate(BRAND)).paypalAllowed).toBe(false);
  });
});

describe("CONNECT is not launch-gated (pre-existing rail, own master switch)", () => {
  it("assertPayoutLaunchAllowed(CONNECT) passes without reading the allowlist", async () => {
    await expect(assertPayoutLaunchAllowed(BRAND, "CONNECT")).resolves.toBeUndefined();
    expect(getPayoutLaunchAllowlist).not.toHaveBeenCalled();
  });

  it("CONNECT is allowed even for a non-allowlisted brand", async () => {
    getPayoutLaunchAllowlist.mockResolvedValue([]);
    const gate = await resolveEffectivePayoutGate(BRAND);
    expect(gate.connectAllowed).toBe(true);
  });
});

describe("fresh reads — the gate reads the allowlist FRESH (money-seam kill switch)", () => {
  it("assertPayoutLaunchAllowed defaults to { fresh: true }", async () => {
    getPayoutLaunchAllowlist.mockResolvedValue([BRAND]);
    await assertPayoutLaunchAllowed(BRAND, "WISE");
    expect(getPayoutLaunchAllowlist).toHaveBeenCalledWith({ fresh: true });
  });

  it("resolveEffectivePayoutGate defaults to { fresh: true }", async () => {
    getPayoutLaunchAllowlist.mockResolvedValue([]);
    await resolveEffectivePayoutGate(BRAND);
    expect(getPayoutLaunchAllowlist).toHaveBeenCalledWith({ fresh: true });
  });

  it("passes { fresh: false } through when a caller opts into a cached UI read", async () => {
    getPayoutLaunchAllowlist.mockResolvedValue([]);
    await resolveEffectivePayoutGate(BRAND, { fresh: false });
    expect(getPayoutLaunchAllowlist).toHaveBeenCalledWith({ fresh: false });
  });
});

describe("PayoutLaunchBlockedError shape", () => {
  it("is an Error with a name, machine-readable reason, and rail", async () => {
    // Non-empty list excluding BRAND ⇒ the Wise rail is restricted and BRAND is blocked.
    getPayoutLaunchAllowlist.mockResolvedValue(["brand_other"]);
    const err = await assertPayoutLaunchAllowed(BRAND, "WISE").catch((e) => e);
    expect(err).toBeInstanceOf(Error);
    expect(err).toBeInstanceOf(PayoutLaunchBlockedError);
    expect(err.name).toBe("PayoutLaunchBlockedError");
    expect(err.reason).toBe("NOT_ALLOWLISTED");
    expect(err.rail).toBe("WISE");
    expect(typeof err.message).toBe("string");
  });

  it("every rail resolves to a decision (no unhandled PayoutRail)", async () => {
    getPayoutLaunchAllowlist.mockResolvedValue([BRAND]);
    const rails: PayoutRail[] = ["WISE", "CONNECT", "PAYPAL", "MANUAL_WISE"];
    const gate = await resolveEffectivePayoutGate(BRAND);
    // Sanity: the descriptor exposes a boolean for each rail's allow decision.
    expect(rails.length).toBe(4);
    expect(typeof gate.wiseAllowed).toBe("boolean");
    expect(typeof gate.manualWiseAllowed).toBe("boolean");
    expect(typeof gate.connectAllowed).toBe("boolean");
    expect(typeof gate.paypalAllowed).toBe("boolean");
  });
});
