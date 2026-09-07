/**
 * Guard: the RECORDED BILLED AMOUNT — `subscriptionBilledAmount` plus the
 * source-level guarantee that every writer of `stripePriceId` also writes it.
 *
 * WHY THIS EXISTS (admin cost/revenue defect, 2026-08). `stripePriceId` records
 * WHICH Stripe price a subscription is on; nothing recorded HOW MUCH it
 * charges, so admin revenue fell back to the tier's CURRENT list price. Spec P4
 * ("No migration of existing users") keeps grandfathered subscribers renewing
 * on RETIRED prices forever, so an early-bird MAX subscriber paying $49/mo was
 * reported at $349/mo — and the per-user margin and the platform MRR total were
 * wrong by the same 7x.
 *
 * The failure mode this pins is SILENT: a new subscription-write path that sets
 * `stripePriceId` but forgets the amount leaves those rows null, which readers
 * correctly render as an "estimate" — a plausible-looking badge that hides the
 * fact that we simply stopped recording the truth. Nothing else would fail.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import type Stripe from "stripe";
import { subscriptionBilledAmount } from "@/lib/stripe-billed-amount";

const REPO = path.resolve(__dirname, "..", "..");

/**
 * Strip comments before matching. A prose mention of `stripePriceId` in a
 * comment is not a write, and comments have outranked real code here before.
 */
function stripComments(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/\/\/[^\n]*/g, " ");
}

function readSource(rel: string): string {
  return stripComments(readFileSync(path.join(REPO, rel), "utf8"));
}

function sub(price: Partial<Stripe.Price> | null): Stripe.Subscription {
  return {
    items: { data: price === null ? [] : [{ price } as Stripe.SubscriptionItem] },
  } as unknown as Stripe.Subscription;
}

describe("subscriptionBilledAmount", () => {
  it("reads unit_amount + interval off the subscription's price", () => {
    expect(
      subscriptionBilledAmount(sub({ unit_amount: 4900, recurring: { interval: "month" } } as Partial<Stripe.Price>)),
    ).toEqual({ amountCents: 4900, interval: "month" });
    expect(
      subscriptionBilledAmount(sub({ unit_amount: 349000, recurring: { interval: "year" } } as Partial<Stripe.Price>)),
    ).toEqual({ amountCents: 349000, interval: "year" });
  });

  it("returns nulls (UNKNOWN) rather than a half-known pair", () => {
    // An amount with no interval is ambiguous — 34900 is $349/mo on a monthly
    // price and $29.08/mo on a yearly one. Storing it would be a silent lie.
    expect(
      subscriptionBilledAmount(sub({ unit_amount: 34900, recurring: null } as Partial<Stripe.Price>)),
    ).toEqual({ amountCents: null, interval: null });
    // A metered price has no unit_amount; an interval alone prices nothing.
    expect(
      subscriptionBilledAmount(sub({ unit_amount: null, recurring: { interval: "month" } } as Partial<Stripe.Price>)),
    ).toEqual({ amountCents: null, interval: null });
    expect(subscriptionBilledAmount(sub(null))).toEqual({ amountCents: null, interval: null });
  });

  it("keeps a genuine ZERO amount (a 100%-off comp bills nothing, which is a FACT)", () => {
    // Must not be dropped by a falsy check — 0 is real information, and
    // discarding it would re-price a comped subscriber at full list.
    expect(
      subscriptionBilledAmount(sub({ unit_amount: 0, recurring: { interval: "month" } } as Partial<Stripe.Price>)),
    ).toEqual({ amountCents: 0, interval: "month" });
  });
});

describe("every subscription write records the amount alongside the price id", () => {
  // Files that write User.stripePriceId. Derived intent: if you add a new one,
  // add it here — the list is asserted non-empty and each entry is re-read from
  // disk, so a rename fails loudly rather than vacuously passing.
  const WRITERS = [
    "app/api/stripe/webhook/route.ts",
    // ⚠️ MOVED 2026-08-31, NOT DELETED. The in-place subscription update used
    // to be inline in app/api/stripe/checkout/route.ts; it is now shared with
    // the three /api/pricing/decision routes, because those refused a live
    // subscriber outright and /pricing/decide bounced them to the dashboard.
    // The route entry is replaced by the module it now calls — dropping it
    // without this line would have made the guard vacuous for that write.
    "lib/stripe/live-plan-change.ts",
    "lib/plan.ts",
    "app/api/admin/route.ts",
    "app/api/pricing/decision/free/route.ts",
  ];

  it("covers at least the known writers", () => {
    expect(WRITERS.length).toBeGreaterThan(0);
  });

  /**
   * SCOPED TO THE `User` MODEL ON PURPOSE. `WarmupEntitlement` has its own
   * `stripePriceId` column for the VA-warmup ADD-ON subscription — a separate
   * product that is not a plan tier and books no plan revenue, so it neither
   * needs nor has an amount column. A guard that counted every `stripePriceId`
   * in the file flagged that write as a miss; this one asks the precise
   * question ("is this a User write?") instead of an approximate one.
   *
   * A User write is identified by the nearest preceding prisma call on `user`
   * (`prisma.user.update` / `updateMany` / `upsert`, or `tx.user.…`) or by the
   * `updateData` payload object the admin route builds, or the `planData`
   * payload shared by direct writes and atomic trial-plan persistence.
   */
  const USER_WRITE_MARKER = /(prisma|tx)\.user\.(update|updateMany|upsert)|updateData\b|const\s+planData\s*=/g;

  function userStripePriceIdWrites(src: string): number {
    const markers = [...src.matchAll(USER_WRITE_MARKER)].map((m) => m.index ?? 0);
    let count = 0;
    for (const m of src.matchAll(/stripePriceId\s*[:=]\s*([A-Za-z0-9_."'\[\]]+)/g)) {
      if (m[1] === "true") continue; // a `select`, not a write
      const at = m.index ?? 0;
      // Nearest User-write marker within a plausible payload distance behind it.
      const nearest = markers.filter((i) => i < at).pop();
      if (nearest !== undefined && at - nearest < 700) count++;
    }
    return count;
  }

  function amountWrites(src: string): number {
    return [...src.matchAll(/stripePriceAmountCents\s*[:=]\s*([A-Za-z0-9_."'\[\]]+)/g)].filter(
      (m) => m[1] !== "true",
    ).length;
  }

  it.each(WRITERS)("%s writes stripePriceAmountCents wherever it writes User.stripePriceId", (rel) => {
    const src = readSource(rel);
    const writes = userStripePriceIdWrites(src);
    // Non-vacuity: if a refactor moves these writes elsewhere, this fails
    // rather than passing on zero.
    expect(writes, `${rel}: found no User.stripePriceId write — has this moved?`).toBeGreaterThan(0);
    expect(
      amountWrites(src),
      `${rel}: ${writes} User.stripePriceId write(s) but ${amountWrites(src)} ` +
        `stripePriceAmountCents write(s). A subscription write that records WHICH ` +
        `price but not HOW MUCH silently re-introduces list-price revenue for ` +
        `grandfathered subscribers.`,
    ).toBeGreaterThanOrEqual(writes);
  });

  it("the guard is not vacuous — it FAILS on a User write that omits the amount", () => {
    const bad = `await prisma.user.update({ where: { id }, data: { stripePriceId: priceId } });`;
    expect(userStripePriceIdWrites(bad)).toBe(1);
    expect(amountWrites(bad)).toBe(0);
  });

  it("the WarmupEntitlement add-on write is correctly NOT counted as a User write", () => {
    // The exact shape in app/api/stripe/webhook/route.ts that made a naive
    // count over-report. It is a different model with a different meaning.
    const warmup = `await activateWarmupEntitlement(customerId, { stripeSubscriptionId: subscription.id, stripePriceId: priceId as string });`;
    expect(userStripePriceIdWrites(warmup)).toBe(0);
  });

  it("checks extracted paid-plan payloads passed to atomic persistence", () => {
    const bad = `const planData = { stripePriceId: priceId }; await persistCreatorTrialPlanChoice(user.id, planData);`;
    expect(userStripePriceIdWrites(bad)).toBe(1);
    expect(amountWrites(bad)).toBe(0);
    const good = `const planData = { stripePriceId: priceId, stripePriceAmountCents: billed.amountCents }; await persistCreatorTrialPlanChoice(user.id, planData);`;
    expect(userStripePriceIdWrites(good)).toBe(1);
    expect(amountWrites(good)).toBe(1);
  });
});

describe("the backfill script is READ-ONLY against Stripe", () => {
  const src = readSource("scripts/backfill-stripe-price-amounts.ts");

  it("retrieves subscriptions and never mutates a Stripe object", () => {
    expect(src).toContain("subscriptions.retrieve");
    // MONEY SAFETY: this script exists to fix REPORTING. It must never change
    // what a customer is charged.
    for (const forbidden of [
      "subscriptions.update",
      "subscriptions.create",
      "subscriptions.cancel",
      "subscriptions.del",
      "prices.create",
      "prices.update",
      "invoices.create",
    ]) {
      expect(src, `backfill must never call ${forbidden}`).not.toContain(forbidden);
    }
  });

  it("defaults to a DRY RUN", () => {
    expect(src).toContain("--apply");
  });
});
