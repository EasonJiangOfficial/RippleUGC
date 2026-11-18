/**
 * ═══ MOVE RETIRED V2 PRO/MAX SUBSCRIBERS BACK TO THE RESTORED PRICES ═══════
 *
 * Owner, 2026-10-21: plans are "Old plans exactly", and existing subscribers
 * are "Lower at next renewal". So every live subscription still billed at a
 * RETIRED V2 Pro/Max price is moved to the restored price of the SAME tier and
 * interval:
 *
 *   PRO  $149 / month   → $69 / month      PRO  $1,428 / year → $588 / year
 *   MAX  $349 / month   → $99 / month      MAX  $3,108 / year → $948 / year
 *
 * It is an item price swap with `proration_behavior: "none"`: the current
 * period is not re-billed, nothing is credited or refunded, the billing anchor
 * does not move, and the next invoice is at the restored price. That is what
 * "at next renewal" means on Stripe.
 *
 * ⛔ DRY-RUN UNLESS `SUBSCRIPTION_PRICE_RESTORE_ENABLED === "true"`. A dry run
 * logs the exact list it would change and calls no Stripe write.
 *
 * ⛔ CLASSIFIED FROM STRIPE, NEVER FROM THE DB. The subscriptions are listed
 * from Stripe because many `User` rows store no price id at all. Each item is
 * classified by its price's `unit_amount` + `recurring.interval`, so it does
 * not depend on which env var holds which retired id.
 *
 * ⛔ SKIPPED, WITH A LOGGED REASON: LITE (off sale, keeps its price), any
 * amount that is not a retired V2 Pro/Max amount (the legacy $69/$99/$948/$468
 * /$49 prices and anything unknown), an item already on its target, a
 * subscription with more than one item, and one with a subscription schedule.
 * The last two, when a retired price is on them, are also `needsManual`: no
 * rerun will ever move them, so the cron route alerts instead of going quiet.
 *
 * ⛔ THE TARGETS ARE VERIFIED BEFORE ANY WRITE. Each restored price is
 * retrieved and must be active, at the restored amount and interval. One
 * mismatch aborts the whole run: it means the env is misconfigured, and moving
 * a subscriber onto the wrong price is a billing incident.
 *
 * IDEMPOTENT: the swap carries `metadata.ripple_price_restore`, written by the
 * same Stripe call, so the durable record cannot exist without the swap. A
 * rerun sees the item already on its target and skips it. One failed swap is
 * counted and the run continues; the next run retries only what is still on a
 * retired price.
 */
import type Stripe from "stripe";

import { getStripe, PLANS, planForPriceId } from "@/lib/stripe";

type RestoreTier = "PRO" | "MAX";
type RecurringInterval = "month" | "year";

/** The retired V2 list amounts, in cents, by `${interval}:${unit_amount}`. */
export const RETIRED_V2_PRICES: Readonly<
  Record<string, { tier: RestoreTier; interval: RecurringInterval }>
> = Object.freeze({
  "month:14900": { tier: "PRO", interval: "month" },
  "year:142800": { tier: "PRO", interval: "year" },
  "month:34900": { tier: "MAX", interval: "month" },
  "year:310800": { tier: "MAX", interval: "year" },
});

/** Is this live price one of the four retired V2 Pro/Max list prices? */
export function isRetiredV2Price(
  price: { unit_amount?: number | null; recurring?: { interval?: string; interval_count?: number } | null } | null | undefined,
): boolean {
  if (!price || (price.recurring?.interval_count ?? 1) !== 1) return false;
  return `${price.recurring?.interval}:${price.unit_amount}` in RETIRED_V2_PRICES;
}

/** What each restored target price must cost, in cents. */
export const RESTORED_PRICE_CENTS: Readonly<
  Record<RestoreTier, Record<RecurringInterval, number>>
> = Object.freeze({
  PRO: { month: 6900, year: 58800 },
  MAX: { month: 9900, year: 94800 },
});

export const PRICE_RESTORE_METADATA_KEY = "ripple_price_restore";
export const PRICE_RESTORE_AT_METADATA_KEY = "ripple_price_restore_at";

const LIVE_STATUSES = ["active", "trialing", "past_due"] as const;
const LOG = "[subscription-price-restore]";

/** The slice of the Stripe client this job uses — injectable for tests. */
export interface PriceRestoreStripe {
  subscriptions: {
    list(params: Stripe.SubscriptionListParams): Promise<{
      data: Stripe.Subscription[];
      has_more: boolean;
    }>;
    update(
      id: string,
      params: Stripe.SubscriptionUpdateParams,
      options?: Stripe.RequestOptions,
    ): Promise<unknown>;
  };
  prices: {
    retrieve(id: string): Promise<Stripe.Price>;
  };
}

export interface PriceRestoreChange {
  subscriptionId: string;
  customerId: string;
  itemId: string;
  tier: RestoreTier;
  interval: RecurringInterval;
  fromPriceId: string;
  toPriceId: string;
  fromAmountCents: number;
  toAmountCents: number;
}

export interface PriceRestoreResult {
  mode: "dry-run" | "enabled";
  /** Set when the run stopped before any write; nothing was changed. */
  aborted: string | null;
  scanned: number;
  /** The swaps this run would make (dry-run) or attempted (enabled). */
  changes: PriceRestoreChange[];
  swapped: number;
  failed: number;
  skipped: { subscriptionId: string; reason: string }[];
  /**
   * The subset of `skipped` still billed at a RETIRED price that this job will
   * never move on any run (a subscription schedule, or more than one item).
   * Someone must move these by hand; the cron route alerts on them.
   */
  needsManual: { subscriptionId: string; reason: string }[];
}

function targetPriceId(tier: RestoreTier, interval: RecurringInterval): string {
  return interval === "month"
    ? PLANS[tier].monthlyPriceId
    : PLANS[tier].yearlyPriceId;
}

/** The four restored target ids, as configured. */
function restoredTargetIds(): string[] {
  return (["PRO", "MAX"] as const).flatMap((tier) => [
    targetPriceId(tier, "month"),
    targetPriceId(tier, "year"),
  ]);
}

/** Every restored target must exist, be active, and cost exactly what it should. */
async function verifyTargets(client: PriceRestoreStripe): Promise<string | null> {
  for (const tier of ["PRO", "MAX"] as const) {
    for (const interval of ["month", "year"] as const) {
      const id = targetPriceId(tier, interval);
      if (!id) return `${tier} ${interval} target price id is not configured`;
      const price = await client.prices.retrieve(id);
      const want = RESTORED_PRICE_CENTS[tier][interval];
      if (
        price.unit_amount !== want ||
        price.recurring?.interval !== interval ||
        (price.recurring?.interval_count ?? 1) !== 1 ||
        price.active === false
      ) {
        return (
          `${tier} ${interval} target ${id} is ${price.unit_amount} per ` +
          `${price.recurring?.interval ?? "one-time"} (active=${price.active}), ` +
          `expected ${want} per ${interval}`
        );
      }
    }
  }
  return null;
}

async function listLiveSubscriptions(
  client: PriceRestoreStripe,
): Promise<Stripe.Subscription[]> {
  const all: Stripe.Subscription[] = [];
  for (const status of LIVE_STATUSES) {
    let startingAfter: string | undefined;
    for (;;) {
      const page = await client.subscriptions.list({
        status,
        limit: 100,
        ...(startingAfter ? { starting_after: startingAfter } : {}),
      });
      all.push(...page.data);
      if (!page.has_more || page.data.length === 0) break;
      startingAfter = page.data[page.data.length - 1].id;
    }
  }
  return all;
}

/** The planned swap for one subscription, or the reason it is left alone. */
function classify(
  sub: Stripe.Subscription,
): { change: PriceRestoreChange } | { skip: string; manual?: true } {
  const items = sub.items?.data ?? [];
  // ⛔ SKIPPED ON EVERY RUN, so a retired price here is renewed FOREVER unless
  // a person moves it: `manual` flags it (review m4). A subscription schedule
  // (e.g. a portal step-down at period end) owns the next phase's price: a
  // direct item update can be refused, or the schedule puts its own price back
  // afterwards. A multi-item subscription is not a shape this job swaps.
  const stuck = (skip: string) =>
    items.some((i) => isRetiredV2Price(i.price)) ? { skip, manual: true as const } : { skip };
  if (sub.schedule) return stuck("has a subscription schedule");
  if (items.length !== 1) return stuck(`has ${items.length} items`);
  const item = items[0];
  const price = item.price;
  if (planForPriceId(price.id) === "LITE") return { skip: "LITE keeps its price" };
  if (restoredTargetIds().includes(price.id)) {
    return { skip: "already on the restored price" };
  }
  const interval = price.recurring?.interval;
  const everyOne = (price.recurring?.interval_count ?? 1) === 1;
  const retired = everyOne
    ? RETIRED_V2_PRICES[`${interval}:${price.unit_amount}`]
    : undefined;
  if (!retired) {
    return {
      skip: `not a retired V2 price (${price.id}, ${price.unit_amount} per ${interval ?? "one-time"})`,
    };
  }
  const toPriceId = targetPriceId(retired.tier, retired.interval);
  return {
    change: {
      subscriptionId: sub.id,
      customerId:
        typeof sub.customer === "string" ? sub.customer : sub.customer.id,
      itemId: item.id,
      tier: retired.tier,
      interval: retired.interval,
      fromPriceId: price.id,
      toPriceId,
      fromAmountCents: price.unit_amount ?? 0,
      toAmountCents: RESTORED_PRICE_CENTS[retired.tier][retired.interval],
    },
  };
}

function summarize(c: PriceRestoreChange): string {
  return (
    `${c.subscriptionId} (customer ${c.customerId}) ${c.fromPriceId} -> ${c.toPriceId} ` +
    `(${c.fromAmountCents} -> ${c.toAmountCents} per ${c.interval}, ${c.tier})`
  );
}

/**
 * One pass. Safe to run on every cron tick: dry-run unless enabled, and a
 * no-op once every retired subscription has been moved.
 */
export async function runSubscriptionPriceRestore(
  client: PriceRestoreStripe = getStripe() as unknown as PriceRestoreStripe,
  now: Date = new Date(),
): Promise<PriceRestoreResult> {
  const enabled = process.env.SUBSCRIPTION_PRICE_RESTORE_ENABLED === "true";
  const result: PriceRestoreResult = {
    mode: enabled ? "enabled" : "dry-run",
    aborted: null,
    scanned: 0,
    changes: [],
    swapped: 0,
    failed: 0,
    skipped: [],
    needsManual: [],
  };

  const misconfigured = await verifyTargets(client);
  if (misconfigured) {
    result.aborted = misconfigured;
    console.error(`${LOG} ABORTED before any write: ${misconfigured}`);
    return result;
  }

  const subscriptions = await listLiveSubscriptions(client);
  result.scanned = subscriptions.length;
  for (const sub of subscriptions) {
    const verdict = classify(sub);
    if ("skip" in verdict) {
      result.skipped.push({ subscriptionId: sub.id, reason: verdict.skip });
      if (verdict.manual) {
        result.needsManual.push({ subscriptionId: sub.id, reason: verdict.skip });
        console.error(`${LOG} NEEDS MANUAL ${sub.id}: on a retired price, ${verdict.skip}; this job will never move it`);
      }
      // A plain skip is a no-op and is NOT logged: one line per subscription
      // per hourly tick was 17 of the job's 18 lines (~410 log lines a day).
      // The reasons stay in `result.skipped`; the count is in the `done` line.
    } else {
      result.changes.push(verdict.change);
    }
  }

  if (!enabled) {
    for (const c of result.changes) console.log(`${LOG} DRY-RUN would swap ${summarize(c)}`);
    console.log(
      `${LOG} DRY-RUN: ${result.changes.length} to swap, ${result.skipped.length} skipped, ` +
        `${result.scanned} scanned. Set SUBSCRIPTION_PRICE_RESTORE_ENABLED=true to apply.`,
    );
    return result;
  }

  const at = now.toISOString();
  for (const c of result.changes) {
    try {
      await client.subscriptions.update(
        c.subscriptionId,
        {
          items: [{ id: c.itemId, price: c.toPriceId }],
          proration_behavior: "none",
          metadata: {
            [PRICE_RESTORE_METADATA_KEY]: c.toPriceId,
            [PRICE_RESTORE_AT_METADATA_KEY]: at,
          },
        },
        // The run HOUR is in the key: Stripe replays a cached response for
        // ~24h, so without it a failed attempt would be replayed, not retried,
        // on the next hourly tick. Reruns inside one hour still collapse into
        // one call.
        { idempotencyKey: `price-restore:${c.subscriptionId}:${c.toPriceId}:${at.slice(0, 13)}` },
      );
      result.swapped += 1;
      console.log(`${LOG} swapped ${summarize(c)}`);
    } catch (err) {
      result.failed += 1;
      console.error(
        `${LOG} FAILED ${c.subscriptionId}: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }
  console.log(
    `${LOG} done: ${result.swapped} swapped, ${result.failed} failed, ` +
      `${result.skipped.length} skipped, ${result.scanned} scanned.`,
  );
  return result;
}
