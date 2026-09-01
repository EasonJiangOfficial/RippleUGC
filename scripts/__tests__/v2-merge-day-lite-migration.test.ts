/**
 * The merge-day LITE sweep — the owner's 2026-08-31 ruling, as assertions.
 *
 * These pin the two things that cost real money if they drift: WHO moves (a
 * genuinely-subscribed customer, and nobody else) and that a SECOND RUN IS A
 * NO-OP. The sweep moves paying customers between plans, so "safe to run twice"
 * is not a nicety — a re-run after a partial failure is the recovery path.
 */
import { describe, expect, it } from "vitest";

import {
  isRealStripeSubscriptionId,
  planLiteSweep,
  runLiteSweep,
  type LiteSweepDb,
  type LiteSweepUser,
} from "@/scripts/v2-merge-day-lite-migration.mjs";

const NOW = new Date("2026-09-20T00:00:00.000Z");
const PAST = new Date("2026-09-15T00:00:00.000Z");
const FUTURE = new Date("2026-10-15T00:00:00.000Z");

function user(over: Partial<LiteSweepUser> = {}): LiteSweepUser {
  return {
    id: "u1",
    email: "u1@example.com",
    plan: "MAX",
    isCoachingAccount: false,
    stripeSubscriptionId: null,
    planExpiresAt: null,
    stripePriceAmountCents: null,
    ...over,
  };
}

const outcome = (u: LiteSweepUser) => planLiteSweep([u], NOW)[0].outcome;

/**
 * An in-memory stand-in for the one Prisma call the sweep makes, honouring the
 * SAME predicate the real `updateMany` does — the WHERE still requires
 * PRO/MAX. That is what makes the idempotency test below meaningful rather
 * than a test of a fake that always succeeds.
 */
function fakeDb(rows: LiteSweepUser[]): LiteSweepDb & { readonly writes: number } {
  // A CLOSURE counter, not a field on the returned object: `this` inside
  // `updateMany` is the nested `user` object, so `this.writes` would silently
  // count on the wrong target and every write would look like zero.
  let writes = 0;
  return {
    get writes() {
      return writes;
    },
    user: {
      async updateMany({ where, data }) {
        const row = rows.find((r) => r.id === where.id);
        // Widened for the READ only: the fake's rows carry `plan` as a plain
        // string so a test can express a value the enum does not have. The
        // interface itself still speaks Prisma's `Plan[]`, which is what keeps
        // the real client assignable to it.
        const allowed = where.plan.in as readonly string[];
        if (!row || !allowed.includes(row.plan)) return { count: 0 };
        row.plan = data.plan;
        writes += 1;
        return { count: 1 };
      },
    },
  };
}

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

describe("who moves to LITE", () => {
  it("moves a still-subscribed PRO and a still-subscribed MAX", () => {
    expect(outcome(user({ plan: "MAX", stripeSubscriptionId: "sub_a" }))).toBe("move");
    expect(outcome(user({ plan: "PRO", stripeSubscriptionId: "sub_b" }))).toBe("move");
  });

  it("moves a subscriber who has cancelled at period end — their access is still live", () => {
    expect(
      outcome(user({ stripeSubscriptionId: "sub_c", planExpiresAt: FUTURE })),
    ).toBe("move");
  });
});

describe("who is routed to the decide screen instead", () => {
  it("routes an EXPIRED plan — the Creator Catalyst cohort — to decide, never to LITE", () => {
    // The wind-down writes `planExpiresAt`; once it passes, this row must
    // CHOOSE, which is the owner's ruling for that cohort.
    expect(outcome(user({ planExpiresAt: PAST }))).toBe("routedExpiredToDecide");
  });

  it("routes an expired row EVEN WITH a real subscription id — the dead-sub case", () => {
    // One Creator Catalyst row stores a `sub_...` that no longer exists in
    // Stripe. Testing expiry BEFORE the subscription id is what stops it being
    // read as "still subscribed" and swept to LITE.
    expect(
      outcome(user({ stripeSubscriptionId: "sub_dead", planExpiresAt: PAST })),
    ).toBe("routedExpiredToDecide");
  });

  it("routes FREE to decide and does not move it", () => {
    expect(outcome(user({ plan: "FREE" }))).toBe("routedFreeToDecide");
  });
});

describe("who is never touched", () => {
  it("leaves ADMIN alone, subscription or not", () => {
    expect(outcome(user({ plan: "ADMIN" }))).toBe("skipAdmin");
    expect(outcome(user({ plan: "ADMIN", stripeSubscriptionId: "sub_x" }))).toBe(
      "skipAdmin",
    );
    // An ADMIN with a past expiry is still never walled and never swept.
    expect(outcome(user({ plan: "ADMIN", planExpiresAt: PAST }))).toBe("skipAdmin");
  });

  it("leaves a coaching seat alone — it is a role, not a subscription", () => {
    expect(outcome(user({ isCoachingAccount: true, stripeSubscriptionId: "sub_y" }))).toBe(
      "skipCoaching",
    );
  });

  it("leaves a comped sentinel account on its paid plan", () => {
    expect(outcome(user({ stripeSubscriptionId: "admin-override" }))).toBe(
      "skipCompedSentinel",
    );
    expect(outcome(user({ stripeSubscriptionId: "dual-account-max" }))).toBe(
      "skipCompedSentinel",
    );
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
});

describe("a dry run writes nothing", () => {
  it("classifies without calling updateMany", async () => {
    const rows = [user({ id: "p", stripeSubscriptionId: "sub_a" })];
    const db = fakeDb(rows);
    const report = await runLiteSweep({ users: rows, db, execute: false, now: NOW });
    expect(report.move).toEqual(["p"]);
    expect(db.writes).toBe(0);
    expect(rows[0].plan).toBe("MAX");
  });
});

describe("⚠️ RUNNING IT TWICE CHANGES NOTHING THE SECOND TIME", () => {
  it("moves on the first run and is a complete no-op on the second", async () => {
    const rows: LiteSweepUser[] = [
      user({ id: "payer", plan: "MAX", stripeSubscriptionId: "sub_a" }),
      user({ id: "free", plan: "FREE" }),
      user({ id: "admin", plan: "ADMIN" }),
      user({ id: "trial", plan: "MAX" }),
    ];
    const db = fakeDb(rows);

    const first = await runLiteSweep({ users: rows, db, execute: true, now: NOW });
    expect(first.move).toEqual(["payer"]);
    expect(db.writes).toBe(1);
    expect(rows.find((r) => r.id === "payer")!.plan).toBe("LITE");
    // Nobody else was written, on either run.
    expect(first.skipAdmin).toEqual(["admin"]);
    expect(first.routedFreeToDecide).toEqual(["free"]);
    expect(first.skipNoSubscription).toEqual(["trial"]);

    // Re-read the world as it now is — which is what a second invocation does.
    const second = await runLiteSweep({ users: rows, db, execute: true, now: NOW });
    expect(second.move).toEqual([]);
    expect(second.moveNoop).toEqual([]);
    // The payer is now simply already LITE. No further write happened.
    expect(second.alreadyLite).toEqual(["payer"]);
    expect(db.writes).toBe(1);
  });

  it("reports a concurrent run's row as a no-op rather than a move", async () => {
    const rows = [user({ id: "p", stripeSubscriptionId: "sub_a" })];
    const db = fakeDb(rows);
    // Somebody else moved it between our read and our write.
    rows[0].plan = "LITE";
    const report = await runLiteSweep({
      // We still pass the STALE row we read, as the real script would.
      users: [user({ id: "p", stripeSubscriptionId: "sub_a" })],
      db,
      execute: true,
      now: NOW,
    });
    expect(report.move).toEqual([]);
    expect(report.moveNoop).toEqual(["p"]);
    expect(db.writes).toBe(0);
  });
});
