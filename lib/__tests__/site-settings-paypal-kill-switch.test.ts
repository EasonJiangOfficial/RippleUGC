/**
 * `getPayPalAllSendsEnabled` — the PayPal emergency stop's READ semantics.
 *
 * This switch is the ONLY payout switch on SiteSettings that defaults to
 * ALLOWING, and that inversion is the whole feature: PayPal payouts are live
 * and were deliberately uncapped, so shipping a brake must not stop a single
 * send that works today. Every assertion here is really a guard on that
 * default surviving a future refactor that "tidies" it into line with its
 * fail-closed neighbours.
 *
 * Lives in its own file (rather than lib/__tests__/site-settings.test.ts) so
 * the PayPal posture is legible on its own and does not read as an exception
 * buried in the Wise fail-closed suite.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const findUnique = vi.hoisted(() => vi.fn());
vi.mock("@/lib/prisma", () => ({
  prisma: { siteSettings: { findUnique } },
}));

import {
  getSiteSettings,
  getPayPalAllSendsEnabled,
  getWiseAllSendsEnabled,
  invalidateSettingsCache,
} from "@/lib/site-settings";

function row(overrides: Record<string, unknown> = {}) {
  return {
    id: "default",
    stripeConnectEnabled: true,
    wiseAutoBatchEnabled: false,
    wiseAllSendsEnabled: false,
    paypalAllSendsEnabled: true,
    payoutLaunchAllowlist: [] as string[],
    ...overrides,
  };
}

beforeEach(() => {
  invalidateSettingsCache();
  findUnique.mockReset();
});

describe("the PayPal emergency stop DEFAULTS TO ALLOWING sends", () => {
  it("a seeded row at its schema default ALLOWS", async () => {
    findUnique.mockResolvedValue(row());
    await expect(getPayPalAllSendsEnabled()).resolves.toBe(true);
  });

  it("an ABSENT settings row still ALLOWS — a brake must be PULLED, never engage itself", async () => {
    // Deliberately UNLIKE stripeConnectEnabled / wiseAllSendsEnabled, which the
    // absent-row fallback forces to false. Those gate rails that had not
    // launched; PayPal is live TODAY with no settings row required at all, so
    // forcing false here would not preserve today's behaviour — it would halt
    // every PayPal payout on any unseeded DB (a fresh environment, or the
    // window between an app deploy and its migration).
    findUnique.mockResolvedValue(null);
    await expect(getPayPalAllSendsEnabled()).resolves.toBe(true);

    // ...while the Wise switch on that SAME absent row still fails closed, so
    // this is a considered inversion and not a hole in the fallback.
    await expect(getWiseAllSendsEnabled()).resolves.toBe(false);
    const settings = await getSiteSettings();
    expect(settings.stripeConnectEnabled).toBe(false);
  });

  it("a row that PREDATES the column (undefined) ALLOWS — an unread brake is not an engaged brake", async () => {
    // A stale cached row, or a read that raced the migration. `!== false` is
    // what makes this ALLOW; a bare truthy read would have refused.
    findUnique.mockResolvedValue(row({ paypalAllSendsEnabled: undefined }));
    await expect(getPayPalAllSendsEnabled()).resolves.toBe(true);
  });
});

describe("engaging the PayPal emergency stop refuses", () => {
  it("an explicit stored false REFUSES", async () => {
    findUnique.mockResolvedValue(row({ paypalAllSendsEnabled: false }));
    await expect(getPayPalAllSendsEnabled()).resolves.toBe(false);
  });

  it("is INDEPENDENT of the Wise emergency stop in both directions", async () => {
    findUnique.mockResolvedValue(
      row({ wiseAllSendsEnabled: true, paypalAllSendsEnabled: false }),
    );
    await expect(getWiseAllSendsEnabled()).resolves.toBe(true);
    await expect(getPayPalAllSendsEnabled()).resolves.toBe(false);

    invalidateSettingsCache();
    findUnique.mockResolvedValue(
      row({ wiseAllSendsEnabled: false, paypalAllSendsEnabled: true }),
    );
    await expect(getWiseAllSendsEnabled()).resolves.toBe(false);
    await expect(getPayPalAllSendsEnabled()).resolves.toBe(true);
  });
});

describe("freshness — an operator flip must land within one payment", () => {
  it("{ fresh: true } bypasses the 30 s cache, so a flip to OFF is observed immediately", async () => {
    findUnique.mockResolvedValue(row({ paypalAllSendsEnabled: true }));
    await expect(getPayPalAllSendsEnabled()).resolves.toBe(true);

    findUnique.mockResolvedValue(row({ paypalAllSendsEnabled: false }));
    // Cached read still says ALLOW...
    await expect(getPayPalAllSendsEnabled()).resolves.toBe(true);
    // ...but the money seams pass { fresh: true } and see the stop at once.
    await expect(getPayPalAllSendsEnabled({ fresh: true })).resolves.toBe(false);
  });

  it("a store read that THROWS propagates rather than resolving to ALLOW", async () => {
    // The route's pre-dispatch gate does not catch, so a throw becomes a 500
    // and nothing is sent; the pre-send hook catches it and fails CLOSED. Both
    // are refusals — what must never happen is this resolving `true`.
    findUnique.mockRejectedValue(new Error("pool timeout"));
    await expect(getPayPalAllSendsEnabled({ fresh: true })).rejects.toThrow("pool timeout");
  });

  it("is a PURE READ — never upserts or creates the settings row", async () => {
    findUnique.mockResolvedValue(row());
    await getPayPalAllSendsEnabled({ fresh: true });
    expect(findUnique).toHaveBeenCalledWith({ where: { id: "default" } });
  });
});
