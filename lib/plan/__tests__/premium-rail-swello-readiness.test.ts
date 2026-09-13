import { afterEach, expect, it, vi } from "vitest";
vi.mock("@/lib/credits/account", () => ({ getCreditBalance: vi.fn() }));
import { resolvePremiumRailGate } from "../premium-rail-gate";
afterEach(() => vi.unstubAllEnvs());
it("offers Boosted from Swello readiness without legacy Sheet credentials", async () => {
  vi.stubEnv("HANDOFF_SHEET_ID", "");
  vi.stubEnv("HANDOFF_SHEET_REFRESH_TOKEN", "");
  vi.stubEnv("SWELLO_API_KEY", "synthetic");
  vi.stubEnv("SWELLO_SCHEDULE_DISPATCH_ENABLED", "true");
  expect((await resolvePremiumRailGate("u1", "MAX", false)).railAvailable).toBe(true);
});
it("reports unavailable when Swello sending is disabled", async () => {
  vi.stubEnv("SWELLO_API_KEY", "synthetic");
  vi.stubEnv("SWELLO_SCHEDULE_DISPATCH_ENABLED", "false");
  expect((await resolvePremiumRailGate("u1", "MAX", false)).railAvailable).toBe(false);
});
