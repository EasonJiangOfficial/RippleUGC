/**
 * VA-warmup entitlement helpers — server-authoritative gating + webhook writes.
 *
 * Covers the money-sensitive invariants:
 *  - isWarmupEntitled: active row → true; inactive/missing → false (fail-closed).
 *  - warmupBotEnabledForOrg: OFF by default — needs the global kill-switch AND
 *    active AND botRunEnabled (all three).
 *  - activate/deactivate: webhook-only, single-winner deactivate guard, and the
 *    multi-user-per-customer refusal (never grant/revoke an arbitrary org).
 *  - setBotRunEnabled: the ONLY user-facing writer — requires active, writes
 *    only botRunEnabled, never active (a leader can't self-grant warmup).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const flags = vi.hoisted(() => ({ WARMUP_FEATURE_ENABLED: false }));

const store = vi.hoisted(() => ({
  // brandId -> entitlement row
  entitlements: new Map<
    string,
    {
      brandId: string;
      active: boolean;
      botRunEnabled: boolean;
      stripeSubscriptionId: string | null;
      currentPeriodEnd: Date | null;
    }
  >(),
  // stripeCustomerId -> user ids
  usersByCustomer: new Map<string, string[]>(),
}));

const mockPrisma = vi.hoisted(() => ({
  warmupEntitlement: {
    findUnique: vi.fn(async ({ where }: { where: { brandId: string } }) => {
      return store.entitlements.get(where.brandId) ?? null;
    }),
    findMany: vi.fn(
      async ({
        where,
      }: {
        where: { brandId: { in: string[] }; active: boolean };
      }) =>
        [...store.entitlements.values()].filter(
          (e) => where.brandId.in.includes(e.brandId) && e.active === where.active,
        ),
    ),
    upsert: vi.fn(
      async ({
        where,
        create,
        update,
      }: {
        where: { brandId: string };
        create: Record<string, unknown>;
        update: Record<string, unknown>;
      }) => {
        const existing = store.entitlements.get(where.brandId);
        const row = existing
          ? { ...existing, ...update }
          : {
              botRunEnabled: false,
              stripeSubscriptionId: null,
              currentPeriodEnd: null,
              ...create,
            };
        store.entitlements.set(where.brandId, row as never);
        return row;
      },
    ),
    updateMany: vi.fn(
      async ({
        where,
        data,
      }: {
        where: {
          brandId: string;
          active?: boolean;
          stripeSubscriptionId?: string;
        };
        data: Record<string, unknown>;
      }) => {
        const row = store.entitlements.get(where.brandId);
        if (!row) return { count: 0 };
        if (where.active !== undefined && row.active !== where.active)
          return { count: 0 };
        if (
          where.stripeSubscriptionId !== undefined &&
          row.stripeSubscriptionId !== where.stripeSubscriptionId
        )
          return { count: 0 };
        store.entitlements.set(where.brandId, { ...row, ...data } as never);
        return { count: 1 };
      },
    ),
  },
  user: {
    findMany: vi.fn(
      async ({ where }: { where: { stripeCustomerId: string } }) => {
        const ids = store.usersByCustomer.get(where.stripeCustomerId) ?? [];
        return ids.map((id) => ({ id }));
      },
    ),
  },
}));

const recordAlert = vi.hoisted(() => vi.fn(async () => {}));

vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));
vi.mock("@/lib/feature-flags", () => flags);
vi.mock("@/lib/alerts/record", () => ({ recordAlert }));
vi.mock("@/lib/alerts/registry", () => ({
  ALERT_SOURCES: { API_STRIPE_WEBHOOK: "api/stripe/webhook" },
  ALERT_CODES: { STRIPE_MULTIPLE_USERS_PER_CUSTOMER: "X" },
}));

import {
  isWarmupEntitled,
  warmupBotEnabledForOrg,
  activeWarmupBrandIds,
  activateWarmupEntitlement,
  deactivateWarmupEntitlement,
  setBotRunEnabled,
  shouldActivateWarmupEntitlement,
} from "@/lib/warmup/entitlement";

beforeEach(() => {
  store.entitlements.clear();
  store.usersByCustomer.clear();
  flags.WARMUP_FEATURE_ENABLED = false;
  vi.clearAllMocks();
});

function seed(
  brandId: string,
  partial: Partial<{
    active: boolean;
    botRunEnabled: boolean;
    stripeSubscriptionId: string | null;
    currentPeriodEnd: Date | null;
  }> = {},
) {
  store.entitlements.set(brandId, {
    brandId,
    active: partial.active ?? false,
    botRunEnabled: partial.botRunEnabled ?? false,
    stripeSubscriptionId: partial.stripeSubscriptionId ?? "sub_1",
    currentPeriodEnd: partial.currentPeriodEnd ?? null,
  });
}

describe("isWarmupEntitled", () => {
  it("true only for an active row; false when inactive or missing", async () => {
    seed("orgActive", { active: true });
    seed("orgInactive", { active: false });
    expect(await isWarmupEntitled("orgActive")).toBe(true);
    expect(await isWarmupEntitled("orgInactive")).toBe(false);
    expect(await isWarmupEntitled("orgMissing")).toBe(false);
  });
});

describe("warmupBotEnabledForOrg — OFF by default", () => {
  it("false when the global kill-switch is off, even if active + opted-in", async () => {
    flags.WARMUP_FEATURE_ENABLED = false;
    seed("org", { active: true, botRunEnabled: true });
    expect(await warmupBotEnabledForOrg("org")).toBe(false);
  });

  it("false when active but NOT opted-in (bot off by default)", async () => {
    flags.WARMUP_FEATURE_ENABLED = true;
    seed("org", { active: true, botRunEnabled: false });
    expect(await warmupBotEnabledForOrg("org")).toBe(false);
  });

  it("false when opted-in but NOT entitled (no paid sub)", async () => {
    flags.WARMUP_FEATURE_ENABLED = true;
    seed("org", { active: false, botRunEnabled: true });
    expect(await warmupBotEnabledForOrg("org")).toBe(false);
  });

  it("true only when kill-switch ON + active + opted-in", async () => {
    flags.WARMUP_FEATURE_ENABLED = true;
    seed("org", { active: true, botRunEnabled: true });
    expect(await warmupBotEnabledForOrg("org")).toBe(true);
  });
});

describe("activeWarmupBrandIds", () => {
  it("returns only the actively-entitled subset", async () => {
    seed("a", { active: true });
    seed("b", { active: false });
    seed("c", { active: true });
    const set = await activeWarmupBrandIds(["a", "b", "c", "d"]);
    expect([...set].sort()).toEqual(["a", "c"]);
  });

  it("empty input → empty set (no query)", async () => {
    const set = await activeWarmupBrandIds([]);
    expect(set.size).toBe(0);
    expect(mockPrisma.warmupEntitlement.findMany).not.toHaveBeenCalled();
  });
});

describe("activateWarmupEntitlement (webhook-only)", () => {
  it("created → on (upsert active=true, stamps sub id)", async () => {
    store.usersByCustomer.set("cus_1", ["orgX"]);
    await activateWarmupEntitlement("cus_1", {
      stripeSubscriptionId: "sub_new",
      stripePriceId: "price_warmup",
      currentPeriodEnd: null,
    });
    expect(store.entitlements.get("orgX")?.active).toBe(true);
    expect(store.entitlements.get("orgX")?.stripeSubscriptionId).toBe("sub_new");
    // brand-new row defaults botRunEnabled OFF.
    expect(store.entitlements.get("orgX")?.botRunEnabled).toBe(false);
  });

  it("re-activation preserves an existing leader opt-in", async () => {
    store.usersByCustomer.set("cus_1", ["orgX"]);
    seed("orgX", { active: false, botRunEnabled: true, stripeSubscriptionId: "sub_old" });
    await activateWarmupEntitlement("cus_1", {
      stripeSubscriptionId: "sub_old",
      stripePriceId: "price_warmup",
      currentPeriodEnd: null,
    });
    expect(store.entitlements.get("orgX")?.active).toBe(true);
    expect(store.entitlements.get("orgX")?.botRunEnabled).toBe(true);
  });

  it("refuses to act when >1 user shares the customer (alerts, no write)", async () => {
    store.usersByCustomer.set("cus_dup", ["orgA", "orgB"]);
    await activateWarmupEntitlement("cus_dup", {
      stripeSubscriptionId: "sub_x",
      stripePriceId: "price_warmup",
      currentPeriodEnd: null,
    });
    expect(store.entitlements.size).toBe(0);
    expect(recordAlert).toHaveBeenCalledOnce();
  });

  it("no user for the customer → no-op", async () => {
    await activateWarmupEntitlement("cus_none", {
      stripeSubscriptionId: "sub_x",
      stripePriceId: "price_warmup",
      currentPeriodEnd: null,
    });
    expect(store.entitlements.size).toBe(0);
  });
});

describe("shouldActivateWarmupEntitlement — Finding 1 money-gate predicate", () => {
  it("activates only for a LIVE subscription status", () => {
    expect(shouldActivateWarmupEntitlement("active")).toBe(true);
    expect(shouldActivateWarmupEntitlement("trialing")).toBe(true);
  });

  it.each([
    "incomplete",
    "incomplete_expired",
    "unpaid",
    "past_due",
    "canceled",
  ])("does NOT activate for a non-live status: %s", (status) => {
    expect(shouldActivateWarmupEntitlement(status)).toBe(false);
  });

  it("checkout: rejects an UNPAID (not-yet-settled async) session even when active", () => {
    expect(shouldActivateWarmupEntitlement("active", "unpaid")).toBe(false);
  });

  it("checkout: accepts a paid session, and a trial's no_payment_required", () => {
    expect(shouldActivateWarmupEntitlement("active", "paid")).toBe(true);
    expect(shouldActivateWarmupEntitlement("trialing", "no_payment_required")).toBe(
      true,
    );
  });

  it("a non-live status is rejected regardless of a paid checkout session", () => {
    // A paid session but an incomplete sub must still NOT grant the entitlement.
    expect(shouldActivateWarmupEntitlement("incomplete", "paid")).toBe(false);
  });
});

describe("activateWarmupEntitlement — Finding 2 out-of-order guard", () => {
  const OLD = new Date("2026-01-01T00:00:00Z");
  const NEW = new Date("2026-02-01T00:00:00Z");

  it("a STALE activate for an OLDER sub does NOT replace the newer live sub id", async () => {
    store.usersByCustomer.set("cus_1", ["orgX"]);
    // Live entitlement on the NEW sub.
    seed("orgX", {
      active: true,
      stripeSubscriptionId: "sub_new",
      currentPeriodEnd: NEW,
    });
    // A late/out-of-order activate for the OLD (canceled) sub arrives.
    await activateWarmupEntitlement("cus_1", {
      stripeSubscriptionId: "sub_old",
      stripePriceId: "price_warmup",
      currentPeriodEnd: OLD,
    });
    // Live id preserved → a later single-winner deactivate for sub_old can't revoke.
    expect(store.entitlements.get("orgX")?.stripeSubscriptionId).toBe("sub_new");
    expect(store.entitlements.get("orgX")?.active).toBe(true);
  });

  it("a stale activate with a NULL period cannot displace a live sub", async () => {
    store.usersByCustomer.set("cus_1", ["orgX"]);
    seed("orgX", {
      active: true,
      stripeSubscriptionId: "sub_new",
      currentPeriodEnd: NEW,
    });
    await activateWarmupEntitlement("cus_1", {
      stripeSubscriptionId: "sub_stale",
      stripePriceId: "price_warmup",
      currentPeriodEnd: null,
    });
    expect(store.entitlements.get("orgX")?.stripeSubscriptionId).toBe("sub_new");
  });

  it("a NEWER activate DOES update the live sub id (real upgrade/resub)", async () => {
    store.usersByCustomer.set("cus_1", ["orgX"]);
    seed("orgX", {
      active: true,
      stripeSubscriptionId: "sub_old",
      currentPeriodEnd: OLD,
    });
    await activateWarmupEntitlement("cus_1", {
      stripeSubscriptionId: "sub_new",
      stripePriceId: "price_warmup",
      currentPeriodEnd: NEW,
    });
    expect(store.entitlements.get("orgX")?.stripeSubscriptionId).toBe("sub_new");
    expect(store.entitlements.get("orgX")?.currentPeriodEnd).toEqual(NEW);
  });

  it("same-sub re-activation is an idempotent refresh (period restamped)", async () => {
    store.usersByCustomer.set("cus_1", ["orgX"]);
    seed("orgX", {
      active: true,
      stripeSubscriptionId: "sub_live",
      currentPeriodEnd: OLD,
    });
    await activateWarmupEntitlement("cus_1", {
      stripeSubscriptionId: "sub_live",
      stripePriceId: "price_warmup",
      currentPeriodEnd: NEW,
    });
    expect(store.entitlements.get("orgX")?.stripeSubscriptionId).toBe("sub_live");
    expect(store.entitlements.get("orgX")?.currentPeriodEnd).toEqual(NEW);
  });

  it("an INACTIVE row (deactivated → null period) is freely re-activated by a real resub", async () => {
    store.usersByCustomer.set("cus_1", ["orgX"]);
    // Post-deactivate state: inactive, period nulled, stale id retained.
    seed("orgX", {
      active: false,
      stripeSubscriptionId: "sub_old",
      currentPeriodEnd: null,
    });
    await activateWarmupEntitlement("cus_1", {
      stripeSubscriptionId: "sub_new",
      stripePriceId: "price_warmup",
      currentPeriodEnd: NEW,
    });
    expect(store.entitlements.get("orgX")?.active).toBe(true);
    expect(store.entitlements.get("orgX")?.stripeSubscriptionId).toBe("sub_new");
  });
});

describe("deactivateWarmupEntitlement (webhook-only)", () => {
  it("deleted → off when the sub id matches the current one", async () => {
    store.usersByCustomer.set("cus_1", ["orgX"]);
    seed("orgX", { active: true, stripeSubscriptionId: "sub_live" });
    await deactivateWarmupEntitlement("cus_1", "sub_live");
    expect(store.entitlements.get("orgX")?.active).toBe(false);
  });

  it("single-winner guard: a STALE sub id cancellation does NOT revoke a resubscribed org", async () => {
    store.usersByCustomer.set("cus_1", ["orgX"]);
    seed("orgX", { active: true, stripeSubscriptionId: "sub_new" });
    await deactivateWarmupEntitlement("cus_1", "sub_old"); // stale
    expect(store.entitlements.get("orgX")?.active).toBe(true);
  });
});

describe("setBotRunEnabled — the only user-facing writer", () => {
  it("requires an active entitlement (leader can't self-grant warmup)", async () => {
    seed("org", { active: false });
    const ok = await setBotRunEnabled("org", true);
    expect(ok).toBe(false);
    expect(store.entitlements.get("org")?.botRunEnabled).toBe(false);
  });

  it("no entitlement row at all → false (a VA/anyone can't create one)", async () => {
    const ok = await setBotRunEnabled("orgMissing", true);
    expect(ok).toBe(false);
  });

  it("toggles botRunEnabled when active — and never flips active", async () => {
    seed("org", { active: true, botRunEnabled: false });
    const ok = await setBotRunEnabled("org", true);
    expect(ok).toBe(true);
    expect(store.entitlements.get("org")?.botRunEnabled).toBe(true);
    expect(store.entitlements.get("org")?.active).toBe(true);
  });
});
