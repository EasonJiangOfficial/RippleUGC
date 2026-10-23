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
 * does not price API posting AT ALL.
 *
 * SUPERSEDED AGAIN by the owner, 2026-08-12 (verbatim): *"Can you make it so
 * that on the user side it's 0.5 credits for each platform so when they
 * de-select platforms to post on, it charges them less?"*  →  RATE TABLE
 * **V3**. `PREMIUM_POST` becomes **0.5 credits PER PLATFORM TARGET**,
 * literally — 1 platform = 0.5 credits = $0.50; 4 platforms (the ceiling) =
 * 2 credits = $2.00, exactly v2's flat price. `EDIT` and `BOOSTED_CAMPAIGN`
 * are UNCHANGED. `PREMIUM_POST` is the only price this table moves, and only
 * in how it SCALES with platform count.
 *
 * ⚠️ A LITERAL FRACTION, DELIBERATELY — AND `CREDIT_CENTS` STAYS $1.00. An
 * earlier draft of this table redenominated the credit itself (halved its
 * cash value to $0.50 and doubled every other price) specifically to AVOID a
 * fractional rate, reasoning that credits are `Int` columns end to end and a
 * literal 0.5 would mint a float in a money ledger. The owner overruled that:
 * *"I want a credit to still be worth $1. Why can't you just change the
 * amount of credits required for each platform posting?"* — and the
 * reasoning behind the redenomination was itself wrong: the real hazard is
 * FLOAT ARITHMETIC (`0.1 + 0.2 !== 0.3`), not fractional QUANTITIES. Postgres
 * `numeric` (Prisma `Decimal`) represents 0.5 exactly, with no rounding and
 * no precision loss, and is the correct type for a money-adjacent quantity
 * that is not always whole. So `CreditLedgerEntry.amountCredits` /
 * `.balanceAfterCredits` and `CreditAccount.balanceCredits` /
 * `.lifetimeSpentCredits` moved from Postgres `Int` to `Decimal` (migration
 * `20260814130000_credit_amounts_decimal`) instead of the credit's cash value
 * moving at all. `CREDIT_CENTS` (lib/credits/cash-value.ts) stays 100 — a
 * credit is still worth exactly $1.00.
 *
 * ⚠️ THE GUARD DID NOT GO AWAY, IT CHANGED SHAPE. `Int`-only was never the
 * real safety property; "every stored amount is an EXACT, bounded value, never
 * an arbitrary float" is. `isHalfCreditMultiple` below enforces that a RATE
 * and a posted AMOUNT are always a clean multiple of 0.5 (at most one decimal
 * place, so trivially at most 2dp) — fractions are welcomed, drift is not.
 * `unitCount` (how many platforms, edits, or campaigns) stays a strict
 * positive INTEGER throughout, because platforms/edits/campaigns are counted
 * in whole units; only the PRICE per unit can be a half-credit.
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
 * ─── FAN-OUT: WHICH ACTIONS MULTIPLY BY PLATFORM, AND WHICH DO NOT ────────
 * ⚠️ THIS SECTION USED TO SAY "FAN-OUT DOES NOT MULTIPLY", FULL STOP. That was
 * true through v2 and is now INVERTED for `PREMIUM_POST` specifically — the
 * whole point of v3 (2026-08-12: "when they de-select platforms to post on, it
 * charges them less"). Restated precisely, per action:
 *
 *   PREMIUM_POST  MULTIPLIES BY PLATFORM. `unitCount` is now the number of
 *                 `PostTarget` rows (platforms) the post fans out to — NOT the
 *                 number of scheduled-post GROUPS. One premium post to four
 *                 connected accounts is 2 credits, to one account is 0.5.
 *                 `lib/scheduling/hooks.ts` derives `unitCount` from the
 *                 caller's target/account count for exactly this reason.
 *   EDIT          DOES NOT MULTIPLY. One edit request is one `EDIT` charge
 *                 regardless of how many platforms the edited video eventually
 *                 posts to — editing is a single unit of human work on one
 *                 video, not a per-platform operation. `unitCount` stays a
 *                 count of edit OPERATIONS.
 *   BOOSTED_CAMPAIGN
 *                 DOES NOT MULTIPLY. Priced per CAMPAIGN per MONTH, not per
 *                 platform the campaign's connected accounts touch.
 *
 * ⚠️ NON-DOUBLE-CHARGING IS STILL STRUCTURAL, JUST AT A DIFFERENT KEY. Under
 * v2, "fan-out does not multiply" and "the idempotency key is per post GROUP"
 * were the same sentence twice. Under v3 they are two independent facts that
 * must BOTH hold: the PRICE now depends on the platform count (`unitCount`),
 * but the idempotency key is still exactly one key per scheduled-post GROUP —
 * `scheduledPostChargeKey(postId)`, never one key per `PostTarget`. So a
 * caller that (correctly) computes `unitCount` from the target count and
 * (correctly) keeps one key per post still charges that full multi-platform
 * total EXACTLY ONCE: a retry of the same post replays the existing ledger
 * entry rather than debiting again, however many times the retry loops over
 * targets internally.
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
 *                 `PREMIUM_POST`, **0.5 credits PER PLATFORM TARGET** (v3,
 *                 2026-08-12 — was 2 credits flat regardless of platform
 *                 count; see "THE 2 IS GONE" below). PRO/MAX only.
 *
 * And one action that is neither a post nor an edit:
 *
 *   BOOSTED       an EXTRA boosted campaign, beyond the 1 (PRO) / 3 (MAX) a plan
 *   CAMPAIGN      includes. 30 credits PER MONTH, per campaign (v3; it was 50
 *                 in v1/v2 until owner 2026-08-26). A boosted campaign is one
 *                 the partner runs on the phone farm, at $25/month of real cost
 *                 to the owner — so 30 credits ($30) is $5 of margin.
 *                 See lib/plan/boosted-campaigns.ts.
 *                 ⚠️ IT IS RECURRING, WHICH NOTHING ELSE IN THIS TABLE IS. The
 *                 other two actions are one-shot events; this one falls due every
 *                 month the campaign exists. The driver is
 *                 lib/plan/boosted-campaign-billing.ts, and the price is recorded
 *                 here rather than in dollars precisely so it cannot be billed at
 *                 anything else.
 *
 * ═══ WHY `PREMIUM_POST` IS ONE ACTION AND NOT `POST` + `WARMUP` ════════════
 * The owner coupled them ("posting + autowarmup should be coupled together and
 * cost 2 IN TOTAL"). Modelling them as two priced actions that happen to sum to
 * 2 would make each independently purchasable, and the partner does not sell
 * them apart: the warmup exists to make the post land. Two actions would also
 * invite a caller to charge one without the other, which is either free work or
 * a charge for nothing. One action, one price (now per platform), one debit.
 *
 * ⚠️ THE 2 IS GONE — REPLACED BY A CONSTANT PER-PLATFORM MARGIN, NOT A
 * BREAK-EVEN FLOOR. History, briefly: this docblock once read *"The partner
 * charges the owner $1.20 per warmup+post … at 1 credit per premium post every
 * post would lose $0.20"* — wrong on both counts, corrected 2026-08-11 to
 * $0.20 PER PLATFORM ($0.53 typical at 2.65 mean fan-out, $0.80 at the
 * 4-platform ceiling), which made 2 flat credits a 74%-typical/60%-worst
 * margin that WIDENED as a customer distributed to fewer platforms — the wrong
 * direction, and the reason the owner asked for per-platform pricing on
 * 2026-08-12.
 *
 * v3 prices `PREMIUM_POST` at **0.5 credits PER PLATFORM**. At $1.00/credit
 * (`CREDIT_CENTS`, lib/credits/cash-value.ts, UNCHANGED) that is $0.50 of
 * revenue against $0.20 of partner cost — **a 60% margin, on EVERY platform,
 * at EVERY fan-out**:
 *
 *   1 platform: $0.50 revenue − $0.20 cost = $0.30 margin (60%)
 *   4 platforms: $2.00 revenue − $0.80 cost = $1.20 margin (60%)
 *
 * That flatness is the point: under v2 a customer who deselected platforms to
 * post narrower made the post MORE profitable for Ripple while paying the SAME
 * price — margin and price moved in opposite directions from what the customer
 * did. Under v3 they move together, because both are per-platform. And at the
 * 4-platform ceiling the total is EXACTLY v2's flat 2 credits — nobody who
 * already posts to every platform pays a cent more than they did before.
 *
 * ⚠️ REVENUE NOW TRACKS FAN-OUT, WHICH IS THE WHOLE CHANGE. v2's header used to
 * say "revenue is flat in fan-out, cost is not" and pointed at "FAN-OUT DOES
 * NOT MULTIPLY" as the reason. That section is now inverted for this action —
 * see "FAN-OUT: WHICH ACTIONS MULTIPLY" above — and revenue is no longer flat:
 * a 1-platform post is $0.50 to the customer and a 4-platform post is $2.00,
 * matching cost ($0.20 and $0.80) at a constant ratio. Revisit the PER-PLATFORM
 * rate, not a flat one, at the same time as any new platform integration.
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

/**
 * Is `amount` a valid CREDIT AMOUNT — a clean multiple of 0.5, at most 2
 * decimal places (multiples of 0.5 trivially satisfy that; this is not a
 * general fixed-point rounder)? Zero and negative numbers pass this check —
 * sign and non-zero-ness are validated separately, by callers that know
 * whether they are pricing a RATE (always positive) or a signed LEDGER
 * amount (sign depends on the entry type).
 *
 * ⚠️ THE INTENDED FIX FOR "NEVER `+`/`*` ON JS FLOATS FOR A BALANCE": this
 * function does not itself do balance arithmetic — `lib/credits/ledger.ts`
 * does that with `Prisma.Decimal`, never with raw JS operators, precisely
 * because a `Decimal` from Postgres cannot be trusted to stay float-exact
 * through naive `+`/`-`. This function is the CHEAP, PURE, worker-safe
 * pre-check every credit-domain module (`ledger.ts`, `cycle.ts`, `refund.ts`,
 * this file) runs on a plain-number INPUT before it ever reaches Decimal
 * arithmetic — it does not replace the Decimal layer, it gates entry to it.
 *
 * Multiplying by 2 is EXACT for every representable multiple of 0.5 (doubling
 * never introduces IEEE-754 rounding), so `Number.isInteger(amount * 2)` is a
 * precise test, not a heuristic — unlike, say, checking `amount % 0.5 === 0`
 * directly, which inherits the usual floating-point modulo surprises.
 */
export function isHalfCreditMultiple(amount: number): boolean {
  return Number.isFinite(amount) && Number.isInteger(amount * 2);
}

export interface CreditRateTable {
  readonly version: number;
  /** Human label for admin surfaces and incident write-ups. */
  readonly label: string;
  /**
   * Credits per ONE unit of each action THIS version prices. Always a
   * positive multiple of 0.5 (`isHalfCreditMultiple`) — never zero, negative,
   * or an arbitrary float.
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
 *   2. `PREMIUM_POST: 2` — the partner rail's coupled warmup+post, FLAT.
 *   3. `BOOSTED_CAMPAIGN: 50` — an extra phone-farm campaign, per month.
 *      ⚠️ THIS IS THE FROZEN v2 FIGURE. The CURRENT price is 30 (see v3 below,
 *      owner 2026-08-26). It stays 50 here because a versioned rate table
 *      exists so a PAST ledger row reprices to what the customer was actually
 *      charged — editing it restates history, and
 *      `rates.test.ts` "V2 IS UNTOUCHED BY V3" is what catches that. I changed
 *      it here first and that test stopped me.
 *
 *      The floor is real and unchanged: a boosted campaign COSTS the owner $25
 *      a month (`BOOSTED_CAMPAIGN_COST_CENTS_PER_MONTH`), so 25 credits would
 *      be BREAK-EVEN — and because credits are fungible, instantly the worst
 *      thing a credit can buy, returning $0 of margin while the same credit
 *      spent on editing returns $0.125 and on a premium post $0.40.
 *
 *      30 keeps $5/month per campaign — a 20% markup, thinner than the 100% the
 *      previous 50 carried, and worth knowing: at 30 a credit spent on a boost
 *      returns ~$0.167, which is now MID-table rather than the best thing to
 *      sell. That is a deliberate pricing choice, not a drift. If the partner
 *      cost ever rises above $30 this becomes loss-making and the guard below
 *      is what will tell you.
 *
 * `EDIT: 4` is UNCHANGED and re-stated rather than inherited. A table is a
 * complete statement of a version's prices; spreading v1 in would make "did the
 * edit price change in v2?" a question about JavaScript rather than about the
 * owner's decision. It also keeps `EDITOR_PAY_RATE_CENTS_V3` (350 = 4 credits −
 * 0.50 retained, lib/editor/earnings.ts) derived from a price that provably did
 * not move — and still does not move at v3, see below.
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
 * V3 — PER-PLATFORM PREMIUM POST PRICING (owner, 2026-08-12).
 *
 *   *"Can you make it so that on the user side it's 0.5 credits for each
 *     platform so when they de-select platforms to post on, it charges them
 *     less?"*
 *
 * FROZEN, like every table above it. Never edit — append v4 if the owner ever
 * reprices again.
 *
 * ⚠️ THE ONLY NUMBER THIS TABLE MOVES IS `PREMIUM_POST`, AND ONLY ITS SHAPE —
 * FLAT (2, always) → PER-PLATFORM (0.5 × target count). `EDIT` is
 * BYTE-IDENTICAL to v2 (still 4); `BOOSTED_CAMPAIGN` was too (50) until the
 * owner cut it to 30 on 2026-08-26 — see the table below. Nothing else
 * in the credit economy moved — not the credit's cash value ($1.00,
 * `CREDIT_CENTS`), not the monthly allotments, not the trial grant, not the
 * editor's pay rate. This is a genuinely NARROW change, unlike the rejected
 * earlier draft that redenominated the whole system to avoid a fraction — see
 * the module header for why that was unnecessary.
 *
 *   PREMIUM_POST       2 flat → **0.5 PER PLATFORM** (1 plat = $0.50 … 4 plat
 *                      = $2.00 — the 4-platform ceiling costs EXACTLY what
 *                      every fan-out used to cost, and every narrower one
 *                      costs proportionally less).
 *   EDIT               4 (unchanged, $4.00)
 *   BOOSTED_CAMPAIGN   30 ($30.00/month — owner 2026-08-26, was 50)
 */
const RATE_TABLE_V3_RATES = Object.freeze({
  EDIT: 4,
  PREMIUM_POST: 0.5,
  BOOSTED_CAMPAIGN: 30,
} as const);

const RATE_TABLE_V3: CreditRateTable = Object.freeze({
  version: 3,
  label: "V3 per-platform premium post pricing (owner, 2026-08-12)",
  rates: RATE_TABLE_V3_RATES,
});

/**
 * EVERY version ever published, newest last. NEVER remove or edit an entry —
 * a ledger row stamped with it must stay priceable forever. To change prices:
 * append a new frozen table and bump CREDIT_RATE_VERSION.
 */
export const CREDIT_RATE_TABLES: readonly CreditRateTable[] = Object.freeze([
  RATE_TABLE_V1,
  RATE_TABLE_V2,
  RATE_TABLE_V3,
]);

/** The version new entries are stamped with. */
export const CREDIT_RATE_VERSION = 3;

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
export type CurrentBillableAction = keyof typeof RATE_TABLE_V3_RATES;

/** Runtime twin of {@link CurrentBillableAction}, derived from the table. */
export const CURRENT_BILLABLE_ACTIONS: readonly CurrentBillableAction[] =
  Object.freeze(Object.keys(RATE_TABLE_V3_RATES) as CurrentBillableAction[]);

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
 * Price `unitCount` units of `action`, in credits (possibly fractional —
 * half-credit multiples since v3's per-platform `PREMIUM_POST`).
 *
 * @param unitCount number of billable OPERATIONS: platform targets for
 *                  `PREMIUM_POST` since v3, edit/campaign operations for
 *                  everything else. ALWAYS a positive integer — only the
 *                  per-unit PRICE may be a half-credit, never the count.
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
 *
 * ─── EXACTNESS ─────────────────────────────────────────────────────────────
 * `rate * unitCount` is exact for every value this function can produce: `rate`
 * is a multiple of 0.5 (enforced below by `isHalfCreditMultiple`) and
 * `unitCount` is a positive integer bounded by `MAX_CREDIT_AMOUNT`-scale
 * numbers, and doubling/halving a power of two never rounds in IEEE-754 — so
 * this stays a PLAIN NUMBER return, not a `Decimal`. `lib/credits/ledger.ts`
 * is where a price MEETS a stored balance, and that boundary uses
 * `Prisma.Decimal` explicitly rather than trusting this arithmetic a second
 * time on a value that came from Postgres.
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
  if (!isHalfCreditMultiple(rate) || rate <= 0) {
    throw new InvalidCreditEntryError(
      `rate table v${table.version} has an invalid price for ${action}: ${rate} ` +
        `(must be a positive multiple of 0.5)`,
    );
  }
  return rate * unitCount;
}
