/**
 * Tests for cancelLegacyStripeSubscription (Inc 9, ownership + allowlist
 * hardened).
 *
 * Pins:
 *   - Real `sub_` id → RETRIEVE first, cancel ONLY when the retrieved
 *     subscription belongs to the creator's customer AND sits on a known legacy
 *     PRO/MAX price. A foreign customer or a non-legacy price → { ok:false },
 *     NO cancel call.
 *   - Sentinel / null sub id + customer → list active subs and cancel ONLY the
 *     ones on a legacy PRO/MAX price — the new Ultra sub AND the VA-warmup
 *     ADD-ON both survive.
 *   - No sub + no customer → nothing to do, ok with empty canceled list.
 *   - Stripe failures return { ok: false, error } and NEVER throw.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const cancelMock = vi.hoisted(() => vi.fn());
const listMock = vi.hoisted(() => vi.fn());
const retrieveMock = vi.hoisted(() => vi.fn());
// Deterministic mirror of the real lib/stripe helper for the test env (the
// env-driven real price ids are unset in tests, so the real fn would never
// match a fake "price_*" id). Legacy PRO/MAX plan prices start "price_pro" /
// "price_max"; the Ultra sub ("price_ultra") and the warmup add-on
// ("price_warmup") are explicitly NOT legacy plan prices.
vi.mock("@/lib/stripe", () => ({
  getStripe: () => ({
    subscriptions: {
      cancel: (...a: unknown[]) => cancelMock(...a),
      list: (...a: unknown[]) => listMock(...a),
      retrieve: (...a: unknown[]) => retrieveMock(...a),
    },
  }),
  isLegacyPlanPriceId: (priceId: string | null | undefined) =>
    typeof priceId === "string" &&
    (priceId.startsWith("price_pro") || priceId.startsWith("price_max")),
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

function sub(id: string, priceId: string, customer?: string, status = "active") {
  return {
    id,
    customer,
    status,
    items: { data: [{ price: { id: priceId } }] },
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("cancelLegacyStripeSubscription — direct path (retrieve + verify)", () => {
  it("cancels a real sub_ id ONLY after verifying customer + legacy price; never lists", async () => {
    retrieveMock.mockResolvedValue(sub("sub_legacy", "price_pro", "cus_1"));
    cancelMock.mockResolvedValue({});

    const result = await cancelLegacyStripeSubscription({
      userId: "u1",
      stripeCustomerId: "cus_1",
      stripeSubscriptionId: "sub_legacy",
    });

    expect(result).toEqual({ ok: true, canceled: ["sub_legacy"] });
    expect(retrieveMock).toHaveBeenCalledExactlyOnceWith("sub_legacy");
    expect(cancelMock).toHaveBeenCalledExactlyOnceWith("sub_legacy", {
      prorate: false,
    });
    expect(listMock).not.toHaveBeenCalled();
  });

  it("REFUSES to cancel when the retrieved sub belongs to a DIFFERENT customer", async () => {
    // Stored id points at a sub whose customer is not the creator's — could be
    // a re-pointed / foreign subscription. Must not cancel it.
    retrieveMock.mockResolvedValue(sub("sub_legacy", "price_pro", "cus_someone_else"));

    const result = await cancelLegacyStripeSubscription({
      userId: "u1",
      stripeCustomerId: "cus_1",
      stripeSubscriptionId: "sub_legacy",
    });

    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toMatch(/does not belong/i);
    expect(cancelMock).not.toHaveBeenCalled();
    expect(listMock).not.toHaveBeenCalled();
  });

  it("REFUSES to cancel when the retrieved sub is NOT on a legacy PRO/MAX price (e.g. the new Ultra sub)", async () => {
    retrieveMock.mockResolvedValue(sub("sub_ultra", "price_ultra", "cus_1"));

    const result = await cancelLegacyStripeSubscription({
      userId: "u1",
      stripeCustomerId: "cus_1",
      stripeSubscriptionId: "sub_ultra",
    });

    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toMatch(/legacy PRO\/MAX price/i);
    expect(cancelMock).not.toHaveBeenCalled();
  });

  it("REFUSES to cancel a warmup add-on that was wrongly stored as the plan sub id", async () => {
    retrieveMock.mockResolvedValue(sub("sub_warmup", "price_warmup", "cus_1"));

    const result = await cancelLegacyStripeSubscription({
      userId: "u1",
      stripeCustomerId: "cus_1",
      stripeSubscriptionId: "sub_warmup",
    });

    expect(result.ok).toBe(false);
    expect(cancelMock).not.toHaveBeenCalled();
  });

  it("REFUSES when the creator has a stored sub id but NO customer id (ownership unverifiable)", async () => {
    retrieveMock.mockResolvedValue(sub("sub_legacy", "price_pro", "cus_1"));

    const result = await cancelLegacyStripeSubscription({
      userId: "u1",
      stripeCustomerId: null,
      stripeSubscriptionId: "sub_legacy",
    });

    expect(result.ok).toBe(false);
    expect(cancelMock).not.toHaveBeenCalled();
  });

  it("handles an EXPANDED customer object on the retrieved sub", async () => {
    retrieveMock.mockResolvedValue({
      id: "sub_legacy",
      customer: { id: "cus_1" },
      status: "active",
      items: { data: [{ price: { id: "price_max_monthly" } }] },
    });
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
  });

  it("ALREADY-canceled stored sub → success WITHOUT a cancel call (no false ERROR alert) — round-3 LOW (a)", async () => {
    // Canceling a canceled sub throws in Stripe; the helper must short-circuit
    // and still return the id so the caller clears the stale billing pointer.
    retrieveMock.mockResolvedValue(
      sub("sub_legacy", "price_pro", "cus_1", "canceled"),
    );

    const result = await cancelLegacyStripeSubscription({
      userId: "u1",
      stripeCustomerId: "cus_1",
      stripeSubscriptionId: "sub_legacy",
    });

    expect(result).toEqual({ ok: true, canceled: ["sub_legacy"] });
    expect(cancelMock).not.toHaveBeenCalled();
    expect(listMock).not.toHaveBeenCalled();
  });

  it("already-canceled but FOREIGN-customer sub still refuses (ownership check runs first)", async () => {
    retrieveMock.mockResolvedValue(
      sub("sub_legacy", "price_pro", "cus_other", "canceled"),
    );

    const result = await cancelLegacyStripeSubscription({
      userId: "u1",
      stripeCustomerId: "cus_1",
      stripeSubscriptionId: "sub_legacy",
    });

    expect(result.ok).toBe(false);
    expect(cancelMock).not.toHaveBeenCalled();
  });

  it("INCOMPLETE_EXPIRED stored sub → success WITHOUT a cancel call (terminal, canceling would throw) — round-4 [3.2]", async () => {
    // An async/SCA PRO checkout can persist an 'incomplete' sub id that later
    // expires. cancel() on incomplete_expired THROWS in Stripe → the direct
    // path must short-circuit like 'canceled', NOT fall to the ok:false catch
    // that fires a false "cancel it manually" alert for a dead sub.
    retrieveMock.mockResolvedValue(
      sub("sub_legacy", "price_pro", "cus_1", "incomplete_expired"),
    );

    const result = await cancelLegacyStripeSubscription({
      userId: "u1",
      stripeCustomerId: "cus_1",
      stripeSubscriptionId: "sub_legacy",
    });

    expect(result).toEqual({ ok: true, canceled: ["sub_legacy"] });
    expect(cancelMock).not.toHaveBeenCalled();
  });

  it.each(["incomplete", "paused"])(
    "non-billable stored status %s → success without cancel (mirrors fallback allowlist)",
    async (status) => {
      retrieveMock.mockResolvedValue(
        sub("sub_legacy", "price_pro", "cus_1", status),
      );
      const result = await cancelLegacyStripeSubscription({
        userId: "u1",
        stripeCustomerId: "cus_1",
        stripeSubscriptionId: "sub_legacy",
      });
      expect(result).toEqual({ ok: true, canceled: ["sub_legacy"] });
      expect(cancelMock).not.toHaveBeenCalled();
    },
  );

  it("TOCTOU race: retrieve shows ACTIVE but cancel throws already-canceled → success, NOT a false failure — round-4 [3.2]", async () => {
    // A concurrent webhook/dashboard cancel landed between retrieve and cancel.
    retrieveMock.mockResolvedValue(sub("sub_legacy", "price_pro", "cus_1", "active"));
    cancelMock.mockRejectedValue(
      Object.assign(new Error("No such subscription: sub_legacy"), {
        code: "resource_missing",
      }),
    );

    const result = await cancelLegacyStripeSubscription({
      userId: "u1",
      stripeCustomerId: "cus_1",
      stripeSubscriptionId: "sub_legacy",
    });

    expect(result).toEqual({ ok: true, canceled: ["sub_legacy"] });
    expect(cancelMock).toHaveBeenCalledTimes(1);
  });

  it("a GENUINE cancel failure on an active sub still surfaces ok:false (not swallowed as a race)", async () => {
    retrieveMock.mockResolvedValue(sub("sub_legacy", "price_pro", "cus_1", "active"));
    cancelMock.mockRejectedValue(new Error("Stripe API is unreachable"));

    const result = await cancelLegacyStripeSubscription({
      userId: "u1",
      stripeCustomerId: "cus_1",
      stripeSubscriptionId: "sub_legacy",
    });

    expect(result).toEqual({ ok: false, error: "Stripe API is unreachable" });
  });
});

describe("cancelLegacyStripeSubscription — fallback path (customer list)", () => {
  it("sentinel id → cancels ONLY the legacy plan subs; Ultra sub AND warmup add-on survive", async () => {
    listMock.mockResolvedValue({
      data: [
        sub("sub_plan", "price_pro"),
        sub("sub_ultra", "price_ultra"),
        sub("sub_warmup", "price_warmup"),
      ],
    });
    cancelMock.mockResolvedValue({});

    const result = await cancelLegacyStripeSubscription({
      userId: "u1",
      stripeCustomerId: "cus_1",
      stripeSubscriptionId: "admin-override",
    });

    // EXACTLY the legacy plan sub id — nothing else.
    expect(result).toEqual({ ok: true, canceled: ["sub_plan"] });
    // Round-3 LOW (b): list "all" (a past_due/unpaid/trialing legacy sub
    // still invoices and must not survive an active-only sweep), then filter
    // to still-billable statuses in code.
    expect(listMock).toHaveBeenCalledExactlyOnceWith({
      customer: "cus_1",
      status: "all",
      limit: 10,
    });
    expect(cancelMock).toHaveBeenCalledExactlyOnceWith("sub_plan", {
      prorate: false,
    });
    // The retrieve/direct path is never used on the sentinel fallback.
    expect(retrieveMock).not.toHaveBeenCalled();
  });

  it("PAST_DUE / UNPAID / TRIALING legacy subs are swept too (they still bill) — round-3 LOW (b)", async () => {
    listMock.mockResolvedValue({
      data: [
        sub("sub_pastdue", "price_pro", undefined, "past_due"),
        sub("sub_unpaid", "price_max_monthly", undefined, "unpaid"),
        sub("sub_trialing", "price_pro_yearly", undefined, "trialing"),
        sub("sub_ultra", "price_ultra", undefined, "active"),
      ],
    });
    cancelMock.mockResolvedValue({});

    const result = await cancelLegacyStripeSubscription({
      userId: "u1",
      stripeCustomerId: "cus_1",
      stripeSubscriptionId: null,
    });

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.canceled.sort()).toEqual([
        "sub_pastdue",
        "sub_trialing",
        "sub_unpaid",
      ]);
    }
    expect(cancelMock).toHaveBeenCalledTimes(3);
    expect(cancelMock).not.toHaveBeenCalledWith("sub_ultra", { prorate: false });
  });

  it("TERMINAL / never-started legacy subs from the 'all' list are NOT canceled (cancel would throw)", async () => {
    listMock.mockResolvedValue({
      data: [
        sub("sub_dead", "price_pro", undefined, "canceled"),
        sub("sub_expired", "price_max_monthly", undefined, "incomplete_expired"),
        sub("sub_incomplete", "price_pro", undefined, "incomplete"),
        sub("sub_paused", "price_pro", undefined, "paused"),
      ],
    });

    const result = await cancelLegacyStripeSubscription({
      userId: "u1",
      stripeCustomerId: "cus_1",
      stripeSubscriptionId: null,
    });

    expect(result).toEqual({ ok: true, canceled: [] });
    expect(cancelMock).not.toHaveBeenCalled();
  });

  it("cancels MULTIPLE legacy plan subs but leaves the Ultra sub alone", async () => {
    listMock.mockResolvedValue({
      data: [
        sub("sub_pro", "price_pro_yearly"),
        sub("sub_max", "price_max_monthly"),
        sub("sub_ultra", "price_ultra"),
      ],
    });
    cancelMock.mockResolvedValue({});

    const result = await cancelLegacyStripeSubscription({
      userId: "u1",
      stripeCustomerId: "cus_1",
      stripeSubscriptionId: null,
    });

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.canceled.sort()).toEqual(["sub_max", "sub_pro"]);
      expect(result.canceled).not.toContain("sub_ultra");
    }
    expect(cancelMock).not.toHaveBeenCalledWith("sub_ultra", { prorate: false });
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

  it("one legacy sub already-canceled mid-sweep (race) → the OTHER is still canceled, ok:true both ids — round-4 [3.4]", async () => {
    // Promise.allSettled, not Promise.all: a concurrent webhook canceling one
    // sub between list and cancel must NOT discard the sibling's real cancel.
    listMock.mockResolvedValue({
      data: [
        sub("sub_pro", "price_pro"),
        sub("sub_max", "price_max_monthly"),
      ],
    });
    cancelMock.mockImplementation(async (id: string) => {
      if (id === "sub_pro") {
        throw Object.assign(new Error("subscription already canceled"), {
          code: "resource_missing",
        });
      }
      return {};
    });

    const result = await cancelLegacyStripeSubscription({
      userId: "u1",
      stripeCustomerId: "cus_1",
      stripeSubscriptionId: null,
    });

    expect(result.ok).toBe(true);
    if (result.ok) expect(result.canceled.sort()).toEqual(["sub_max", "sub_pro"]);
    // BOTH cancels were dispatched (all-or-nothing would have skipped none, but
    // Promise.all would have rejected the batch and returned ok:false).
    expect(cancelMock).toHaveBeenCalledTimes(2);
  });

  it("a GENUINE cancel failure in the sweep → ok:false, but the sibling was still dispatched — round-4 [3.4]", async () => {
    listMock.mockResolvedValue({
      data: [
        sub("sub_pro", "price_pro"),
        sub("sub_max", "price_max_monthly"),
      ],
    });
    cancelMock.mockImplementation(async (id: string) => {
      if (id === "sub_pro") throw new Error("Stripe API is unreachable");
      return {};
    });

    const result = await cancelLegacyStripeSubscription({
      userId: "u1",
      stripeCustomerId: "cus_1",
      stripeSubscriptionId: null,
    });

    expect(result).toEqual({ ok: false, error: "Stripe API is unreachable" });
    // allSettled dispatched BOTH before surfacing the failure — the live sibling
    // (sub_max) cancel actually happened in Stripe, no double-billing left.
    expect(cancelMock).toHaveBeenCalledTimes(2);
    expect(cancelMock).toHaveBeenCalledWith("sub_max", { prorate: false });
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
    expect(retrieveMock).not.toHaveBeenCalled();
  });

  it("PAGINATES all pages — a billable legacy sub on a LATER page is still canceled (round-fix)", async () => {
    // Page 1 is has_more:true and carries ONLY non-legacy subs (Ultra + warmup).
    // A single-page sweep (the pre-fix limit:10 with no starting_after) would
    // return canceled:[] and leave the page-2 legacy PRO sub invoicing forever.
    listMock
      .mockResolvedValueOnce({
        data: [
          sub("sub_ultra", "price_ultra"),
          sub("sub_warmup", "price_warmup"),
        ],
        has_more: true,
      })
      .mockResolvedValueOnce({
        data: [sub("sub_late_pro", "price_pro_monthly")],
        has_more: false,
      });
    cancelMock.mockResolvedValue({});

    const result = await cancelLegacyStripeSubscription({
      userId: "u1",
      stripeCustomerId: "cus_1",
      stripeSubscriptionId: null,
    });

    expect(result).toEqual({ ok: true, canceled: ["sub_late_pro"] });
    // Two list calls: the FIRST carries no starting_after; the SECOND pins the
    // last id of page 1.
    expect(listMock).toHaveBeenCalledTimes(2);
    expect(listMock).toHaveBeenNthCalledWith(1, {
      customer: "cus_1",
      status: "all",
      limit: 10,
    });
    expect(listMock).toHaveBeenNthCalledWith(2, {
      customer: "cus_1",
      status: "all",
      limit: 10,
      starting_after: "sub_warmup",
    });
    expect(cancelMock).toHaveBeenCalledExactlyOnceWith("sub_late_pro", {
      prorate: false,
    });
  });

  it("stops paginating when has_more is false — a single page makes exactly ONE list call (no starting_after)", async () => {
    // Regression pin for the first-call args: the loop must not append
    // starting_after on the first page, and must not loop past has_more:false.
    listMock.mockResolvedValue({
      data: [sub("sub_plan", "price_pro")],
      has_more: false,
    });
    cancelMock.mockResolvedValue({});

    const result = await cancelLegacyStripeSubscription({
      userId: "u1",
      stripeCustomerId: "cus_1",
      stripeSubscriptionId: null,
    });

    expect(result).toEqual({ ok: true, canceled: ["sub_plan"] });
    expect(listMock).toHaveBeenCalledExactlyOnceWith({
      customer: "cus_1",
      status: "all",
      limit: 10,
    });
  });
});

describe("cancelLegacyStripeSubscription — never throws", () => {
  it("returns { ok: false, error } when the retrieve throws — never throws", async () => {
    retrieveMock.mockRejectedValue(new Error("stripe down"));

    const result = await cancelLegacyStripeSubscription({
      userId: "u1",
      stripeCustomerId: "cus_1",
      stripeSubscriptionId: "sub_legacy",
    });

    expect(result).toEqual({ ok: false, error: "stripe down" });
    expect(cancelMock).not.toHaveBeenCalled();
  });

  it("returns { ok: false, error } when the direct cancel throws", async () => {
    retrieveMock.mockResolvedValue(sub("sub_legacy", "price_pro", "cus_1"));
    cancelMock.mockRejectedValue(new Error("cancel failed"));

    const result = await cancelLegacyStripeSubscription({
      userId: "u1",
      stripeCustomerId: "cus_1",
      stripeSubscriptionId: "sub_legacy",
    });

    expect(result).toEqual({ ok: false, error: "cancel failed" });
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
