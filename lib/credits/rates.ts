/**
 * Hyper Credits — THE VERSIONED RATE TABLE.
 *
 * Owner spec Q1 (2026-07-30, verbatim): "1 credit = 1 post + warmup across all
 * posting platforms / 4 credits for editing"  →  RATE TABLE **V1**.
 *
 * SUPERSEDED by the owner's 2026-08-08 pricing ladder (verbatim): "posting +
 * autowarmup should be coupled together and cost 2 in total and editing cost 4"
 * — and, decisively, "I keep the normal api posting for all plans"  →  RATE
 * TABLE **V2**, which prices the PREMIUM (partner phone-farm) rail at 2 and
 * does not price API posting AT ALL. Read the BILLABLE_ACTIONS docblock for the
 * two rails before changing anything here.
 *
 * ─── Why a versioned TABLE and not two constants ──────────────────────────
 * 1. NEW ACTIONS WITHOUT A MIGRATION. Spec Q1 explicitly leaves the action set
 *    open: is "editing" the AI edit or a human/VA service? does standalone
 *    warmup (no post) cost anything? are research asks / transcription /
 *    thumbnail heal billable? Prices live here as DATA and
 *    `CreditLedgerEntry.action` is a plain String (not a Postgres enum), so
 *    adding a priced action is a one-line edit to this file with NO schema
 *    change and NO deploy coupling.
 * 2. A PAST CHARGE STAYS EXPLAINABLE. Every ledger entry stamps the
 *    `rateVersion` that priced it. When prices change you ADD a version and
 *    bump CREDIT_RATE_VERSION — you never edit a published one. `priceCredits(
 *    action, units, entry.rateVersion)` then reproduces the exact figure that
 *    was charged months ago. Editing a published table in place is the one
 *    change that breaks this property; see the invariant test in
 *    __tests__/rates.test.ts that pins the current version as the maximum.
 * 3. IT FAILS CLOSED. An unknown action THROWS rather than pricing to 0. For a
 *    metering system, silently pricing an unrecognised action at zero and
 *    delivering the work free is the worst possible failure, and it is exactly
 *    what a `RATES[action] ?? 0` lookup would do.
 *
 * ─── FAN-OUT DOES NOT MULTIPLY ────────────────────────────────────────────
 * One premium post to five connected accounts is ONE charge. There is deliberately NO
 * per-platform / per-target dimension in this module: the only quantity is
 * `unitCount`, which counts billable OPERATIONS. The scheduling layer must
 * derive it from scheduled post GROUPS, never from `PostTarget` rows — and
 * because `debitCredits` is keyed on one idempotency key per group, a caller
 * that mistakenly loops over targets still charges exactly once.
 *
 * This module is PURE: no Prisma, no I/O, no imports beyond ./errors.
 */
import { InvalidCreditEntryError, UnknownRateVersionError } from "./errors";

/**
 * Every billable action THAT HAS EVER BEEN PRICED, across every published
 * version. A version prices a SUBSET of these — see {@link CreditRateTable}.
 *
 * NOT an exhaustive list of things the product DOES — only of things that COST,
 * or once cost, CREDITS.
 *
 * ═══ THE TWO FULFILMENT RAILS (owner, 2026-08-08) ══════════════════════════
 * Verbatim: *"I keep the normal api posting for all plans and lite is only
 * limited to api posting without auto warmup or editing … then have option to
 * do the higher quality posting with warmup and thats on the credit system"*
 * and *"posting + autowarmup should be coupled together and cost 2 in total and
 * editing cost 4"*.
 *
 * So there are TWO ways a video gets published, and only ONE of them is
 * credit-metered:
 *
 *   API RAIL      Post-for-Me / the provider adapters. On EVERY plan. Bounded
 *                 ONLY by `PLAN_LIMITS[plan].postsPerDay` (lib/plan-features.ts).
 *                 ⚠️ IT HAS NO PRICE HERE, AND THAT ABSENCE IS THE DESIGN.
 *                 LITE holds ZERO credits and is outside the credit system
 *                 entirely (lib/credits/plans.ts), yet posts 40×/day — so a
 *                 credit price on API posting would mean LITE could not post at
 *                 all. `POST` below is the RETIRED v1 price for this rail; it
 *                 is kept ONLY so v1 ledger rows stay repriceable.
 *   PREMIUM RAIL  the partner's phone farm: warm the account up, then post.
 *                 `PREMIUM_POST`, 2 credits. PRO/MAX only.
 *
 * And one action that is neither a post nor an edit:
 *
 *   BOOSTED       an EXTRA boosted campaign, beyond the 1 (PRO) / 3 (MAX) a plan
 *   CAMPAIGN      includes. 50 credits PER MONTH, per campaign. A boosted
 *                 campaign is one the partner runs on the phone farm, at $25/month
 *                 of real cost to the owner — so 50 credits ($50) is $25 of
 *                 margin. See lib/plan/boosted-campaigns.ts.
 *                 ⚠️ IT IS RECURRING, WHICH NOTHING ELSE IN THIS TABLE IS. The
 *                 other two actions are one-shot events; this one falls due every
 *                 month the campaign exists. There is no charge driver for it yet
 *                 (see the module), and the price is recorded here rather than in
 *                 dollars precisely so it cannot be billed at anything else when
 *                 one is written.
 *
 * ═══ WHY `PREMIUM_POST` IS ONE ACTION AND NOT `POST` + `WARMUP` ════════════
 * The owner coupled them ("posting + autowarmup should be coupled together and
 * cost 2 IN TOTAL"). Modelling them as two priced actions that happen to sum to
 * 2 would make each independently purchasable, and the partner does not sell
 * them apart: the warmup exists to make the post land. Two actions would also
 * invite a caller to charge one without the other, which is either free work or
 * a charge for nothing. One action, one price, one debit.
 *
 * ⚠️ THE 2 IS A MARGIN CHOICE, NOT A BREAK-EVEN FLOOR — AND IT USED TO SAY THE
 * OPPOSITE. This docblock previously read: *"The partner charges the owner
 * $1.20 per warmup+post … at 1 credit per premium post every post would lose
 * $0.20."* Both halves were wrong, and the second one was a false justification
 * that would have talked a future reader out of a legitimate decision.
 *
 * The partner bills **$0.20 PER PLATFORM**, not $1.20 per post (owner,
 * 2026-08-11). A post fans out to between 1 and 4 platforms — 4 is a hard
 * ceiling because only four are supported — so the real cost of one premium
 * post is a RANGE, not a constant:
 *
 *   measured over 2,757 production posts: mean 2.65 platforms, median 3, p90 4
 *   → $0.53 typical, $0.80 at full fan-out
 *
 * At 2 credits ($2.00) that is a 74% margin typically and 60% at worst. So 1
 * credit would NOT lose money — it would earn 47% typically. The reason to keep
 * 2 is the FOUR-PLATFORM case: at 1 credit it yields only 20%, which would make
 * the customers who distribute WIDEST the least profitable, exactly inverting
 * the behaviour the product wants. Owner reviewed the corrected arithmetic on
 * 2026-08-11 and kept 2 (and kept `EDIT` at 4 and the allotments unchanged).
 *
 * ⚠️ REVENUE IS FLAT IN FAN-OUT, COST IS NOT. This is the one place the two
 * disagree, and it is deliberate — see "FAN-OUT DOES NOT MULTIPLY" in the module
 * header. A 1-platform post and a 4-platform post both cost the customer 2
 * credits while costing us $0.20 and $0.80. That spread is bounded and priced
 * for; it would NOT be if a fifth platform were ever added, so revisit this
 * number at the same time as any new platform integration.
 */
export const BILLABLE_ACTIONS = [
  "POST",
  "EDIT",
  "PREMIUM_POST",
  "BOOSTED_CAMPAIGN",
] as const;

export type BillableAction = (typeof BILLABLE_ACTIONS)[number];

export function isBillableAction(value: string): value is BillableAction {
  return (BILLABLE_ACTIONS as readonly string[]).includes(value);
}

export interface CreditRateTable {
  readonly version: number;
  /** Human label for admin surfaces and incident write-ups. */
  readonly label: string;
  /**
   * Whole credits per ONE unit of each action THIS version prices. Always a
   * positive integer.
   *
   * ⚠️ `Partial`, NOT total, since v2 — and that is a deliberate widening, not
   * a loosening. The action set is now VERSIONED along with the prices: v1
   * priced `POST` because API posting cost a credit; v2 does not price it at
   * all, because the API rail is no longer metered. Forcing every table to
   * carry every action would have left exactly two options, both wrong —
   * back-fill `PREMIUM_POST` into the published v1 table (editing history), or
   * price `POST` at some fictional number in v2 (re-arming the charge this
   * change removes).
   *
   * FAILING CLOSED IS UNCHANGED AND IS WHAT MAKES THE `Partial` SAFE: an action
   * a version does not price THROWS in {@link priceCredits}. It never resolves
   * to 0, and it is a COMPILE error at the current version (see
   * {@link CurrentBillableAction}).
   */
  readonly rates: Readonly<Partial<Record<BillableAction, number>>>;
}

/**
 * V1 — the owner's answer to Q1, unmodified. HISTORY. Never edit.
 *
 * `POST: 1` covered the post AND its warmup across all platforms, on the ONE
 * rail that existed then. Every `CreditLedgerEntry` with `rateVersion = 1`
 * reprices through this table and must keep reporting these figures forever.
 */
const RATE_TABLE_V1_RATES = Object.freeze({
  POST: 1,
  EDIT: 4,
} as const);

const RATE_TABLE_V1: CreditRateTable = Object.freeze({
  version: 1,
  label: "V2 launch (owner spec Q1, 2026-07-30)",
  rates: RATE_TABLE_V1_RATES,
});

/**
 * V2 — THE PRICING LADDER (owner, 2026-08-08).
 *
 *   *"posting + autowarmup should be coupled together and cost 2 in total and
 *     editing cost 4"*
 *
 * TWO changes from v1, and the first one is structural rather than numeric:
 *
 *   1. `POST` IS GONE. Not repriced to 0 — REMOVED. API posting is not a
 *      billable action any more, so there is no price to look up and any caller
 *      that asks for one at the current version fails to compile. Pricing it at
 *      0 would have been the same statement in the one shape this module exists
 *      to forbid (see the header: "an unknown action THROWS rather than pricing
 *      to 0"), and a 0 sitting in a rate table is indistinguishable from a
 *      forgotten entry.
 *   2. `PREMIUM_POST: 2` — the partner rail's coupled warmup+post.
 *   3. `BOOSTED_CAMPAIGN: 50` — an extra phone-farm campaign, per month.
 *      ⚠️ 50 AND NOT 25, DELIBERATELY. A boosted campaign COSTS the owner $25 a
 *      month, so pricing it at 25 credits would make it BREAK-EVEN — and,
 *      because credits are fungible, instantly the worst thing a credit can buy:
 *      every credit spent on a boost would return exactly $0 of margin while the
 *      same credit spent on editing returns $0.125 and on a premium post $0.40.
 *      At 50 it returns $0.50/credit, the best in the table, which is the right
 *      incentive for the thing the owner most wants sold.
 *
 * `EDIT: 4` is UNCHANGED and re-stated rather than inherited. A table is a
 * complete statement of a version's prices; spreading v1 in would make "did the
 * edit price change in v2?" a question about JavaScript rather than about the
 * owner's decision. It also keeps `EDITOR_PAY_RATE_CENTS_V3` (350 = 4 credits −
 * 0.50 retained, lib/editor/earnings.ts) derived from a price that provably did
 * not move.
 */
const RATE_TABLE_V2_RATES = Object.freeze({
  EDIT: 4,
  PREMIUM_POST: 2,
  BOOSTED_CAMPAIGN: 50,
} as const);

const RATE_TABLE_V2: CreditRateTable = Object.freeze({
  version: 2,
  label: "V2 pricing ladder — two rails, credits on the premium one (owner, 2026-08-08)",
  rates: RATE_TABLE_V2_RATES,
});

/**
 * EVERY version ever published, newest last. NEVER remove or edit an entry —
 * a ledger row stamped with it must stay priceable forever. To change prices:
 * append a new frozen table and bump CREDIT_RATE_VERSION.
 */
export const CREDIT_RATE_TABLES: readonly CreditRateTable[] = Object.freeze([
  RATE_TABLE_V1,
  RATE_TABLE_V2,
]);

/** The version new entries are stamped with. */
export const CREDIT_RATE_VERSION = 2;

/**
 * The actions the CURRENT table prices — i.e. the only things a NEW debit may
 * be for. Derived from the table, never re-typed.
 *
 * This type is the compile-time half of "the API rail is free": `POST` is a
 * `BillableAction` (v1 rows still carry it) but NOT a `CurrentBillableAction`,
 * so `priceCredits("POST")` and `debitCredits({ action: "POST", … })` are TYPE
 * ERRORS naming the action. Repricing a historical row still works — that call
 * passes an explicit `version`.
 */
export type CurrentBillableAction = keyof typeof RATE_TABLE_V2_RATES;

/** Runtime twin of {@link CurrentBillableAction}, derived from the table. */
export const CURRENT_BILLABLE_ACTIONS: readonly CurrentBillableAction[] =
  Object.freeze(Object.keys(RATE_TABLE_V2_RATES) as CurrentBillableAction[]);

/** Is this action priceable AT TODAY'S RATES (as opposed to ever having been)? */
export function isCurrentBillableAction(
  value: string,
): value is CurrentBillableAction {
  return (CURRENT_BILLABLE_ACTIONS as readonly string[]).includes(value);
}

/** Look up a registered table. Throws rather than falling back to current. */
export function creditRateTable(version: number = CREDIT_RATE_VERSION): CreditRateTable {
  const table = CREDIT_RATE_TABLES.find((t) => t.version === version);
  if (!table) throw new UnknownRateVersionError(version);
  return table;
}

/**
 * Price `unitCount` units of `action` in whole credits.
 *
 * @param unitCount number of billable OPERATIONS (never per-platform targets).
 * @param version   omit for current pricing; pass a ledger entry's stored
 *                  `rateVersion` to reproduce a historical charge exactly.
 *
 * ─── TWO OVERLOADS, AND THE NARROW ONE IS THE POINT ───────────────────────
 * Priced at TODAY'S rates, the action must be a {@link CurrentBillableAction}.
 * That is what turns "the API rail is free" from a convention into a compile
 * error: `priceCredits("POST")` no longer type-checks anywhere, so the retired
 * charge cannot be reintroduced by accident or by a stale copy-paste.
 *
 * Repricing HISTORY is the wide overload and requires an EXPLICIT version — you
 * cannot reach an action the current table does not price without naming the
 * version that did. At runtime both land in the same fail-closed body: an action
 * absent from the requested table THROWS, it is never 0.
 */
export function priceCredits(
  action: CurrentBillableAction,
  unitCount?: number,
): number;
export function priceCredits(
  action: BillableAction,
  unitCount: number,
  version: number,
): number;
export function priceCredits(
  action: BillableAction,
  unitCount = 1,
  version: number = CREDIT_RATE_VERSION,
): number {
  if (!Number.isInteger(unitCount) || unitCount <= 0) {
    throw new InvalidCreditEntryError(
      `unitCount must be a positive integer, got ${unitCount}`,
    );
  }
  const table = creditRateTable(version);
  // Fails CLOSED: an unrecognised action is never free.
  if (!isBillableAction(action)) {
    throw new InvalidCreditEntryError(
      `"${String(action)}" is not a billable action in rate table v${table.version}. ` +
        `Add it to BILLABLE_ACTIONS and price it in every registered table — never let an ` +
        `unpriced action fall through to 0 credits.`,
    );
  }
  const rate = table.rates[action];
  // NOT PRICED IN THIS VERSION — the API rail's `POST` at v2 is the live case.
  // A distinct message from "invalid price" because the fix is different: this
  // one means the action is not billable at that version AT ALL, and the caller
  // should not be charging for it rather than should be fixing a number.
  if (rate === undefined) {
    throw new InvalidCreditEntryError(
      `"${action}" is not priced in rate table v${table.version} ` +
        `(priced there: ${Object.keys(table.rates).join(", ") || "nothing"}). ` +
        `It is NOT free — an unpriced action must never fall through to 0 credits. ` +
        `If this is the API posting rail, it is deliberately unmetered: do not charge ` +
        `for it at all. If it is genuinely billable, publish a NEW rate table version.`,
    );
  }
  if (!Number.isInteger(rate) || rate <= 0) {
    throw new InvalidCreditEntryError(
      `rate table v${table.version} has an invalid price for ${action}: ${rate}`,
    );
  }
  return rate * unitCount;
}
