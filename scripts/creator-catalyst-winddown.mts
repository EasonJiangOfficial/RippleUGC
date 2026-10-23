/**
 * ═══ THE CREATOR CATALYST WIND-DOWN ════════════════════════════════════════
 *
 * Creator Catalyst was funding its members' Ripple subscriptions. That
 * partnership has ended. Owner, verbatim:
 *
 *   "users in that communtiy who used the discount code need to have thier
 *    subscription expire on september 15"
 *   "they shuoldnt get charged for the next month it goes to a screen where
 *    they decide to stay and then pay or just not pay and not use ripple"
 *
 * This ends every comped member's access on `COMMUNITY_FUNDING_ENDS_AT`
 * (lib/plan-expiry.ts) and sends them to /pricing/decide, where
 * `COMMUNITY_FUNDING_ENDED_HEADLINE` tells them what actually happened.
 *
 * ═══ ⛔ THE COUPON IS NOT TOUCHED, AND MUST NOT BE ═════════════════════════
 * A 100% off coupon is the ONLY reason these renewals cost $0.00. Fourteen of
 * these subscriptions renew between Sept 7 and Sept 26, five of them on the
 * 15th itself. DELETING THE COUPON WOULD CHARGE THEM $49 EACH, AUTOMATICALLY.
 * This script never reads, writes, or removes a coupon or a discount. The only
 * field it ever sends to Stripe is `cancel_at`. A $0 renewal before the cutoff
 * is harmless; a coupon removal is not.
 *
 * ═══ THE POPULATIONS, AND WHY THEY NEED DIFFERENT LEVERS ═══════════════════
 * Measured by this script's own dry run, 2026-08-28 (55 memberships):
 *
 *   24  a `sub_...` id that is LIVE in Stripe  → set `cancel_at` in Stripe
 *   23  no subscription id at all              → write `planExpiresAt` directly
 *    4  the literal string `admin-override`    → write `planExpiresAt` directly
 *    1  a `sub_...` id already `canceled`      → write `planExpiresAt` directly
 *    1  stored plan FREE                       → SKIPPED
 *    1  stored plan ADMIN                      → SKIPPED
 *    1  coaching account                       → SKIPPED
 *
 * ⚠️ THE COLUMN IS NOT TRUSTED. `stripeSubscriptionId` holds three different
 * KINDS of value here: a live Stripe id, a dead Stripe id, and the sentinel
 * string `admin-override` which is not a Stripe id at all and must never be
 * sent to the API. So a `sub_`-prefixed id is RETRIEVED and classified from
 * Stripe's answer, and anything else is treated as "no Stripe object".
 * Unresolvable ids are reported under their own heading so nobody reads them as
 * "handled in Stripe" — they are not; there is nothing there to cancel.
 *
 * ⚠️ ONE MEMBER IS A COACHING ACCOUNT (`User.isCoachingAccount`) and is
 * SKIPPED. An org-side coaching seat is a ROLE, not a creator subscription;
 * `needsFreePlanUpgrade` and `needsExpiredPlanDecision` both carve it out
 * already, so writing an expiry onto it would do nothing except make this audit
 * log claim something the app does not honour. Reported under its own heading
 * so the owner can overrule it.
 *
 * ═══ WHY A DIRECT `planExpiresAt` WRITE IS ENOUGH NOW (IT WAS NOT BEFORE) ══
 * Until lib/plan-expiry.ts shipped alongside this script, `planExpiresAt` was
 * written by four call sites and read by two PRESENTATION surfaces only. A past
 * date walled nobody. `needsExpiredPlanDecision` is the reader that makes the
 * date mean something, and `getPlanStatus` ORs it into `needsDecision`.
 *
 * The Stripe group ALSO gets the direct write, belt-and-braces. Stripe's
 * `customer.subscription.updated` will carry `cancel_at` into `planExpiresAt`
 * by itself (app/api/stripe/webhook/route.ts:235), but a wind-down of 50-odd
 * real people's billing should not be one missed webhook away from silently not
 * happening. The two writes agree by construction: both are the same constant.
 *
 * ═══ RUN IT ═══════════════════════════════════════════════════════════════
 *   Dry run (THE DEFAULT, writes nothing anywhere):
 *     node --env-file=.env.local --import tsx scripts/creator-catalyst-winddown.mts
 *
 *   For real:
 *     node --env-file=.env.local --import tsx scripts/creator-catalyst-winddown.mts --execute
 *
 * IDEMPOTENT. A second run is a no-op: a subscription whose `cancel_at` already
 * equals the cutoff is not updated, and a user row whose `planExpiresAt` already
 * equals it is not rewritten. A partial failure is resumed by running it again.
 */
import { PrismaClient } from "@prisma/client";
import Stripe from "stripe";

import {
  COMMUNITY_FUNDED_BRAND_ID,
  COMMUNITY_FUNDING_ENDS_AT,
} from "../lib/plan-expiry";

/** The only User fields the wind-down reads. */
export interface WindDownMember {
  id: string;
  plan: string;
  isCoachingAccount: boolean;
  stripeSubscriptionId: string | null;
  planExpiresAt: Date | null;
}

/**
 * The only Stripe surface this uses. Narrowed to two calls on purpose: an
 * interface that CANNOT express `coupon` or `discounts` is a stronger promise
 * than a comment saying we will not send them.
 */
export interface WindDownStripe {
  subscriptions: {
    retrieve(id: string): Promise<{ status: string; cancel_at: number | null }>;
    update(id: string, params: { cancel_at: number }): Promise<unknown>;
  };
}

/**
 * The only database write this uses.
 *
 * ⚠️ THIS NARROW TYPE IS WHY THE BUG LOOKED CORRECT. It used to spell the
 * where-clause as `{ id: string; planExpiresAt: { not: Date } }`, which made
 * the one shape that silently matches nothing (see `setDirectExpiry`) the ONLY
 * shape that type-checked, and made the fix a compile error. A hand-written
 * mirror of a Prisma signature is a place bugs get frozen in — keep it wide
 * enough to express the correct query.
 */
export interface WindDownDb {
  user: {
    updateMany(args: {
      where: {
        id: string;
        OR?: Array<{ planExpiresAt: Date | null | { not: Date } }>;
        planExpiresAt?: Date | null | { not: Date };
      };
      data: { planExpiresAt: Date };
    }): Promise<{ count: number }>;
  };
}

/** Every id the run touched or considered, by outcome. */
export interface WindDownReport {
  stripeCancelled: string[];
  stripeAlreadySet: string[];
  directExpiry: string[];
  directAlreadySet: string[];
  staleSubId: string[];
  skippedPlan: string[];
  skippedCoaching: string[];
  failed: string[];
}

/**
 * Classify and (only when `execute`) apply the wind-down.
 *
 * ⚠️ `execute: false` IS THE READ-ONLY CONTRACT AND IT IS ENFORCED HERE, not by
 * the caller. Both mutating calls — `stripe.subscriptions.update` and
 * `db.user.updateMany` — sit behind it, so a dry run cannot write to Stripe or
 * to the database however it is invoked. `stripe.subscriptions.retrieve` still
 * runs, because classifying a subscription requires asking Stripe what it is,
 * and a retrieve changes nothing.
 */
export async function runWindDown(opts: {
  members: readonly WindDownMember[];
  stripe: WindDownStripe;
  db: WindDownDb;
  execute: boolean;
  cutoff: Date;
}): Promise<WindDownReport> {
  const { members, stripe, db, execute, cutoff } = opts;
  const cutoffUnix = Math.floor(cutoff.getTime() / 1000);
  const iso = cutoff.toISOString();

  const out: WindDownReport = {
    stripeCancelled: [],
    stripeAlreadySet: [],
    directExpiry: [],
    directAlreadySet: [],
    staleSubId: [],
    skippedPlan: [],
    skippedCoaching: [],
    failed: [],
  };

  const sameInstant = (d: Date | null) =>
    d != null && d.getTime() === cutoff.getTime();

  /**
   * Write the expiry onto the user row. The `updateMany` predicate makes the
   * write idempotent under concurrency too: a row that already holds the cutoff
   * matches nothing and is not rewritten.
   *
   * ⛔ THE `null` ARM IS LOAD-BEARING. DO NOT "SIMPLIFY" IT BACK TO
   * `planExpiresAt: { not: cutoff }`.
   *
   * `planExpiresAt` is NULLABLE, and in SQL `NOT (NULL = x)` is UNKNOWN, not
   * TRUE — so a bare `{ not: cutoff }` matches every row EXCEPT the ones that
   * have never been set, which is precisely the population this script exists
   * to set. On the real 2026-08-29 production run that cost 28 of 52 people
   * their expiry: Stripe took all 24 `cancel_at` writes, every direct write
   * matched zero rows, `updateMany` reported a count nobody read, and the run
   * printed success. Half the cohort would have kept MAX forever and never
   * seen the warning banner.
   *
   * `OR` restores the intent — "set it unless it is already exactly right" —
   * while still being a no-op on a row that already holds the cutoff.
   */
  const setDirectExpiry = async (userId: string) => {
    if (!execute) return;
    const res = await db.user.updateMany({
      where: {
        id: userId,
        OR: [{ planExpiresAt: null }, { planExpiresAt: { not: cutoff } }],
      },
      data: { planExpiresAt: cutoff },
    });
    // A write that matched nothing is the failure mode above. It is only
    // legitimate when the row already holds the cutoff, which the callers
    // check with `sameInstant` before calling — so here it means the predicate
    // is wrong again, and it must be loud rather than counted as success.
    if (res.count === 0) {
      throw new Error(
        `setDirectExpiry matched no row for ${userId}. The row exists and was ` +
          `not already at the cutoff, so the where-clause is excluding it. ` +
          `Check the NULL arm above before re-running.`,
      );
    }
  };

  for (const u of members) {
    // ─── SKIPS ──────────────────────────────────────────────────────────────
    // FREE and ADMIN are explicitly out of scope: nobody is funding a FREE row,
    // and ADMIN is operator-granted and never billed.
    if (u.plan === "FREE" || u.plan === "ADMIN") {
      out.skippedPlan.push(`${u.id} (plan=${u.plan})`);
      continue;
    }
    // An org-side seat, not a creator subscription. Both plan gates carve it
    // out, so an expiry written here would never be honoured.
    if (u.isCoachingAccount) {
      out.skippedCoaching.push(`${u.id} (plan=${u.plan})`);
      continue;
    }

    const subId = u.stripeSubscriptionId;

    // ─── NO STRIPE OBJECT AT ALL ────────────────────────────────────────────
    // Either genuinely null (comped in the database) or a sentinel string such
    // as `admin-override`, which is not a Stripe id and must never be sent to
    // the API. Same lever for both: write the date.
    if (!subId || !subId.startsWith("sub_")) {
      const why = subId ? `sentinel "${subId}"` : "no subscription";
      if (sameInstant(u.planExpiresAt)) {
        out.directAlreadySet.push(`${u.id} (${why})`);
        continue;
      }
      await setDirectExpiry(u.id);
      out.directExpiry.push(
        `${u.id} (${why}, planExpiresAt ${u.planExpiresAt?.toISOString() ?? "null"} -> ${iso})`,
      );
      continue;
    }

    // ─── A REAL-LOOKING STRIPE ID: ASK STRIPE, DO NOT TRUST THE COLUMN ──────
    let sub: { status: string; cancel_at: number | null } | null = null;
    try {
      sub = await stripe.subscriptions.retrieve(subId);
    } catch (err) {
      const e = err as { code?: string; type?: string; message?: string };
      // "It is not there" is a CLASSIFICATION, not a failure — it means this
      // member belongs in the direct-expiry group. Anything else (a network
      // blip, a bad key, a rate limit) is a genuine failure and must not be
      // silently downgraded into "no subscription", which would look identical
      // in the report while meaning something completely different.
      if (e?.type !== "StripeInvalidRequestError" && e?.code !== "resource_missing") {
        out.failed.push(`${u.id} (${subId}: ${e?.message ?? String(err)})`);
        continue;
      }
      sub = null;
    }

    // Gone, or already dead in Stripe: there is nothing to cancel. Reported
    // under its own heading AND still given the date, or the member would never
    // be walled at all.
    if (!sub || sub.status === "canceled" || sub.status === "incomplete_expired") {
      const why = sub ? `status=${sub.status}` : "not found in Stripe";
      out.staleSubId.push(`${u.id} (${subId}: ${why})`);
      if (sameInstant(u.planExpiresAt)) {
        out.directAlreadySet.push(`${u.id} (${subId}, ${why})`);
      } else {
        await setDirectExpiry(u.id);
        out.directExpiry.push(`${u.id} (${subId}, ${why} -> ${iso})`);
      }
      continue;
    }

    // ─── THE IDEMPOTENCY CHECK ──────────────────────────────────────────────
    // Already wound down by an earlier run, so Stripe is not touched again.
    if (sub.cancel_at === cutoffUnix) {
      out.stripeAlreadySet.push(`${u.id} (${subId})`);
      // The row may still be behind if a previous run died between its two
      // writes, so reconcile it rather than assuming. That is what makes a
      // re-run FINISH a partial job instead of merely skipping it.
      if (!sameInstant(u.planExpiresAt)) {
        await setDirectExpiry(u.id);
        out.directExpiry.push(`${u.id} (${subId}, row catch-up -> ${iso})`);
      }
      continue;
    }

    // ─── THE ACTUAL STRIPE LEVER ────────────────────────────────────────────
    // `cancel_at` only. See the coupon warning at the top of this file.
    try {
      if (execute) {
        await stripe.subscriptions.update(subId, { cancel_at: cutoffUnix });
      }
      out.stripeCancelled.push(
        `${u.id} (${subId}, status=${sub.status}, cancel_at ${sub.cancel_at ?? "null"} -> ${cutoffUnix})`,
      );
      await setDirectExpiry(u.id);
    } catch (err) {
      out.failed.push(`${u.id} (${subId}: ${(err as Error).message})`);
    }
  }

  return out;
}

// ═══════════════════════════════════════════════════════════════════════════
// THE COMMAND LINE. Guarded so importing this module for tests runs no I/O.
// ═══════════════════════════════════════════════════════════════════════════
if (process.argv[1]?.includes("creator-catalyst-winddown")) {
  const EXECUTE = process.argv.includes("--execute");
  const CUTOFF = COMMUNITY_FUNDING_ENDS_AT;

  const fail = (msg: string): never => {
    console.error(`\nREFUSING TO RUN.\n  ${msg}\n`);
    process.exit(1);
  };

  // ─── TARGET SAFETY ────────────────────────────────────────────────────────
  // The failure this guards against is not "the script is wrong", it is "the
  // script is right and pointed at the wrong world". Two half-configured shells
  // are the realistic shapes, and ONE OF THEM EXISTS ON THIS MACHINE TODAY:
  //
  //   · LIVE Stripe key beside a LOCAL database. This is exactly what
  //     `.env.local` holds — a local Postgres on :5433 carrying a PULLED COPY
  //     of production (scripts/pull-prod-data-local.mts) next to `sk_live_...`.
  //     Executing there would cancel 24 REAL subscriptions to satisfy a mirror.
  //   · TEST key beside the PRODUCTION database. Every subscription lookup
  //     would miss, and real users would be expired with nothing cancelled.
  //
  // ⚠️ THE MISMATCH IS ENFORCED ON `--execute` ONLY, AND THAT IS DELIBERATE. A
  // dry run cannot write: `runWindDown` puts both mutating calls behind
  // `execute`. Refusing to even LOOK is what would push somebody into editing
  // the guard out to get an answer, which is strictly worse than letting them
  // read. So a dry run inspects any pairing and prints the refusal it WOULD
  // hit; only writing is gated.
  const dbUrl = process.env.DATABASE_URL ?? "";
  const stripeKey = process.env.STRIPE_SECRET_KEY ?? "";

  // Missing configuration is fatal in every mode: there is nothing to read.
  if (!dbUrl) fail("DATABASE_URL is not set.");
  if (!stripeKey) fail("STRIPE_SECRET_KEY is not set.");

  const dbIsLocal = /localhost|127\.0\.0\.1/.test(dbUrl);
  const stripeIsLive = stripeKey.startsWith("sk_live_");
  const stripeIsTest = stripeKey.startsWith("sk_test_");

  /** The reason this pairing may not be WRITTEN to, or null if it may. */
  const mismatch: string | null = !stripeIsLive && !stripeIsTest
    ? "STRIPE_SECRET_KEY is neither sk_live_ nor sk_test_. Refusing to guess."
    : !dbIsLocal && stripeIsTest
      ? "MISMATCH: the database looks like PRODUCTION but the Stripe key is a TEST key.\n" +
        "  Every subscription lookup would miss and the users would be expired with nothing cancelled."
      : dbIsLocal && stripeIsLive
        ? "MISMATCH: the database is LOCAL but the Stripe key is a LIVE key.\n" +
          "  This would cancel real subscriptions to satisfy a local mirror."
        : null;

  if (mismatch && EXECUTE) fail(mismatch);

  const db = new PrismaClient();
  const stripe = new Stripe(stripeKey, { apiVersion: "2026-02-25.clover" });

  console.log("");
  console.log("Creator Catalyst wind-down");
  console.log(`  mode      : ${EXECUTE ? "EXECUTE (writes)" : "DRY RUN (no writes)"}`);
  console.log(
    `  cutoff    : ${CUTOFF.toISOString()}  (unix ${Math.floor(CUTOFF.getTime() / 1000)})`,
  );
  console.log(`  database  : ${dbIsLocal ? "local" : "remote/production"}`);
  console.log(`  stripe    : ${stripeIsLive ? "LIVE" : "test"}`);
  console.log(`  brand id  : ${COMMUNITY_FUNDED_BRAND_ID}`);
  if (mismatch) {
    console.log("");
    console.log("!! THIS PAIRING CANNOT BE EXECUTED AGAINST. Read-only below.");
    for (const line of mismatch.split("\n")) console.log(`   ${line}`);
  }
  console.log("");

  const memberships = await db.brandMembership.findMany({
    where: { brandId: COMMUNITY_FUNDED_BRAND_ID },
    select: {
      creator: {
        select: {
          id: true,
          plan: true,
          isCoachingAccount: true,
          stripeSubscriptionId: true,
          planExpiresAt: true,
        },
      },
    },
  });

  // A wrong-database run reads as an empty roster rather than as damage, but
  // say so loudly instead of printing a cheerful "0 changes".
  if (memberships.length === 0) {
    fail(
      `No BrandMembership rows point at ${COMMUNITY_FUNDED_BRAND_ID}. ` +
        "This is the wrong database, or the brand id has changed.",
    );
  }
  console.log(`${memberships.length} memberships found.\n`);

  const report = await runWindDown({
    members: memberships.map((m) => m.creator),
    stripe,
    db,
    execute: EXECUTE,
    cutoff: CUTOFF,
  });

  // ─── THE AUDIT LOG ────────────────────────────────────────────────────────
  // Every id, under the heading that says what happened to it. Ids only: this
  // roster is real people and their emails are not this log's business.
  const section = (title: string, ids: string[]) => {
    console.log(`${title}: ${ids.length}`);
    for (const id of ids) console.log(`   ${id}`);
    console.log("");
  };

  console.log("-".repeat(72));
  section("STRIPE cancel_at set", report.stripeCancelled);
  section("STRIPE already at cutoff (no-op)", report.stripeAlreadySet);
  section("DIRECT planExpiresAt written", report.directExpiry);
  section("DIRECT already at cutoff (no-op)", report.directAlreadySet);
  section(
    "STALE subscription ids (NOTHING was done in Stripe for these)",
    report.staleSubId,
  );
  section("SKIPPED, plan FREE or ADMIN", report.skippedPlan);
  section("SKIPPED, coaching account (org seat, not a subscription)", report.skippedCoaching);
  section("FAILED", report.failed);

  console.log("-".repeat(72));
  console.log(`memberships read : ${memberships.length}`);
  console.log(
    `would change     : ${report.stripeCancelled.length + report.directExpiry.length}`,
  );
  console.log(
    `already done     : ${report.stripeAlreadySet.length + report.directAlreadySet.length}`,
  );
  console.log(
    `skipped          : ${report.skippedPlan.length + report.skippedCoaching.length}`,
  );
  console.log(`failed           : ${report.failed.length}`);
  console.log("");
  if (!EXECUTE) {
    console.log("DRY RUN. Nothing was written to Stripe or the database.");
    console.log("Re-run with --execute to apply.");
    console.log("");
  }

  await db.$disconnect();
  process.exit(report.failed.length > 0 ? 1 : 0);
}
