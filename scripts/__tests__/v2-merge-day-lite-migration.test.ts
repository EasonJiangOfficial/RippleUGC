/**
 * The merge-day sweep — the owner's SUPERSEDING 2026-08-31 ruling, as assertions.
 *
 *   "Why are those 40 people getting billed at their old price? They should get
 *    the decide screen and they shouldn't get charged for their subscription
 *    until after they decided on their new plan"
 *
 *   "If Stripe is separate then cancel their plans. The new plans are
 *    completely different prices so that doesn't even make sense"
 *
 * ⚠️ THE OLD "still subscribed → LITE" ASSERTIONS ARE GONE BECAUSE THE
 * BEHAVIOUR IS GONE, not because they were inconvenient. Every carve-out they
 * protected — ADMIN, coaching, the comped sentinels, the trial cohort, the
 * expired Creator Catalyst rows — is asserted here unchanged and against the
 * same inputs. What changed is only what happens to the paying cohort: they are
 * scheduled to end in Stripe instead of being silently moved to a plan they
 * never picked.
 *
 * These pin the two things that cost real money if they drift: WHO is cancelled
 * (a genuinely-subscribed customer, and nobody else) and that a SECOND RUN IS A
 * NO-OP. This cancels real subscriptions, so "safe to run twice" is not a
 * nicety — a re-run after a partial failure is the recovery path.
 */
import { describe, expect, it } from "vitest";

import {
  isMergeDayOrphan,
  isRealStripeSubscriptionId,
  planMergeDaySweep,
  runMergeDaySweep,
  type MergeDaySweepDb,
  type MergeDaySweepStripe,
  type MergeDaySweepUser,
} from "@/scripts/v2-merge-day-lite-migration.mjs";

const NOW = new Date("2026-09-20T00:00:00.000Z");
const PAST = new Date("2026-09-15T00:00:00.000Z");
const FUTURE = new Date("2026-10-15T00:00:00.000Z");

function user(over: Partial<MergeDaySweepUser> = {}): MergeDaySweepUser {
  return {
    id: "u1",
    email: "u1@example.com",
    plan: "MAX",
    isCoachingAccount: false,
    stripeSubscriptionId: null,
    planExpiresAt: null,
    // The TRIAL MARKER. Defaulted SET so every pre-existing "no subscription"
    // case in this file keeps meaning what it always meant — the trial cohort.
    // An orphan is the same shape with this NULL, and that is the whole
    // difference between 113 people left alone and 9 people routed to decide.
    trialEndsAt: new Date("2026-09-01T00:00:00.000Z"),
    stripePriceAmountCents: null,
    ...over,
  };
}

const outcome = (u: MergeDaySweepUser) => planMergeDaySweep([u], NOW)[0].outcome;

/**
 * An in-memory Stripe honouring the SAME idempotency the real API does: a
 * subscription already scheduled to end stays scheduled and is not re-dated.
 * That is what makes the second-run test below a test of the behaviour rather
 * than a test of a fake that always says yes.
 */
function fakeStripe(scheduled: Set<string> = new Set()) {
  const calls: string[] = [];
  const subIdFor = new Map<string, string>();
  const ops: MergeDaySweepStripe & {
    readonly calls: readonly string[];
    readonly scheduled: Set<string>;
  } = {
    get calls() {
      return calls;
    },
    scheduled,
    async scheduleCancelAtPeriodEnd(userId) {
      calls.push(userId);
      const subId = subIdFor.get(userId);
      if (subId) scheduled.add(subId);
    },
    async isScheduledToCancel(subscriptionId) {
      return scheduled.has(subscriptionId);
    },
  };
  return Object.assign(ops, {
    /** Wire a user id to the subscription id the sweep will verify. */
    link(userId: string, subscriptionId: string) {
      subIdFor.set(userId, subscriptionId);
      return ops;
    },
  });
}

/**
 * The one database write the sweep performs, recorded rather than applied. A
 * dry run must never reach it, which is why the default THROWS rather than
 * quietly recording nothing.
 */
function fakeDb() {
  const writes: Array<{ userId: string; at: Date }> = [];
  const db: MergeDaySweepDb & { readonly writes: typeof writes } = {
    get writes() {
      return writes;
    },
    async expirePlanNow(userId, at) {
      writes.push({ userId, at });
    },
  };
  return db;
}

const refusingDb: MergeDaySweepDb = {
  expirePlanNow: () => {
    throw new Error("the sweep must not write to the database here");
  },
};

describe("isRealStripeSubscriptionId", () => {
  it("accepts a real Stripe id and rejects every sentinel the column also holds", () => {
    expect(isRealStripeSubscriptionId("sub_1LiveMaxPayer")).toBe(true);
    // ⚠️ These are the values that make `Boolean(stripeSubscriptionId)` the
    // wrong test — see scripts/creator-catalyst-winddown.mts's measured census.
    expect(isRealStripeSubscriptionId("admin-override")).toBe(false);
    expect(isRealStripeSubscriptionId("dual-account-max")).toBe(false);
    expect(isRealStripeSubscriptionId(null)).toBe(false);
  });
});

describe("a still-subscribed user is cancelled at period end and sent to decide", () => {
  it("schedules a still-subscribed PRO and a still-subscribed MAX", () => {
    expect(outcome(user({ plan: "MAX", stripeSubscriptionId: "sub_a" }))).toBe(
      "cancelAtPeriodEnd",
    );
    expect(outcome(user({ plan: "PRO", stripeSubscriptionId: "sub_b" }))).toBe(
      "cancelAtPeriodEnd",
    );
  });

  it("⛔ NEVER moves anybody to LITE — the superseded ruling is really gone", async () => {
    const rows = [user({ id: "payer", plan: "MAX", stripeSubscriptionId: "sub_a" })];
    const stripe = fakeStripe().link("payer", "sub_a");
    await runMergeDaySweep({ users: rows, stripe, db: refusingDb, cancel: true, now: NOW });
    // The sweep has no database write at all any more. The row it read is
    // untouched, and the only mutation was in Stripe.
    expect(rows[0].plan).toBe("MAX");
    expect(stripe.calls).toEqual(["payer"]);
  });
});

describe("who is routed to the decide screen instead", () => {
  it("routes an EXPIRED plan — the Creator Catalyst cohort — to decide, never cancelled", () => {
    // The wind-down writes `planExpiresAt`; once it passes, this row must
    // CHOOSE, which is the owner's ruling for that cohort.
    expect(outcome(user({ planExpiresAt: PAST }))).toBe("routedExpiredToDecide");
  });

  it("routes an expired row EVEN WITH a real subscription id — the dead-sub case", () => {
    // One Creator Catalyst row stores a `sub_...` that no longer exists in
    // Stripe. Testing expiry BEFORE the subscription id is what stops a
    // cancellation being attempted against a subscription Stripe has lost.
    expect(
      outcome(user({ stripeSubscriptionId: "sub_dead", planExpiresAt: PAST })),
    ).toBe("routedExpiredToDecide");
  });

  it("routes FREE to decide and never calls Stripe for it", () => {
    expect(outcome(user({ plan: "FREE" }))).toBe("routedFreeToDecide");
  });
});

describe("who is never touched", () => {
  it("leaves ADMIN alone, subscription or not", () => {
    expect(outcome(user({ plan: "ADMIN" }))).toBe("skipAdmin");
    expect(outcome(user({ plan: "ADMIN", stripeSubscriptionId: "sub_x" }))).toBe(
      "skipAdmin",
    );
    // An ADMIN with a past expiry is still never walled and never cancelled.
    expect(outcome(user({ plan: "ADMIN", planExpiresAt: PAST }))).toBe("skipAdmin");
  });

  it("leaves a coaching seat alone — it is a role, not a subscription", () => {
    expect(
      outcome(user({ isCoachingAccount: true, stripeSubscriptionId: "sub_y" })),
    ).toBe("skipCoaching");
  });

  it("⚠️ leaves the 16 comped sentinel accounts on their paid plan", () => {
    expect(outcome(user({ stripeSubscriptionId: "admin-override" }))).toBe(
      "skipCompedSentinel",
    );
    expect(outcome(user({ stripeSubscriptionId: "dual-account-max" }))).toBe(
      "skipCompedSentinel",
    );
  });

  it("keeps a comped sentinel comped even when an operator set a future expiry", () => {
    // The sentinel test runs BEFORE the pending-expiry test precisely so a
    // comp can never be reclassified by a date somebody typed.
    expect(
      outcome(user({ stripeSubscriptionId: "admin-override", planExpiresAt: FUTURE })),
    ).toBe("skipCompedSentinel");
  });

  it("leaves the trial cohort — stored MAX with no subscription — alone", () => {
    expect(outcome(user({ plan: "MAX", stripeSubscriptionId: null }))).toBe(
      "skipNoSubscription",
    );
  });

  it("leaves a row that is already LITE alone", () => {
    expect(outcome(user({ plan: "LITE", stripeSubscriptionId: "sub_z" }))).toBe(
      "alreadyLite",
    );
  });

  it("leaves a subscriber who ALREADY cancelled themselves alone", () => {
    // A future `planExpiresAt` on a real subscription means Stripe already
    // holds a `cancel_at`. Nothing to do, and re-scheduling could only churn.
    expect(
      outcome(user({ stripeSubscriptionId: "sub_c", planExpiresAt: FUTURE })),
    ).toBe("alreadyScheduled");
  });
});

describe("a dry run calls Stripe zero times", () => {
  it("classifies without scheduling anything", async () => {
    const rows = [user({ id: "p", stripeSubscriptionId: "sub_a" })];
    const stripe = fakeStripe().link("p", "sub_a");
    const report = await runMergeDaySweep({
      users: rows,
      stripe,
      db: refusingDb,
      cancel: false,
      now: NOW,
    });
    expect(report.cancelAtPeriodEnd).toEqual(["p"]);
    expect(stripe.calls).toEqual([]);
    expect(stripe.scheduled.size).toBe(0);
  });
});

describe("⚠️ an unverified cancellation is reported, never assumed", () => {
  it("reports a subscription Stripe did not confirm as still billing", async () => {
    const rows = [user({ id: "p", stripeSubscriptionId: "sub_a" })];
    // `cancelStripeSubscription` swallows Stripe errors, so the call
    // "succeeding" proves nothing. This is the fake for that case: the call
    // lands, the schedule does not.
    const stripe = fakeStripe(); // no link → nothing ever becomes scheduled
    const report = await runMergeDaySweep({
      users: rows,
      stripe,
      db: refusingDb,
      cancel: true,
      now: NOW,
    });
    expect(report.cancelUnverified).toEqual(["p"]);
    expect(report.cancelAtPeriodEnd).toEqual([]);
  });
});

describe("⚠️ RUNNING IT TWICE CHANGES NOTHING THE SECOND TIME", () => {
  it("schedules on the first run and is a complete no-op on the second", async () => {
    const rows: MergeDaySweepUser[] = [
      user({ id: "payer", plan: "MAX", stripeSubscriptionId: "sub_a" }),
      user({ id: "free", plan: "FREE" }),
      user({ id: "admin", plan: "ADMIN" }),
      user({ id: "trial", plan: "MAX" }),
      user({ id: "comped", plan: "PRO", stripeSubscriptionId: "admin-override" }),
    ];
    const stripe = fakeStripe().link("payer", "sub_a");

    const first = await runMergeDaySweep({ users: rows, stripe, db: refusingDb, cancel: true, now: NOW });
    expect(first.cancelAtPeriodEnd).toEqual(["payer"]);
    expect(stripe.calls).toEqual(["payer"]);
    // Nobody else was called, on either run.
    expect(first.skipAdmin).toEqual(["admin"]);
    expect(first.routedFreeToDecide).toEqual(["free"]);
    expect(first.skipNoSubscription).toEqual(["trial"]);
    expect(first.skipCompedSentinel).toEqual(["comped"]);

    // Re-read the world as it now is — which is what a second invocation does.
    // The webhook (`customer.subscription.updated` -> `activatePro`) has since
    // written `planExpiresAt` from Stripe's `cancel_at`.
    const afterWebhook = rows.map((r) =>
      r.id === "payer" ? { ...r, planExpiresAt: FUTURE } : r,
    );
    const second = await runMergeDaySweep({
      users: afterWebhook,
      stripe,
      db: refusingDb,
      cancel: true,
      now: NOW,
    });
    expect(second.cancelAtPeriodEnd).toEqual([]);
    expect(second.cancelUnverified).toEqual([]);
    expect(second.alreadyScheduled).toEqual(["payer"]);
    // ⚠️ THE POINT: Stripe was not called a second time.
    expect(stripe.calls).toEqual(["payer"]);
  });

  it("is still a no-op if the webhook never landed and the DB looks unchanged", async () => {
    // The belt-and-braces half: even with a stale row that still reads
    // "unscheduled", re-scheduling an already-scheduled subscription is
    // idempotent in Stripe, so the report is identical and nothing moves.
    const rows = [user({ id: "payer", stripeSubscriptionId: "sub_a" })];
    const stripe = fakeStripe().link("payer", "sub_a");

    const first = await runMergeDaySweep({ users: rows, stripe, db: refusingDb, cancel: true, now: NOW });
    const second = await runMergeDaySweep({ users: rows, stripe, db: refusingDb, cancel: true, now: NOW });
    expect(second).toEqual(first);
    expect(stripe.scheduled).toEqual(new Set(["sub_a"]));
  });
});

/**
 * ═══ THE 9 ORPHANS ═════════════════════════════════════════════════════════
 *
 * Owner, 2026-08-31: *"For the non-accounts holding the free plan, just put
 * them on the decide screen. I've already told you this"*.
 *
 * These pin the PREDICATE, not the count, because the count is a production
 * fact and this file has no database. The predicate is what has to be exactly
 * right: it sits between 16 comped accounts and 113 trial accounts, and both
 * neighbours are the same coarse shape ("PRO/MAX, not obviously subscribed").
 * Measured on the local V2 database, 2026-08-31: 178 PRO/MAX non-coaching rows
 * = 16 sentinel + 122 with no subscription, and that 122 splits 113 trial + 9
 * orphan on exactly this predicate.
 */
describe("orphan paid plans — nothing bills them and no rule reaches them", () => {
  const orphan = (over: Partial<MergeDaySweepUser> = {}) =>
    user({ trialEndsAt: null, stripeSubscriptionId: null, planExpiresAt: null, ...over });

  it("is an orphan only with NO subscription, NO trial marker and NO expiry", () => {
    expect(isMergeDayOrphan(orphan({ plan: "MAX" }))).toBe(true);
    expect(isMergeDayOrphan(orphan({ plan: "PRO" }))).toBe(true);
  });

  it("⛔ a comped sentinel is NEVER an orphan — 16 accounts depend on this", () => {
    for (const sentinel of ["admin-override", "dual-account-max"]) {
      const comped = orphan({ stripeSubscriptionId: sentinel });
      expect(isMergeDayOrphan(comped)).toBe(false);
      expect(outcome(comped)).toBe("skipCompedSentinel");
    }
  });

  it("⛔ the trial cohort is NEVER an orphan — the marker is the separator", () => {
    const trial = orphan({ trialEndsAt: new Date("2026-09-01T00:00:00.000Z") });
    expect(isMergeDayOrphan(trial)).toBe(false);
    expect(outcome(trial)).toBe("skipNoSubscription");
  });

  it("a row that already has an expiry is not an orphan — it is already routed", () => {
    expect(isMergeDayOrphan(orphan({ planExpiresAt: PAST }))).toBe(false);
    expect(isMergeDayOrphan(orphan({ planExpiresAt: FUTURE }))).toBe(false);
    expect(outcome(orphan({ planExpiresAt: PAST }))).toBe("routedExpiredToDecide");
  });

  it("a real subscription is not an orphan, live or dead", () => {
    expect(isMergeDayOrphan(orphan({ stripeSubscriptionId: "sub_1" }))).toBe(false);
  });

  it("ADMIN, coaching, LITE and FREE are resolved before the orphan test", () => {
    expect(outcome(orphan({ plan: "ADMIN" }))).toBe("skipAdmin");
    expect(outcome(orphan({ isCoachingAccount: true }))).toBe("skipCoaching");
    expect(outcome(orphan({ plan: "LITE" }))).toBe("alreadyLite");
    expect(outcome(orphan({ plan: "FREE" }))).toBe("routedFreeToDecide");
  });

  it("routes them to decide by expiring NOW — and never touches `plan`", async () => {
    const rows = [
      orphan({ id: "orphanMax", plan: "MAX" }),
      orphan({ id: "orphanPro", plan: "PRO" }),
      user({ id: "trial" }),
      orphan({ id: "comped", stripeSubscriptionId: "admin-override" }),
    ];
    const db = fakeDb();
    const report = await runMergeDaySweep({
      users: rows,
      stripe: fakeStripe(),
      db,
      cancel: true,
      now: NOW,
    });

    expect(report.routedOrphanToDecide).toEqual(["orphanMax", "orphanPro"]);
    expect(report.skipNoSubscription).toEqual(["trial"]);
    expect(report.skipCompedSentinel).toEqual(["comped"]);
    expect(db.writes).toEqual([
      { userId: "orphanMax", at: NOW },
      { userId: "orphanPro", at: NOW },
    ]);
    // ⛔ NOT DELETED, NOT DOWNGRADED. They keep the plan they hold and choose.
    expect(rows.map((r) => r.plan)).toEqual(["MAX", "PRO", "MAX", "MAX"]);
  });

  it("a DRY RUN reports them and writes nothing", async () => {
    const report = await runMergeDaySweep({
      users: [orphan({ id: "orphanMax" })],
      stripe: fakeStripe(),
      // Throws if touched — a dry run reaching the database is the failure.
      db: refusingDb,
      cancel: false,
      now: NOW,
    });
    expect(report.routedOrphanToDecide).toEqual(["orphanMax"]);
  });

  it("⚠️ A SECOND RUN IS A NO-OP — the write makes them stop being orphans", async () => {
    const before = [orphan({ id: "orphanMax" })];
    const db = fakeDb();
    const first = await runMergeDaySweep({
      users: before,
      stripe: fakeStripe(),
      db,
      cancel: true,
      now: NOW,
    });
    expect(first.routedOrphanToDecide).toEqual(["orphanMax"]);

    // The state the first run left behind: `planExpiresAt` set to that run's
    // `now`, which is in the past by the time anybody runs it again.
    const after = [orphan({ id: "orphanMax", planExpiresAt: NOW })];
    const second = await runMergeDaySweep({
      users: after,
      stripe: fakeStripe(),
      db,
      cancel: true,
      now: new Date(NOW.getTime() + 60_000),
    });
    expect(second.routedOrphanToDecide).toEqual([]);
    expect(second.routedExpiredToDecide).toEqual(["orphanMax"]);
    // One write, total, across both runs.
    expect(db.writes).toHaveLength(1);
  });
});
