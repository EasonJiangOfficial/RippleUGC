/**
 * ═══ V2 MERGE DAY — STOP BILLING THE OLD PRICE, SEND THEM TO DECIDE ════════
 *
 * ⚠️ THE EARLIER RULING IS SUPERSEDED. Read this section before the code.
 *
 * SUPERSEDED, owner, 2026-08-31 (the first ruling this file was built to):
 *
 *   "For the paying users on v2 merge, everyone should be transitioning to the
 *    lite plan. If they're still subscribed, put them on lite."
 *
 * The implementation of that ruling flagged its own consequence honestly: the
 * moment the sweep ran, a swept user was LITE in our database and STILL BILLED
 * AT THEIR OLD PRO/MAX PRICE BY STRIPE, because nothing here touched Stripe.
 *
 * SUPERSEDING RULING, owner, 2026-08-31, verbatim:
 *
 *   "Why are those 40 people getting billed at their old price? They should get
 *    the decide screen and they shouldn't get charged for their subscription
 *    until after they decided on their new plan"
 *
 *   "What do you mean by keeping them at the same price? If Stripe is separate
 *    then cancel their plans. The new plans are completely different prices so
 *    that doesn't even make sense"
 *
 * So the "still subscribed → LITE" branch IS DELETED. A still-subscribed user
 * now gets their subscription CANCELLED AT PERIOD END and joins everybody else
 * on /pricing/decide. Nobody is silently moved to a plan they did not pick.
 *
 * ═══ WHY AT PERIOD END AND NOT IMMEDIATELY ═════════════════════════════════
 * These 40 people have already paid for the cycle they are in. Cancelling
 * immediately takes back time they bought and opens a refund conversation the
 * owner never asked for. Cancelling at period end:
 *
 *   · the NEXT charge never happens — which is exactly "shouldn't get charged
 *     until after they decided";
 *   · the CURRENT, already-paid cycle is honoured in full — no refund, no
 *     proration, no credit note, nothing to reconcile;
 *   · nothing is destroyed. The Stripe Customer, its saved payment method and
 *     the whole invoice history survive a subscription cancellation — those
 *     live on the Customer, not the Subscription — so buying a V2 plan later
 *     is a normal checkout, not a card re-entry.
 *
 * ⚠️ THE USER-FACING CONSEQUENCE, STATED PLAINLY: they keep everything they
 * have today until their period end. They are NOT locked out on merge day, and
 * that is deliberate — the owner said not CHARGED, not "locked out". From the
 * moment Stripe records the scheduled cancellation, `planExpiresAt` holds a
 * FUTURE date and `hasPendingPlanExpiry` (lib/plan-expiry.ts) shows them the
 * advance warning, which is explicitly a notice and never a wall. They can go
 * to /pricing/decide and pick a V2 plan at any point before that date.
 *
 * At the date, Stripe deletes the subscription, emits
 * `customer.subscription.deleted`, `deactivatePro` sets `plan: "FREE"`, and
 * `needsFreePlanUpgrade` (lib/trial-gate.ts) walls them at /pricing/decide.
 * ⚠️ SO A USER WHO NEVER DECIDES ENDS UP FREE AND WALLED AT THE DECIDE SCREEN
 * AT THEIR PERIOD END, paying nothing in the meantime. That is a terminal,
 * self-resolving state — not an indefinite paused limbo — and it is the same
 * end state as every other lapsed subscriber in this product.
 *
 * ═══ WHAT HAPPENS IF THEY DECIDE BEFORE THE DATE — AND WHY THE OLD
 *     SUBSCRIPTION IS KEPT ALIVE TO DO IT ══════════════════════════════════
 * ⛔ THE SUBSCRIPTION IS SCHEDULED TO END, NOT ENDED. That is load-bearing.
 * Buying a V2 plan runs `POST /api/stripe/checkout`, which for a LIVE
 * subscription UPDATES IT IN PLACE — `app/api/stripe/checkout/route.ts:220`
 * (`LIVE_STATUSES`) through :266 — swapping `items[0].price` to the new price
 * id with `proration_behavior: "create_prorations"`. A subscription scheduled
 * to cancel at period end is still `status: "active"`, so it takes that path.
 *
 * That is what makes proration work. Stripe prorates a price change ON AN
 * EXISTING SUBSCRIPTION; two separate subscriptions are two unrelated objects
 * and would double-bill the overlap. Verified against Stripe's docs
 * (docs.stripe.com/api/subscriptions/update,
 * docs.stripe.com/billing/subscriptions/prorations):
 *   · `proration_behavior` DEFAULTS to `create_prorations` — the route sets it
 *     explicitly anyway.
 *   · UPGRADE (dearer): a credit for the unused old price plus a charge for the
 *     new one. A plain price swap lands on the NEXT invoice, not immediately —
 *     immediate only when the billing INTERVAL changes, free→paid, or a trial
 *     boundary is crossed.
 *   · DOWNGRADE (cheaper — PRO/MAX → LITE is this): *"a downgrade generates a
 *     credit that is applied to the next invoice"*, and *"negative prorations
 *     aren't automatically refunded"*. ⚠️ SO A MID-CYCLE DOWNGRADE LEAVES A
 *     CUSTOMER CREDIT BALANCE, NOT MONEY BACK. Their next LITE invoice is
 *     reduced, possibly to zero. No refund is issued and none is invented here.
 *
 * ⚠️ THE ROUTE ALSO HAD TO LEARN TO CLEAR THE PENDING CANCELLATION. Stripe:
 * *"Updating a subscription set to cancel on a future date no longer clears the
 * cancellation status. To clear the cancellation status, specify
 * `cancel_at_period_end=false`."* Without that, everyone this sweep schedules
 * would buy a V2 plan and STILL lose it at their old period end. That one line
 * was added at app/api/stripe/checkout/route.ts alongside the price swap.
 *
 * ⛔ AND `cancel_at_period_end=false` IS ONLY HALF OF IT — `cancel_at` IS A
 * SEPARATE FIELD AND CLEARING ONE DOES NOT CLEAR THE OTHER. This sweep sets
 * `cancel_at_period_end`, so the half above covers ITS 40. But
 * `scripts/creator-catalyst-winddown.mts` sets an EXPLICIT `cancel_at`
 * timestamp on 24 live Creator Catalyst subscriptions, and those survived the
 * flag reset untouched: the member bought a V2 plan, `planExpiresAt` was
 * written straight back from the response as 2026-09-15, and they lost the
 * plan they had just paid for on the cutoff. Owner: *"For September 15th only
 * cancel the plan if they have not already chosen one of the new plans"*. The
 * route now sends `cancel_at: null` alongside the flag; pinned by
 * app/api/stripe/__tests__/checkout-clears-pending-cancellation.test.ts.
 *
 * ═══ WHAT THIS SCRIPT MUTATES ══════════════════════════════════════════════
 * Almost everything: `cancel_at_period_end` on a Stripe subscription. The one
 * exception is the ORPHAN cohort (see `isMergeDayOrphan`) — 9 rows that no
 * Stripe object and no product rule reaches at all, whose `planExpiresAt` is
 * written directly so the wall that already exists picks them up. `plan` is
 * never written by this script, for anybody.
 *
 * Every other database consequence is written by machinery that already exists
 * and is already tested:
 *
 *   scheduled  → `customer.subscription.updated` → `activatePro` writes
 *                `planExpiresAt` from `cancel_at`
 *                (app/api/stripe/webhook/route.ts — see its own comment at the
 *                `customer.subscription.updated` case, which calls out that
 *                exact behaviour)
 *   period end → `customer.subscription.deleted` → `deactivatePro` sets FREE
 *
 * There is therefore NO second cancellation path here. The Stripe call is
 * `cancelStripeSubscription(userId, { atPeriodEnd: true })` in lib/plan.ts —
 * the same helper `/api/admin`, `/api/admin/brands` and `/api/brand/delete`
 * already use, given one option for the at-period-end shape.
 *
 * ═══ "STILL SUBSCRIBED", DEFINED — AND WHY IT IS NOT ONE COLUMN ════════════
 *
 *   `stripeSubscriptionId` LIKE 'sub_%'   AND   NOT needsExpiredPlanDecision(row)
 *
 * ⛔ `Boolean(stripeSubscriptionId)` IS THE WRONG TEST AND THIS REPO ALREADY
 * KNOWS IT. That column holds three different KINDS of value — measured by
 * `scripts/creator-catalyst-winddown.mts`'s own dry run against production:
 *   · a live Stripe id (`sub_...`)
 *   · a DEAD Stripe id — a `sub_...` that no longer exists in Stripe
 *   · the literal sentinels `admin-override` and `dual-account-max`, which are
 *     not Stripe ids at all
 * `needsTrialDecision` and `isTrialFunded` (lib/trial-gate.ts) treat ANY truthy
 * value as "committed", which is right for a TRIAL question and wrong for a
 * BILLING one. ⚠️ 16 COMPED ACCOUNTS carry a sentinel. They pay nothing, so
 * there is nothing to cancel; cancelling would only strip a comp nobody asked
 * us to touch. They are REPORTED and never called.
 *
 * The `sub_` prefix separates a real Stripe subscription from a sentinel. The
 * expiry check separates a LIVE one from a dead one, and it is reliable without
 * calling Stripe for the reason `lib/plan-expiry.ts` documents at length: the
 * date is kept honest BY Stripe. `syncPlanFromStripe` re-derives `planExpiresAt`
 * from the live subscription on every GET /api/user/plan, and `deactivatePro`
 * nulls it on cancellation. A genuine paying subscriber therefore never carries
 * a past date, and never carries a FUTURE one either unless an end is already
 * scheduled — which is what makes the idempotency check below sound.
 *
 * ═══ WHY A SCRIPT AND NOT A PRISMA MIGRATION ═══════════════════════════════
 * A migration cannot call Stripe, cannot dry-run, and cannot be read before it
 * acts. This cancels REAL SUBSCRIPTIONS for REAL PAYING CUSTOMERS. `prisma/
 * manual/` is the wrong shelf too — nothing there is ever executed by the
 * deploy, so a file there is a hand-run tool with none of these guards.
 *
 * ⚠️ SO THIS IS A HAND-RUN TOOL. NOTHING WILL RUN IT FOR YOU. It is run ONCE,
 * BY HAND, ON V2 MERGE DAY, after the deploy that ships V2 and before the
 * announcement.
 *
 * ═══ RUN IT ═══════════════════════════════════════════════════════════════
 *   Dry run (THE DEFAULT — calls nothing, writes nothing, prints the plan):
 *     node --env-file=.env.local --import tsx scripts/v2-merge-day-lite-migration.mts
 *
 *   For real — BOTH the flag AND the env var, or it refuses:
 *     V2_MERGE_DAY_ALLOW_STRIPE_CANCEL=1 node --env-file=.env.local --import tsx \
 *       scripts/v2-merge-day-lite-migration.mts --cancel
 *
 * IDEMPOTENT, at both layers. A subscription already scheduled to end carries a
 * FUTURE `planExpiresAt`, so `hasPendingPlanExpiry` classifies it
 * `alreadyScheduled` and it is never called again — and even if it were,
 * setting `cancel_at_period_end: true` on an already-scheduled subscription is
 * a no-op in Stripe. A partial failure is resumed by running it again.
 */
import { PrismaClient, type Plan } from "@prisma/client";

import { hasPendingPlanExpiry, needsExpiredPlanDecision } from "../lib/plan-expiry";

/** The stored plans this sweep will ever act on. */
export const MERGE_DAY_PAID_PLANS = ["PRO", "MAX"] as const satisfies readonly Plan[];

/**
 * A real Stripe subscription id, as opposed to the `admin-override` /
 * `dual-account-max` sentinels the same column also holds. See the header.
 */
export function isRealStripeSubscriptionId(id: string | null): boolean {
  return typeof id === "string" && id.startsWith("sub_");
}

/** The only User fields this sweep reads. */
export interface MergeDaySweepUser {
  id: string;
  email: string | null;
  plan: string;
  isCoachingAccount: boolean;
  stripeSubscriptionId: string | null;
  planExpiresAt: Date | null;
  /**
   * THE TRIAL MARKER, and the only thing separating the 113 trial accounts from
   * the 9 orphans. Both shapes are PRO/MAX with a NULL `stripeSubscriptionId`;
   * `trialEndsAt` set is what makes one of them a trial. `needsTrialDecision`
   * and `isTrialFunded` (lib/trial-gate.ts:377, :400) both short-circuit FALSE
   * on a null value — which is exactly why nothing reaches the orphans.
   */
  trialEndsAt: Date | null;
  /** What Stripe ACTUALLY bills — the amount that stops. Never a decision input. */
  stripePriceAmountCents: number | null;
}

/**
 * ═══ THE ORPHANS: A PAID PLAN NOBODY BILLS AND NO RULE REACHES ═════════════
 *
 * Owner, 2026-08-31: *"For the non-accounts holding the free plan, just put
 * them on the decide screen. I've already told you this"*.
 *
 * 9 production rows (2 MAX, 7 PRO) hold a paid plan with NOTHING behind it —
 * no Stripe subscription, no comp, no trial, no recorded end. Every wall in the
 * product misses them, and each miss is correct on its own terms:
 *   · `needsFreePlanUpgrade`      — they are not FREE.
 *   · `needsTrialDecision`        — no `trialEndsAt`, so it returns FALSE at
 *                                   lib/trial-gate.ts:377 before any counting.
 *   · `needsExpiredPlanDecision`  — no `planExpiresAt`, so lib/plan-expiry.ts
 *                                   returns FALSE.
 * So they hold PRO/MAX free, forever, and this sweep used to file them under
 * `skipNoSubscription` alongside the trial cohort and leave them there.
 *
 * ⚠️ "ORPHAN" IS NARROWER THAN "NO SUBSCRIPTION", AND THE MARGIN IS TWO
 * COHORTS THAT MUST NOT MOVE:
 *   · 16 COMPED accounts hold the `admin-override` / `dual-account-max`
 *     sentinels. A sentinel is a truthy `stripeSubscriptionId`, so the null
 *     test below excludes them before the sentinel branch is even reached.
 *   · 113 TRIAL accounts hold `trialEndsAt` and are deliberately left to the
 *     trial gate. Ripple is still paying for their five videos.
 * Measured on the local V2 database, 2026-08-31: 178 PRO/MAX non-coaching rows
 * = 16 sentinel + 122 with no subscription, and that 122 splits 113 trial + 9
 * orphan on this predicate exactly.
 *
 * ⛔ THEY ARE NOT DELETED AND NOT DOWNGRADED. `plan` is left exactly as it is;
 * the only write is `planExpiresAt`, which routes them to /pricing/decide
 * through the reader that already exists. They choose, like everybody else.
 *
 * Caller contract: ADMIN, coaching, LITE and FREE are already resolved by
 * `decide()` before this is consulted, so it does not re-test them.
 */
export function isMergeDayOrphan(user: MergeDaySweepUser): boolean {
  if (!(MERGE_DAY_PAID_PLANS as readonly string[]).includes(user.plan)) return false;
  // Null, not merely "not a sub_ id" — a sentinel is a comp, never an orphan.
  if (user.stripeSubscriptionId !== null) return false;
  if (user.trialEndsAt) return false;
  return user.planExpiresAt === null;
}

/** Why a row landed where it did. One of these per user, always. */
export type MergeDaySweepOutcome =
  /** Still subscribed → cancel at period end, then /pricing/decide. */
  | "cancelAtPeriodEnd"
  /** ⚠️ Stripe did NOT confirm the schedule. Billing may still be live. */
  | "cancelUnverified"
  /** An end is ALREADY scheduled — a second run, or they cancelled themselves. */
  | "alreadyScheduled"
  /** Already LITE — a native V2 signup. */
  | "alreadyLite"
  /** ADMIN. Operator tier, never swept, never walled. */
  | "skipAdmin"
  /** Org-side coaching seat. A role, not a subscription. */
  | "skipCoaching"
  /** FREE → routed to /pricing/decide by `needsFreePlanUpgrade`. Not our job. */
  | "routedFreeToDecide"
  /** Recorded access has ENDED → /pricing/decide by `needsExpiredPlanDecision`. */
  | "routedExpiredToDecide"
  /** Comped via a sentinel id. Nothing is billed, so nothing is cancelled. */
  | "skipCompedSentinel"
  /** {@link isMergeDayOrphan} — expire now so /pricing/decide picks them up. */
  | "routedOrphanToDecide"
  /** PRO/MAX with no subscription at all — the trial cohort. */
  | "skipNoSubscription";

export interface MergeDaySweepRow {
  user: MergeDaySweepUser;
  outcome: MergeDaySweepOutcome;
}

/**
 * PURE planning step — decides every row's outcome without calling anything.
 *
 * ORDER MATTERS AND MIRRORS THE APP'S OWN PRECEDENCE. ADMIN and coaching are
 * tested FIRST because both `needsFreePlanUpgrade` and `needsExpiredPlanDecision`
 * carve them out before anything else, and a row that the app will never wall
 * must never be reported here as "routed to decide" — that would be this audit
 * claiming something the product does not do.
 */
export function planMergeDaySweep(
  users: readonly MergeDaySweepUser[],
  now: Date = new Date(),
): MergeDaySweepRow[] {
  return users.map((user) => ({ user, outcome: decide(user, now) }));
}

function decide(user: MergeDaySweepUser, now: Date): MergeDaySweepOutcome {
  // Carve-outs first — see the docblock above.
  if (user.plan === "ADMIN") return "skipAdmin";
  if (user.isCoachingAccount) return "skipCoaching";

  if (user.plan === "LITE") return "alreadyLite";
  if (user.plan === "FREE") return "routedFreeToDecide";

  // A plan value this sweep does not know about. Never guess at it.
  if (!(MERGE_DAY_PAID_PLANS as readonly string[]).includes(user.plan)) {
    return "skipNoSubscription";
  }

  // Recorded access already over → the decide screen owns them, not this sweep.
  // Checked BEFORE the subscription test on purpose: the Creator Catalyst rows
  // that this must catch include a DEAD `sub_...` id, which would otherwise
  // read as "still subscribed" and have a cancellation attempted against a
  // subscription that no longer exists in Stripe.
  if (
    needsExpiredPlanDecision(
      {
        planExpiresAt: user.planExpiresAt,
        plan: user.plan,
        isCoachingAccount: user.isCoachingAccount,
      },
      now,
    )
  ) {
    return "routedExpiredToDecide";
  }

  // ⚠️ THE SENTINEL TEST COMES BEFORE THE EXPIRY-PENDING TEST so a comped
  // account can never be reported as anything but comped, whatever date an
  // operator has put on it. 16 accounts depend on this.
  if (!user.stripeSubscriptionId) {
    // A paid plan with nothing at all behind it — see `isMergeDayOrphan`. The
    // trial cohort falls past this to `skipNoSubscription`, unchanged.
    return isMergeDayOrphan(user) ? "routedOrphanToDecide" : "skipNoSubscription";
  }
  if (!isRealStripeSubscriptionId(user.stripeSubscriptionId)) {
    return "skipCompedSentinel";
  }

  // IDEMPOTENCY. A future `planExpiresAt` on a real subscription means Stripe
  // already holds a `cancel_at` — a prior run of this sweep, or a customer who
  // cancelled themselves. `cancel_at` is null on a healthy ongoing subscription
  // (app/api/stripe/webhook/route.ts, lib/plan.ts), so this cannot misfire on
  // a subscriber who merely has a next billing date.
  if (
    hasPendingPlanExpiry(
      {
        planExpiresAt: user.planExpiresAt,
        plan: user.plan,
        isCoachingAccount: user.isCoachingAccount,
      },
      now,
    )
  ) {
    return "alreadyScheduled";
  }

  return "cancelAtPeriodEnd";
}

/** Every id the run touched or considered, by outcome. */
export type MergeDaySweepReport = Record<MergeDaySweepOutcome, string[]>;

/**
 * The two Stripe operations this sweep performs. Injected so the tests can
 * exercise the whole run without a Stripe client — and so the ONLY production
 * wiring is the one in `main()` below, where it can be read in one place.
 */
export interface MergeDaySweepStripe {
  /**
   * Schedule the end. MUST be `cancelStripeSubscription(userId, { atPeriodEnd:
   * true })` — this sweep does not own a cancellation path of its own.
   */
  scheduleCancelAtPeriodEnd(userId: string): Promise<void>;
  /**
   * Read it back. THE RECEIPT: `cancelStripeSubscription` swallows Stripe
   * errors by design (it is a best-effort teardown helper for account
   * deletion), so a caller that does not verify cannot tell "billing stopped"
   * from "billing is still running and nobody noticed". On 40 paying customers
   * that difference is the whole point of the run.
   */
  isScheduledToCancel(subscriptionId: string): Promise<boolean>;
}

/**
 * The ONE database mutation this sweep performs, injected for the same reason
 * the Stripe ops are: so the tests exercise the run without a database, and so
 * the production wiring reads in one place in `main()`.
 *
 * ⚠️ YES, THIS FILE NOW WRITES TO THE DATABASE. The header says Stripe was its
 * only mutation; that was true until the orphan cohort. It is deliberately the
 * NARROWEST possible write — `planExpiresAt` on 9 rows, `plan` untouched —
 * because the routing machinery already exists and the lazy correct move is to
 * arm it rather than to add a tenth wall. This is the same lever
 * `scripts/creator-catalyst-winddown.mts` pulls for ITS no-subscription
 * members, for the same reason.
 */
export interface MergeDaySweepDb {
  /**
   * Set `planExpiresAt` so `needsExpiredPlanDecision` (lib/plan-expiry.ts)
   * routes this row to /pricing/decide. MUST NOT touch `plan` — the owner said
   * decide screen, not downgrade.
   */
  expirePlanNow(userId: string, at: Date): Promise<void>;
}

/**
 * Classify and (only when `cancel`) act.
 *
 * ⚠️ `cancel: false` IS THE READ-ONLY CONTRACT AND IT IS ENFORCED HERE, not by
 * the caller. Both Stripe calls sit behind it, so a dry run cannot touch Stripe
 * however it is invoked.
 */
export async function runMergeDaySweep(opts: {
  users: readonly MergeDaySweepUser[];
  stripe: MergeDaySweepStripe;
  db: MergeDaySweepDb;
  cancel: boolean;
  now?: Date;
}): Promise<MergeDaySweepReport> {
  const { users, stripe, db, cancel, now = new Date() } = opts;

  const out: MergeDaySweepReport = {
    cancelAtPeriodEnd: [],
    cancelUnverified: [],
    alreadyScheduled: [],
    alreadyLite: [],
    skipAdmin: [],
    skipCoaching: [],
    routedFreeToDecide: [],
    routedExpiredToDecide: [],
    skipCompedSentinel: [],
    routedOrphanToDecide: [],
    skipNoSubscription: [],
  };

  for (const { user, outcome } of planMergeDaySweep(users, now)) {
    // The orphans. `now` is the expiry, so the wall is live on their very next
    // request — `needsExpiredPlanDecision` is `<= now`. IDEMPOTENT for free:
    // once written, `planExpiresAt` is non-null, `isMergeDayOrphan` is false,
    // and a second run classifies them `routedExpiredToDecide` instead and
    // never writes again.
    if (outcome === "routedOrphanToDecide") {
      if (cancel) await db.expirePlanNow(user.id, now);
      out[outcome].push(user.id);
      continue;
    }

    if (outcome !== "cancelAtPeriodEnd" || !cancel) {
      out[outcome].push(user.id);
      continue;
    }

    await stripe.scheduleCancelAtPeriodEnd(user.id);
    const scheduled = await stripe.isScheduledToCancel(user.stripeSubscriptionId!);
    (scheduled ? out.cancelAtPeriodEnd : out.cancelUnverified).push(user.id);
  }

  return out;
}

/** Dollars, for the "this much stops billing" table. Null stays "unknown". */
function money(cents: number | null): string {
  return cents == null ? "unknown" : `$${(cents / 100).toFixed(2)}`;
}

// ─── CLI ────────────────────────────────────────────────────────────────────
// Guarded so `import`ing this module from a test never starts a run.
if (process.argv[1]?.includes("v2-merge-day-lite-migration")) {
  await main();
}

async function main(): Promise<void> {
  // ⚠️ TWO LOCKS, THE SAME SHAPE `worker/clip-retention-sweep.ts` USES for its
  // irreversible delete. A flag alone is one typo away from cancelling 40 live
  // subscriptions, and this file will be run by an agent long before it is run
  // by the owner. The env var is the part no agent should ever be setting.
  const CANCEL =
    process.argv.includes("--cancel") &&
    process.env.V2_MERGE_DAY_ALLOW_STRIPE_CANCEL === "1";

  const fail = (msg: string): never => {
    console.error(`\nREFUSING TO RUN.\n  ${msg}\n`);
    process.exit(1);
  };

  if (process.argv.includes("--cancel") && !CANCEL) {
    fail(
      "--cancel was passed but V2_MERGE_DAY_ALLOW_STRIPE_CANCEL is not 1.\n" +
        "  This cancels real Stripe subscriptions for real paying customers.\n" +
        "  Set V2_MERGE_DAY_ALLOW_STRIPE_CANCEL=1 to confirm you mean it.",
    );
  }

  const dbUrl = process.env.DATABASE_URL ?? "";
  if (!dbUrl) fail("DATABASE_URL is not set.");
  const dbIsLocal = /localhost|127\.0\.0\.1/.test(dbUrl);

  // ⚠️ .env.local PAIRS A LIVE `sk_live_` STRIPE KEY WITH A LOCAL DATABASE.
  // Cancelling from a local database therefore reads local user rows and
  // cancels PRODUCTION subscriptions. That combination is never intended.
  if (CANCEL && dbIsLocal) {
    fail(
      "DATABASE_URL is local and this is a --cancel run.\n" +
        "  Stripe has no local mode here — .env.local pairs a LIVE sk_live_ key\n" +
        "  with the local database, so this would cancel REAL subscriptions\n" +
        "  chosen by LOCAL rows. Point DATABASE_URL at production or don't run.",
    );
  }

  // ⚠️ IMPORTED ONLY ON THE CANCEL PATH. A dry run must not so much as LOAD
  // the Stripe client — .env.local carries a LIVE `sk_live_` key, and the
  // cheapest way to be sure a dry run cannot touch production is for the
  // module that could to never be evaluated.
  const stripeOps: MergeDaySweepStripe = CANCEL
    ? await (async () => {
        const { cancelStripeSubscription } = await import("../lib/plan");
        const { stripe: stripeClient } = await import("../lib/stripe");
        return {
          scheduleCancelAtPeriodEnd: (userId: string) =>
            cancelStripeSubscription(userId, { atPeriodEnd: true }),
          isScheduledToCancel: async (subscriptionId: string) => {
            const sub = await stripeClient.subscriptions.retrieve(subscriptionId);
            return sub.cancel_at_period_end === true || sub.cancel_at != null;
          },
        };
      })()
    : {
        scheduleCancelAtPeriodEnd: () => {
          throw new Error("unreachable: dry run never schedules");
        },
        isScheduledToCancel: () => {
          throw new Error("unreachable: dry run never verifies");
        },
      };

  const prisma = new PrismaClient();
  const now = new Date();

  // ⚠️ GATED ON `CANCEL` LIKE EVERY OTHER MUTATION HERE. One switch, both
  // side effects — a dry run writes nothing, anywhere. `update`, not
  // `updateMany`: the row is selected by primary key, so the NULL-predicate
  // trap that cost creator-catalyst-winddown.mts 28 rows cannot arise.
  const dbOps: MergeDaySweepDb = CANCEL
    ? {
        expirePlanNow: async (userId, at) => {
          await prisma.user.update({
            where: { id: userId },
            data: { planExpiresAt: at },
          });
        },
      }
    : {
        expirePlanNow: () => {
          throw new Error("unreachable: dry run never writes");
        },
      };

  console.log("");
  console.log("V2 merge day — stop billing the old price, send them to decide");
  console.log(`  mode      : ${CANCEL ? "CANCEL (writes to Stripe)" : "DRY RUN (no Stripe calls)"}`);
  console.log(`  database  : ${dbIsLocal ? "local" : "REMOTE / PRODUCTION"}`);
  console.log(`  now       : ${now.toISOString()}`);
  console.log("");

  const users: MergeDaySweepUser[] = await prisma.user.findMany({
    select: {
      id: true,
      email: true,
      plan: true,
      isCoachingAccount: true,
      stripeSubscriptionId: true,
      planExpiresAt: true,
      trialEndsAt: true,
      stripePriceAmountCents: true,
    },
  });

  const byId = new Map(users.map((u) => [u.id, u]));
  const report = await runMergeDaySweep({
    users,
    stripe: stripeOps,
    db: dbOps,
    cancel: CANCEL,
    now,
  });

  const HEADINGS: Array<[MergeDaySweepOutcome, string]> = [
    [
      "cancelAtPeriodEnd",
      CANCEL
        ? "CANCELLED at period end -> /pricing/decide"
        : "WOULD CANCEL at period end (still subscribed) -> /pricing/decide",
    ],
    ["cancelUnverified", "⚠️ Stripe did NOT confirm the schedule — STILL BILLING"],
    ["alreadyScheduled", "already scheduled to end — a prior run, or self-cancelled"],
    ["alreadyLite", "already LITE — a native V2 signup, nothing to do"],
    ["routedExpiredToDecide", "expired access -> /pricing/decide (needsExpiredPlanDecision)"],
    ["routedFreeToDecide", "FREE -> /pricing/decide (needsFreePlanUpgrade)"],
    [
      "routedOrphanToDecide",
      CANCEL
        ? "orphan paid plan EXPIRED NOW -> /pricing/decide"
        : "orphan paid plan WOULD BE EXPIRED NOW -> /pricing/decide",
    ],
    ["skipNoSubscription", "PRO/MAX, no subscription — the TRIAL cohort, left alone"],
    ["skipCompedSentinel", "comped via a sentinel id — pays nothing, never cancelled"],
    ["skipCoaching", "coaching seat — a role, never a subscription"],
    ["skipAdmin", "ADMIN — operator tier, never touched"],
  ];

  console.log("SUMMARY");
  for (const [key, label] of HEADINGS) {
    console.log(`  ${String(report[key].length).padStart(4)}  ${label}`);
  }
  console.log(`  ${String(users.length).padStart(4)}  total users considered`);
  console.log("");

  if (report.skipCompedSentinel.length > 0) {
    console.log("COMPED SENTINELS — nothing billed, nothing cancelled:");
    for (const id of report.skipCompedSentinel) {
      const u = byId.get(id)!;
      console.log(`  ${id}  ${u.plan}  ${u.stripeSubscriptionId}  ${u.email ?? "-"}`);
    }
    console.log("");
  }

  if (report.routedOrphanToDecide.length > 0) {
    console.log(
      CANCEL
        ? "ORPHAN PAID PLANS — planExpiresAt set to now, plan UNCHANGED:"
        : "ORPHAN PAID PLANS — would set planExpiresAt to now, plan UNCHANGED:",
    );
    for (const id of report.routedOrphanToDecide) {
      const u = byId.get(id)!;
      console.log(`  ${id}  ${u.plan}  no subscription, no trial, no expiry  ${u.email ?? "-"}`);
    }
    console.log("  Nothing bills them and no wall reaches them today. They keep");
    console.log("  their plan value until they choose at /pricing/decide.");
    console.log("");
  }

  const acted = [...report.cancelAtPeriodEnd, ...report.cancelUnverified];
  if (acted.length > 0) {
    console.log(
      CANCEL
        ? "SUBSCRIPTIONS SCHEDULED TO END — the NEXT charge never happens:"
        : "SUBSCRIPTIONS THAT WOULD BE SCHEDULED TO END:",
    );
    let totalCents = 0;
    let unknown = 0;
    for (const id of acted) {
      const u = byId.get(id)!;
      if (u.stripePriceAmountCents == null) unknown += 1;
      else totalCents += u.stripePriceAmountCents;
      console.log(
        `  ${id}  ${u.plan}  ${u.stripeSubscriptionId}  ` +
          `stops billing ${money(u.stripePriceAmountCents)}  ${u.email ?? "-"}`,
      );
    }
    console.log("");
    console.log(
      `  ${acted.length} subscriptions, ${money(totalCents)} per cycle` +
        (unknown > 0 ? ` (+${unknown} with no recorded amount)` : ""),
    );
    console.log("  The CURRENT, already-paid cycle is honoured in full — no refund,");
    console.log("  no proration. They keep access until their period end, see the");
    console.log("  pending-expiry warning today, and can pick a V2 plan any time.");
    console.log("");
  }

  if (report.cancelUnverified.length > 0) {
    console.log("⚠️ THESE ARE NOT DONE. Stripe did not confirm a scheduled end:");
    for (const id of report.cancelUnverified) {
      const u = byId.get(id)!;
      console.log(`  ${id}  ${u.stripeSubscriptionId}  ${u.email ?? "-"}`);
    }
    console.log("  Re-run the sweep — it is idempotent — or check Stripe by hand.");
    console.log("");
  }

  if (!CANCEL) {
    console.log("DRY RUN — Stripe was never called. Re-run with --cancel plus");
    console.log("V2_MERGE_DAY_ALLOW_STRIPE_CANCEL=1 to apply.");
    console.log("");
  }

  await prisma.$disconnect();
}
