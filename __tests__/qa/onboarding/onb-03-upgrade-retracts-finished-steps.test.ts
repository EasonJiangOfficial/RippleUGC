/**
 * onboarding-03 — UPGRADING FROM LITE RETRACTS FINISHED STEPS, DRIVES THE
 * PERCENTAGE BACKWARDS, AND RE-ARMS THE ONBOARDING BOUNCE ON A PAYING CREATOR.
 *
 * Two steps are plan-keyed, and they are plan-keyed in DIFFERENT WAYS — which
 * is the whole reason the obvious fixes keep missing:
 *
 *   editing — plan-keyed PRESENCE.
 *     `skipped: isLiteEditingLocked(plan) || editingAutoEnabled === false`
 *     Absent on LITE, present on PRO, and it appears at position 6, above
 *     `finances`.
 *
 *   credits — plan-keyed COMPLETION, NOT presence (owner, 2026-09-05).
 *     `skipped: false` on EVERY plan;
 *     `completed: !isCreditMeteredPlan(plan) || creditsVisited === true`.
 *     It is position TWO on every plan, directly under `discord`, and it does
 *     not move on upgrade. On LITE it is `done` for free (unmetered ⇒ nothing
 *     on /credits to see). On PRO the same row, in the same place, silently
 *     goes back to incomplete.
 *
 * `credits` is the dominant blocker and `editing` is the footnote. The walk's
 * `blocked` latch outranks `finished`, so a re-opened `credits` at position two
 * locks EVERYTHING under it — campaign, accounts, inspiration, editing and
 * `finances`, a step this creator genuinely completed (`financesVisited: true`,
 * `completed: true`), which renders with a padlock and "Finish the steps above
 * first".
 *
 * ⚠️ MEASURED 2026-09-06 ON THIS FIXTURE (`ef3af9c97`). The numbers this
 * docblock used to carry — `LITE 5/5`, `PRO pct=57 4/7 next=editing` — were
 * stale, written while `credits` was still `skipped` on LITE, and they are what
 * made option (b) below look plausible. The truth is worse and has a different
 * shape:
 *
 *   LITE  pct=100  done=6 total=6  next=null     finances=done
 *   PRO   pct=14   done=1 total=7  next=CREDITS  finances=LOCKED
 *
 * Because `nextStep` goes from null back to a step, `creatorOnboardingUnfinished`
 * flips back to true and `creatorOnboardingBounce` throws the creator back to
 * /roadmap from /dashboard, /finances, /inspiration, /editing, /credits, /tools,
 * /dashboard/portfolio and /referrals on EVERY navigation — immediately after a
 * paid upgrade. That is the same shape as the 2026-08-31 report the
 * `isUgcDealDetailPathname` exemption was written for ("a FULLY ONBOARDED
 * creator pressed Boost and was thrown out of the deal they had just paid for,
 * back into onboarding"), arriving through the plan change instead.
 *
 * Two separate claims, so a fix can satisfy them separately:
 *   1. a step the creator has genuinely FINISHED must not be re-locked;
 *   2. `done`/`pct` must not go backwards when the creator gains a feature.
 *
 * Videos are deliberately absent here so the effect is the plan alone.
 *
 * ═══ STILL RED, AND IT NEEDS AN OWNER RULING — NOT MORE CODE ═══════════════
 * (2026-09-06.) Two fixes were tried and both were reverted. Recorded so the
 * next person does not spend the same hour.
 *
 * 1. REVERSE THE STATE ORDERING — `finished ? "done" : blocked ? "locked" : …`
 *    instead of `blocked` first. It fixes all four cases here. It also DELETES
 *    a rule three other tests pin on purpose:
 *    `onboarding-roadmap-sequence.test.ts` — *"out-of-order progress does NOT
 *    unlock: a later predicate met early stays locked"* — where a creator who
 *    connected an account before joining Discord is deliberately shown
 *    `accounts: locked` with `completed: true`. To a PURE function those two
 *    situations are the same shape: a completed step sitting below an
 *    unfinished one. The builder has no history, so it cannot tell "finished
 *    before the plan changed" from "finished out of order".
 *
 * 2. COUNT `finished` INSTEAD OF `state === "done"` for `done`/`pct`, leaving
 *    the padlock alone. Narrower, and it looked right — but it moves the LITE
 *    side too (`lite.done` 5 -> 6), which breaks this file's own control case.
 *    A count that changes on the control is not a fix.
 *
 * 3. APPEND THE PLAN-KEYED STEPS — option (b) below. Attempted 2026-09-06
 *    against the owner ruling *"for onboarding yeah they shuold only have to
 *    complete the new steps"*. IT IS REFUTED, on two independent counts, and
 *    both were measured rather than argued:
 *
 *    · MOVING `credits` CONTRADICTS A VERBATIM OWNER RULING. Measured with the
 *      order [discord campaign accounts inspiration finances credits editing
 *      publish] on the sequence file's own fixture (PRO, `discordJoined`):
 *          got  discord=done campaign=CURRENT … credits=locked, next=campaign
 *      `onboarding-roadmap-sequence.test.ts` pins `credits: "current"` and
 *      `campaign: "locked"` in TWO cases ("finishing a step moves `current`
 *      down exactly one row", "an OPTIONAL step is current without blocking"),
 *      under the owner's *"Move this step above the campaign creation thing."*
 *      (2026-09-05). So the append breaks a file that must stay unchanged.
 *
 *    · APPENDING ONLY `editing` — the half that IS legal — CHANGES NOTHING.
 *      Measured on this fixture: `PRO done=1 total=7 pct=14 next=credits
 *      finances=locked`, byte-identical to today. `credits` is the blocker and
 *      `credits` cannot move.
 *
 *    And even if `credits` COULD move, the append still would not go green.
 *    Measured with both appended: `PRO done=5 total=7 pct=71 finances=done` —
 *    cases 1, 2 and 4 pass, but case 3 (`pro.done >= lite.done`) does not,
 *    because `lite.done` is 6. That gap is ARITHMETIC, not ordering: on PRO the
 *    countable set gains `editing` AND loses the free tick `credits` had on
 *    LITE, so `done` can never exceed 5 of 7 while `lite.done` is 6 of 6. No
 *    reordering can close it.
 *
 * ⛳ SO THE CONFLICT IS REAL AND IT IS A PRODUCT CALL, one of:
 *    (a) an already-finished step is never re-locked — accept that out-of-order
 *        completion also stops locking, and retire that rule; or
 *    (b) ⛔ APPEND THE PLAN-KEYED STEPS — REFUTED, see 3 above. Do not retry it.
 *    (c) the builder is given history (a stored "was done at" per step), which
 *        is the only way a pure function can tell the two cases apart — and is
 *        the biggest change of the three. It is also the ONLY one of the three
 *        that can satisfy case 3, for the arithmetic reason above.
 *
 * ⛳ AND CASE 3 NEEDS ITS OWN RULING, SEPARATELY FROM THE PADLOCK. "They should
 * only have to complete the new steps" CONCEDES there are new steps to
 * complete — so a creator who gains two of them honestly stands at 5/7, and
 * `pct` going 100 → 71 is the truth rather than a defect. Case 3 asserts `pct`
 * and `done` may never fall. Those two cannot both hold without (c). Whoever
 * takes this next needs the owner to say which one they meant.
 *
 * The harm is unchanged and is worth the decision: a creator who PAYS to
 * upgrade sees a padlock and "Finish the steps above first" on work they
 * already did, watches their percentage go backwards, and is thrown out of the
 * product into /roadmap on the next navigation.
 */
import { describe, expect, it } from "vitest";
import {
  buildCreatorOnboardingRoadmap,
  creatorOnboardingBounce,
  type CreatorOnboardingSignals,
} from "@/lib/creator/onboarding-roadmap-shared";

const DONE_EVERYTHING = {
  roadmapMode: "SYSTEM",
  campaignCount: 1,
  accountCount: 1,
  plannedPostCount: 0,
  publishedPostCount: 0,
  inspirationVisited: true,
  editingVisited: false,
  creditsVisited: false,
  financesVisited: true,
  discordJoinConfigured: true,
  discordJoined: true,
  editingAutoEnabled: true,
  stepProgress: {},
} as unknown as CreatorOnboardingSignals;

describe("onboarding-03: a LITE -> PRO upgrade mid-roadmap", () => {
  const lite = buildCreatorOnboardingRoadmap(DONE_EVERYTHING, "LITE");
  const pro = buildCreatorOnboardingRoadmap(DONE_EVERYTHING, "PRO");

  it("is the control: LITE has finished", () => {
    expect(lite.pct).toBe(100);
    expect(lite.nextStep).toBeNull();
    expect(lite.steps.find((s) => s.id === "finances")!.state).toBe("done");
  });

  it("does not re-lock a step the creator already finished", () => {
    const finances = pro.steps.find((s) => s.id === "finances")!;
    expect(finances.completed).toBe(true);
    // Today: "locked", rendered with a padlock and "Finish the steps above first".
    expect(finances.state).not.toBe("locked");
  });

  it("does not move the percentage backwards when a creator gains a feature", () => {
    expect(pro.done).toBeGreaterThanOrEqual(lite.done);
  });

  it("does not throw the freshly-upgraded creator back into onboarding", () => {
    for (const pathname of ["/dashboard", "/finances", "/inspiration", "/tools"]) {
      expect(creatorOnboardingBounce(pathname, pro), pathname).toBeNull();
    }
  });
});
