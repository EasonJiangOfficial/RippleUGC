/**
 * runSubscriptionPriceRestore (lib/stripe/subscription-price-restore.ts).
 *
 * Owner, 2026-10-21: existing subscribers on the retired V2 prices are
 * "Lower at next renewal". Every Stripe call here is a stateful in-memory
 * fake: `update` really moves the item onto the new price, so a rerun sees
 * what a real rerun would see. Nothing reaches the network.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type Stripe from "stripe";

// PLANS reads env at import time, so the restored ids are set before it loads.
vi.hoisted(() => {
  process.env.STRIPE_PRICE_MONTHLY = "price_pro_69";
  process.env.STRIPE_PRICE_YEARLY = "price_pro_588";
  process.env.STRIPE_PRICE_MAX_MONTHLY = "price_max_99";
  process.env.STRIPE_PRICE_MAX_YEARLY = "price_max_948";
  process.env.STRIPE_LITE_PRICE_MONTHLY = "price_lite_49";
  process.env.STRIPE_LITE_PRICE_YEARLY = "price_lite_528";
  process.env.STRIPE_PRICE_LEGACY_PRO = "price_v2_pro_149,price_v2_pro_1428";
  process.env.STRIPE_PRICE_LEGACY_MAX = "price_v2_max_349,price_v2_max_3108,price_old_max_468";
});

import {
  runSubscriptionPriceRestore,
  type PriceRestoreStripe,
} from "@/lib/stripe/subscription-price-restore";

type Interval = "month" | "year";

function price(id: string, unit_amount: number, interval: Interval): Stripe.Price {
  return { id, unit_amount, active: true, recurring: { interval } } as unknown as Stripe.Price;
}

const PRICES: Record<string, Stripe.Price> = Object.fromEntries(
  [
    price("price_pro_69", 6900, "month"),
    price("price_pro_588", 58800, "year"),
    price("price_max_99", 9900, "month"),
    price("price_max_948", 94800, "year"),
    price("price_v2_pro_149", 14900, "month"),
    price("price_v2_pro_1428", 142800, "year"),
    price("price_v2_max_349", 34900, "month"),
    price("price_v2_max_3108", 310800, "year"),
    price("price_lite_49", 4900, "month"),
    price("price_lite_528", 52800, "year"),
    price("price_old_max_468", 46800, "year"),
    price("price_unknown_123", 12300, "month"),
  ].map((p) => [p.id, p]),
);

interface FakeSub {
  id: string;
  customer: string;
  status: string;
  items: { data: { id: string; price: Stripe.Price }[] };
  metadata: Record<string, string>;
  schedule?: string | null;
}

function sub(
  id: string,
  priceIds: string[],
  status = "active",
): FakeSub {
  return {
    id,
    customer: `cus_${id}`,
    status,
    items: { data: priceIds.map((p, i) => ({ id: `si_${id}_${i}`, price: PRICES[p] })) },
    metadata: { userId: `user_${id}` },
  };
}

/** A stateful Stripe: list paginates (page size 2), update mutates. */
function fakeStripe(subs: FakeSub[], opts: { prices?: Record<string, Stripe.Price>; failOnce?: Set<string> } = {}) {
  const prices = opts.prices ?? PRICES;
  const failOnce = new Set(opts.failOnce ?? []);
  const list = vi.fn(async (params: Stripe.SubscriptionListParams) => {
    const matching = subs.filter((s) => s.status === params.status);
    const start = params.starting_after
      ? matching.findIndex((s) => s.id === params.starting_after) + 1
      : 0;
    const data = matching.slice(start, start + 2);
    return {
      data: data as unknown as Stripe.Subscription[],
      has_more: start + 2 < matching.length,
    };
  });
  const update = vi.fn(
    async (id: string, params: Stripe.SubscriptionUpdateParams, _o?: Stripe.RequestOptions) => {
      if (failOnce.has(id)) {
        failOnce.delete(id);
        throw new Error("Stripe 500 (synthetic)");
      }
      const s = subs.find((x) => x.id === id)!;
      const [{ id: itemId, price: to }] = params.items as { id: string; price: string }[];
      const item = s.items.data.find((i) => i.id === itemId)!;
      item.price = prices[to];
      s.metadata = { ...s.metadata, ...(params.metadata as Record<string, string>) };
      return s;
    },
  );
  const retrieve = vi.fn(async (id: string) => prices[id]);
  const client: PriceRestoreStripe = {
    subscriptions: { list, update },
    prices: { retrieve },
  };
  return { client, list, update, retrieve, subs };
}

const NOW = new Date("2026-10-22T15:00:00.000Z");
let logSpy: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

const enable = () => vi.stubEnv("SUBSCRIPTION_PRICE_RESTORE_ENABLED", "true");

describe("dry-run is the default", () => {
  it("makes ZERO update calls and logs the exact list it would change", async () => {
    const f = fakeStripe([
      sub("pro149", ["price_v2_pro_149"]),
      sub("max3108", ["price_v2_max_3108"]),
    ]);

    const r = await runSubscriptionPriceRestore(f.client, NOW);

    expect(r.mode).toBe("dry-run");
    expect(f.update).not.toHaveBeenCalled();
    expect(r.changes).toEqual([
      expect.objectContaining({
        subscriptionId: "pro149",
        customerId: "cus_pro149",
        fromPriceId: "price_v2_pro_149",
        toPriceId: "price_pro_69",
        fromAmountCents: 14900,
        toAmountCents: 6900,
      }),
      expect.objectContaining({
        subscriptionId: "max3108",
        fromPriceId: "price_v2_max_3108",
        toPriceId: "price_max_948",
        fromAmountCents: 310800,
        toAmountCents: 94800,
      }),
    ]);
    const lines = logSpy.mock.calls.map((c: unknown[]) => String(c[0]));
    expect(lines).toContainEqual(
      expect.stringContaining(
        "DRY-RUN would swap pro149 (customer cus_pro149) price_v2_pro_149 -> price_pro_69 (14900 -> 6900 per month, PRO)",
      ),
    );
    expect(lines).toContainEqual(
      expect.stringContaining("DRY-RUN would swap max3108 (customer cus_max3108) price_v2_max_3108 -> price_max_948"),
    );
  });

  it("anything but the exact string \"true\" stays a dry run", async () => {
    vi.stubEnv("SUBSCRIPTION_PRICE_RESTORE_ENABLED", "1");
    const f = fakeStripe([sub("pro149", ["price_v2_pro_149"])]);
    const r = await runSubscriptionPriceRestore(f.client, NOW);
    expect(r.mode).toBe("dry-run");
    expect(f.update).not.toHaveBeenCalled();
  });
});

describe("enabled", () => {
  it("swaps PRO $149/mo to the $69 target exactly once, with no proration and the durable record", async () => {
    enable();
    const f = fakeStripe([sub("pro149", ["price_v2_pro_149"])]);

    const r = await runSubscriptionPriceRestore(f.client, NOW);

    expect(r.swapped).toBe(1);
    expect(f.update).toHaveBeenCalledTimes(1);
    expect(f.update).toHaveBeenCalledWith(
      "pro149",
      {
        items: [{ id: "si_pro149_0", price: "price_pro_69" }],
        proration_behavior: "none",
        metadata: {
          ripple_price_restore: "price_pro_69",
          ripple_price_restore_at: NOW.toISOString(),
        },
      },
      { idempotencyKey: "price-restore:pro149:price_pro_69:2026-10-22T15" },
    );
    const params = f.update.mock.calls[0][1];
    // The billing anchor does not move, and nothing is refunded or credited.
    expect(params).not.toHaveProperty("billing_cycle_anchor");
    expect(params).not.toHaveProperty("discounts");
    // The record lives on the Stripe object, written by the same call.
    expect(f.subs[0].metadata).toMatchObject({
      userId: "user_pro149",
      ripple_price_restore: "price_pro_69",
    });
  });

  it("covers every live status (active, trialing, past_due) and every retired V2 price", async () => {
    enable();
    const f = fakeStripe([
      sub("a", ["price_v2_pro_149"], "active"),
      sub("b", ["price_v2_pro_1428"], "trialing"),
      sub("c", ["price_v2_max_349"], "past_due"),
      sub("d", ["price_v2_max_3108"], "active"),
      sub("dead", ["price_v2_pro_149"], "canceled"),
    ]);

    const r = await runSubscriptionPriceRestore(f.client, NOW);

    expect(r.swapped).toBe(4);
    const moved = Object.fromEntries(
      f.update.mock.calls.map((c) => [c[0], (c[1].items as { price: string }[])[0].price]),
    );
    expect(moved).toEqual({
      a: "price_pro_69",
      b: "price_pro_588",
      c: "price_max_99",
      d: "price_max_948",
    });
    // A canceled subscription is never listed, so never touched.
    expect(f.list.mock.calls.map((c) => c[0].status)).toEqual(
      expect.arrayContaining(["active", "trialing", "past_due"]),
    );
    expect(f.list.mock.calls.map((c) => c[0].status)).not.toContain("canceled");
  });

  it("a rerun makes ZERO update calls", async () => {
    enable();
    const f = fakeStripe([
      sub("pro149", ["price_v2_pro_149"]),
      sub("max3108", ["price_v2_max_3108"]),
    ]);
    await runSubscriptionPriceRestore(f.client, NOW);
    expect(f.update).toHaveBeenCalledTimes(2);

    const rerun = await runSubscriptionPriceRestore(f.client, NOW);

    expect(f.update).toHaveBeenCalledTimes(2);
    expect(rerun.swapped).toBe(0);
    expect(rerun.changes).toEqual([]);
    expect(rerun.skipped).toEqual([
      { subscriptionId: "pro149", reason: "already on the restored price" },
      { subscriptionId: "max3108", reason: "already on the restored price" },
    ]);
  });

  it("a no-op tick logs ONE summary line, not a line per skipped subscription", async () => {
    // Production, 2026-11-16: 17 skip lines + 1 summary every hour (~430/day).
    enable();
    const f = fakeStripe([
      sub("lite", ["price_lite_49"]),
      sub("legacy948", ["price_max_948"]),
      sub("legacy468", ["price_old_max_468"]),
    ]);
    logSpy.mockClear();
    const r = await runSubscriptionPriceRestore(f.client, NOW);
    expect(r.skipped).toHaveLength(3);
    const lines = logSpy.mock.calls.map((c: unknown[]) => String(c[0]));
    expect(lines).toEqual([expect.stringContaining("done: 0 swapped, 0 failed, 3 skipped, 3 scanned.")]);
  });

  it("leaves LITE, the $948 legacy, the $468 legacy, unknown amounts and multi-item subscriptions untouched", async () => {
    enable();
    const f = fakeStripe([
      sub("lite", ["price_lite_49"]),
      sub("liteyr", ["price_lite_528"]),
      sub("legacy948", ["price_max_948"]),
      sub("legacy468", ["price_old_max_468"]),
      sub("unknown", ["price_unknown_123"]),
      sub("multi", ["price_v2_pro_149", "price_unknown_123"]),
    ]);

    const r = await runSubscriptionPriceRestore(f.client, NOW);

    expect(f.update).not.toHaveBeenCalled();
    expect(r.swapped).toBe(0);
    expect(Object.fromEntries(r.skipped.map((s) => [s.subscriptionId, s.reason]))).toEqual({
      lite: "LITE keeps its price",
      liteyr: "LITE keeps its price",
      legacy948: "already on the restored price",
      legacy468: expect.stringContaining("not a retired V2 price"),
      unknown: expect.stringContaining("not a retired V2 price"),
      multi: "has 2 items",
    });
    // Review m4: of those, only the multi-item one is still on a RETIRED price,
    // and no rerun will ever move it.
    expect(r.needsManual).toEqual([{ subscriptionId: "multi", reason: "has 2 items" }]);
  });

  it("one failed swap is counted, the others complete, and a rerun swaps ONLY the failed one", async () => {
    enable();
    const f = fakeStripe(
      [
        sub("ok1", ["price_v2_pro_149"]),
        sub("boom", ["price_v2_pro_149"]),
        sub("ok2", ["price_v2_max_3108"]),
      ],
      { failOnce: new Set(["boom"]) },
    );

    const first = await runSubscriptionPriceRestore(f.client, NOW);

    expect(first.swapped).toBe(2);
    expect(first.failed).toBe(1);
    expect(f.update.mock.calls.map((c) => c[0])).toEqual(["ok1", "boom", "ok2"]);

    f.update.mockClear();
    const rerun = await runSubscriptionPriceRestore(f.client, NOW);

    expect(f.update.mock.calls.map((c) => c[0])).toEqual(["boom"]);
    expect(rerun.swapped).toBe(1);
    expect(rerun.failed).toBe(0);
  });
});

describe("partial-failure resume edges", () => {
  it("the idempotency key carries the run hour, so the next hourly run retries instead of replaying", async () => {
    enable();
    const f = fakeStripe([sub("boom", ["price_v2_pro_149"])], { failOnce: new Set(["boom"]) });

    await runSubscriptionPriceRestore(f.client, NOW);
    const nextHour = await runSubscriptionPriceRestore(f.client, new Date(+NOW + 3_600_000));

    const keys = f.update.mock.calls.map((c) => c[2]?.idempotencyKey);
    expect(keys).toEqual([
      "price-restore:boom:price_pro_69:2026-10-22T15",
      "price-restore:boom:price_pro_69:2026-10-22T16",
    ]);
    expect(nextHour.swapped).toBe(1);
  });

  it("leaves a subscription with a subscription schedule alone, with a logged reason", async () => {
    enable();
    const f = fakeStripe([{ ...sub("scheduled", ["price_v2_pro_149"]), schedule: "sub_sched_1" }]);

    const r = await runSubscriptionPriceRestore(f.client, NOW);

    expect(f.update).not.toHaveBeenCalled();
    expect(r.skipped).toEqual([{ subscriptionId: "scheduled", reason: "has a subscription schedule" }]);
  });

  // Review m4: skipped on EVERY run, so it would renew at $149 for good. It is
  // reported apart from Lite / legacy skips, every run, dry or enabled.
  it("a retired-price subscription with a schedule is flagged for a manual move, on every run", async () => {
    const f = fakeStripe([
      { ...sub("scheduled", ["price_v2_pro_149"]), schedule: "sub_sched_1" },
      { ...sub("lite-scheduled", ["price_lite_49"]), schedule: "sub_sched_2" },
    ]);

    const dry = await runSubscriptionPriceRestore(f.client, NOW);
    enable();
    const live = await runSubscriptionPriceRestore(f.client, NOW);

    for (const r of [dry, live]) {
      expect(r.needsManual).toEqual([{ subscriptionId: "scheduled", reason: "has a subscription schedule" }]);
      expect(r.skipped).toHaveLength(2);
    }
    expect(f.update).not.toHaveBeenCalled();
  });
});

describe("the targets are verified before any write", () => {
  it.each([
    ["the Pro monthly target at the wrong amount", "price_pro_69", price("price_pro_69", 14900, "month")],
    ["the Max yearly target billed monthly", "price_max_948", price("price_max_948", 94800, "month")],
    [
      "an archived target",
      "price_max_99",
      { ...price("price_max_99", 9900, "month"), active: false } as Stripe.Price,
    ],
  ])("%s aborts the whole run with zero writes, even when enabled", async (_label, id, bad) => {
    enable();
    const f = fakeStripe([sub("pro149", ["price_v2_pro_149"])], {
      prices: { ...PRICES, [id]: bad },
    });

    const r = await runSubscriptionPriceRestore(f.client, NOW);

    expect(r.aborted).toContain(id);
    expect(f.update).not.toHaveBeenCalled();
    expect(f.list).not.toHaveBeenCalled();
    expect(r.swapped).toBe(0);
  });

  it("an unconfigured target id aborts too", async () => {
    enable();
    vi.resetModules();
    vi.stubEnv("STRIPE_PRICE_MAX_MONTHLY", "");
    const fresh = await import("@/lib/stripe/subscription-price-restore");
    const f = fakeStripe([sub("pro149", ["price_v2_pro_149"])]);

    const r = await fresh.runSubscriptionPriceRestore(f.client, NOW);

    expect(r.aborted).toMatch(/MAX month target price id is not configured/);
    expect(f.update).not.toHaveBeenCalled();
  });
});
