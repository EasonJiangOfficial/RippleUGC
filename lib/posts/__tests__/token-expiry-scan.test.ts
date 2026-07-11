/**
 * Tests for lib/posts/token-expiry-scan.ts — the token-expiry-alerts cron's
 * query + grouping logic (health-sweep #40).
 *
 * Decisive properties:
 *   - the `where` clause includes a PFM account ONLY when needsReauthAt is
 *     set (not via the old blanket provider exclusion);
 *   - non-PFM (direct) accounts are completely unaffected — same tokenExpiresAt
 *     `lte` filter as before;
 *   - grouping: non-PFM daysUntilExpiry math is byte-identical to before;
 *     a PFM row (no tokenExpiresAt) reports 0 days ("Expired"), not a crash
 *     on a null `.getTime()`.
 */
import { describe, it, expect } from "vitest";
import {
  buildTokenExpiryWhereClause,
  groupExpiringAccountsByEmail,
  type ExpiringAccountRow,
} from "@/lib/posts/token-expiry-scan";

describe("buildTokenExpiryWhereClause", () => {
  it("includes the non-PFM tokenExpiresAt branch and the PFM needsReauthAt branch, both gated on disconnectedAt: null", () => {
    const sevenDaysFromNow = new Date("2026-07-18T00:00:00Z");
    const where = buildTokenExpiryWhereClause(sevenDaysFromNow);

    expect(where).toEqual({
      disconnectedAt: null,
      OR: [
        {
          provider: { not: "POST_FOR_ME" },
          tokenExpiresAt: { lte: sevenDaysFromNow },
        },
        {
          provider: "POST_FOR_ME",
          needsReauthAt: { not: null },
        },
      ],
    });
  });
});

describe("groupExpiringAccountsByEmail", () => {
  const now = new Date("2026-07-11T00:00:00Z");

  function row(overrides: Partial<ExpiringAccountRow> = {}): ExpiringAccountRow {
    return {
      platform: "TIKTOK",
      username: "creator",
      tokenExpiresAt: null,
      user: { email: "user@example.com" },
      ...overrides,
    };
  }

  it("non-PFM: computes daysUntilExpiry from tokenExpiresAt exactly as before (byte-identical math)", () => {
    const threeDaysOut = new Date(now.getTime() + 3 * 24 * 60 * 60 * 1000);
    const byUser = groupExpiringAccountsByEmail(
      [row({ tokenExpiresAt: threeDaysOut })],
      now,
    );

    expect(byUser.get("user@example.com")).toEqual([
      { platform: "TIKTOK", username: "creator", daysUntilExpiry: 3 },
    ]);
  });

  it("non-PFM: an already-past tokenExpiresAt clamps to 0, never negative", () => {
    const yesterday = new Date(now.getTime() - 24 * 60 * 60 * 1000);
    const byUser = groupExpiringAccountsByEmail(
      [row({ tokenExpiresAt: yesterday })],
      now,
    );

    expect(byUser.get("user@example.com")?.[0].daysUntilExpiry).toBe(0);
  });

  it("PFM (needsReauthAt-matched) row has tokenExpiresAt null and reports 0 days (Expired) instead of crashing", () => {
    const byUser = groupExpiringAccountsByEmail(
      [row({ platform: "TIKTOK", tokenExpiresAt: null })],
      now,
    );

    expect(byUser.get("user@example.com")?.[0]).toEqual({
      platform: "TIKTOK",
      username: "creator",
      daysUntilExpiry: 0,
    });
  });

  it("skips a row with no user email", () => {
    const byUser = groupExpiringAccountsByEmail(
      [row({ user: { email: null } })],
      now,
    );

    expect(byUser.size).toBe(0);
  });

  it("groups multiple accounts for the same user under one email key", () => {
    const byUser = groupExpiringAccountsByEmail(
      [
        row({ platform: "TIKTOK", username: "tt-creator", tokenExpiresAt: null }),
        row({
          platform: "INSTAGRAM",
          username: "ig-creator",
          tokenExpiresAt: new Date(now.getTime() + 2 * 24 * 60 * 60 * 1000),
        }),
      ],
      now,
    );

    expect(byUser.get("user@example.com")).toHaveLength(2);
  });

  it("separates accounts for different users into different email keys", () => {
    const byUser = groupExpiringAccountsByEmail(
      [
        row({ user: { email: "a@example.com" } }),
        row({ user: { email: "b@example.com" } }),
      ],
      now,
    );

    expect(byUser.size).toBe(2);
    expect(byUser.get("a@example.com")).toHaveLength(1);
    expect(byUser.get("b@example.com")).toHaveLength(1);
  });
});
