/**
 * Tests for lib/payout/launch-gate — the single fail-closed Wise-launch rollout gate
 * (WISE-DESIGN-SPEC.md §3.1). Proves the four load-bearing properties:
 *   • defaults OFF     — an EMPTY allowlist (the seeded default) blocks every Wise rail;
 *   • allowlist member — a brand in the allowlist may use WISE + MANUAL_WISE;
 *   • PayPal ALWAYS blocked — regardless of allowlist, and WITHOUT any settings read;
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
  // Default to the seeded fail-closed state (empty allowlist) unless a test overrides.
  getPayoutLaunchAllowlist.mockResolvedValue([]);
});

describe("defaults OFF — empty allowlist blocks every Wise rail (fail-closed)", () => {
  for (const rail of ["WISE", "MANUAL_WISE"] as const) {
    it(`assertPayoutLaunchAllowed(${rail}) throws NOT_ALLOWLISTED when the allowlist is empty`, async () => {
      getPayoutLaunchAllowlist.mockResolvedValue([]);
      await expect(assertPayoutLaunchAllowed(BRAND, rail)).rejects.toBeInstanceOf(
        PayoutLaunchBlockedError,
      );
      await expect(assertPayoutLaunchAllowed(BRAND, rail)).rejects.toMatchObject({
        rail,
        reason: "NOT_ALLOWLISTED",
      });
    });
  }

  it("resolveEffectivePayoutGate reports Wise OFF for a non-allowlisted brand", async () => {
    getPayoutLaunchAllowlist.mockResolvedValue([]);
    const gate = await resolveEffectivePayoutGate(BRAND);
    expect(gate).toMatchObject({
      brandId: BRAND,
      allowlisted: false,
      wiseAllowed: false,
      manualWiseAllowed: false,
      connectAllowed: true,
      paypalAllowed: false,
    });
  });
});

describe("allowlist membership — an allowlisted brand may use the Wise rails", () => {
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
      paypalAllowed: false,
    });
  });
});

describe("PayPal is ALWAYS blocked — and without any settings read", () => {
  it("throws PAYPAL_BLOCKED even when the brand is allowlisted", async () => {
    getPayoutLaunchAllowlist.mockResolvedValue([BRAND]);
    await expect(assertPayoutLaunchAllowed(BRAND, "PAYPAL")).rejects.toMatchObject({
      rail: "PAYPAL",
      reason: "PAYPAL_BLOCKED",
    });
  });

  it("short-circuits BEFORE reading the allowlist (zero settings/provider work)", async () => {
    await expect(assertPayoutLaunchAllowed(BRAND, "PAYPAL")).rejects.toBeInstanceOf(
      PayoutLaunchBlockedError,
    );
    expect(getPayoutLaunchAllowlist).not.toHaveBeenCalled();
  });

  it("resolveEffectivePayoutGate always reports PayPal OFF", async () => {
    getPayoutLaunchAllowlist.mockResolvedValue([BRAND]);
    const gate = await resolveEffectivePayoutGate(BRAND);
    expect(gate.paypalAllowed).toBe(false);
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
    getPayoutLaunchAllowlist.mockResolvedValue([]);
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
