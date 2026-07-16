/**
 * Tests for lib/site-settings — the DB-backed Stripe Connect toggle read helper
 * that replaced the STRIPE_CONNECT_ENABLED env flag.
 *
 * Focus: default ON, the 30 s in-memory cache, and — critically for the money
 * kill-switch — that `{ fresh: true }` BYPASSES the cache so the worker halts
 * payouts within one tick instead of up to 30 s later (#6).
 *
 * K-5 (codex findings 4 + 7): the read path is now a PURE READ — `findUnique` +
 * in-memory defaults, NEVER a write-capable `upsert`. These tests PROVE no write
 * statement is issued on the read/preview path (the funding-preview GET and the
 * funding-locked transfer tx both reach getSiteSettings).
 *
 * L-2 (Lens-3 LOW#2): a genuinely MISSING row yields the NON-money schema defaults
 * but fails the two payout money seams CLOSED (stripeConnectEnabled +
 * wisePayoutsEnabled → false) — a missing settings row must never enable money
 * movement. When the row EXISTS its real values win (the fail-closed path is never
 * consulted).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const findUnique = vi.hoisted(() => vi.fn());
const upsert = vi.hoisted(() => vi.fn());
const create = vi.hoisted(() => vi.fn());
const update = vi.hoisted(() => vi.fn());
vi.mock("@/lib/prisma", () => ({
  prisma: { siteSettings: { findUnique, upsert, create, update } },
}));

import {
  getSiteSettings,
  getStripeConnectEnabled,
  getWisePayoutsEnabled,
  invalidateSettingsCache,
} from "@/lib/site-settings";

function row(overrides: Partial<{ stripeConnectEnabled: boolean; wisePayoutsEnabled: boolean }> = {}) {
  return {
    id: "default",
    stripeConnectEnabled: true,
    wisePayoutsEnabled: true,
    ...overrides,
  };
}

beforeEach(() => {
  invalidateSettingsCache();
  findUnique.mockReset();
  upsert.mockReset();
  create.mockReset();
  update.mockReset();
});

describe("getStripeConnectEnabled — default + read", () => {
  it("returns the row's value (a fresh SiteSettings row defaults ON)", async () => {
    findUnique.mockResolvedValue(row({ stripeConnectEnabled: true }));
    await expect(getStripeConnectEnabled()).resolves.toBe(true);
  });

  it("returns false when the stored toggle is OFF", async () => {
    findUnique.mockResolvedValue(row({ stripeConnectEnabled: false }));
    await expect(getStripeConnectEnabled()).resolves.toBe(false);
  });
});

describe("K-5: PURE READ — never a write-capable upsert/create", () => {
  it("uses findUnique and NEVER upserts/creates when the row exists", async () => {
    findUnique.mockResolvedValue(row());
    await getSiteSettings();
    expect(findUnique).toHaveBeenCalledTimes(1);
    expect(findUnique).toHaveBeenCalledWith({ where: { id: "default" } });
    // The read/preview path AND the funding-locked transfer path both reach here;
    // a write would make the GET a writer + take a second pooled connection under lock.
    expect(upsert).not.toHaveBeenCalled();
    expect(create).not.toHaveBeenCalled();
    expect(update).not.toHaveBeenCalled();
  });

  it("a MISSING row (findUnique → null) falls back to defaults WITHOUT creating it, but the two payout money seams fail CLOSED", async () => {
    findUnique.mockResolvedValue(null);
    const settings = await getSiteSettings();
    // L-2: a genuinely absent settings row must NEVER enable money movement —
    // both payout kill switches fail CLOSED (false), not ON.
    expect(settings.stripeConnectEnabled).toBe(false);
    expect(settings.wisePayoutsEnabled).toBe(false);
    // The 19 NON-money fields keep their schema default surface for every other caller.
    expect(settings.maxFreeRefreshes).toBe(1);
    expect(settings.viewFreezeDays).toBe(30);
    expect(String(settings.brandSeatPriceUsd)).toBe("49");
    expect(settings.maintenanceMode).toBe(false);
    // CRITICAL: the absent row was NOT lazily written.
    expect(upsert).not.toHaveBeenCalled();
    expect(create).not.toHaveBeenCalled();
  });

  it("both toggles fail CLOSED from a missing row (L-2: a missing settings row can never enable a payout money seam)", async () => {
    findUnique.mockResolvedValue(null);
    await expect(getStripeConnectEnabled({ fresh: true })).resolves.toBe(false);
    invalidateSettingsCache();
    findUnique.mockResolvedValue(null);
    await expect(getWisePayoutsEnabled({ fresh: true })).resolves.toBe(false);
    expect(upsert).not.toHaveBeenCalled();
  });

  it("a PRESENT row's payout toggles are UNCHANGED — an existing row that is ON stays ON (L-2 only touches the absent case)", async () => {
    // The normal, seeded case: the row exists with both switches ON → the fail-closed
    // fallback is NEVER consulted; the row's real values win.
    findUnique.mockResolvedValue(
      row({ stripeConnectEnabled: true, wisePayoutsEnabled: true }),
    );
    const settings = await getSiteSettings({ fresh: true });
    expect(settings.stripeConnectEnabled).toBe(true);
    expect(settings.wisePayoutsEnabled).toBe(true);
  });
});

describe("caching + #6 kill-switch freshness", () => {
  it("caches the cached read (one DB hit) but a FRESH read bypasses the stale cache", async () => {
    // First read populates the 30 s cache with the current DB value (ON).
    findUnique.mockResolvedValue(row({ stripeConnectEnabled: true }));
    await expect(getStripeConnectEnabled()).resolves.toBe(true);
    expect(findUnique).toHaveBeenCalledTimes(1);

    // Admin flips the DB toggle OFF in another process.
    findUnique.mockResolvedValue(row({ stripeConnectEnabled: false }));

    // The CACHED read still returns the stale ON value (no new DB hit) — this is
    // exactly why non-money read seams may lag up to 30 s.
    await expect(getStripeConnectEnabled()).resolves.toBe(true);
    expect(findUnique).toHaveBeenCalledTimes(1);

    // The FRESH read hits the DB again and sees the new OFF value immediately —
    // the money seams (worker tick, connect worker, cycle-close) use this so an
    // OFF-toggle halts payouts within one tick, not 30 s later.
    await expect(getStripeConnectEnabled({ fresh: true })).resolves.toBe(false);
    expect(findUnique).toHaveBeenCalledTimes(2);
  });

  it("invalidateSettingsCache forces the next cached read back to the DB", async () => {
    findUnique.mockResolvedValue(row());
    await getSiteSettings();
    expect(findUnique).toHaveBeenCalledTimes(1);

    // Without invalidation the cache would serve the second read.
    await getSiteSettings();
    expect(findUnique).toHaveBeenCalledTimes(1);

    invalidateSettingsCache();
    await getSiteSettings();
    expect(findUnique).toHaveBeenCalledTimes(2);
  });

  it("a fresh read refreshes the cache so later cached reads see the new value", async () => {
    findUnique.mockResolvedValue(row({ stripeConnectEnabled: true }));
    await getStripeConnectEnabled(); // cache ON
    findUnique.mockResolvedValue(row({ stripeConnectEnabled: false }));
    await getStripeConnectEnabled({ fresh: true }); // fresh OFF, refreshes cache
    // A subsequent CACHED read now returns the refreshed OFF value.
    await expect(getStripeConnectEnabled()).resolves.toBe(false);
  });
});
