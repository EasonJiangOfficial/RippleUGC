/**
 * The Creator Catalyst wind-down (scripts/creator-catalyst-winddown.mts).
 *
 * This one affects 50-odd real people's billing, so the properties pinned here
 * are the ones whose failure costs money or access:
 *
 *   1. A DRY RUN WRITES NOTHING. It is the default mode, so if it can write,
 *      the script is a loaded gun that fires when you look at it.
 *   2. THE COUPON IS NEVER TOUCHED. The 100% coupon is the only reason these
 *      renewals are $0.00; removing one would charge $49. The Stripe update is
 *      asserted field by field, not just "was called".
 *   3. A SECOND RUN IS A NO-OP, and a re-run after a PARTIAL failure finishes
 *      the job rather than skipping it.
 *   4. THE SENTINEL IS NEVER SENT TO STRIPE. Five of these rows store the
 *      literal string `admin-override` in `stripeSubscriptionId`; handing that
 *      to the API is an error, not a lookup.
 *   5. FREE, ADMIN and coaching accounts are left completely alone.
 */
import { describe, it, expect, vi } from "vitest";

import { COMMUNITY_FUNDING_ENDS_AT } from "@/lib/plan-expiry";
import {
  runWindDown,
  type WindDownMember,
} from "@/scripts/creator-catalyst-winddown.mjs";

const CUTOFF = COMMUNITY_FUNDING_ENDS_AT;
const CUTOFF_UNIX = Math.floor(CUTOFF.getTime() / 1000);

/** A Stripe double that knows about exactly the subscriptions it is given. */
function fakeStripe(subs: Record<string, { status: string; cancel_at: number | null }>) {
  // Typed parameters so `mock.calls` is a real tuple: the coupon assertion
  // below inspects the payload, and an untyped spy would make it `any`.
  const update = vi.fn(async (_id: string, _params: { cancel_at: number }) => ({}));
  const retrieve = vi.fn(async (id: string) => {
    const s = subs[id];
    if (!s) {
      // The real shape of Stripe's 404, which the script classifies as
      // "no Stripe object" rather than as a failure.
      const err = Object.assign(new Error(`No such subscription: ${id}`), {
        type: "StripeInvalidRequestError",
        code: "resource_missing",
      });
      throw err;
    }
    return s;
  });
  return { subscriptions: { retrieve, update } };
}

function fakeDb() {
  const updateMany = vi.fn(async () => ({ count: 1 }));
  return { db: { user: { updateMany } }, updateMany };
}

function member(over: Partial<WindDownMember> & { id: string }): WindDownMember {
  return {
    plan: "MAX",
    isCoachingAccount: false,
    stripeSubscriptionId: null,
    planExpiresAt: null,
    ...over,
  };
}

/** One of each population, so every test sees the real mix. */
const ROSTER: WindDownMember[] = [
  member({ id: "u_live", stripeSubscriptionId: "sub_live" }),
  member({ id: "u_comped" }),
  member({ id: "u_sentinel", stripeSubscriptionId: "admin-override" }),
  member({ id: "u_stale", stripeSubscriptionId: "sub_gone" }),
  member({ id: "u_free", plan: "FREE" }),
  member({ id: "u_admin", plan: "ADMIN" }),
  member({ id: "u_coach", isCoachingAccount: true }),
];

const LIVE_SUBS = { sub_live: { status: "active", cancel_at: null } };

describe("the dry run is genuinely read-only", () => {
  it("writes nothing to Stripe and nothing to the database", async () => {
    const stripe = fakeStripe(LIVE_SUBS);
    const { db, updateMany } = fakeDb();

    const report = await runWindDown({
      members: ROSTER,
      stripe,
      db,
      execute: false,
      cutoff: CUTOFF,
    });

    // THE ASSERTION THIS FILE EXISTS FOR.
    expect(stripe.subscriptions.update).not.toHaveBeenCalled();
    expect(updateMany).not.toHaveBeenCalled();

    // ...and it still classified everybody, so "no writes" is not "no work".
    expect(report.stripeCancelled).toHaveLength(1);
    expect(report.directExpiry).toHaveLength(3); // comped + sentinel + stale
    expect(report.failed).toHaveLength(0);
  });

  it("still READS Stripe, because classifying a subscription needs an answer", async () => {
    const stripe = fakeStripe(LIVE_SUBS);
    const { db } = fakeDb();
    await runWindDown({ members: ROSTER, stripe, db, execute: false, cutoff: CUTOFF });
    expect(stripe.subscriptions.retrieve).toHaveBeenCalledWith("sub_live");
  });
});

describe("the Stripe write is cancel_at and nothing else", () => {
  it("never sends a coupon, a discount, or an item change", async () => {
    const stripe = fakeStripe(LIVE_SUBS);
    const { db } = fakeDb();

    await runWindDown({ members: ROSTER, stripe, db, execute: true, cutoff: CUTOFF });

    expect(stripe.subscriptions.update).toHaveBeenCalledTimes(1);
    const [id, params] = stripe.subscriptions.update.mock.calls[0];
    expect(id).toBe("sub_live");
    // Field by field: the 100% coupon is the only reason these renewals are
    // $0.00, so the shape of this payload is a money assertion.
    expect(params).toEqual({ cancel_at: CUTOFF_UNIX });
    expect(Object.keys(params)).toEqual(["cancel_at"]);
  });

  it("never hands the admin-override sentinel to the Stripe API", async () => {
    const stripe = fakeStripe(LIVE_SUBS);
    const { db } = fakeDb();

    const report = await runWindDown({
      members: ROSTER,
      stripe,
      db,
      execute: true,
      cutoff: CUTOFF,
    });

    for (const call of stripe.subscriptions.retrieve.mock.calls) {
      expect(call[0]).not.toBe("admin-override");
    }
    for (const call of stripe.subscriptions.update.mock.calls) {
      expect(call[0]).not.toBe("admin-override");
    }
    // It is handled, just by the other lever.
    expect(report.directExpiry.join(" ")).toContain("u_sentinel");
  });
});

describe("a subscription id that no longer resolves is reported, not hidden", () => {
  it("lands in staleSubId AND still gets the direct expiry", async () => {
    const stripe = fakeStripe(LIVE_SUBS);
    const { db } = fakeDb();

    const report = await runWindDown({
      members: ROSTER,
      stripe,
      db,
      execute: true,
      cutoff: CUTOFF,
    });

    expect(report.staleSubId.join(" ")).toContain("u_stale");
    // Nothing was cancelled in Stripe for it, so it must not read as if it was.
    expect(report.stripeCancelled.join(" ")).not.toContain("u_stale");
    // But it is still walled, or the member would keep access forever.
    expect(report.directExpiry.join(" ")).toContain("u_stale");
  });

  it("a genuine Stripe error is a FAILURE, never silently a 'no subscription'", async () => {
    const stripe = fakeStripe(LIVE_SUBS);
    stripe.subscriptions.retrieve = vi.fn(async () => {
      throw Object.assign(new Error("connection reset"), { type: "StripeConnectionError" });
    });
    const { db, updateMany } = fakeDb();

    const report = await runWindDown({
      members: [member({ id: "u_live", stripeSubscriptionId: "sub_live" })],
      stripe,
      db,
      execute: true,
      cutoff: CUTOFF,
    });

    expect(report.failed).toHaveLength(1);
    expect(report.directExpiry).toHaveLength(0);
    expect(updateMany).not.toHaveBeenCalled();
  });
});

describe("running it twice is a no-op", () => {
  /** The roster as it looks AFTER a complete first run. */
  const settled: WindDownMember[] = [
    member({ id: "u_live", stripeSubscriptionId: "sub_live", planExpiresAt: CUTOFF }),
    member({ id: "u_comped", planExpiresAt: CUTOFF }),
    member({
      id: "u_sentinel",
      stripeSubscriptionId: "admin-override",
      planExpiresAt: CUTOFF,
    }),
    member({ id: "u_free", plan: "FREE" }),
    member({ id: "u_admin", plan: "ADMIN" }),
  ];

  it("touches neither Stripe nor the database on the second pass", async () => {
    const stripe = fakeStripe({
      sub_live: { status: "active", cancel_at: CUTOFF_UNIX },
    });
    const { db, updateMany } = fakeDb();

    const report = await runWindDown({
      members: settled,
      stripe,
      db,
      execute: true,
      cutoff: CUTOFF,
    });

    expect(stripe.subscriptions.update).not.toHaveBeenCalled();
    expect(updateMany).not.toHaveBeenCalled();

    expect(report.stripeCancelled).toHaveLength(0);
    expect(report.directExpiry).toHaveLength(0);
    expect(report.stripeAlreadySet).toHaveLength(1);
    expect(report.directAlreadySet).toHaveLength(2);
  });

  it("a re-run after a PARTIAL failure finishes the job instead of skipping it", async () => {
    // Stripe was updated, then the process died before the row was written.
    const stripe = fakeStripe({
      sub_live: { status: "active", cancel_at: CUTOFF_UNIX },
    });
    const { db, updateMany } = fakeDb();

    const report = await runWindDown({
      members: [member({ id: "u_live", stripeSubscriptionId: "sub_live" })],
      stripe,
      db,
      execute: true,
      cutoff: CUTOFF,
    });

    expect(stripe.subscriptions.update).not.toHaveBeenCalled(); // already right
    expect(updateMany).toHaveBeenCalledTimes(1); // the catch-up
    expect(report.directExpiry.join(" ")).toContain("row catch-up");
  });
});

describe("the members who must be left alone", () => {
  it("skips FREE, ADMIN and coaching accounts entirely", async () => {
    const stripe = fakeStripe(LIVE_SUBS);
    const { db } = fakeDb();

    const report = await runWindDown({
      members: ROSTER,
      stripe,
      db,
      execute: true,
      cutoff: CUTOFF,
    });

    expect(report.skippedPlan).toEqual([
      "u_free (plan=FREE)",
      "u_admin (plan=ADMIN)",
    ]);
    expect(report.skippedCoaching).toEqual(["u_coach (plan=MAX)"]);

    // None of the three appears in any acting bucket.
    const acted = [
      ...report.stripeCancelled,
      ...report.directExpiry,
      ...report.staleSubId,
    ].join(" ");
    for (const id of ["u_free", "u_admin", "u_coach"]) {
      expect(acted).not.toContain(id);
    }
  });

  it("a FREE row holding a live subscription id is STILL skipped", async () => {
    // The skip is keyed on the plan, before the subscription is ever read, so a
    // FREE member cannot be dragged into Stripe by a stale column.
    const stripe = fakeStripe(LIVE_SUBS);
    const { db, updateMany } = fakeDb();

    await runWindDown({
      members: [member({ id: "u_free", plan: "FREE", stripeSubscriptionId: "sub_live" })],
      stripe,
      db,
      execute: true,
      cutoff: CUTOFF,
    });

    expect(stripe.subscriptions.retrieve).not.toHaveBeenCalled();
    expect(stripe.subscriptions.update).not.toHaveBeenCalled();
    expect(updateMany).not.toHaveBeenCalled();
  });
});

describe("⛔ a NULL planExpiresAt must still be written (the 2026-08-29 half-run)", () => {
  // WHAT HAPPENED: the where-clause was `{ id, planExpiresAt: { not: cutoff } }`.
  // `planExpiresAt` is NULLABLE and SQL's `NOT (NULL = x)` is UNKNOWN, so every
  // row that had never been set — exactly the population this script exists to
  // set — matched nothing. On production Stripe took all 24 `cancel_at` writes
  // and all 28 direct writes matched zero rows. `updateMany` returned a count
  // nobody read, so the run printed success while half the cohort kept MAX
  // forever and would never have seen the warning banner.
  //
  // These two cases pin the fix from both ends: the predicate must SELECT a
  // null row, and a zero-match must be LOUD rather than counted as done.

  it("selects a row whose planExpiresAt is null", async () => {
    const seen: unknown[] = [];
    const db = {
      user: {
        updateMany: async (args: { where: unknown }) => {
          seen.push(args.where);
          return { count: 1 };
        },
      },
    };
    await runWindDown({
      members: [{ id: "u_null", plan: "MAX", isCoachingAccount: false,
                  stripeSubscriptionId: null, planExpiresAt: null }],
      stripe: fakeStripe({}),
      db: db as never,
      execute: true,
      cutoff: CUTOFF,
    });

    expect(seen).toHaveLength(1);
    const where = JSON.stringify(seen[0]);
    // The null arm must be present. A bare `{"not":...}` is the bug.
    expect(where).toContain("planExpiresAt");
    expect(
      /"OR"\s*:/.test(where) || /"planExpiresAt"\s*:\s*null/.test(where),
      "the where-clause must have an explicit null arm, else a never-set row is skipped: " + where,
    ).toBe(true);
  });

  it("THROWS when the write matches nothing, instead of reporting success", async () => {
    // The silent count is what turned a half-run into a green run.
    const db = {
      user: { updateMany: async () => ({ count: 0 }) },
    };
    await expect(
      runWindDown({
        members: [{ id: "u_zero", plan: "MAX", isCoachingAccount: false,
                    stripeSubscriptionId: null, planExpiresAt: null }],
        stripe: fakeStripe({}),
        db: db as never,
        execute: true,
        cutoff: CUTOFF,
      }),
    ).rejects.toThrow(/matched no row/i);
  });
});
