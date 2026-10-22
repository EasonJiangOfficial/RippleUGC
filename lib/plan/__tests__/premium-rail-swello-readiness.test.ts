// SPEC CHANGE (owner 2026-10-21, verbatim): "turn off boosted posting across
// the board for everyone, swello is disconinuiign services". This file used to
// pin that Swello readiness switched the boosted rail ON. Now no env, plan or
// credit state can switch it on: the gate is closed for everyone.
import { afterEach, expect, it, vi } from "vitest";
const getCreditBalance = vi.hoisted(() => vi.fn());
vi.mock("@/lib/credits/account", () => ({ getCreditBalance }));
import { resolvePremiumRailGate } from "../premium-rail-gate";
afterEach(() => vi.unstubAllEnvs());
it("is closed for PRO and MAX even with Swello sending switched on", async () => {
  vi.stubEnv("SWELLO_API_KEY", "synthetic");
  vi.stubEnv("SWELLO_SCHEDULE_DISPATCH_ENABLED", "true");
  getCreditBalance.mockResolvedValue({ balanceCredits: 500, status: "ACTIVE" });
  for (const plan of ["PRO", "MAX"] as const) {
    const gate = await resolvePremiumRailGate("u1", plan, true);
    expect(gate.planEligible).toBe(false);
    expect(gate.railAvailable).toBe(false);
  }
});
it("is closed when Swello sending is disabled too", async () => {
  vi.stubEnv("SWELLO_API_KEY", "synthetic");
  vi.stubEnv("SWELLO_SCHEDULE_DISPATCH_ENABLED", "false");
  expect((await resolvePremiumRailGate("u1", "MAX", false)).railAvailable).toBe(false);
});
