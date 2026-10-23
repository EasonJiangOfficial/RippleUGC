import { afterEach, describe, expect, it, vi } from "vitest";

import { loginRateLimitMax } from "@/lib/auth/credentials";

/**
 * The login limiter's dev override must never reach production. See the
 * docblock on `loginRateLimitMax` (owner, 2026-09-04: the shared seeded
 * account locked the owner out while agents signed in beside them).
 */
describe("loginRateLimitMax", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("is 10 when nothing is set", () => {
    vi.stubEnv("NODE_ENV", "development");
    vi.stubEnv("DEV_LOGIN_RATE_LIMIT_MAX", "");
    expect(loginRateLimitMax()).toBe(10);
  });

  it("honours DEV_LOGIN_RATE_LIMIT_MAX outside production", () => {
    vi.stubEnv("NODE_ENV", "development");
    vi.stubEnv("DEV_LOGIN_RATE_LIMIT_MAX", "1000");
    expect(loginRateLimitMax()).toBe(1000);
  });

  it("ignores the variable in production", () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("DEV_LOGIN_RATE_LIMIT_MAX", "1000");
    expect(loginRateLimitMax()).toBe(10);
  });

  it("ignores junk values", () => {
    vi.stubEnv("NODE_ENV", "development");
    for (const junk of ["0", "-5", "abc", "1.5"]) {
      vi.stubEnv("DEV_LOGIN_RATE_LIMIT_MAX", junk);
      expect(loginRateLimitMax()).toBe(10);
    }
  });
});
