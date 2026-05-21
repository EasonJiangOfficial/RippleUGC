/**
 * Tests for the JWT role-staleness rule (audit scenarios P1-8).
 *
 * The `jwt` callback re-reads `role`/`adminRole` from the DB once the token's
 * cached snapshot is older than ROLE_REFRESH_INTERVAL_MS, so an admin
 * promote/demote propagates in minutes instead of waiting for the full token
 * lifetime.
 */
import { describe, it, expect } from "vitest";
import { shouldRefreshRole, ROLE_REFRESH_INTERVAL_MS } from "../auth";

describe("shouldRefreshRole", () => {
  const now = 1_700_000_000_000;

  it("refreshes when the token has never been role-checked", () => {
    expect(shouldRefreshRole(undefined, now)).toBe(true);
  });

  it("does not refresh immediately after a check", () => {
    expect(shouldRefreshRole(now, now)).toBe(false);
  });

  it("does not refresh just inside the interval", () => {
    expect(shouldRefreshRole(now - ROLE_REFRESH_INTERVAL_MS + 1, now)).toBe(
      false,
    );
  });

  it("refreshes once the interval has elapsed", () => {
    expect(shouldRefreshRole(now - ROLE_REFRESH_INTERVAL_MS - 1, now)).toBe(
      true,
    );
  });

  it("uses a short interval (role changes propagate within minutes, not days)", () => {
    expect(ROLE_REFRESH_INTERVAL_MS).toBeLessThanOrEqual(10 * 60 * 1000);
  });
});
