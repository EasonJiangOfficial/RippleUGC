/**
 * `getTrendingDropsEnabled` — the Discord trending-drops platform kill
 * switch's READ semantics (U6 of tmp/PLAN-discord-trending-drops.md, §7).
 *
 * Mirrors `wiseAllSendsEnabled`'s FAIL-CLOSED posture, not PayPal's
 * fail-open one — deliberately the OPPOSITE default reasoning from the
 * escrow kill switch: skipping one trending-video drop costs nothing, so
 * the cheap direction is the safe one. An absent SiteSettings row (a
 * fresh/unseeded DB, or a deploy-ordering window) must never START posting.
 *
 * Lives in its own file, like the PayPal kill-switch suite, so the posture
 * is legible on its own rather than buried as one assertion in the Wise
 * fail-closed suite.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const findUnique = vi.hoisted(() => vi.fn());
vi.mock("@/lib/prisma", () => ({
  prisma: { siteSettings: { findUnique } },
}));

import { getTrendingDropsEnabled, invalidateSettingsCache } from "@/lib/site-settings";

function row(overrides: Record<string, unknown> = {}) {
  return {
    id: "default",
    stripeConnectEnabled: true,
    wiseAutoBatchEnabled: false,
    wiseAllSendsEnabled: false,
    paypalAllSendsEnabled: true,
    trendingDropsEnabled: false,
    payoutLaunchAllowlist: [] as string[],
    ...overrides,
  };
}

beforeEach(() => {
  invalidateSettingsCache();
  findUnique.mockReset();
});

describe("getTrendingDropsEnabled — default OFF, fail-closed on an absent row", () => {
  it("a seeded row at its schema default (false) refuses", async () => {
    findUnique.mockResolvedValue(row({ trendingDropsEnabled: false }));
    await expect(getTrendingDropsEnabled()).resolves.toBe(false);
  });

  it("returns true once an admin has opted in", async () => {
    findUnique.mockResolvedValue(row({ trendingDropsEnabled: true }));
    await expect(getTrendingDropsEnabled()).resolves.toBe(true);
  });

  it("FAILS CLOSED (false) when the SiteSettings row is entirely absent", async () => {
    findUnique.mockResolvedValue(null);
    await expect(getTrendingDropsEnabled()).resolves.toBe(false);
  });

  it("{ fresh: true } bypasses the 30s cache — a flip is visible within one read", async () => {
    findUnique.mockResolvedValueOnce(row({ trendingDropsEnabled: false }));
    await expect(getTrendingDropsEnabled()).resolves.toBe(false); // primes the cache

    findUnique.mockResolvedValueOnce(row({ trendingDropsEnabled: true }));
    // Without fresh, the cached `false` would still be returned.
    await expect(getTrendingDropsEnabled({ fresh: true })).resolves.toBe(true);
    expect(findUnique).toHaveBeenCalledTimes(2);
  });

  it("without fresh, a stale cached value survives until the TTL — proving fresh matters", async () => {
    findUnique.mockResolvedValueOnce(row({ trendingDropsEnabled: false }));
    await expect(getTrendingDropsEnabled()).resolves.toBe(false);

    findUnique.mockResolvedValueOnce(row({ trendingDropsEnabled: true }));
    await expect(getTrendingDropsEnabled()).resolves.toBe(false); // still cached
    expect(findUnique).toHaveBeenCalledTimes(1);
  });
});
