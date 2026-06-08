/**
 * 2FA master kill-switch (TWO_FACTOR_ENABLED=false) — when 2FA is disabled the
 * authorize gate must admit ANY valid-password login without a trusted device
 * or a 2fa-passed flag (the password was already validated upstream). Default
 * (flag unset → true) is covered by the existing auth-2fa-gate tests.
 */
import { describe, it, expect, vi } from "vitest";

vi.mock("@/lib/feature-flags", () => ({
  TWO_FACTOR_ENABLED: false,
  WARMUP_FEATURE_ENABLED: false,
  WARMUP_FEATURE_ENABLED_PUBLIC: false,
}));

import { passesTwoFactorGate } from "@/lib/auth/authorize-gate";

describe("2FA kill-switch — passesTwoFactorGate", () => {
  it("returns true with no device cookie / no headers when 2FA is OFF", async () => {
    expect(await passesTwoFactorGate("user-1", undefined)).toBe(true);
  });

  it("returns true even with an empty/foreign cookie header when 2FA is OFF", async () => {
    expect(await passesTwoFactorGate("user-2", { cookie: "other=1" })).toBe(true);
  });
});
