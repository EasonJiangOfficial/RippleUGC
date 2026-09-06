/**
 * A THIRD-PARTY CALL AWAITED INSIDE A REQUEST MUST HAVE A BOUNDED WORST CASE.
 *
 * `GET /api/user/plan` is the read the whole creator UI gates on, and for any
 * user with a `stripeCustomerId` it awaits `syncPlanFromStripe` inline before
 * it can answer. The Stripe client was constructed with `{ apiVersion }` and
 * nothing else, so it inherited stripe-node's defaults — MEASURED on this
 * client: `timeout: 80000`, `maxNetworkRetries: 2`, i.e. ~240 s of blocking on
 * one call. Observed once in the lane log: `GET /api/user/plan 200 in 3.8min`.
 *
 * The route already knows how to degrade (it catches the failure, alerts
 * PLAN_SYNC_FAILED and returns the best-known DB plan). It had no clock on
 * getting there. Two bounds now exist and this pins both:
 *   1. the CLIENT bound, which covers every Stripe call in the app; and
 *   2. the ROUTE's own, much shorter budget on the UI-critical read.
 *
 * ⚠️ CEILINGS, NOT EXACT NUMBERS — the same shape as
 * `__tests__/build-heap-config-guard.test.ts`. Tightening either bound later is
 * fine; losing it is not.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";

/** Worst case = timeout × (1 + maxNetworkRetries). */
const MAX_WORST_CASE_MS = 60_000;

describe("the Stripe client carries a timeout budget", () => {
  it("bounds a single Stripe call well under stripe-node's ~240s default", async () => {
    process.env.STRIPE_SECRET_KEY ||= "sk_test_guard";
    const { getStripe } = await import("@/lib/stripe");
    const client = getStripe() as unknown as { getApiField: (k: string) => unknown };

    const timeout = client.getApiField("timeout") as number;
    const retries = client.getApiField("maxNetworkRetries") as number;

    expect(typeof timeout).toBe("number");
    expect(typeof retries).toBe("number");
    // The defaults, restated so a reader can see what this replaced.
    expect(timeout).toBeLessThan(80_000);
    expect(retries).toBeLessThan(2);
    expect(timeout * (1 + retries)).toBeLessThanOrEqual(MAX_WORST_CASE_MS);
  });
});

describe("GET /api/user/plan timeboxes the Stripe sync it awaits", () => {
  const route = readFileSync(
    path.join(process.cwd(), "app/api/user/plan/route.ts"),
    "utf8",
  );

  it("declares a budget and races the sync against it", () => {
    expect(route).toMatch(/PLAN_SYNC_BUDGET_MS\s*=\s*[\d_]+/);
    expect(route).toContain("Promise.race");
    // The sync is never awaited bare again — that is the shape that produced
    // the 3.8-minute response.
    expect(route).not.toMatch(/const sync = await syncPlanFromStripe\(/);
  });

  it("keeps the budget short enough for a page-blocking read", () => {
    const budget = Number(
      /PLAN_SYNC_BUDGET_MS\s*=\s*([\d_]+)/.exec(route)![1].replace(/_/g, ""),
    );
    expect(budget).toBeGreaterThan(0);
    expect(budget).toBeLessThanOrEqual(10_000);
  });

  it("catches the sync's own rejection on the promise, not on the race", () => {
    // A sync that LOSES the race and rejects afterwards would otherwise surface
    // as an unhandled rejection — the teardown-error class that exits a green
    // suite 1.
    expect(route).toMatch(/syncPlanFromStripe\(userId!\)\.catch\(/);
  });
});
