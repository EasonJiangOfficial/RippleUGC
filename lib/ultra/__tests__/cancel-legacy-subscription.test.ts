/**
 * Tests for cancelLegacyStripeSubscription (Inc 9).
 *
 * Pins:
 *   - Real `sub_` id → direct cancel (prorate:false), no customer list.
 *   - Sentinel / null sub id + customer → list active subs and cancel ONLY
 *     plan subscriptions — the VA-warmup ADD-ON sub must survive.
 *   - No sub + no customer → nothing to do, ok with empty canceled list.
 *   - Stripe failures return { ok: false, error } and NEVER throw.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const cancelMock = vi.hoisted(() => vi.fn());
const listMock = vi.hoisted(() => vi.fn());
// Faithful mirror of lib/stripe.isWarmupPriceId for the test env (env-driven
// price ids are unset in tests, so the real fn would never match).
vi.mock("@/lib/stripe", () => ({
  getStripe: () => ({
    subscriptions: {
      cancel: (...a: unknown[]) => cancelMock(...a),
      list: (...a: unknown[]) => listMock(...a),
    },
  }),
  isWarmupPriceId: (priceId: string | null | undefined) =>
    priceId === "price_warmup",
}));

// lib/plan pulls next-auth/prisma transitively — mock the two trivial exports
// the helper uses, mirroring the real implementations exactly
// (lib/plan.ts:38 sentinel, :121-125 sub_-prefix guard).
vi.mock("@/lib/plan", () => ({
  ADMIN_OVERRIDE_SUBSCRIPTION_ID: "admin-override",
  isRealStripeSubscriptionId: (id: string | null | undefined) =>
    typeof id === "string" && id.startsWith("sub_"),
}));

import { cancelLegacyStripeSubscription } from "@/lib/ultra/cancel-legacy-subscription";

function sub(id: string, priceId: string) {
  return { id, items: { data: [{ price: { id: priceId } }] } };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("cancelLegacyStripeSubscription", () => {
  it("cancels a real sub_ id directly with prorate:false and never lists", async () => {
    cancelMock.mockResolvedValue({});

    const result = await cancelLegacyStripeSubscription({
      userId: "u1",
      stripeCustomerId: "cus_1",
      stripeSubscriptionId: "sub_legacy",
    });

    expect(result).toEqual({ ok: true, canceled: ["sub_legacy"] });
    expect(cancelMock).toHaveBeenCalledExactlyOnceWith("sub_legacy", {
      prorate: false,
    });
    expect(listMock).not.toHaveBeenCalled();
  });

  it("sentinel id falls back to the customer list and cancels plan subs only (warmup add-on survives)", async () => {
    listMock.mockResolvedValue({
      data: [sub("sub_plan", "price_pro"), sub("sub_warmup", "price_warmup")],
    });
    cancelMock.mockResolvedValue({});

    const result = await cancelLegacyStripeSubscription({
      userId: "u1",
      stripeCustomerId: "cus_1",
      stripeSubscriptionId: "admin-override",
    });

    expect(result).toEqual({ ok: true, canceled: ["sub_plan"] });
    expect(listMock).toHaveBeenCalledExactlyOnceWith({
      customer: "cus_1",
      status: "active",
      limit: 10,
    });
    expect(cancelMock).toHaveBeenCalledExactlyOnceWith("sub_plan", {
      prorate: false,
    });
  });

  it("null sub id + customer with ONLY a warmup add-on cancels nothing", async () => {
    listMock.mockResolvedValue({ data: [sub("sub_warmup", "price_warmup")] });

    const result = await cancelLegacyStripeSubscription({
      userId: "u1",
      stripeCustomerId: "cus_1",
      stripeSubscriptionId: null,
    });

    expect(result).toEqual({ ok: true, canceled: [] });
    expect(cancelMock).not.toHaveBeenCalled();
  });

  it("no sub id and no customer id → nothing to cancel, no Stripe calls at all", async () => {
    const result = await cancelLegacyStripeSubscription({
      userId: "u1",
      stripeCustomerId: null,
      stripeSubscriptionId: null,
    });

    expect(result).toEqual({ ok: true, canceled: [] });
    expect(cancelMock).not.toHaveBeenCalled();
    expect(listMock).not.toHaveBeenCalled();
  });

  it("returns { ok: false, error } when the direct cancel throws — never throws", async () => {
    cancelMock.mockRejectedValue(new Error("stripe down"));

    const result = await cancelLegacyStripeSubscription({
      userId: "u1",
      stripeCustomerId: "cus_1",
      stripeSubscriptionId: "sub_legacy",
    });

    expect(result).toEqual({ ok: false, error: "stripe down" });
  });

  it("returns { ok: false, error } when the list fallback throws", async () => {
    listMock.mockRejectedValue(new Error("list failed"));

    const result = await cancelLegacyStripeSubscription({
      userId: "u1",
      stripeCustomerId: "cus_1",
      stripeSubscriptionId: "admin-override",
    });

    expect(result).toEqual({ ok: false, error: "list failed" });
  });
});
