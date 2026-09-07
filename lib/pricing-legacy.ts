/**
 * THE LEGACY PLAN PRICE — one dated, versioned number, in one place.
 *
 * ═══ WHAT THIS IS, AND WHAT IT IS EMPHATICALLY NOT ═════════════════════════
 * This is a REPORTING constant. It changes what the admin cost/revenue surface
 * SAYS a subscriber pays. It does NOT change what anyone is charged: no Stripe
 * Price, Product or Subscription is created or edited anywhere in this module's
 * blast radius, and the V2 LIST prices that will apply to NEW subscribers are
 * untouched (see lib/pricing-display.ts, which is still the only place list
 * prices live).
 *
 * ═══ WHY IT EXISTS (owner, 2026-08-08, verbatim) ═══════════════════════════
 *   "Everyone on Pro and Max currently are on those plans, like on the legacy
 *    plans. V2 hasn't been pushed to production so the Max and Pro plans'
 *    prices have not been adjusted. That's why it's showing that. The current
 *    Max Pro on production is the legacy plan once V2 is merged. I want you to
 *    change all the prices to $49 for the legacy plan."
 *
 * The V2 restructure (Lite $49 / Pro $149 / Max $349) is CODE ON THIS BRANCH
 * and is not live. Production still sells the pre-V2 Pro/Max plans. So the
 * admin table was pricing today's subscribers off tomorrow's list — four MAX
 * users reported at $349/mo against a ~$345/mo cost, an absurd margin that is
 * an artefact of the mismatch and not a fact about the business.
 *
 * `stripePriceAmountCents` (the sibling lane) fixes this EXACTLY, but only for
 * rows a Stripe backfill can reach. It cannot reach the largest cohort: 110 of
 * the ~150 paying MAX rows have `stripePriceId = NULL` and only 20 have any
 * subscription id at all, so there is no subscription object to read an amount
 * off. A price-id-keyed answer is therefore structurally impossible for them —
 * the TIER plus the KNOWLEDGE THAT THEY PREDATE V2 has to carry the amount.
 * That is precisely what this module encodes.
 *
 * ═══ WHY VERSIONED AND DATED (same shape as lib/credits/rates.ts) ══════════
 * A past figure must stay explainable. When the legacy price is superseded or
 * corrected you APPEND a version and bump {@link LEGACY_PLAN_PRICE_VERSION};
 * you never edit a published one. An admin looking at an old screenshot can
 * then ask `legacyPlanPriceTable(n)` what the number meant at the time. This is
 * the same property `rates.ts` protects for credit charges, for the same
 * reason, and it is why the amount is a TABLE rather than a bare export.
 *
 * ⚠️ OPEN OWNER QUESTION, DELIBERATELY NOT BURIED. The owner said "$49 for the
 * legacy plan" (singular) while PRO and MAX are two tiers, and git history
 * shows the two pre-V2 schemes priced them DIFFERENTLY:
 *
 *   481d7fae (early bird)      Pro $29/mo  ·  Max $49/mo
 *   3a684a44 (2026-07-02 raise) Pro $69/mo  ·  Max $99/mo
 *   15a3d026 (V2, not live)     Lite $49 · Pro $129 · Max $349
 *
 * $49 matches the EARLY-BIRD MAX monthly and the 2026-07-02 PRO YEARLY
 * per-month — it matches NEITHER tier's most recent monthly list price. The
 * owner's instruction is nonetheless explicit and is the only defensible single
 * source (git cannot tell us which scheme any given row was sold on, and for
 * the 110 null-price rows nothing can), so v1 applies $49 to BOTH tiers and
 * says so out loud. If the owner confirms the tiers were sold at different
 * amounts, that is a NEW VERSION of the table below — a two-line change,
 * because the shape is already per-tier.
 *
 * This module is PURE: no Prisma, no Stripe SDK, no env, no I/O. `import type`
 * is erased, so it is safe in a client bundle.
 */
import type { PlanTier } from "./plan-tiers";

/**
 * The tiers that could be sold BEFORE V2, and therefore the only tiers a
 * legacy subscriber can be on.
 *
 * LITE is absent BY CONSTRUCTION, not by omission: it was introduced by the V2
 * restructure itself (2026-07-31), so no production subscriber can predate it.
 * FREE and ADMIN book no revenue at all. Typed against `PlanTier` so renaming a
 * tier is a compile error here rather than a silent miss.
 */
export const LEGACY_TIERS = ["PRO", "MAX"] as const satisfies readonly PlanTier[];

/** A plan tier a legacy subscriber can hold. Never LITE, FREE or ADMIN. */
export type LegacyTier = (typeof LEGACY_TIERS)[number];

export function isLegacyPlanTier(plan: string): plan is LegacyTier {
  return (LEGACY_TIERS as readonly string[]).includes(plan);
}

/**
 * THE NUMBER. Written ONCE, here, in cents — the owner's "$49 for the legacy
 * plan". Every tier price in the table below is this constant; do not paste
 * `4900` anywhere else in the tree (a guard test pins that).
 */
const LEGACY_MONTHLY_PRICE_CENTS_V1 = 4900;

export interface LegacyPlanPriceTable {
  readonly version: number;
  /** Human label for admin surfaces and incident write-ups. */
  readonly label: string;
  /** ISO date this table was decided — what makes a past figure explainable. */
  readonly decidedOn: string;
  /** Monthly-equivalent price in CENTS per legacy tier. */
  readonly monthlyCents: Readonly<Record<LegacyTier, number>>;
}

/**
 * V1 — the owner's 2026-08-08 answer, unmodified.
 *
 * Per-tier on purpose (see the module header's open question): the owner gave
 * ONE price for both, so both entries are the same constant, but the shape
 * already admits a split without a refactor.
 *
 * MONTHLY-EQUIVALENT. A legacy subscriber on a retired YEARLY price is also
 * reported at this figure, because nothing in the row distinguishes them — that
 * is the definition of the cohort this exists for. The moment a real billed
 * amount lands in `User.stripePriceAmountCents`, it WINS (see
 * lib/pricing-revenue.ts) and the interval is honoured exactly.
 */
const LEGACY_PRICE_TABLE_V1: LegacyPlanPriceTable = Object.freeze({
  version: 1,
  label: "Pre-V2 legacy plan (owner directive, 2026-08-08)",
  decidedOn: "2026-08-08",
  monthlyCents: Object.freeze({
    PRO: LEGACY_MONTHLY_PRICE_CENTS_V1,
    MAX: LEGACY_MONTHLY_PRICE_CENTS_V1,
  }),
});

/**
 * EVERY version ever published, newest last. NEVER remove or edit an entry — a
 * figure reported under it must stay reproducible. To change the legacy price:
 * append a new frozen table and bump {@link LEGACY_PLAN_PRICE_VERSION}.
 */
export const LEGACY_PLAN_PRICE_TABLES: readonly LegacyPlanPriceTable[] =
  Object.freeze([LEGACY_PRICE_TABLE_V1]);

/** The version every CURRENT report is computed with. */
export const LEGACY_PLAN_PRICE_VERSION = 1;

/**
 * Look up a published table. THROWS rather than silently falling back to the
 * current one — reproducing a historical figure with today's prices is the
 * failure this whole shape exists to prevent.
 */
export function legacyPlanPriceTable(
  version: number = LEGACY_PLAN_PRICE_VERSION,
): LegacyPlanPriceTable {
  const table = LEGACY_PLAN_PRICE_TABLES.find((t) => t.version === version);
  if (!table) {
    throw new Error(
      `Unknown legacy plan price version: ${version}. Published versions: ` +
        `${LEGACY_PLAN_PRICE_TABLES.map((t) => t.version).join(", ")}.`,
    );
  }
  return table;
}

/**
 * The instant the V2 LIST prices went LIVE in Stripe — i.e. the first moment a
 * NEW subscriber could be sold Lite $49 / Pro $149 / Max $349.
 *
 * `null` = NOT LIVE YET, which is the state of production today: V2 has never
 * been deployed, so EVERY paying Pro/Max account in production was necessarily
 * sold a pre-V2 plan. That is what makes the blanket rule below correct right
 * now rather than a guess.
 *
 * ⚠️ SET THIS ON THE DAY V2 PRICING GOES LIVE (an ISO instant, e.g.
 * `new Date("2026-09-01T00:00:00Z")`), at the same time as the new price ids
 * land in env. It is the ONLY edit needed, and it flips TWO things at once in
 * lib/pricing-revenue.ts:
 *   1. a subscriber must from then on PROVE it predates the cutover to be
 *      priced as legacy, and anyone who arrives afterwards never can;
 *   2. a match on a CURRENT price id starts outranking the legacy price. Before
 *      launch it deliberately does NOT, because `STRIPE_PRICE_MAX_MONTHLY` &c.
 *      still point at PRE-V2 Stripe prices — production has 18 MAX rows on the
 *      configured "current" monthly id and 7 on the yearly one, and those
 *      Stripe prices have not been re-priced. Matching the id proves the TIER,
 *      not the amount. That is why those rows read $349.
 * Leaving it null after launch is the one way this becomes wrong — hence the
 * comment, the report, and {@link isLegacySubscriber}'s doc.
 */
export const V2_LIST_PRICING_LIVE_AT: Date | null = null;

export interface LegacySubscriberInput {
  /** The row's plan tier (Prisma `User.plan`). */
  plan: string;
  /**
   * Best available evidence for when this account's billing relationship
   * began. The admin surfaces pass `User.createdAt` — there is no
   * subscription-start column, and adding one cannot recover history for rows
   * that have no subscription object at all. Null/undefined = unknown.
   */
  subscriberSince?: Date | null;
}

/**
 * IS THIS ROW A LEGACY (PRE-V2) SUBSCRIBER? — the rule, stated once.
 *
 * ⚠️ PRECONDITION: only ask this AFTER the two EXACT sources have been
 * exhausted — a recorded `stripePriceAmountCents`, and a CURRENT V2 list price
 * id. `monthlyRevenueDetail` calls it in exactly that position. Asking earlier
 * would let a $49 default overwrite a known amount, which is the opposite bug.
 *
 * THE RULE, and why each clause is there:
 *
 *  1. The tier must be one that existed before V2 ({@link LEGACY_TIERS} = PRO,
 *     MAX). A LITE row can never be legacy — the tier shipped WITH V2.
 *  2. Either V2 pricing is not live at all ({@link V2_LIST_PRICING_LIVE_AT} is
 *     null), in which case production cannot possibly contain a V2-priced
 *     subscriber and every surviving Pro/Max row is legacy by elimination —
 *     INCLUDING the 110 rows with a null price id, which is the entire point;
 *     or the account demonstrably predates the cutover instant.
 *  3. After the cutover, an UNKNOWN date FAILS CLOSED to "not legacy". Pricing
 *     a future $349 MAX customer at $49 is a real bug in the other direction,
 *     and a missing date is not evidence.
 *
 * WHY IT EXPIRES CLEANLY AT V2 LAUNCH — two independent mechanisms, either of
 * which alone is sufficient:
 *   · Anyone who subscribes after launch is on a CURRENT price id and has a
 *     recorded amount, so they return at step 1 or 2 of `monthlyRevenueDetail`
 *     and never reach this function.
 *   · Even if BOTH of those failed (a dropped webhook AND an unset price id),
 *     their `subscriberSince` is after the cutover, so clause 2 rejects them.
 *
 * @param v2LiveAt injectable ONLY so tests can exercise the post-launch
 *   behaviour without mutating a module constant. Production always uses the
 *   default.
 */
export function isLegacySubscriber(
  input: LegacySubscriberInput,
  v2LiveAt: Date | null = V2_LIST_PRICING_LIVE_AT,
): boolean {
  if (!isLegacyPlanTier(input.plan)) return false;
  // V2 prices have never been sold → nobody can be on one.
  if (v2LiveAt === null) return true;
  const since = input.subscriberSince;
  if (!since || Number.isNaN(since.getTime())) return false; // fail closed
  return since.getTime() < v2LiveAt.getTime();
}

/**
 * Monthly-equivalent legacy price in CENTS for a tier, or null when the tier
 * has no legacy price (LITE/FREE/ADMIN — see {@link LEGACY_TIERS}).
 */
export function legacyMonthlyPriceCents(
  plan: string,
  version: number = LEGACY_PLAN_PRICE_VERSION,
): number | null {
  if (!isLegacyPlanTier(plan)) return null;
  return legacyPlanPriceTable(version).monthlyCents[plan];
}

/**
 * Monthly-equivalent legacy price in DOLLARS — the unit `monthlyRevenueDetail`
 * speaks. Null when the tier has no legacy price.
 */
export function legacyMonthlyPriceDollars(
  plan: string,
  version: number = LEGACY_PLAN_PRICE_VERSION,
): number | null {
  const cents = legacyMonthlyPriceCents(plan, version);
  return cents === null ? null : cents / 100;
}
