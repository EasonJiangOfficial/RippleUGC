/**
 * ═══ V2 MERGE DAY — MOVE STILL-SUBSCRIBED USERS TO LITE ════════════════════
 *
 * Owner ruling, 2026-08-31, verbatim:
 *
 *   "For the paying users on v2 merge, everyone should be transitioning to the
 *    lite plan. If they're still subscribed, put them on lite. If their plan
 *    expired because they're in Creator Catalyst, then just make them choose.
 *    Obviously put them on the decide screen. If they haven't filled out the
 *    type form yet, then make them do that first before they see the payment."
 *
 *   "Free users should be hit with the decision screen and the type form and
 *    then into the payment cards. It should be the decide page basically."
 *
 * THIS SCRIPT OWNS EXACTLY ONE THIRD OF THAT RULING — the silent sweep:
 *
 *   still subscribed  → plan = LITE, here, no interruption.   ← THIS FILE
 *   expired (Catalyst)→ /pricing/decide.  ALREADY BUILT: `needsExpiredPlanDecision`
 *                       (lib/plan-expiry.ts), armed by
 *                       `scripts/creator-catalyst-winddown.mts`. Nothing here.
 *   FREE              → /pricing/decide.  ALREADY BUILT: `needsFreePlanUpgrade`
 *                       (lib/trial-gate.ts). Nothing here.
 *
 * Both of those route through `getPlanStatus`'s `needsDecision` OR (lib/plan.ts)
 * and the client `TrialGate`. Neither needs a data migration, so this script
 * writes ONE column on ONE cohort and reports everybody else without touching
 * them.
 *
 * ═══ WHY A SCRIPT AND NOT A PRISMA MIGRATION ═══════════════════════════════
 * A file in `prisma/migrations/` runs unattended inside `prisma migrate deploy`
 * with no dry run, no per-row audit line, and no way to abort after reading the
 * plan. This moves REAL PAYING CUSTOMERS between plans, and the owner asked to
 * see what it would do before it does it — which a deploy-time migration
 * structurally cannot offer.
 *
 * It also cannot be expressed correctly as static SQL: "still subscribed"
 * depends on `planExpiresAt` compared to the instant of the run, and the honest
 * version of the question wants Stripe's opinion, which SQL has no access to.
 *
 * `prisma/manual/` was the other option and is the wrong shelf too: nothing in
 * that directory is ever executed by the deploy (see its README), so a file
 * there is a hand-run tool with none of this one's guards.
 *
 * ⚠️ SO THIS IS A HAND-RUN TOOL. IT IS NOT WIRED INTO ANY DEPLOY OR CI, AND
 * NOTHING WILL RUN IT FOR YOU. It is run ONCE, BY HAND, ON V2 MERGE DAY, after
 * the deploy that ships the V2 code and before the announcement. Running it
 * early moves payers to LITE while the V1 code is still serving them; running
 * it late leaves payers on PRO/MAX under V2 pricing. It is idempotent, so
 * running it twice is harmless.
 *
 * ═══ "STILL SUBSCRIBED", DEFINED — AND WHY IT IS TWO COLUMNS ═══════════════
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
 * BILLING one. A sentinel account pays nothing; sweeping it to LITE would
 * silently downgrade a comped account nobody asked us to touch.
 *
 * The `sub_` prefix separates a real Stripe subscription from a sentinel. The
 * expiry check separates a LIVE one from a dead one, and it is reliable without
 * calling Stripe for the reason `lib/plan-expiry.ts` documents at length: the
 * date is kept honest BY Stripe. `syncPlanFromStripe` re-derives `planExpiresAt`
 * from the live subscription on every GET /api/user/plan, and `deactivatePro`
 * nulls it on cancellation. A genuine paying subscriber therefore never carries
 * a past date.
 *
 * A subscriber who has cancelled at period end carries a FUTURE date. They ARE
 * still subscribed today, so they move to LITE — and when their date arrives
 * Stripe's `customer.subscription.deleted` sets them FREE and
 * `needsFreePlanUpgrade` routes them to /pricing/decide, exactly like everybody
 * else. Nothing special is needed for them here.
 *
 * ═══ ⚠️ THE STRIPE BILLING MISMATCH — READ THIS BEFORE `--execute` ═════════
 * THIS SCRIPT DOES NOT TOUCH STRIPE. It cannot: the owner reserved that call.
 * So the instant it runs, a swept user is LITE in our database and STILL BEING
 * BILLED AT THEIR OLD PRO/MAX PRICE BY STRIPE. That is a real mismatch, it is
 * created deliberately and knowingly, and it is a refund conversation if it is
 * left standing. `--execute` prints the exact subscription ids and the amounts
 * (`stripePriceAmountCents`, the column that records what Stripe ACTUALLY
 * bills) so the owner has the list to act on. Resolving it — a Stripe price
 * change, a proration, or a refund — is a SEPARATE, DELIBERATE step.
 *
 * ═══ WHO IS NEVER TOUCHED ═════════════════════════════════════════════════
 *   · ADMIN                    — operator tier. Carved out of every wall in
 *                                lib/trial-gate.ts and lib/plan-expiry.ts too.
 *   · isCoachingAccount        — an org-side ROLE, not a creator subscription.
 *                                Same carve-out, same two modules.
 *   · FREE / LITE              — already where the ruling wants them.
 *   · a sentinel subscription  — comped, see above. REPORTED, never moved.
 *   · PRO/MAX with NO subscription id — the TRIAL cohort. They hold a paid
 *     plan because a trial does not auto-downgrade (lib/trial-gate.ts), not
 *     because anybody is paying. `needsTrialDecision` walls them at five
 *     posted videos. Moving them to LITE would end their trial early.
 *
 * ═══ RUN IT ═══════════════════════════════════════════════════════════════
 *   Dry run (THE DEFAULT — writes nothing, prints the whole plan):
 *     node --env-file=.env.local --import tsx scripts/v2-merge-day-lite-migration.mts
 *
 *   For real:
 *     node --env-file=.env.local --import tsx scripts/v2-merge-day-lite-migration.mts --execute
 *
 * IDEMPOTENT. The write is an `updateMany` whose WHERE still requires
 * `plan IN (PRO, MAX)`, so a row already on LITE matches nothing and a second
 * run reports zero moves. A partial failure is resumed by running it again.
 */
import { PrismaClient, type Plan } from "@prisma/client";

import { needsExpiredPlanDecision } from "../lib/plan-expiry";

/** The stored plans this sweep will ever move OUT of. */
export const LITE_SWEEP_SOURCE_PLANS = ["PRO", "MAX"] as const satisfies readonly Plan[];

/**
 * A real Stripe subscription id, as opposed to the `admin-override` /
 * `dual-account-max` sentinels the same column also holds. See the header.
 */
export function isRealStripeSubscriptionId(id: string | null): boolean {
  return typeof id === "string" && id.startsWith("sub_");
}

/** The only User fields this sweep reads. */
export interface LiteSweepUser {
  id: string;
  email: string | null;
  plan: string;
  isCoachingAccount: boolean;
  stripeSubscriptionId: string | null;
  planExpiresAt: Date | null;
  /** What Stripe ACTUALLY bills, for the mismatch report. Never a decision input. */
  stripePriceAmountCents: number | null;
}

/** Why a row landed where it did. One of these per user, always. */
export type LiteSweepOutcome =
  /** Moves to LITE. */
  | "move"
  /** Already LITE — a second run, or a native V2 signup. */
  | "alreadyLite"
  /** ADMIN. Operator tier, never swept, never walled. */
  | "skipAdmin"
  /** Org-side coaching seat. A role, not a subscription. */
  | "skipCoaching"
  /** FREE → routed to /pricing/decide by `needsFreePlanUpgrade`. Not our job. */
  | "routedFreeToDecide"
  /** Recorded access has ENDED → /pricing/decide by `needsExpiredPlanDecision`. */
  | "routedExpiredToDecide"
  /** Comped via a sentinel id. Reported so the owner can overrule. */
  | "skipCompedSentinel"
  /** PRO/MAX with no subscription at all — the trial cohort. */
  | "skipNoSubscription";

export interface LiteSweepRow {
  user: LiteSweepUser;
  outcome: LiteSweepOutcome;
}

/**
 * PURE planning step — decides every row's outcome without touching anything.
 *
 * ORDER MATTERS AND MIRRORS THE APP'S OWN PRECEDENCE. ADMIN and coaching are
 * tested FIRST because both `needsFreePlanUpgrade` and `needsExpiredPlanDecision`
 * carve them out before anything else, and a row that the app will never wall
 * must never be reported here as "routed to decide" — that would be this audit
 * claiming something the product does not do.
 */
export function planLiteSweep(
  users: readonly LiteSweepUser[],
  now: Date = new Date(),
): LiteSweepRow[] {
  return users.map((user) => ({ user, outcome: decide(user, now) }));
}

function decide(user: LiteSweepUser, now: Date): LiteSweepOutcome {
  // Carve-outs first — see the docblock above.
  if (user.plan === "ADMIN") return "skipAdmin";
  if (user.isCoachingAccount) return "skipCoaching";

  if (user.plan === "LITE") return "alreadyLite";
  if (user.plan === "FREE") return "routedFreeToDecide";

  // Only PRO / MAX reach here.
  if (!(LITE_SWEEP_SOURCE_PLANS as readonly string[]).includes(user.plan)) {
    // A plan value this sweep does not know about. Never guess at it.
    return "skipNoSubscription";
  }

  // Recorded access already over → the decide screen owns them, not this sweep.
  // Checked BEFORE the subscription test on purpose: the Creator Catalyst rows
  // that this must catch include a DEAD `sub_...` id, which would otherwise
  // read as "still subscribed" and be swept to LITE instead of being asked to
  // choose.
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

  if (isRealStripeSubscriptionId(user.stripeSubscriptionId)) return "move";
  if (user.stripeSubscriptionId) return "skipCompedSentinel";
  return "skipNoSubscription";
}

/** Every id the run touched or considered, by outcome. */
export type LiteSweepReport = Record<LiteSweepOutcome, string[]> & {
  /** Rows whose `updateMany` matched nothing — already moved by a concurrent run. */
  moveNoop: string[];
};

/** The only database write this uses. Narrow on purpose. */
export interface LiteSweepDb {
  user: {
    updateMany(args: {
      // ⚠️ `Plan[]`, MUTABLE, not `readonly string[]`. Prisma's generated
      // `EnumPlanFilter.in` is a mutable `Plan[]`, and a hand-written mirror
      // that widens it to strings makes the REAL PrismaClient un-assignable to
      // this interface — the fake would type-check and the live client would
      // not, which is the one direction this narrowing must never fail in.
      where: { id: string; plan: { in: Plan[] } };
      data: { plan: "LITE" };
    }): Promise<{ count: number }>;
  };
}

/**
 * Classify and (only when `execute`) apply the sweep.
 *
 * ⚠️ `execute: false` IS THE READ-ONLY CONTRACT AND IT IS ENFORCED HERE, not by
 * the caller. The single mutating call sits behind it, so a dry run cannot
 * write however it is invoked.
 */
export async function runLiteSweep(opts: {
  users: readonly LiteSweepUser[];
  db: LiteSweepDb;
  execute: boolean;
  now?: Date;
}): Promise<LiteSweepReport> {
  const { users, db, execute, now = new Date() } = opts;

  const out: LiteSweepReport = {
    move: [],
    moveNoop: [],
    alreadyLite: [],
    skipAdmin: [],
    skipCoaching: [],
    routedFreeToDecide: [],
    routedExpiredToDecide: [],
    skipCompedSentinel: [],
    skipNoSubscription: [],
  };

  for (const { user, outcome } of planLiteSweep(users, now)) {
    if (outcome !== "move") {
      out[outcome].push(user.id);
      continue;
    }

    if (!execute) {
      out.move.push(user.id);
      continue;
    }

    // IDEMPOTENT BY CONSTRUCTION. The WHERE still demands PRO/MAX, so a row
    // already on LITE — a second run, or a concurrent one — matches nothing
    // and is never rewritten.
    const { count } = await db.user.updateMany({
      // Spread to a MUTABLE array — Prisma's `in` filter is `Plan[]` and a
      // `readonly` tuple is not assignable to it.
      where: { id: user.id, plan: { in: [...LITE_SWEEP_SOURCE_PLANS] } },
      data: { plan: "LITE" },
    });
    (count > 0 ? out.move : out.moveNoop).push(user.id);
  }

  return out;
}

/** Dollars, for the billing-mismatch table. Null stays visible as "unknown". */
function money(cents: number | null): string {
  return cents == null ? "unknown" : `$${(cents / 100).toFixed(2)}`;
}

// ─── CLI ────────────────────────────────────────────────────────────────────
// Guarded so `import`ing this module from a test never starts a run.
if (process.argv[1]?.includes("v2-merge-day-lite-migration")) {
  await main();
}

async function main(): Promise<void> {
  const EXECUTE = process.argv.includes("--execute");

  const fail = (msg: string): never => {
    console.error(`\nREFUSING TO RUN.\n  ${msg}\n`);
    process.exit(1);
  };

  const dbUrl = process.env.DATABASE_URL ?? "";
  if (!dbUrl) fail("DATABASE_URL is not set.");
  const dbIsLocal = /localhost|127\.0\.0\.1/.test(dbUrl);

  // ⚠️ THE PRODUCTION SWEEP IS THE POINT OF THIS SCRIPT, so a remote database
  // is not an error — but it is not something to reach by accident either, and
  // this file will be run by an agent long before it is run by the owner. A
  // dry run inspects anything; WRITING to a non-local database needs the
  // operator to say so out loud in the environment, which no agent session
  // should ever be doing on its own.
  if (EXECUTE && !dbIsLocal && process.env.V2_LITE_SWEEP_ALLOW_REMOTE !== "1") {
    fail(
      "DATABASE_URL is not local and this is an --execute run.\n" +
        "  This moves real paying customers between plans.\n" +
        "  Set V2_LITE_SWEEP_ALLOW_REMOTE=1 to confirm you mean production.",
    );
  }

  const prisma = new PrismaClient();
  const now = new Date();

  console.log("");
  console.log("V2 merge day — still-subscribed users to LITE");
  console.log(`  mode      : ${EXECUTE ? "EXECUTE (writes)" : "DRY RUN (no writes)"}`);
  console.log(`  database  : ${dbIsLocal ? "local" : "REMOTE / PRODUCTION"}`);
  console.log(`  now       : ${now.toISOString()}`);
  console.log("");

  const users: LiteSweepUser[] = await prisma.user.findMany({
    select: {
      id: true,
      email: true,
      plan: true,
      isCoachingAccount: true,
      stripeSubscriptionId: true,
      planExpiresAt: true,
      stripePriceAmountCents: true,
    },
  });

  const byId = new Map(users.map((u) => [u.id, u]));
  const report = await runLiteSweep({ users, db: prisma, execute: EXECUTE, now });

  const HEADINGS: Array<[keyof LiteSweepReport, string]> = [
    ["move", EXECUTE ? "MOVED to LITE" : "WOULD MOVE to LITE (still subscribed)"],
    ["moveNoop", "already moved by a concurrent run (no-op)"],
    ["alreadyLite", "already LITE — nothing to do"],
    ["routedExpiredToDecide", "expired access -> /pricing/decide (needsExpiredPlanDecision)"],
    ["routedFreeToDecide", "FREE -> /pricing/decide (needsFreePlanUpgrade)"],
    ["skipNoSubscription", "PRO/MAX, no subscription — the TRIAL cohort, left alone"],
    ["skipCompedSentinel", "comped via a sentinel id — NOT swept, review these"],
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
    console.log("COMPED SENTINELS — left on their paid plan, owner's call:");
    for (const id of report.skipCompedSentinel) {
      const u = byId.get(id)!;
      console.log(`  ${id}  ${u.plan}  ${u.stripeSubscriptionId}  ${u.email ?? "-"}`);
    }
    console.log("");
  }

  // ⚠️ THE BILLING MISMATCH. Nothing here changes Stripe, so every one of these
  // subscriptions keeps billing its old price against a LITE row.
  const moving = [...report.move, ...report.moveNoop];
  if (moving.length > 0) {
    console.log("⚠️  STRIPE BILLING MISMATCH — these keep billing their OLD price:");
    let totalCents = 0;
    let unknown = 0;
    for (const id of moving) {
      const u = byId.get(id)!;
      if (u.stripePriceAmountCents == null) unknown += 1;
      else totalCents += u.stripePriceAmountCents;
      console.log(
        `  ${id}  ${u.plan}->LITE  ${u.stripeSubscriptionId}  ` +
          `bills ${money(u.stripePriceAmountCents)}  ${u.email ?? "-"}`,
      );
    }
    console.log("");
    console.log(
      `  ${moving.length} subscriptions, ${money(totalCents)} per cycle still billed` +
        (unknown > 0 ? ` (+${unknown} with no recorded amount)` : ""),
    );
    console.log("  Nothing above was changed in Stripe. That is a separate,");
    console.log("  deliberate decision — a price change, a proration, or a refund.");
    console.log("");
  }

  if (!EXECUTE) {
    console.log("DRY RUN — nothing was written. Re-run with --execute to apply.");
    console.log("");
  }

  await prisma.$disconnect();
}
