/**
 * Tests for the trial-end forced pricing decision gate (lib/trial-gate.ts).
 *
 * The rule: a user who has POSTED ALL FIVE of their free videos and has not yet
 * made a pricing decision must be gated to /pricing/decide. The trial is never
 * auto-downgraded — gating keys off the post budget + decision flag, not the
 * `plan` value (a spent trial keeps plan: "MAX").
 *
 * ⚠️ UPDATED FOR THE OWNER RULING (2026-08-15): *"for trial contradctions fix
 * them it should be 5 free psots"*. These cases used to fire on
 * `trialEndsAt <= now`. There is no clock; `trialEndsAt` is only the MARKER
 * that an account HAS a trial, so the fixtures that mean "the trial is over"
 * now carry a spent budget rather than only a past date.
 */
import { readFileSync } from "node:fs";
import { describe, it, expect } from "vitest";
import {
  isTrialFunded,
  needsFreePlanUpgrade,
  needsTrialDecision,
  TRIAL_FREE_EDITS,
  TRIAL_FREE_POSTS,
  type TrialGateUser,
} from "@/lib/trial-gate";

const NOW = new Date("2026-05-21T12:00:00Z");
const PAST = new Date("2026-05-14T12:00:00Z"); // a past MARKER, not an expiry
const FUTURE = new Date("2026-05-28T12:00:00Z"); // a future MARKER

/**
 * A spent trial budget: five settled posts, the shape EFFECTIVE_PLAN_SELECT
 * produces. ⚠️ SINCE THE OWNER RULING (2026-08-15) A PAST `trialEndsAt` NO
 * LONGER ENDS A TRIAL — the trial is five posted videos and `trialEndsAt` is
 * only the marker that one exists. Every fixture below that means "this trial
 * is over" therefore carries this, not just a past date.
 */
const SPENT = Array.from({ length: 5 }, (_, i) => ({
  createdAt: new Date(2026, 0, i + 1),
}));


function user(overrides: Partial<TrialGateUser> = {}): TrialGateUser {
  return {
    plan: "MAX",
    stripeSubscriptionId: null,
    trialEndsAt: PAST,
    trialDecisionMade: false,
    // ⛔ NO `trialPostsPublished: 0` DEFAULT. It is the PRE-COMPUTED form of the
    // budget and it SHORT-CIRCUITS `scheduledPosts` (see `budgetSpent`), so
    // baking a zero in here made every rows-based case below read "nothing
    // spent" and the gate never fire. Cases that want the pre-computed form
    // pass it explicitly; cases that want the real derivation pass rows.
    ...overrides,
  };
}

/** A trial whose `trialEndsAt` is in the future. Only the COUNT ever gates. */
function trialing(overrides: Partial<TrialGateUser> = {}): TrialGateUser {
  return user({ trialEndsAt: FUTURE, ...overrides });
}

describe("needsTrialDecision — gate fires", () => {
  it("gates a user who has posted all five free videos and has not decided (plan still MAX)", () => {
    expect(needsTrialDecision(user({ scheduledPosts: SPENT }), NOW)).toBe(true);
  });

  it("gates a spent-budget user even if their plan reads FREE", () => {
    // Defensive: keying off plan would miss this; the rule keys off the budget.
    expect(
      needsTrialDecision(user({ plan: "FREE", scheduledPosts: SPENT }), NOW),
    ).toBe(true);
  });

  it("gates on the FIFTH video, not the sixth", () => {
    expect(
      needsTrialDecision(user({ scheduledPosts: SPENT.slice(0, 4) }), NOW),
    ).toBe(false);
    expect(needsTrialDecision(user({ scheduledPosts: SPENT }), NOW)).toBe(true);
  });
});

describe("needsTrialDecision — gate does NOT fire", () => {
  it("does not gate a user whose trial is still active", () => {
    expect(needsTrialDecision(user({ trialEndsAt: FUTURE }), NOW)).toBe(false);
  });

  it("does not gate a user who has already made a decision", () => {
    expect(
      needsTrialDecision(user({ trialDecisionMade: true }), NOW),
    ).toBe(false);
  });

  it("does not gate a paying subscriber (real sub_ id)", () => {
    expect(
      needsTrialDecision(
        user({ stripeSubscriptionId: "sub_12345" }),
        NOW,
      ),
    ).toBe(false);
  });

  it("does not gate an admin-override account", () => {
    expect(
      needsTrialDecision(
        user({ stripeSubscriptionId: "admin-override" }),
        NOW,
      ),
    ).toBe(false);
  });

  it("does not gate an ADMIN-plan user", () => {
    expect(needsTrialDecision(user({ plan: "ADMIN" }), NOW)).toBe(false);
  });

  it("does not gate a user with no trial date at all", () => {
    expect(needsTrialDecision(user({ trialEndsAt: null }), NOW)).toBe(false);
  });

  it("never gates a coaching account (team-invite provisioned: FREE plan, no trial, no subscription)", () => {
    // lib/team/provision.ts creates coaching accounts with the FREE default
    // and NO trialEndsAt — this pins that such an account can never be
    // trial-gated, so a coach-only login always reaches the org workspace.
    const coachingAccount: TrialGateUser = {
      plan: "FREE",
      stripeSubscriptionId: null,
      trialEndsAt: null,
      trialDecisionMade: false,
    };
    expect(needsTrialDecision(coachingAccount, NOW)).toBe(false);
  });
});

describe("needsTrialDecision — the POST-COUNT trigger (5 free videos)", () => {
  it("the trial budget is 5 posts", () => {
    // Pinned: the credit grant is derived from this number, and the decide page
    // tells the creator they used "5". Changing it is a product decision.
    expect(TRIAL_FREE_POSTS).toBe(5);
  });

  it("does NOT gate at 4 posts — one video still free", () => {
    expect(needsTrialDecision(trialing({ trialPostsPublished: 4 }), NOW)).toBe(false);
  });

  it("GATES at exactly 5 posts — the budget is spent", () => {
    expect(needsTrialDecision(trialing({ trialPostsPublished: 5 }), NOW)).toBe(true);
  });

  it("GATES at 6 posts — the boundary is >=, not ===", () => {
    // A racing double-post can land the counter past the cap; `> 5` would let
    // such an account post free forever.
    expect(needsTrialDecision(trialing({ trialPostsPublished: 6 }), NOW)).toBe(true);
  });

  it("gates a trial whose trialEndsAt is still ahead once the 5 videos are used", () => {
    // The whole point of the usage trigger: the date is irrelevant.
    const u = trialing({ trialPostsPublished: TRIAL_FREE_POSTS });
    expect(u.trialEndsAt!.getTime()).toBeGreaterThan(NOW.getTime());
    expect(needsTrialDecision(u, NOW)).toBe(true);
  });

  it("treats an ABSENT trialPostsPublished as 0 (caller did not select the column)", () => {
    // The field is optional so the many callers that build this from a Prisma
    // `select` (and cannot run a COUNT) still compile. Absent reads as 0.
    const { trialPostsPublished: _omitted, ...noCount } = trialing();
    expect(needsTrialDecision(noCount as TrialGateUser, NOW)).toBe(false);
  });

  it("treats a NULL trialPostsPublished as 0", () => {
    expect(needsTrialDecision(trialing({ trialPostsPublished: null }), NOW)).toBe(false);
  });

  it("never gates a PAYING subscriber, however many posts they have made", () => {
    expect(
      needsTrialDecision(
        trialing({ trialPostsPublished: 500, stripeSubscriptionId: "sub_12345" }),
        NOW,
      ),
    ).toBe(false);
  });

  it("never gates an ADMIN, however many posts they have made", () => {
    expect(
      needsTrialDecision(trialing({ plan: "ADMIN", trialPostsPublished: 500 }), NOW),
    ).toBe(false);
  });

  it("never gates a user who already decided, however many posts they have made", () => {
    expect(
      needsTrialDecision(
        trialing({ trialPostsPublished: 500, trialDecisionMade: true }),
        NOW,
      ),
    ).toBe(false);
  });

  it("never gates an account that never had a trial (coaching seat), however many posts", () => {
    // `trialEndsAt: null` is checked BEFORE the count — a seat with no trial has
    // no trial budget to exhaust.
    expect(
      needsTrialDecision(
        user({ plan: "FREE", trialEndsAt: null, trialPostsPublished: 500 }),
        NOW,
      ),
    ).toBe(false);
  });
});

// ⚠️ INVERTED, NOT DELETED. This block used to be "the two triggers are
// INDEPENDENT" and pinned the date as a second trigger. There is only ONE
// trigger now, and these cases prove the date is not the other one.
describe("needsTrialDecision — the COUNT is the only trigger", () => {
  it("an idle account whose date has passed is NOT gated — a date ends nothing", () => {
    // Was: "the DATE still gates an idle account that posted nothing". Owner
    // ruling 2026-08-15 reversed exactly this. A signup that never posts keeps
    // its five videos indefinitely, on purpose.
    expect(needsTrialDecision(user({ trialPostsPublished: 0 }), NOW)).toBe(false);
  });

  it("the count gates regardless of which side of trialEndsAt `now` is on", () => {
    expect(needsTrialDecision(user({ trialPostsPublished: 5 }), NOW)).toBe(true);
    expect(needsTrialDecision(trialing({ trialPostsPublished: 5 }), NOW)).toBe(true);
  });

  it("budget unspent → no gate, on either side of the date", () => {
    expect(needsTrialDecision(trialing({ trialPostsPublished: 0 }), NOW)).toBe(false);
    expect(needsTrialDecision(user({ trialPostsPublished: 0 }), NOW)).toBe(false);
  });
});

describe("needsTrialDecision — decision precedence", () => {
  it("a made decision overrides a spent trial", () => {
    const decided = user({ scheduledPosts: SPENT, trialDecisionMade: true });
    expect(needsTrialDecision(decided, NOW)).toBe(false);
  });

  it("a subscription overrides a not-yet-made decision", () => {
    const subbed = user({
      scheduledPosts: SPENT,
      trialDecisionMade: false,
      stripeSubscriptionId: "sub_paid",
    });
    expect(needsTrialDecision(subbed, NOW)).toBe(false);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// isTrialFunded — "is this account running on RIPPLE'S money right now?"
// ═══════════════════════════════════════════════════════════════════════════
//
// A DIFFERENT question from `needsTrialDecision`, which asks whether the trial
// is OVER. This one decides who the owner is SUBSIDISING, and it is what the
// nightly cycle driver reads to grant the trial allotment instead of a paid
// month, and what the editing marketplace reads to cap the 5 subsidised edits.
// Getting it wrong in the permissive direction costs $3.50 a job; getting it
// wrong in the strict direction blocks a paying customer, which is worse.
describe("isTrialFunded — TRUE only while Ripple is paying", () => {
  const funded = { stripeSubscriptionId: null, trialEndsAt: FUTURE };

  it("an unspent trial with no subscription is trial-funded", () => {
    expect(isTrialFunded(funded, NOW)).toBe(true);
  });

  // ⚠️ INVERTED, NOT DELETED (2026-08-15). Was "an EXPIRED trial is not — there
  // is nothing left to fund". Ripple funds five VIDEOS, not seven days, so a
  // past date leaves the subsidy exactly where it was.
  it("a PAST trialEndsAt is STILL funded — the date ends nothing", () => {
    expect(
      isTrialFunded({ stripeSubscriptionId: null, trialEndsAt: PAST }, NOW),
    ).toBe(true);
  });

  // ⚠️ INVERTED, NOT DELETED. Was "the boundary instant is NOT funded".
  it("the boundary instant is still funded", () => {
    expect(
      isTrialFunded({ stripeSubscriptionId: null, trialEndsAt: NOW }, NOW),
    ).toBe(true);
  });

  it("a SPENT post budget ends it — the same condition that ends the trial", () => {
    expect(
      isTrialFunded(
        {
          stripeSubscriptionId: null,
          trialEndsAt: FUTURE,
          trialPostsPublished: TRIAL_FREE_POSTS,
        },
        NOW,
      ),
    ).toBe(false);
    // …and `>=`, not `===`, so a racing double-post cannot re-open the subsidy.
    expect(
      isTrialFunded(
        {
          stripeSubscriptionId: null,
          trialEndsAt: FUTURE,
          trialPostsPublished: TRIAL_FREE_POSTS + 1,
        },
        NOW,
      ),
    ).toBe(false);
  });

  it("one post short of the budget is still funded", () => {
    expect(
      isTrialFunded(
        {
          stripeSubscriptionId: null,
          trialEndsAt: FUTURE,
          trialPostsPublished: TRIAL_FREE_POSTS - 1,
        },
        NOW,
      ),
    ).toBe(true);
  });

  it("an ABSENT or NULL count reads as 0 — the dozen select-only callers", () => {
    // Documented and BOUNDED: `assertTrialEditBudget` caps such an account at
    // TRIAL_FREE_EDITS lifetime, so the dollar ceiling is unchanged. See the
    // docblock on isTrialFunded.
    expect(isTrialFunded({ stripeSubscriptionId: null, trialEndsAt: PAST }, NOW)).toBe(
      true,
    );
    expect(
      isTrialFunded(
        { stripeSubscriptionId: null, trialEndsAt: PAST, trialPostsPublished: null },
        NOW,
      ),
    ).toBe(true);
  });

  it("a cutover marker stamped as `now` is funded — it is not a lockout clock", () => {
    expect(
      isTrialFunded({ stripeSubscriptionId: null, trialEndsAt: NOW, plan: "PRO" }, NOW),
    ).toBe(true);
    expect(
      isTrialFunded({ stripeSubscriptionId: null, trialEndsAt: null, plan: "PRO" }, NOW),
    ).toBe(false);
  });

  it("no trial date at all is not — an operator-provisioned seat is not a trial", () => {
    // lib/team/provision.ts writes exactly this shape: stored MAX, no trial.
    expect(
      isTrialFunded({ stripeSubscriptionId: null, trialEndsAt: null }, NOW),
    ).toBe(false);
    // …and the count cannot resurrect it.
    expect(
      isTrialFunded(
        { stripeSubscriptionId: null, trialEndsAt: null, trialPostsPublished: 0 },
        NOW,
      ),
    ).toBe(false);
  });
});

describe("isTrialFunded — ANY subscription id means committed, not trialing", () => {
  it("a real sub_ id is not trial-funded even mid-trial", () => {
    // ⚠️ THE FALSE POSITIVE THAT WOULD HURT MOST. Converting mid-trial does NOT
    // clear `trialEndsAt` (only `deactivatePro` does), so a paying subscriber
    // routinely carries a future trial date for days. A date-only rule would
    // cut their monthly allotment to the trial's 25 and cap their editing at 5.
    expect(
      isTrialFunded(
        { stripeSubscriptionId: "sub_live_123", trialEndsAt: FUTURE },
        NOW,
      ),
    ).toBe(false);
  });

  it("the admin-override sentinel is not trial-funded", () => {
    expect(
      isTrialFunded(
        { stripeSubscriptionId: "admin-override", trialEndsAt: FUTURE },
        NOW,
      ),
    ).toBe(false);
  });

  it("the dual-account-max sentinel is not trial-funded either", () => {
    // Truthiness, not a `sub_` prefix test — the same rule `needsTrialDecision`
    // applies two functions up. A comped seat is a deliberate decision.
    expect(
      isTrialFunded(
        { stripeSubscriptionId: "dual-account-max", trialEndsAt: FUTURE },
        NOW,
      ),
    ).toBe(false);
  });
});

describe("isTrialFunded — trialDecisionMade is DELIBERATELY not read", () => {
  it("a creator who downgraded to FREE mid-trial is STILL on Ripple's money", () => {
    // POST /api/pricing/decision/free sets trialDecisionMade = true and leaves
    // `trialEndsAt` alone, so `resolveEffectivePlan` keeps returning MAX for the
    // rest of the window. Reading the decision flag here would exempt precisely
    // the cohort that has already said it will never pay — the one most worth
    // metering. `isTrialFunded` takes no such field, so this is asserted as
    // behaviour: same inputs, same answer, decision or not.
    expect(isTrialFunded({ stripeSubscriptionId: null, trialEndsAt: FUTURE }, NOW)).toBe(
      true,
    );
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// needsFreePlanUpgrade — V2: the free plan was retired (owner, 2026-08-11)
// ═══════════════════════════════════════════════════════════════════════════
//
// Unconditional, UNLIKE needsTrialDecision: a made trial decision does NOT
// exempt a genuinely-stored-FREE creator. The one thing it must still respect
// is the coaching-account carve-out, because that population is documented
// (lib/team/provision.ts) to "never consume or require a plan tier".
//
// ⚠️ THE CARVE-OUT KEYS ON `isCoachingAccount`, NOT ON `trialEndsAt === null`.
// The date used to stand in for the column, and it exempted the wrong people:
// `deactivatePro` (a CANCELLED EX-CUSTOMER) and the anti-recycle guard in
// lib/connected-account/trial-fingerprint.ts (a CAUGHT TRIAL-RECYCLER) BOTH
// write `{ plan: "FREE", trialEndsAt: null }`, so those two cohorts were the
// only FREE creators in the product that never met the upgrade wall.
describe("needsFreePlanUpgrade — gate fires", () => {
  it("gates a stored-FREE creator who already made a trial decision", () => {
    // The population this predicate exists for: declined-trial / legacy FREE
    // rows that `needsTrialDecision` alone would never re-gate again.
    expect(
      needsFreePlanUpgrade({ plan: "FREE", isCoachingAccount: false }),
    ).toBe(true);
  });

  it("gates a cancelled ex-customer — deactivatePro NULLs trialEndsAt", () => {
    expect(
      needsFreePlanUpgrade({ plan: "FREE", isCoachingAccount: false }),
    ).toBe(true);
  });

  it("gates a caught trial-recycler — the fingerprint guard NULLs it too", () => {
    expect(
      needsFreePlanUpgrade({ plan: "FREE", isCoachingAccount: false }),
    ).toBe(true);
  });
});

describe("needsFreePlanUpgrade — gate does NOT fire", () => {
  it("never gates a coaching account (the FREE org-side seat)", () => {
    // Pins the exact invariant lib/team/provision.ts documents: the FREE
    // default on a coaching seat must never consume/require a plan tier.
    expect(needsFreePlanUpgrade({ plan: "FREE", isCoachingAccount: true })).toBe(
      false,
    );
  });

  it("does not gate LITE (the V2 migration target for former PRO/MAX)", () => {
    expect(
      needsFreePlanUpgrade({ plan: "LITE", isCoachingAccount: false }),
    ).toBe(false);
  });

  it("does not gate PRO", () => {
    expect(
      needsFreePlanUpgrade({ plan: "PRO", isCoachingAccount: false }),
    ).toBe(false);
  });

  it("does not gate MAX (still mid-trial or a real subscriber)", () => {
    expect(
      needsFreePlanUpgrade({ plan: "MAX", isCoachingAccount: false }),
    ).toBe(false);
  });

  it("does not gate ADMIN — admin plans stay admin (owner, verbatim)", () => {
    expect(
      needsFreePlanUpgrade({ plan: "ADMIN", isCoachingAccount: false }),
    ).toBe(false);
    expect(
      needsFreePlanUpgrade({ plan: "ADMIN", isCoachingAccount: true }),
    ).toBe(false);
  });
});

describe("TRIAL_FREE_EDITS — the SUBSIDISED quantity", () => {
  it("is 5, matching the owner's sentence", () => {
    expect(TRIAL_FREE_EDITS).toBe(5);
  });

  it("is a SEPARATE constant from the post budget, even though both are 5", () => {
    // ⚠️ MUTATION SENTINEL against re-collapsing them. They are the same NUMBER
    // and not the same FACT: posting is covered by the owner's partnership and
    // costs nothing, while each edit accrues real cash to a human editor. A
    // future re-pricing of the free-post budget must not silently move the
    // amount of money the owner subsidises, so the two must stay nameable
    // apart. This asserts BOTH names resolve, which is what a collapse breaks.
    expect(TRIAL_FREE_EDITS).toBe(5);
    expect(TRIAL_FREE_POSTS).toBe(5);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// ⛔ THE CLOCK MUST NOT COME BACK
// ═══════════════════════════════════════════════════════════════════════════
//
// Owner ruling, 2026-08-15, verbatim: *"for trial contradctions fix them it
// should be 5 free psots"*. The trial is measured in VIDEOS. `trialEndsAt`
// survives ONLY as the marker that an account HAS a trial — a team-provisioned
// seat never gets one — and nothing may compare it to `now` to end anything.
//
// The inverted cases above catch the obvious reintroduction (a `trialEndsAt <=
// now` inside one of these two predicates). These two catch the ones they
// cannot: a clock added to a THIRD predicate in this module, or one hidden
// behind a condition the fixed-date cases above happen not to hit.
describe("⛔ no time-based trial termination may be reintroduced", () => {
  // Every shape the two predicates accept, minus the date, which is swept.
  const shapes: ReadonlyArray<{ trialPostsPublished?: number | null }> = [
    { trialPostsPublished: 0 },
    { trialPostsPublished: 1 },
    { trialPostsPublished: TRIAL_FREE_POSTS - 1 },
    { trialPostsPublished: TRIAL_FREE_POSTS },
    { trialPostsPublished: TRIAL_FREE_POSTS + 1 },
    { trialPostsPublished: null },
    {}, // the select-only callers: absent reads as 0
  ];

  // A century either side of `trialEndsAt`, plus the boundary instant itself.
  const ANCHOR = new Date("2026-05-21T12:00:00Z");
  const YEAR = 365 * 24 * 60 * 60 * 1000;
  const clocks = [
    new Date(ANCHOR.getTime() - 100 * YEAR),
    new Date(ANCHOR.getTime() - 1),
    ANCHOR,
    new Date(ANCHOR.getTime() + 1),
    new Date(ANCHOR.getTime() + 100 * YEAR),
  ];

  it("needsTrialDecision gives the SAME answer for every possible `now`", () => {
    for (const shape of shapes) {
      const u = user({ trialEndsAt: ANCHOR, ...shape }) as TrialGateUser;
      const answers = clocks.map((now) => needsTrialDecision(u, now));
      // If a date trigger comes back, some `now` in this sweep flips the answer.
      expect(new Set(answers).size, `now-sensitive for ${JSON.stringify(shape)}`).toBe(
        1,
      );
      // …and the one answer is the COUNT's answer, not an accident.
      expect(answers[0]).toBe((shape.trialPostsPublished ?? 0) >= TRIAL_FREE_POSTS);
    }
  });

  it("isTrialFunded gives the SAME answer for every possible `now`", () => {
    for (const shape of shapes) {
      const u = { stripeSubscriptionId: null, trialEndsAt: ANCHOR, ...shape };
      const answers = clocks.map((now) => isTrialFunded(u, now));
      expect(new Set(answers).size, `now-sensitive for ${JSON.stringify(shape)}`).toBe(
        1,
      );
      expect(answers[0]).toBe((shape.trialPostsPublished ?? 0) < TRIAL_FREE_POSTS);
    }
  });

  it("the default `now` argument cannot smuggle a clock in either", () => {
    // Both predicates default `now` to `new Date()`. A caller that omits it must
    // get the same answer as one that passes a date from either century.
    const spent = user({ trialEndsAt: ANCHOR, trialPostsPublished: TRIAL_FREE_POSTS });
    const unspent = user({ trialEndsAt: ANCHOR, trialPostsPublished: 0 });
    expect(needsTrialDecision(spent)).toBe(true);
    expect(needsTrialDecision(unspent)).toBe(false);
    expect(isTrialFunded({ stripeSubscriptionId: null, trialEndsAt: ANCHOR })).toBe(true);
    expect(
      isTrialFunded({
        stripeSubscriptionId: null,
        trialEndsAt: ANCHOR,
        trialPostsPublished: TRIAL_FREE_POSTS,
      }),
    ).toBe(false);
  });

  it("the trial-end email cron selects on the COUNT, never on a date", () => {
    // ⚠️ THE ONE SURFACE THAT REACHES A REAL INBOX. The daily cron in
    // worker/index.ts used to select `trialEndsAt` within ±24h of now and mail
    // "your trial has ended" off that — so once a date stopped ending anything
    // it was telling creators with five unused videos that their trial was over.
    // Nothing else in this repo can send a wrong trial claim to a person, so the
    // reintroduction guard covers it explicitly rather than by proximity.
    const src = readFileSync(new URL("../../worker/index.ts", import.meta.url), "utf8");
    const start = src.indexOf('safeWithCronLock("trial-end-alerts"');
    expect(start, "the trial-end cron block moved or was renamed").toBeGreaterThan(-1);
    const block = src
      .slice(start, start + 3000)
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/^\s*\/\/.*$/gm, "");
    // It must read the same count the gate enforces on…
    expect(block).toMatch(/countTrialPostsPublished/);
    expect(block).toMatch(/TRIAL_FREE_POSTS/);
    // …and must never bound the query, or the copy, by a date.
    expect(block).not.toMatch(/trialEndsAt:\s*\{\s*(gte|lte|lt|gt)\b/);
    expect(block).not.toMatch(/daysLeft/);
    expect(block).not.toMatch(/sendTrialExpiryEmail/);
    expect(block).not.toMatch(/24\s*\*\s*60\s*\*\s*60\s*\*\s*1000/);
  });

  it("lib/trial-gate.ts contains no date comparison against `now` in live code", () => {
    // The behavioural sweep above cannot see a clock added to a predicate these
    // tests do not call. This can. Comments discuss `trialEndsAt <= now` at
    // length by design (that is the whole docblock), so only live source counts
    // — same stripper convention as app/__tests__/trial-copy.test.ts.
    const src = readFileSync(new URL("../trial-gate.ts", import.meta.url), "utf8")
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/^\s*\/\/.*$/gm, "");
    expect(src).not.toMatch(/trialEndsAt[\s\S]{0,40}?getTime\s*\(/);
    expect(src).not.toMatch(/getTime\s*\([\s\S]{0,40}?trialEndsAt/);
    expect(src).not.toMatch(/Date\.now\s*\(/);
    // `now` may still be a PARAMETER (the signatures are pinned for callers),
    // but it must never be read.
    expect(src).not.toMatch(/\bnow\.\w/);
    expect(src).not.toMatch(/[<>]=?\s*now\b/);
  });
});

describe("isTrialFunded — ADMIN is operator-granted, never trial-funded", () => {
  // ⚠️ REGRESSION GUARD, added 2026-08-15. While this predicate was date-based,
  // an ADMIN row carrying a stale `trialEndsAt` fell out at `trialEndsAt > now`.
  // With the clock gone it would have read as trial-funded FOREVER, and every
  // `isTrialFunded`-guarded gate (isProTierFeatureEligible, requirePlanAccess,
  // evaluateDriveWatchPlan) DENIES when it is true — so an operator would have
  // been locked out of the Pro-tier feature set on their own admin account.
  it("an ADMIN with a stale trial date and no subscription is NOT trial-funded", () => {
    expect(
      isTrialFunded({ stripeSubscriptionId: null, trialEndsAt: PAST, plan: "ADMIN" }, NOW),
    ).toBe(false);
    expect(
      isTrialFunded({ stripeSubscriptionId: null, trialEndsAt: FUTURE, plan: "ADMIN" }, NOW),
    ).toBe(false);
  });

  it("mirrors needsTrialDecision's ADMIN exemption exactly", () => {
    const shape = { trialEndsAt: FUTURE, stripeSubscriptionId: null, plan: "ADMIN" };
    expect(isTrialFunded(shape, NOW)).toBe(false);
    expect(
      needsTrialDecision(
        { ...shape, trialDecisionMade: false, trialPostsPublished: 500 },
        NOW,
      ),
    ).toBe(false);
  });

  it("a non-ADMIN plan, or an absent one, is unaffected", () => {
    expect(
      isTrialFunded({ stripeSubscriptionId: null, trialEndsAt: PAST, plan: "MAX" }, NOW),
    ).toBe(true);
    expect(isTrialFunded({ stripeSubscriptionId: null, trialEndsAt: PAST }, NOW)).toBe(
      true,
    );
  });
});
