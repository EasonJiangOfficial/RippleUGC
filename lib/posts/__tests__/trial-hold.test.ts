/**
 * THE TRIAL BOUNDARY — both owner rulings of 2026-09-06, driven with an
 * injected clock.
 *
 *   (A) *"for the trial ending the posts that are leftover when the trial ends
 *        shuoldnt go up and should be paused"*
 *   (B) *"for boosted posting it should know if a person is scheudlign a post
 *        outside of their trial period and prevent them from doing that"*
 *
 * Both are `unpaidTrialOverAt` asked at a different instant, so this file
 * drives THE SAME predicate at `now` and at a proposed `scheduledAt` and pins
 * that they cannot disagree at the boundary.
 *
 * ── docs/METHOD.md §1.5, THE CLOCK, is the section that applies here ───────
 * There is no transaction, no second writer and no marker-then-effect pair in
 * this module: it is a PURE predicate plus a Prisma `where` fragment, so §1.1
 * (two at once), §1.2 (death between steps), §1.3 (retry), §1.4 (read outside
 * the transaction) and §1.6 (the row changed under you) are all answered
 * STRUCTURALLY rather than by a guard — the hold writes NOTHING, so there is
 * no state for a race to corrupt, nothing to half-apply on a crash, nothing to
 * double-apply on a retry, and no assumed row state for an update to be
 * conditional on. That is the main argument for a derived hold over a written
 * one and it is asserted below ("writes nothing").
 *
 * §1.4 does have one real edge and it is covered: the sweep reads the boundary
 * in SQL while the worker re-reads it in TypeScript one round trip later. The
 * two must be the same rule, which is what `notTrialLapsedWhere` and the
 * agreement test exist for.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import {
  trialLapsedHoldReason,
  notTrialLapsedWhere,
  TRIAL_LAPSED_HOLD_REASON,
  type TrialHoldRow,
} from "@/lib/posts/trial-hold";
import {
  unpaidTrialOverAt,
  isTrialFunded,
  isTrialOver,
  boostedBeyondTrialReason,
  type TrialFundedUser,
} from "@/lib/trial-gate";

/** A fixed, arbitrary instant. Nothing here reads the wall clock. */
const NOW = new Date("2026-09-06T12:00:00.000Z");
const ms = (d: Date, delta: number) => new Date(d.getTime() + delta);

function trialUser(over: Partial<TrialFundedUser> = {}): TrialFundedUser {
  return {
    plan: "MAX",
    stripeSubscriptionId: null,
    trialEndsAt: ms(NOW, 24 * 3600_000), // one day left
    ...over,
  };
}

describe("unpaidTrialOverAt — who is on Ripple's money, as of an instant", () => {
  it("a live trial is not over", () => {
    expect(unpaidTrialOverAt(trialUser(), NOW)).toBe(false);
  });

  it("a lapsed unpaid trial IS over — ruling (A)'s whole population", () => {
    const lapsed = trialUser({ trialEndsAt: ms(NOW, -24 * 3600_000) });
    expect(unpaidTrialOverAt(lapsed, NOW)).toBe(true);
  });

  it("a real ADMIN role is never held by stale trial fields", () => {
    const admin = trialUser({
      adminRole: "ADMIN",
      plan: "LITE",
      trialEndsAt: ms(NOW, -24 * 3600_000),
    });
    expect(unpaidTrialOverAt(admin, NOW)).toBe(false);
    expect(trialLapsedHoldReason({ user: admin }, NOW)).toBeNull();
  });

  it.each([
    ["a real Stripe subscriber", { stripeSubscriptionId: "sub_live" }],
    ["an operator-comped account", { stripeSubscriptionId: "admin-override" }],
    ["a dual-account MAX seat", { stripeSubscriptionId: "dual-account-max" }],
    ["an ADMIN row carrying a stale trial date", { plan: "ADMIN" }],
    ["an account that never had a trial", { trialEndsAt: null }],
  ])(
    "%s is NEVER over, even with trialEndsAt long past",
    (_label, over: Partial<TrialFundedUser>) => {
      const u = trialUser({ trialEndsAt: ms(NOW, -365 * 86_400_000), ...over });
      expect(unpaidTrialOverAt(u, NOW)).toBe(false);
    },
  );

  it("is the exact complement of isTrialFunded over the trial population", () => {
    // The two functions share three short-circuits and invert the fourth. Any
    // future edit that drifts them apart fails here rather than in production.
    for (const delta of [-86_400_000, -1, 0, 1, 86_400_000]) {
      const u = trialUser({ trialEndsAt: ms(NOW, delta) });
      expect(unpaidTrialOverAt(u, NOW)).toBe(!isTrialFunded(u, NOW));
    }
  });

  it("spells the rule through isTrialOver and does not re-derive it", () => {
    for (const delta of [-1, 0, 1]) {
      const u = trialUser({ trialEndsAt: ms(NOW, delta) });
      expect(unpaidTrialOverAt(u, NOW)).toBe(isTrialOver(u, NOW));
    }
  });
});

describe("THE CLOCK (docs/METHOD.md §1.5)", () => {
  const at = ms(NOW, 3 * 86_400_000); // the trial ends in three days
  const u = trialUser({ trialEndsAt: at });

  it("THE BOUNDARY: the ending instant itself is OVER, not the last moment in", () => {
    // `isTrialOver` is `trialEndsAt <= now`, so t === trialEndsAt is over. If
    // this ever flips to `<`, the schedule gate and the publish gate disagree
    // about one instant — a slot that can be booked and then refused.
    expect(unpaidTrialOverAt(u, ms(at, -1))).toBe(false);
    expect(unpaidTrialOverAt(u, at)).toBe(true);
    expect(unpaidTrialOverAt(u, ms(at, 1))).toBe(true);
  });

  it("THE TWO RULINGS AGREE AT THE BOUNDARY: a bookable slot never pauses", () => {
    // Ruling (B) accepts `scheduledAt` ⇒ ruling (A) must not pause at that
    // same instant. This is the property the shared spelling buys, and it is
    // the one a two-comparison implementation would break.
    for (const delta of [-2, -1, 0, 1, 2, 86_400_000, -86_400_000]) {
      const slot = ms(at, delta);
      const refusedAtScheduleTime = unpaidTrialOverAt(u, slot);
      const pausedWhenItFires = trialLapsedHoldReason({ user: u }, slot) !== null;
      expect(pausedWhenItFires).toBe(refusedAtScheduleTime);
    }
  });

  it("ALREADY-PAST: a slot behind us is judged, not special-cased", () => {
    expect(unpaidTrialOverAt(u, ms(NOW, -86_400_000))).toBe(false); // still trialing then
    const lapsed = trialUser({ trialEndsAt: ms(NOW, -10 * 86_400_000) });
    expect(unpaidTrialOverAt(lapsed, ms(NOW, -86_400_000))).toBe(true);
  });

  it("TIMEZONE / DST: the answer is an instant comparison, so no zone can move it", () => {
    // 2026-11-01T05:30Z is inside America/New_York's DST fall-back hour, where
    // 01:30 local happens twice. A rule that rounded to a local day would give
    // two answers here. An instant comparison gives one.
    const dstEnd = new Date("2026-11-01T05:30:00.000Z");
    const dstUser = trialUser({ trialEndsAt: dstEnd });
    expect(unpaidTrialOverAt(dstUser, ms(dstEnd, -1))).toBe(false);
    expect(unpaidTrialOverAt(dstUser, dstEnd)).toBe(true);

    // And the same two Date objects expressed from a different construction
    // path (epoch ms vs ISO string) are the same instant, so the verdict holds.
    expect(
      unpaidTrialOverAt(
        { ...dstUser, trialEndsAt: new Date(dstEnd.getTime()) },
        new Date(dstEnd.getTime()),
      ),
    ).toBe(true);
  });

  it("MONTH-END: a trial ending 23:59:59.999 on the 31st is not off by a day", () => {
    const eom = new Date("2026-08-31T23:59:59.999Z");
    const u2 = trialUser({ trialEndsAt: eom });
    expect(unpaidTrialOverAt(u2, ms(eom, -1))).toBe(false);
    expect(unpaidTrialOverAt(u2, eom)).toBe(true);
  });
});

describe("trialLapsedHoldReason — ruling (A), the publish-time pause", () => {
  it("holds a lapsed unpaid trial with the creator-facing sentence", () => {
    const row: TrialHoldRow = {
      user: trialUser({ trialEndsAt: ms(NOW, -1) }),
    };
    expect(trialLapsedHoldReason(row, NOW)).toBe(TRIAL_LAPSED_HOLD_REASON);
  });

  it("does not hold a live trial, a subscriber, an ADMIN, or a no-trial seat", () => {
    expect(trialLapsedHoldReason({ user: trialUser() }, NOW)).toBeNull();
    expect(
      trialLapsedHoldReason(
        { user: trialUser({ trialEndsAt: ms(NOW, -1), stripeSubscriptionId: "sub_x" }) },
        NOW,
      ),
    ).toBeNull();
    expect(
      trialLapsedHoldReason(
        { user: trialUser({ trialEndsAt: ms(NOW, -1), plan: "ADMIN" }) },
        NOW,
      ),
    ).toBeNull();
    expect(
      trialLapsedHoldReason({ user: trialUser({ trialEndsAt: null }) }, NOW),
    ).toBeNull();
  });

  it("FAILS CLOSED on a missing owner join — the opposite of EditorHoldRow", () => {
    // A wrong answer here publishes a post on Ripple's money, so a caller that
    // forgot the join must be refused, never waved through.
    expect(trialLapsedHoldReason({ user: null }, NOW)).toBe(
      TRIAL_LAPSED_HOLD_REASON,
    );
  });

  it("RESUMES with no backfill: subscribing alone clears the hold", () => {
    const lapsed = trialUser({ trialEndsAt: ms(NOW, -30 * 86_400_000) });
    expect(trialLapsedHoldReason({ user: lapsed }, NOW)).not.toBeNull();
    // The single write `syncPlanFromStripe` makes. Nothing else changes, and
    // nothing had to remember which posts were paused.
    const paid = { ...lapsed, stripeSubscriptionId: "sub_new" };
    expect(trialLapsedHoldReason({ user: paid }, NOW)).toBeNull();
  });

  it("WRITES NOTHING — the pause is derived, so no race can corrupt it", () => {
    // Freezing the inputs proves the predicate mutates neither the row nor the
    // user. This is why METHOD §1.1-§1.4 and §1.6 need no guard here.
    const user = Object.freeze(trialUser({ trialEndsAt: ms(NOW, -1) }));
    const row = Object.freeze({ user }) as TrialHoldRow;
    expect(() => trialLapsedHoldReason(row, NOW)).not.toThrow();
    expect(trialLapsedHoldReason(row, NOW)).toBe(TRIAL_LAPSED_HOLD_REASON);
    expect(row.user).toBe(user);
  });

  it("the copy never promises the post will publish at its scheduled time", () => {
    // That clause is false the moment the slot has passed, which is the common
    // case for this hold. It must name the plan and say nothing is lost.
    expect(TRIAL_LAPSED_HOLD_REASON).toMatch(/Paused/);
    expect(TRIAL_LAPSED_HOLD_REASON).toMatch(/Nothing is lost/);
    expect(TRIAL_LAPSED_HOLD_REASON).toMatch(/Choose a plan/);
    expect(TRIAL_LAPSED_HOLD_REASON).not.toMatch(/cancel/i);
    expect(TRIAL_LAPSED_HOLD_REASON).not.toMatch(/deleted|removed/i);
  });
});

describe("notTrialLapsedWhere — the SQL must be the same rule as the TypeScript", () => {
  it("is the four short-circuits of unpaidTrialOverAt, negated, in order", () => {
    const w = notTrialLapsedWhere(NOW);
    expect(w).toEqual({
      user: {
        OR: [
          { stripeSubscriptionId: { not: null } },
          { adminRole: "ADMIN" },
          { plan: "ADMIN" },
          { trialEndsAt: null },
          // `gt`, not `gte`: the exact negation of `trialEndsAt <= now`. A
          // `gte` here would leave the ending instant itself in the sweep,
          // where the worker would pause it — the re-enqueue loop this
          // fragment exists to prevent.
          { trialEndsAt: { gt: NOW } },
        ],
      },
    });
  });

  it("its arms match the predicate row for row, boundary included", () => {
    // Evaluate the `where` by hand against the same users the predicate sees.
    const matchesWhere = (u: TrialFundedUser, now: Date) =>
      u.stripeSubscriptionId !== null ||
      u.adminRole === "ADMIN" ||
      u.plan === "ADMIN" ||
      u.trialEndsAt === null ||
      u.trialEndsAt.getTime() > now.getTime();

    const cases: TrialFundedUser[] = [
      trialUser(),
      trialUser({ trialEndsAt: ms(NOW, -1) }),
      trialUser({ trialEndsAt: NOW }),
      trialUser({ trialEndsAt: ms(NOW, 1) }),
      trialUser({ trialEndsAt: null }),
      trialUser({ plan: "ADMIN", trialEndsAt: ms(NOW, -1) }),
      trialUser({ adminRole: "ADMIN", plan: "LITE", trialEndsAt: ms(NOW, -1) }),
      trialUser({ stripeSubscriptionId: "sub_x", trialEndsAt: ms(NOW, -1) }),
    ];
    for (const u of cases) {
      // "the sweep keeps this row" must equal "the worker would not pause it".
      expect(matchesWhere(u, NOW)).toBe(!unpaidTrialOverAt(u, NOW));
    }
  });

  it("takes the caller's clock, so two calls at different instants differ", () => {
    const a = notTrialLapsedWhere(NOW);
    const b = notTrialLapsedWhere(ms(NOW, 1000));
    expect(a).not.toEqual(b);
  });
});

describe("THE SEAM (docs/METHOD.md §3) — the guard is where it has to be", () => {
  const read = (p: string) =>
    readFileSync(path.resolve(process.cwd(), p), "utf8");

  it("the publish worker holds BEFORE the atomic SCHEDULED → PUBLISHING claim", () => {
    const src = read("worker/index.ts");
    const holdAt = src.indexOf("trialLapsedHoldReason(post");
    expect(holdAt).toBeGreaterThan(-1);
    // The claim is the `updateMany` that moves the row to PUBLISHING. Holding
    // after it would leave the row stuck in PUBLISHING with nothing published —
    // strictly worse than the bug.
    const claimAt = src.indexOf('status: "PUBLISHING"', holdAt);
    expect(claimAt).toBeGreaterThan(holdAt);
  });

  it("it returns without touching the row, and logs the reason for the creator", () => {
    const src = read("worker/index.ts");
    const at = src.indexOf("const trialHold = trialLapsedHoldReason(post");
    const block = src.slice(at, at + 900);
    expect(block).toMatch(/prisma\.postLog\s*\n?\s*\.create/); // never silent
    expect(block).toMatch(/return;/);
    // No status write inside the guard: the row stays SCHEDULED.
    expect(block).not.toMatch(/scheduledPost\.update/);
    expect(block).not.toMatch(/CANCELLED|FAILED/);
  });

  it("it sits ABOVE the editor hold, whose sentences would otherwise lie", () => {
    const src = read("worker/index.ts");
    expect(src.indexOf("trialLapsedHoldReason(post")).toBeLessThan(
      src.indexOf("editorHoldReason(post)"),
    );
  });

  it("the overdue sweep excludes paused rows, so the hold cannot loop", () => {
    // Without this the sweep re-enqueues every paused post on every tick and
    // the worker pauses it again, writing a WARN PostLog each round trip.
    const src = read("lib/posts/recover-scheduled.ts");
    expect(src).toContain("notTrialLapsedWhere(new Date(now))");
  });

  it("both boosted doors carry ruling (B), not just the create one", () => {
    // The sibling-door bug shape: closing POST and leaving PATCH open lets a
    // creator book inside the trial and then drag the post past it.
    for (const f of ["app/api/posts/route.ts", "app/api/posts/[id]/route.ts"]) {
      expect(read(f)).toContain("BOOSTED_BEYOND_TRIAL_CODE");
    }
  });

  it("the PATCH gate judges `judgedDate`, so the bare rail-flip is covered", () => {
    // A PATCH of `premiumRail: true` with NO scheduledAt moves an existing time
    // onto the boosted rail. `judgedDate` is the variable that already accounts
    // for that; `newDate` alone would miss it.
    const src = read("app/api/posts/[id]/route.ts");
    expect(src).toContain("unpaidTrialOverAt(scheduleOwner, judgedDate)");
  });

  it("both refusals precede every write and every charge on their route", () => {
    const post = read("app/api/posts/route.ts");
    expect(post.indexOf("BOOSTED_BEYOND_TRIAL_CODE,")).toBeLessThan(
      post.indexOf("createScheduledPost(tx, scheduledDate)"),
    );
    const patch = read("app/api/posts/[id]/route.ts");
    expect(patch.indexOf("unpaidTrialOverAt(scheduleOwner, judgedDate)")).toBeLessThan(
      patch.indexOf("const casData = {"),
    );
  });
});

describe("boostedBeyondTrialReason — ruling (B)'s copy", () => {
  it("names BOTH exits and does not claim the trial has already ended", () => {
    const s = boostedBeyondTrialReason();
    // The common case is a LIVE trial and a slot booked past it.
    expect(s).not.toMatch(/has ended|trial is over/i);
    expect(s).toMatch(/inside your trial/i); // exit 1: move it
    expect(s).toMatch(/choose a plan/i); // exit 2: pay
  });

  it("names no date — the route sends the instant instead", () => {
    // Rendering a date server-side needs a zone this app does not have. See
    // `unpaidTrialOverAt`'s timezone note.
    expect(boostedBeyondTrialReason()).not.toMatch(/\d{4}|\d{1,2}(st|nd|rd|th)/);
  });
});
