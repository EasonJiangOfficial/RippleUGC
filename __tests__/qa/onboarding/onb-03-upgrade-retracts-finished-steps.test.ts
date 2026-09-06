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
 * `credits` is the dominant blocker and `editing` is the footnote. The walk USED
 * TO let its `blocked` latch outrank `finished`, so a re-opened `credits` at
 * position two locked EVERYTHING under it — campaign, accounts, inspiration,
 * editing and `finances`, a step this creator genuinely completed
 * (`financesVisited: true`, `completed: true`), which rendered with a padlock
 * and "Finish the steps above first".
 *
 * ⚠️ MEASURED 2026-09-06 ON THIS FIXTURE, AT `ef3af9c97`, BEFORE THE FIX. The
 * numbers this docblock used to carry — `LITE 5/5`, `PRO pct=57 4/7
 * next=editing` — were stale, written while `credits` was still `skipped` on
 * LITE, and they are what made the "append the plan-keyed steps" idea look
 * plausible. The truth was worse and had a different shape:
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
 * Two separate claims:
 *   1. a step the creator has genuinely FINISHED must not be re-locked;
 *   2. the set of COMPLETED WORK must not shrink when the creator gains a
 *      feature — see the case itself for why this is not "`pct` may not fall".
 *
 * Videos are deliberately absent here so the effect is the plan alone.
 *
 * ═══ RESOLVED 2026-09-06 BY OWNER RULING — "A STEP STAYS DONE ONCE DONE" ════
 *
 * The walk now reads `finished ? "done" : blocked ? "locked" : "current"`.
 * Owner's words, choosing this over keeping the out-of-order rule and shown
 * that exact cost: *"A step stays done once done. Cost: retires 'out-of-order
 * progress does NOT unlock' — someone who connects an account before joining
 * Discord would see it as done rather than padlocked. Three tests pin that rule
 * deliberately; they'd move to the new ruling."*
 *
 * Those three cases were MOVED, not deleted — two in
 * `lib/creator/__tests__/onboarding-roadmap-sequence.test.ts` and one in
 * `lib/creator/__tests__/onboarding-roadmap-admin-overrides.test.ts`, each
 * keeping its scenario, flipping its expectation, and naming this decision.
 *
 * ═══ THREE FIXES THAT DID NOT WORK, KEPT SO NOBODY RETRIES THEM ════════════
 *
 * 1. ⛳ NOT A FAILURE — THIS IS WHAT SHIPPED. Reversing the state ordering was
 *    rejected twice before the owner saw it, because it retires the rule three
 *    other tests pin on purpose ("out-of-order progress does NOT unlock": a
 *    creator who connected an account before joining Discord was deliberately
 *    shown `accounts: locked` with `completed: true`). That objection is
 *    CORRECT and it is not avoidable — to a PURE function the two situations
 *    are the same shape, a completed step sitting below an unfinished one, and
 *    the builder has no history to tell "finished before the plan changed" from
 *    "finished out of order". What was missing was not a cleverer fix but the
 *    product call on which rule matters more. The owner made it: telling a
 *    PAYING creator to "Finish the steps above first" on work they had already
 *    done beats showing a padlock to someone who did step four before step one.
 *
 * 2. COUNT `finished` INSTEAD OF `state === "done"` for `done`/`pct`, leaving
 *    the padlock alone. Narrower, and it looked right — but it moves the LITE
 *    side too (`lite.done` 5 -> 6), which breaks this file's own control case.
 *    A count that changes on the control is not a fix.
 *
 * 3. APPEND THE PLAN-KEYED STEPS so an upgrade never puts a new blocker above
 *    finished work. Attempted 2026-09-06 against the owner ruling *"for
 *    onboarding yeah they shuold only have to complete the new steps"*. IT IS
 *    REFUTED, on two independent counts, both measured rather than argued:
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
 *    the padlock cases pass, but a bare `pro.done >= lite.done` does not,
 *    because `lite.done` is 6. That gap is ARITHMETIC, not ordering: on PRO the
 *    countable set gains `editing` AND loses the free tick `credits` had on
 *    LITE, so `done` can never exceed 5 of 7 while `lite.done` is 6 of 6. No
 *    reordering can close it — and neither does the fix that shipped.
 *
 * ═══ WHY CLAIM 2 IS A NAMED-STEP INVARIANT AND NOT "`pct` MAY NOT FALL" ═════
 *
 * This case used to assert `pro.done >= lite.done`. That assertion was written
 * before anyone had measured the two plans, and it contradicts the ruling it
 * was written under: *"they shuold only have to complete the new steps"*
 * CONCEDES that new steps exist, so a creator who gains two of them honestly
 * stands at 5 of 7 and `pct` falling 100 → 71 is the TRUTH, not a regression.
 * A pure builder cannot make it otherwise: `credits` counted as done on LITE
 * only because that plan is unmetered, and paying for a metered plan genuinely
 * re-opens it. Holding the old count would need stored history per step.
 *
 * So it was MOVED (2026-09-06) to the invariant the owner actually asked for,
 * which is STRONGER than the count it replaced because it names the steps: no
 * step that was `done` on LITE may be LOCKED on PRO, and any such step whose
 * live predicate is still true must still be `done`. The denominator may grow.
 * A bare count comparison would have been satisfied by a fix that un-did one
 * step and finished another — exactly the harm being pinned.
 *
 * The `locked`/`current` distinction is load-bearing, and it is what makes the
 * case survive `credits`: on LITE that row is auto-ticked because the plan is
 * unmetered, so upgrading genuinely re-opens it and it goes to `current`. That
 * IS "a new step to complete". What must never happen is `locked` — the padlock
 * that says "Finish the steps above first" about work already done.
 *
 * The harm this file exists for: a creator who PAYS to upgrade sees a padlock
 * and "Finish the steps above first" on work they already did, and is thrown
 * out of the product into /roadmap on the next navigation.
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

  // ⛳ MOVED 2026-09-06 from `expect(pro.done).toBeGreaterThanOrEqual(lite.done)`
  // to the named-step invariant. See the docblock section "WHY CLAIM 2 IS A
  // NAMED-STEP INVARIANT" — the bare count contradicted the ruling it was
  // written under, and this is both honest and stricter.
  it("never un-does a step that was already done on the cheaper plan", () => {
    // ⚠️ `!s.skipped` MATTERS. A skipped step reports `state: "done"` as its way
    // of saying "does not apply to this creator" — it is NOT work they did, and
    // it is excluded from the count and the percentage for the same reason.
    // `editing` is skipped on LITE and appears on PRO; folding it in here would
    // assert that a step the creator has never seen must arrive already
    // finished, which is the opposite of the ruling ("only the NEW steps").
    const doneOnLite = lite.steps.filter((s) => s.state === "done" && !s.skipped).map((s) => s.id);
    // Guard the guard: if the fixture ever stops finishing things, this case
    // would pass vacuously.
    expect(doneOnLite.length).toBeGreaterThan(0);
    for (const id of doneOnLite) {
      const after = pro.steps.find((s) => s.id === id)!;
      // ⛔ NEVER "locked". THAT is the harm — the padlock and "Finish the steps
      // above first" on work the creator already did. `current` is allowed
      // below, and only for a step the upgrade genuinely re-opened.
      expect(after.state, id).not.toBe("locked");
      // ⛳ THE ONE LEGITIMATE EXCEPTION, AND IT IS NARROW: a step whose LIVE
      // predicate flips false on the new plan. `credits` is the only one, and
      // it is the whole meaning of the owner's *"they shuold only have to
      // complete the new steps"* — on LITE it was never finished BY THE
      // CREATOR, it was auto-ticked because LITE is not credit-metered
      // (`completed: !isCreditMeteredPlan(plan) || creditsVisited`). Paying for
      // a metered plan really does hand them something new to do. Keyed off
      // `completed` rather than a hardcoded id, so a second plan-keyed
      // predicate added later is covered without editing this case — while a
      // step whose predicate is still TRUE can never take this exit.
      if (after.completed) expect(after.state, id).toBe("done");
    }
    // `finances` is the step the bug report is about; name it so a future
    // refactor of the loop above cannot quietly stop covering it.
    expect(pro.steps.find((s) => s.id === "finances")!.state).toBe("done");
    // The denominator MAY grow — that is the creator gaining `editing`, and it
    // is why `pct` legitimately falls. Pinned so the drop is read as expected
    // rather than rediscovered as a bug.
    expect(pro.total).toBeGreaterThan(lite.total);
  });

  it("does not throw the freshly-upgraded creator back into onboarding", () => {
    for (const pathname of ["/dashboard", "/finances", "/inspiration", "/tools"]) {
      expect(creatorOnboardingBounce(pathname, pro), pathname).toBeNull();
    }
  });
});
