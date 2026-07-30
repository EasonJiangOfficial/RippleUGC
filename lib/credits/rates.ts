/**
 * Hyper Credits — THE VERSIONED RATE TABLE.
 *
 * Owner spec (Q1, verbatim): "1 credit = 1 post + warmup across all posting
 * platforms / 4 credits for editing".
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
 * One post to five connected accounts is ONE credit. There is deliberately NO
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
 * Every billable action. Adding one here + a price in EVERY registered table
 * below is the whole cost of introducing a new billable action.
 *
 * NOT an exhaustive list of things the product DOES — only of things that COST
 * CREDITS. Warmup is deliberately absent: spec Q1 folds it into the price of a
 * post ("1 post + warmup" = 1 credit), so warmup is never priced on its own.
 * Whether STANDALONE warmup (no post) should cost anything is an OPEN QUESTION
 * in docs/plans/ripple-v2-spec-decisions.md — until the owner answers, a
 * standalone warmup has NO price here and callers must not invent one.
 */
export const BILLABLE_ACTIONS = ["POST", "EDIT"] as const;

export type BillableAction = (typeof BILLABLE_ACTIONS)[number];

export function isBillableAction(value: string): value is BillableAction {
  return (BILLABLE_ACTIONS as readonly string[]).includes(value);
}

export interface CreditRateTable {
  readonly version: number;
  /** Human label for admin surfaces and incident write-ups. */
  readonly label: string;
  /** Whole credits per ONE unit of each action. Always a positive integer. */
  readonly rates: Readonly<Record<BillableAction, number>>;
}

/**
 * V1 — the owner's answer to Q1, unmodified.
 *
 * POST covers the post AND its warmup, across ALL posting platforms.
 */
const RATE_TABLE_V1: CreditRateTable = Object.freeze({
  version: 1,
  label: "V2 launch (owner spec Q1, 2026-07-30)",
  rates: Object.freeze({
    POST: 1,
    EDIT: 4,
  }),
});

/**
 * EVERY version ever published, newest last. NEVER remove or edit an entry —
 * a ledger row stamped with it must stay priceable forever. To change prices:
 * append a new frozen table and bump CREDIT_RATE_VERSION.
 */
export const CREDIT_RATE_TABLES: readonly CreditRateTable[] = Object.freeze([RATE_TABLE_V1]);

/** The version new entries are stamped with. */
export const CREDIT_RATE_VERSION = 1;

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
 */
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
  if (!Number.isInteger(rate) || rate <= 0) {
    throw new InvalidCreditEntryError(
      `rate table v${table.version} has an invalid price for ${action}: ${rate}`,
    );
  }
  return rate * unitCount;
}
