/**
 * Hyper Credits — the public surface.
 *
 * ONE import site for the whole engine:
 *
 *   import { debitCredits, refundCredits } from "@/lib/credits";
 *
 * ─── WORKER-SAFE BY CONSTRUCTION ─────────────────────────────────────────
 * Everything re-exported here is Prisma-only: no `next/*`, no `next-auth`, no
 * `NextResponse`, no `lib/plan.ts`, no `lib/alerts/*`. That is a hard
 * requirement, not a preference — `worker/` runs as a separate Railway process
 * and is the component that OBSERVES a permanent publish failure, so it must be
 * able to call `refundCredits`. Enforced at every depth by
 * lib/credits/__tests__/boundary.test.ts.
 *
 * ─── ⚠️ UNUSED PLAN EXPIRES; PACKS STAY (2026-09-18, SECOND Q2) ──────────
 * Unused CYCLE / PLAN_UPGRADE leftover dies at the next cycle boundary.
 * Purchased TOPUP packs and the one-shot TRIAL grant stay. Live balances
 * already on disk are grandfathered as purchased (`planBalanceCredits = 0`).
 * The cron calls `expireUnusedPlanCreditsInTx`, never operator
 * `expireCycleCredits` (that zeros packs too).
 *
 * `expireCycleCredits` is still exported below as an OPERATOR/SUPPORT
 * capability (fraud, chargeback, account closure) with NO scheduled caller.
 *
 * ─── WHAT THIS MODULE OWNS, AND WHAT IT DOES NOT ─────────────────────────
 * Owns: the ledger, pricing, debit/refund/grant, balance reads, the operator
 * expiry capability, the kill switch, and reconciliation.
 *
 * Also owns the CREDIT POLICY — which plans are metered and their allotments
 * (lib/credits/plans.ts, owner spec Q7/Q8). That is genuinely credit-domain
 * knowledge and it has to be Prisma-only, so it cannot live in `lib/plan.ts`.
 *
 * Does NOT own, on purpose:
 *   - plan RESOLUTION. Every entrypoint takes the user's **effective** plan as
 *     an explicit argument; `effectivePlan` (trials, ULTRA passthrough, lapsed
 *     subscriptions) stays in `lib/plan.ts`, which this module must never import
 *     because it pulls next-auth and would break the worker.
 *   - the LITE/PRO/MAX tier RESTRUCTURE and the ULTRA→MAX customer migration.
 *     Both are a later unit. This unit only added the `LITE` enum value.
 *   - WHERE debit is called from. The scheduling layer is a separate unit. It
 *     should call `debitCreditsInTx` in the SAME transaction that creates the
 *     ScheduledPost rows, so "debited" and "scheduled" commit together.
 *   - what counts as a PERMANENT failure. The publish pipeline decides; see
 *     lib/credits/refund.ts, which also flags the still-open owner question
 *     about user-caused failures.
 *   - top-up PURCHASES (a Stripe webhook posts a TOPUP entry).
 *
 * ⚠️ A FREE TRIAL IS OUTSIDE ALL OF THIS (owner, 2026-08-13). A trial-funded
 * account is not metered, is granted nothing, and is never charged — see
 * `isCreditMeteredUser` (./plans.ts) and check (0b) in ./debit.ts. Its budget
 * is 5 posts ACTUALLY POSTED, counted from ScheduledPost rows in
 * lib/trial-posts.ts, and its edit budget is capped in units of edits by
 * lib/editor/trial-subsidy.ts. Neither touches a credit.
 */

// ─── WHAT A CREDIT IS WORTH IN MONEY (owner, 2026-08-08: 1 credit = $1 USD) ─
// The ONE place credits meet dollars. Read lib/credits/cash-value.ts before
// deriving a cash figure from a plan price, a pack price, or an editor rate.
export { CREDIT_CENTS, creditsToCents, formatCredits } from "./cash-value";

// ─── Pricing ───────────────────────────────────────────────────────────────
export {
  BILLABLE_ACTIONS,
  CREDIT_RATE_TABLES,
  CREDIT_RATE_VERSION,
  creditRateTable,
  CURRENT_BILLABLE_ACTIONS,
  isBillableAction,
  isCurrentBillableAction,
  priceCredits,
  type BillableAction,
  type CreditRateTable,
  type CurrentBillableAction,
} from "./rates";

// ─── WHICH PLANS ARE METERED (owner spec Q7/Q8) ─────────────────────────────
// LITE is NOT credit-metered. Read lib/credits/plans.ts before touching any
// credit gate — "LITE has 0 credits" and "LITE is outside the credit system"
// look identical in a table and behave in opposite ways.
export {
  CREDIT_METERED_PLANS,
  isCreditMeteredPlan,
  isCreditMeteredUser,
  MONTHLY_CREDIT_ALLOTMENT,
  monthlyCreditAllotment,
  type CreditMeteredPlan,
  type CreditMeteredUser,
} from "./plans";

// ─── WORKER-SAFE PLAN RESOLUTION ───────────────────────────────────────────
// A deliberate, drift-guarded MIRROR of `effectivePlan` (lib/plan.ts) for the
// call sites that cannot import it — `lib/scheduling/` and the worker. Read
// lib/credits/effective-plan.ts before touching either copy.
export {
  CREDIT_EFFECTIVE_PLAN_SELECT,
  loadEffectivePlan,
  resolveEffectivePlan,
  type CreditEffectivePlanUser,
} from "./effective-plan";

// ─── Accounts and balances ─────────────────────────────────────────────────
export {
  getCreditBalance,
  getOrCreateCreditAccount,
  getOrCreateCreditAccountInTx,
  type CreditBalance,
} from "./account";

// ─── Spend ─────────────────────────────────────────────────────────────────
export {
  debitCredits,
  debitCreditsInTx,
  quoteCredits,
  type DebitCreditsInput,
  type DebitCreditsResult,
  type DebitRefusalReason,
} from "./debit";

// ─── Give back ─────────────────────────────────────────────────────────────
export {
  refundableCredits,
  refundCredits,
  refundCreditsInTx,
  type RefundCreditsInput,
  type RefundCreditsResult,
} from "./refund";

// ─── WHICH CYCLE IS THIS (billing period, NEVER wall-clock) ────────────────
// Read lib/credits/billing-cycle.ts before deriving a cycleKey anywhere else.
// A `${y}-${m}` key off the clock double-grants every creator whose billing
// anchor is not the 1st, and it does so silently.
export {
  billingAnchorDay,
  billingCycleKey,
  billingPeriodStart,
  formatCycleKey,
  MAX_BILLING_ANCHOR_DAY,
  previousBillingCycleKey,
  previousBillingPeriodStart,
  type BillingAnchorUser,
} from "./billing-cycle";

// ─── GRANT AT ACTIVATION — the day-one grant (Stripe activation / upgrade) ─
// The cron is no longer the only grant caller. Read lib/credits/activation.ts
// before adding a second activation site: the anti-double-grant argument lives
// there, and credits roll over so an over-grant is permanent.
export {
  grantCreditsOnPlanActivation,
  grantTrialCredits,
  type PlanActivationGrantResult,
  type TrialCreditGrantResult,
} from "./activation";

// ─── THE TRIAL GRANT — 30 credits, once per account, at trial start ──────
// Owner, 2026-08-31: "trial is run out of time" / "but still issue credits".
// The DERIVATION is here (pure, worker-safe); the APPLIER is `grantTrialCredits`
// above. Read lib/credits/trial-grant.ts before touching the number.
export {
  TRIAL_CREDIT_GRANT,
  TRIAL_GRANT_EDITS,
  TRIAL_GRANT_PLATFORM_POSTS,
  TRIAL_GRANT_PLATFORMS_PER_VIDEO,
  TRIAL_GRANT_VIDEOS,
  TRIAL_INCLUDED_BOOSTED_CAMPAIGNS,
} from "./trial-grant";

// ─── THE DRIVER — the cron caller. GRANTS ONLY. ────────────────────────────
export {
  CREDIT_CYCLE_CONCURRENCY,
  CREDIT_CYCLE_MAX_USERS,
  CREDIT_CYCLE_PAGE_SIZE,
  runCreditCycle,
  type CreditCycleRunSummary,
  type RunCreditCycleOptions,
} from "./cycle-driver";

// ─── Monthly cycle (GRANT only — nothing expires; see the header) ──────────
// `expireCycleCredits` here is the OPERATOR capability, not cycle policy.
export {
  expireCycleCredits,
  expireCycleCreditsInTx,
  expireUnusedPlanCredits,
  expireUnusedPlanCreditsInTx,
  grantCycleCredits,
  grantCycleCreditsInTx,
  type ExpireCycleCreditsInput,
  type ExpireCycleCreditsResult,
  type ExpireUnusedPlanCreditsInput,
  type ExpireUnusedPlanCreditsResult,
  type GrantCycleCreditsInput,
  type GrantCycleCreditsResult,
} from "./cycle";

export {
  nextPlanBalanceCredits,
  refundPlanAmountCredits,
  resolvePlanAmountCredits,
  PLAN_GRANT_REF_TYPES,
} from "./plan-balance";

// ─── Ledger primitives + reconciliation ────────────────────────────────────
export {
  assertCreditInvariant,
  deriveCreditBalance,
  postCreditEntry,
  postCreditEntryInTx,
  type DerivedCreditBalance,
  type PostCreditEntryInput,
  type PostCreditEntryResult,
} from "./ledger";

// ─── Emergency stop (FAILS CLOSED — see kill-switch.ts) ────────────────────
export {
  CREDIT_KILL_SWITCH_ID,
  creditSpendRefusal,
  readCreditKillSwitch,
  type CreditKillSwitchState,
  type CreditSpendRefusal,
} from "./kill-switch";

// ─── Errors + low-level primitives ─────────────────────────────────────────
export {
  CreditAccountFrozenError,
  CreditAccountNotFoundError,
  CreditAmountTooLargeError,
  CreditActionRetiredError,
  CreditError,
  CreditInvariantViolationError,
  IdempotencyPayloadMismatchError,
  InsufficientCreditsError,
  InvalidCreditEntryError,
  RefundExceedsChargeError,
  StaleCreditVersionError,
  UnknownRateVersionError,
} from "./errors";

export { CREDIT_TX_OPTIONS, MAX_CREDIT_AMOUNT, type PrismaTx } from "./tx";
