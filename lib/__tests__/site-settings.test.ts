/**
 * Tests for lib/site-settings — the DB-backed Stripe Connect toggle read helper
 * that replaced the STRIPE_CONNECT_ENABLED env flag.
 *
 * Focus: default ON, the 30 s in-memory cache, and — critically for the money
 * kill-switch — that `{ fresh: true }` BYPASSES the cache so the worker halts
 * payouts within one tick instead of up to 30 s later (#6).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const upsert = vi.hoisted(() => vi.fn());
vi.mock("@/lib/prisma", () => ({
  prisma: { siteSettings: { upsert } },
}));

import {
  getSiteSettings,
  getStripeConnectEnabled,
  invalidateSettingsCache,
} from "@/lib/site-settings";

function row(stripeConnectEnabled: boolean) {
  return { id: "default", stripeConnectEnabled };
}

beforeEach(() => {
  invalidateSettingsCache();
  upsert.mockReset();
});

describe("getStripeConnectEnabled — default + read", () => {
  it("returns the row's value (a fresh SiteSettings row defaults ON)", async () => {
    upsert.mockResolvedValue(row(true));
    await expect(getStripeConnectEnabled()).resolves.toBe(true);
  });

  it("returns false when the stored toggle is OFF", async () => {
    upsert.mockResolvedValue(row(false));
    await expect(getStripeConnectEnabled()).resolves.toBe(false);
  });
});

describe("caching + #6 kill-switch freshness", () => {
  it("caches the cached read (one DB hit) but a FRESH read bypasses the stale cache", async () => {
    // First read populates the 30 s cache with the current DB value (ON).
    upsert.mockResolvedValue(row(true));
    await expect(getStripeConnectEnabled()).resolves.toBe(true);
    expect(upsert).toHaveBeenCalledTimes(1);

    // Admin flips the DB toggle OFF in another process.
    upsert.mockResolvedValue(row(false));

    // The CACHED read still returns the stale ON value (no new DB hit) — this is
    // exactly why non-money read seams may lag up to 30 s.
    await expect(getStripeConnectEnabled()).resolves.toBe(true);
    expect(upsert).toHaveBeenCalledTimes(1);

    // The FRESH read hits the DB again and sees the new OFF value immediately —
    // the money seams (worker tick, connect worker, cycle-close) use this so an
    // OFF-toggle halts payouts within one tick, not 30 s later.
    await expect(getStripeConnectEnabled({ fresh: true })).resolves.toBe(false);
    expect(upsert).toHaveBeenCalledTimes(2);
  });

  it("invalidateSettingsCache forces the next cached read back to the DB", async () => {
    upsert.mockResolvedValue(row(true));
    await getSiteSettings();
    expect(upsert).toHaveBeenCalledTimes(1);

    // Without invalidation the cache would serve the second read.
    await getSiteSettings();
    expect(upsert).toHaveBeenCalledTimes(1);

    invalidateSettingsCache();
    await getSiteSettings();
    expect(upsert).toHaveBeenCalledTimes(2);
  });

  it("a fresh read refreshes the cache so later cached reads see the new value", async () => {
    upsert.mockResolvedValue(row(true));
    await getStripeConnectEnabled(); // cache ON
    upsert.mockResolvedValue(row(false));
    await getStripeConnectEnabled({ fresh: true }); // fresh OFF, refreshes cache
    // A subsequent CACHED read now returns the refreshed OFF value.
    await expect(getStripeConnectEnabled()).resolves.toBe(false);
  });
});
