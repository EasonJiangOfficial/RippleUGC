import { describe, it, expect } from "vitest";
import {
  attachMediaToRoadmap,
  buildCreatorOnboardingRoadmap,
  isNavUnlocked,
  isStepComplete,
  navLockReason,
  navLockStep,
  requiresDriveForPlan,
  CREATOR_UNGATEABLE_PATHS,
  CREATOR_GATEABLE_ROUTES,
  creatorBounceNotice,
  type CreatorOnboardingStep,
  type CreatorStepMedia,
} from "@/lib/creator/onboarding-roadmap-shared";
import {
  ACCOUNTS_SURFACE_PATH,
  ACCOUNTS_SURFACE_PATHNAME,
} from "@/lib/accounts-surface";
// ⛳ ADDED 2026-09-01. The partner-call STEP was removed (owner: *"dont make
// this a step for onboarding"*), so the "the booking surface is an in-app page"
// property is asserted against the constant the surface is defined by rather
// than against a step href that no longer exists.
import { PARTNER_CALL_SURFACE_PATH } from "@/lib/creator/partner-call";
// ⛳ ADDED 2026-09-04 with the "Check out the editing page" step: its href is
// the sidebar row's own constant, not a second copy of the string.
import { LITE_EDITING_NAV_HREF } from "@/lib/editor/lite-editing-lock";

const base = {
  campaignCount: 0,
  driveLinked: false,
  accountCount: 0,
  plannedPostCount: 0,
  publishedPostCount: 0,
  requiresDrive: false,
};

/**
 * The COUNTABLE step ids, in order — the same filter `buildCreatorOnboardingRoadmap`
 * uses for `done`/`total`/`pct`/`trail` (neither `skipped` nor `optional`).
 *
 * ⛳ ADDED 2026-08-27, when the new "Use the inspiration library" step (owner:
 * *"use inspiration library should be a step just checking out the inspriatoin
 * library"*) moved every hard-coded `total` in this file by one for the third
 * time. Asserting the ID LIST instead of the integer says the same thing with
 * strictly more information: a step silently added, removed or de-counted
 * fails by NAME rather than as "expected 3 to be 2", and the expectation no
 * longer has to be re-derived by hand every time the checklist grows.
 */
function countableIds(r: { steps: readonly { id: string; skipped: boolean; optional?: boolean }[] }) {
  return r.steps.filter((s) => !s.skipped && s.optional !== true).map((s) => s.id);
}

/**
 * INVERTED 2026-08-08. This block used to assert `true` for
 * PRO / MAX / ADMIN / any trialing creator. Owner, verbatim: "For the new
 * onboarding flow don't require people to connect their Google Drive. I'm
 * moving away from that onto just using Ripple."
 *
 * The cases are kept one-for-one (same plans, same trialing flags) so the diff
 * reads as "the answer flipped", not "coverage vanished". The exhaustive
 * PLAN_TIERS × trialing sweep lives in
 * lib/creator/__tests__/no-drive-onboarding.test.ts, which derives its plan
 * list from the tree instead of hand-listing it.
 */
describe("requiresDriveForPlan — now false for EVERYONE (owner directive 2026-08-08)", () => {
  // ULTRA is absent: spec Q17 deleted the tier, and `CreatorPlan` is the
  // app-level `PlanTier` union, so naming it here would not even compile.
  // A residual DB row narrows to MAX before it reaches this function.
  // ⬅️ The merge restored the PRE-INVERSION expectations under this block's
  // post-inversion title, so the file contradicted both its own docblock and
  // no-drive-onboarding.test.ts. The cases are kept one-for-one — same plans,
  // same trialing flags — so the diff still reads as "the answer flipped".
  it.each([
    ["FREE", false, false],
    ["FREE", true, false],
    ["PRO", false, false],
    ["MAX", false, false],
    ["ADMIN", false, false],
  ] as const)("plan=%s trialing=%s → %s", (plan, trialing, expected) => {
    expect(requiresDriveForPlan(plan, trialing)).toBe(expected);
  });
});

describe("buildCreatorOnboardingRoadmap", () => {
  // ── INVERTED 2026-08-08 ──────────────────────────────────────────────────
  // These four cases used to be "skips drive for free non-trial", "includes
  // drive for PRO users", "drive step title is 'Connect posting source'" and
  // "marks drive complete when linked or not required". The Drive step no
  // longer exists on ANY roadmap, so the assertions become universal rather
  // than per-tier. The TOTALS are pinned unchanged (4 for a plain creator) —
  // that is the point: nobody's checklist got longer or shorter.
  it("no roadmap contains a Drive step, whatever the plan says", () => {
    const free = buildCreatorOnboardingRoadmap({ ...base, campaignCount: 1 });
    const pro = buildCreatorOnboardingRoadmap(
      // A stale caller still shouting `requiresDrive: true` must change NOTHING.
      { ...base, campaignCount: 1, requiresDrive: true },
      "PRO",
    );
    for (const r of [free, pro]) {
      expect(r.steps.map((s) => s.id)).not.toContain("drive");
      // ⛳ WAS `expect(r.total).toBe(2)`. The countable list lost the "plan"
      // step on 2026-08-27 (owner: *"open planner shouldnt even be a step"*)
      // and gained "inspiration" the same day (owner: *"use inspiration
      // library should be a step just checking out the inspriatoin library"*).
      // The PROPERTY here is unchanged and is the reason the length was pinned
      // at all: FREE and PRO get the SAME checklist, and no plan tier makes it
      // longer or shorter. Naming the ids instead of counting them keeps that
      // property and stops the next step from costing a hand-recount.
      expect(r.steps.map((s) => s.id)).not.toContain("drive");
      expect(r.total).toBe(countableIds(r).length);
      // INVERTED: "plan" is gone, so pin it gone. A resurrected step would
      // silently re-add a checklist obligation the owner deleted.
      expect(r.steps.some((st) => (st.id as string) === "plan")).toBe(false);
      expect(r.requiresDrive).toBe(false);
    }
    // ⛳ "finances" JOINED 2026-09-05 (owner, handing over `finances.mp4`:
    // *"you might need to make more steps on onboarding for some of these"*).
    // EVERY plan gets it — getting paid is not a tier feature — so it lands on
    // the FREE list too.
    //
    // ⛳ SO DOES "credits", SINCE LATER THE SAME DAY, AND THIS LINE MOVED WITH
    // THE RULING. It used to be absent here: FREE is not credit-metered, so the
    // step was skipped exactly the way "editing" is. The owner then renamed it
    // *"How boosted versus normal UGC deals and credits work"* and gave it the
    // boosted lesson as well, which is plan-neutral — skipping the step would
    // hide that video from every LITE and FREE creator. Only the COMPLETION
    // predicate is plan-keyed now, so the step is countable on every plan.
    expect(countableIds(free)).toEqual([
      "credits",
      "campaign",
      "accounts",
      "inspiration",
      "finances",
    ]);
    // ⛳ CHANGED 2026-09-04, AND THE OLD LINE WAS `expect(free.steps.map(...))
    // .toEqual(pro.steps.map(...))`. Owner, verbatim: *"I need to add, chekc out
    // editing page to it for pro and max plan"* — so a tier-keyed step is back
    // on the checklist, on purpose, and "every tier gets the same list" stopped
    // being true. It was never the rule: it was the true statement left behind
    // when the tier-keyed "drive" step was deleted, and this case's real subject
    // is Drive, which is still asserted absent on both roadmaps above.
    //
    // The property is now the TIGHTER one: the two lists differ by EXACTLY the
    // editing step and nothing else. A second tier-keyed step, or a tier
    // difference anywhere else, still fails here.
    // ⛳ BACK TO ONE TIER-KEYED STEP (2026-09-05, later the same day). For a
    // few hours there were two: "credits" was `skipped` outside the credit
    // system. The owner's rename put a plan-neutral lesson on it, so the step
    // now applies to every tier and only "editing" differs by plan. The
    // property this case really pins is unchanged — the tiers differ by EXACTLY
    // the plan-keyed step and nothing else.
    expect(countableIds(pro)).toEqual([
      "credits",
      "campaign",
      "accounts",
      "inspiration",
      "editing",
      "finances",
    ]);
    // The step ROW is built for every tier — `skipped` is what differs, and
    // `skipped` is what removes it from the card and from the denominator. So
    // the id lists still match, and the ONE difference is this flag.
    expect(pro.steps.map((s) => s.id)).toEqual(free.steps.map((s) => s.id));
    expect(
      pro.steps.filter((s) => s.id !== "editing").map((s) => `${s.id}:${s.skipped}`),
    ).toEqual(
      free.steps.filter((s) => s.id !== "editing").map((s) => `${s.id}:${s.skipped}`),
    );
    expect(free.steps.find((s) => s.id === "editing")?.skipped).toBe(true);
    expect(pro.steps.find((s) => s.id === "editing")?.skipped).toBe(false);
    // ⛳ INVERTED 2026-09-05: "credits" is NOT skipped on any plan any more.
    // Pinned in both directions so a re-added `skipped: !isCreditMeteredPlan`
    // fails here rather than quietly hiding the boosted video from LITE.
    expect(free.steps.find((s) => s.id === "credits")?.skipped).toBe(false);
    expect(pro.steps.find((s) => s.id === "credits")?.skipped).toBe(false);
  });

  it("no step is titled 'Connect posting source' or 'Connect Google Drive' any more", () => {
    // The 2026-07-22 rename (PR #924: "Connect Google Drive" → "Connect
    // posting source") is preserved as history in the step-id tombstone. What
    // must NOT come back is either string as a checklist obligation.
    const r = buildCreatorOnboardingRoadmap({ ...base, campaignCount: 1, requiresDrive: true }, "PRO");
    expect(r.steps.some((s) => s.title === "Connect posting source")).toBe(false);
    expect(r.steps.some((s) => s.title === "Connect Google Drive")).toBe(false);
  });

  it("EXISTING DRIVE CREATOR: having Drive linked neither helps nor hurts the checklist", () => {
    // Someone mid-roadmap who already connected Drive must not see their
    // progress drop, and must not get a free tick either. The roadmap is
    // byte-identical apart from the reported `driveLinked` fact.
    const withDrive = buildCreatorOnboardingRoadmap({
      ...base,
      campaignCount: 1,
      requiresDrive: true,
      driveLinked: true,
    });
    const withoutDrive = buildCreatorOnboardingRoadmap({ ...base, campaignCount: 1 });
    expect(withDrive.driveLinked).toBe(true);
    expect(withoutDrive.driveLinked).toBe(false);
    expect({ ...withDrive, driveLinked: false }).toEqual(withoutDrive);
  });

  // ⛳ MOVED from the deleted "plan" step onto "accounts". This asserted
  // "focusMode holds while the plan step is incomplete, and nextStep names it"
  // with campaign+accounts done and zero planned posts. Owner 2026-08-27:
  // *"open planner shouldnt even be a step"* — focusMode now follows the
  // "accounts" step (keying it off a deleted step would pin it true forever).
  // The property survives verbatim: focus mode holds while the gating step is
  // outstanding, and that same step is what nextStep reports.
  it("focusMode true while the accounts step is incomplete, and nextStep names it", () => {
    const r = buildCreatorOnboardingRoadmap({
      ...base,
      campaignCount: 1,
      driveLinked: true,
      accountCount: 0,
      plannedPostCount: 0,
      publishedPostCount: 0,
      requiresDrive: true,
    });
    expect(r.focusMode).toBe(true);
    expect(r.nextStep?.id).toBe("accounts");
  });

  it("clears focusMode as soon as the plan step completes (owner directive 2026-07-17), even with zero published posts", () => {
    const r = buildCreatorOnboardingRoadmap({
      ...base,
      campaignCount: 1,
      driveLinked: true,
      accountCount: 1,
      plannedPostCount: 2,
      publishedPostCount: 0,
      requiresDrive: true,
      // ⛳ ADDED 2026-08-27 for the new "Use the inspiration library" step
      // (owner: *"use inspiration library should be a step just checking out
      // the inspriatoin library"*). This fixture means "every REQUIRED step is
      // done, and only the optional publish is outstanding" — that is what
      // makes `nextStep === null` say something about publish. Leaving the new
      // step incomplete would have made `nextStep` be `inspiration` and turned
      // the assertion into a statement about the inspiration step instead. The
      // property survives verbatim: focus mode clears at "accounts", and zero
      // published posts do not hold a next step open.
      inspirationVisited: true,
      // ⛳ ADDED 2026-09-05: the every-plan "Check your finances" step, for the
      // same reason the line above it was added — this case's subject is focus
      // mode, and an unfinished new step would make `nextStep === null` fail
      // for a reason that has nothing to do with focus mode.
      financesVisited: true,
    });
    expect(r.focusMode).toBe(false);
    expect(r.nextStep).toBeNull();
  });

  it("focusMode stays false once plan is done regardless of publish state (100% complete case)", () => {
    const r = buildCreatorOnboardingRoadmap({
      ...base,
      campaignCount: 1,
      driveLinked: true,
      accountCount: 1,
      plannedPostCount: 1,
      publishedPostCount: 1,
      requiresDrive: true,
      // ⛳ ADDED 2026-08-27, same reason as the case above: this is the "100%
      // complete" fixture, so it must actually be 100% complete. Without the
      // new "Use the inspiration library" step (owner: *"use inspiration
      // library should be a step just checking out the inspriatoin library"*)
      // it would have been 2/3 and both `nextStep === null` and `pct === 100`
      // would have failed for a reason unrelated to focus mode. Property
      // unchanged: once "accounts" is done, focus mode stays off whatever the
      // publish state.
      inspirationVisited: true,
      // ⛳ ADDED 2026-09-05, same reason again: the "Check your finances" step
      // (owner, handing over `finances.mp4`) applies to every plan, so this
      // "100% complete" fixture has to have visited it to still be 100%.
      // "credits" needs nothing here — this fixture has no plan argument, so it
      // is FREE, which is not credit-metered and skips that step.
      financesVisited: true,
    });
    expect(r.focusMode).toBe(false);
    expect(r.nextStep).toBeNull();
    expect(r.pct).toBe(100);
  });

  it("nextStep progresses campaign → accounts for free user", () => {
    const r = buildCreatorOnboardingRoadmap({ ...base, campaignCount: 1 });
    expect(r.nextStep?.id).toBe("accounts");
  });

  it("trail mirrors countable steps", () => {
    const r = buildCreatorOnboardingRoadmap({ ...base, campaignCount: 1 });
    expect(r.trail).toHaveLength(r.total);
  });

  it("pct rounds partial completion", () => {
    const r = buildCreatorOnboardingRoadmap({
      ...base,
      campaignCount: 1,
      accountCount: 0,
      plannedPostCount: 0,
      publishedPostCount: 0,
    });
    expect(r.pct).toBe(Math.round((r.done / r.total) * 100));
  });

  it("preserves effectivePlan", () => {
    const r = buildCreatorOnboardingRoadmap(base, "MAX");
    expect(r.effectivePlan).toBe("MAX");
  });
});

// ⛳ RE-KEYED 2026-08-27 from "plan" to "accounts" (owner: *"open planner
// shouldnt even be a step"*). The 2026-07-17 directive this block exists for —
// focus mode clears at the same point the nav tabs it hides unlock, NOT at
// first publish — is unchanged; only the step carrying those nav rules moved.
describe("focusMode unlocks at the ACCOUNTS step, not publish (owner directive 2026-07-17)", () => {
  it("false when plannedPostCount>=1 even with publishedPostCount=0 (the owner's motivating scenario)", () => {
    const r = buildCreatorOnboardingRoadmap({
      ...base,
      campaignCount: 1,
      driveLinked: true,
      accountCount: 1,
      plannedPostCount: 1,
      publishedPostCount: 0,
      requiresDrive: true,
    });
    expect(r.focusMode).toBe(false);
  });

  // ⛳ MOVED. Was "true when plan is the only incomplete step (campaign/accounts
  // done, zero planned posts)". Same shape, one step later: campaign done,
  // accounts outstanding.
  it("true when accounts is the only incomplete step (campaign done, zero connected accounts)", () => {
    const r = buildCreatorOnboardingRoadmap({
      ...base,
      campaignCount: 1,
      driveLinked: true,
      accountCount: 0,
      plannedPostCount: 0,
      publishedPostCount: 0,
      requiresDrive: true,
    });
    expect(r.focusMode).toBe(true);
  });

  it("true when campaign is not set up yet, zero planned posts (earlier step incomplete)", () => {
    const r = buildCreatorOnboardingRoadmap({
      ...base,
      campaignCount: 0,
      accountCount: 0,
      plannedPostCount: 0,
      publishedPostCount: 0,
    });
    expect(r.focusMode).toBe(true);
    expect(r.nextStep?.id).toBe("campaign");
  });

  it("true when campaign is done but accounts are not connected, zero planned posts (earlier step incomplete)", () => {
    const r = buildCreatorOnboardingRoadmap({
      ...base,
      campaignCount: 1,
      accountCount: 0,
      plannedPostCount: 0,
      publishedPostCount: 0,
    });
    expect(r.focusMode).toBe(true);
    expect(r.nextStep?.id).toBe("accounts");
  });

  it("the absent-drive path does not change focusMode semantics (it used to be the skipped-drive path)", () => {
    // INVERTED 2026-08-08: this case used to assert the drive step was
    // `skipped: true` for a FREE non-trialing creator. There is no drive step
    // at all now, so it asserts ABSENCE instead — the property under test is
    // unchanged: whatever Drive does or does not do, only the focus-mode step's
    // own completed flag moves focus mode.
    //
    // ⛳ MOVED 2026-08-27: that step used to be "plan", so the two fixtures
    // varied `plannedPostCount`. They now vary `accountCount`, because the step
    // focus mode follows is "accounts" (owner: *"open planner shouldnt even be
    // a step"*). Drive is still the thing being proved irrelevant.
    const incomplete = buildCreatorOnboardingRoadmap({
      ...base,
      campaignCount: 1,
      accountCount: 0,
      plannedPostCount: 0,
      publishedPostCount: 0,
    });
    expect(incomplete.steps.map((s) => s.id)).not.toContain("drive");
    expect(incomplete.focusMode).toBe(true);

    const complete = buildCreatorOnboardingRoadmap({
      ...base,
      campaignCount: 1,
      accountCount: 1,
      plannedPostCount: 0,
      publishedPostCount: 0,
    });
    expect(complete.steps.map((s) => s.id)).not.toContain("drive");
    expect(complete.focusMode).toBe(false);
  });

  it("legacy creator with published posts but no connected account: reused step predicate yields focusMode true", () => {
    // ⛳ MOVED. Was "published posts but nothing planned": it documented that
    // focus mode reuses the gating STEP's exact done-condition rather than
    // inventing a "planned OR published" predicate, so publishing alone never
    // clears it. That step was "plan" until 2026-08-27 (owner: *"open planner
    // shouldnt even be a step"*) and is "accounts" now, so the fixture is a
    // creator with published history and zero live accounts. The property is
    // identical: a published post is NOT a substitute for the gating step.
    const r = buildCreatorOnboardingRoadmap({
      ...base,
      campaignCount: 1,
      driveLinked: true,
      accountCount: 0,
      plannedPostCount: 0,
      publishedPostCount: 1,
      requiresDrive: true,
    });
    // The "plan" step was removed 2026-08-27 (owner: *"open planner shouldnt
    // even be a step"*); focusMode now follows "accounts", which the rules it
    // carried moved to. Asserting its absence keeps it from creeping back.
    expect(r.steps.some((s) => (s.id as string) === "plan")).toBe(false);
    expect(r.steps.find((s) => s.id === "accounts")?.completed).toBe(false);
    expect(r.steps.find((s) => s.id === "publish")?.completed).toBe(true);
    expect(r.focusMode).toBe(true);
  });
});

describe("isNavUnlocked", () => {
  const early = buildCreatorOnboardingRoadmap(base).steps;
  const late = buildCreatorOnboardingRoadmap({
    ...base,
    campaignCount: 1,
    driveLinked: true,
    accountCount: 1,
    plannedPostCount: 1,
    publishedPostCount: 1,
    requiresDrive: true,
  }).steps;

  // The accounts surface is now a MODAL on the Auto Poster, so its NAV_RULES
  // key is ACCOUNTS_SURFACE_PATH rather than the deleted "/accounts" route.
  // The RULE is unchanged: still gated on the campaign step.
  it.each([ACCOUNTS_SURFACE_PATH] as const)("locks %s until campaign", (href) => {
    expect(isNavUnlocked(href, early)).toBe(false);
    expect(isNavUnlocked(href, late)).toBe(true);
  });

  it.each(["/finances"] as const)("locks %s until accounts", (href) => {
    const mid = buildCreatorOnboardingRoadmap({
      ...base,
      campaignCount: 1,
      driveLinked: true,
      accountCount: 0,
      plannedPostCount: 0,
      requiresDrive: true,
    }).steps;
    expect(isNavUnlocked(href, mid)).toBe(false);
    expect(isNavUnlocked(href, late)).toBe(true);
  });

  // ⛳ MOVED. Was "locks /inspiration until plan" with an account already
  // connected. The "plan" step is gone (owner 2026-08-27) and this route's
  // surviving prerequisite is "accounts", so the fixture withholds THAT.
  it.each(["/inspiration"] as const)("locks %s until accounts", (href) => {
    const mid = buildCreatorOnboardingRoadmap({
      ...base,
      campaignCount: 1,
      driveLinked: true,
      accountCount: 0,
      plannedPostCount: 0,
      requiresDrive: true,
    }).steps;
    expect(isNavUnlocked(href, mid)).toBe(false);
    expect(isNavUnlocked(href, late)).toBe(true);
  });

  // ⛳ MOVED. Was "locks %s until plan (not publish)". The "not publish" half is
  // the point of the case and it SURVIVES intact — these routes must open one
  // step before the first published post. Only the earlier step moved: "plan"
  // was deleted 2026-08-27 (owner: *"open planner shouldnt even be a step"*)
  // and NAV_RULES now names "accounts".
  it.each(["/tools", "/video-feedback"] as const)("locks %s until accounts (not publish)", (href) => {
    const mid = buildCreatorOnboardingRoadmap({
      ...base,
      campaignCount: 1,
      driveLinked: true,
      accountCount: 0,
      plannedPostCount: 0,
      publishedPostCount: 0,
      requiresDrive: true,
    }).steps;
    expect(isNavUnlocked(href, mid)).toBe(false);
    // Connected but not yet published: accounts step complete, publish step not
    // — this route must be unlocked already (it does not wait for publish).
    const connectedNotPublished = buildCreatorOnboardingRoadmap({
      ...base,
      campaignCount: 1,
      driveLinked: true,
      accountCount: 1,
      plannedPostCount: 0,
      publishedPostCount: 0,
      requiresDrive: true,
    }).steps;
    expect(isNavUnlocked(href, connectedNotPublished)).toBe(true);
    expect(isNavUnlocked(href, late)).toBe(true);
  });

  // ⛳ MOVED, AND TIGHTENED — this is owner instruction 2 of 2026-08-27:
  // *"portoflio should be gated until connect accounts is done"*. It used to
  // read "locks /dashboard/portfolio until a UGC Deal (not plan)" and asserted
  // that a deal ALONE opened it. The gate moved one step LATER, so the old
  // fixture (deal, no account) is now the negative case and proves the new rule
  // rather than losing the old one: a portfolio is built out of published work,
  // so opening it on a deal alone showed an empty shell.
  it.each(["/dashboard/portfolio"] as const)("locks %s until accounts, not merely a UGC Deal", (href) => {
    expect(isNavUnlocked(href, early)).toBe(false);
    const hasDealOnly = buildCreatorOnboardingRoadmap({
      ...base,
      campaignCount: 1,
      driveLinked: false,
      accountCount: 0,
      plannedPostCount: 0,
      publishedPostCount: 0,
      requiresDrive: true,
    }).steps;
    expect(isNavUnlocked(href, hasDealOnly)).toBe(false);
    const connected = buildCreatorOnboardingRoadmap({
      ...base,
      campaignCount: 1,
      driveLinked: false,
      accountCount: 1,
      plannedPostCount: 0,
      publishedPostCount: 0,
      requiresDrive: true,
    }).steps;
    expect(isNavUnlocked(href, connected)).toBe(true);
  });

  // ⛳ MOVED, same reasoning as /tools above: the "not publish" property is the
  // one under test and is untouched; the earlier prerequisite moved from the
  // deleted "plan" step to "accounts".
  it.each(["/referrals", "/dashboard"] as const)("locks %s until accounts (not publish)", (href) => {
    const mid = buildCreatorOnboardingRoadmap({
      ...base,
      campaignCount: 1,
      driveLinked: true,
      accountCount: 0,
      plannedPostCount: 0,
      publishedPostCount: 0,
      requiresDrive: true,
    }).steps;
    expect(isNavUnlocked(href, mid)).toBe(false);
    const connectedNotPublished = buildCreatorOnboardingRoadmap({
      ...base,
      campaignCount: 1,
      driveLinked: true,
      accountCount: 1,
      plannedPostCount: 0,
      publishedPostCount: 0,
      requiresDrive: true,
    }).steps;
    expect(isNavUnlocked(href, connectedNotPublished)).toBe(true);
    expect(isNavUnlocked(href, late)).toBe(true);
  });

  it("unlocks unknown paths", () => {
    // "/dashboard" (Analytics) is no longer an unknown path — it now shares
    // the "/referrals" plan-gate (owner directive: Analytics greys out +
    // locks in lockstep with the full-dashboard roadmap gate, same as
    // Finances/Referrals). Use a genuinely NAV_RULES-absent creator route.
    expect(isNavUnlocked("/posts/create", early)).toBe(true);
  });

  it("fails open when step missing", () => {
    expect(isNavUnlocked("/finances", [])).toBe(true);
  });
});

describe("navLockReason", () => {
  const early = buildCreatorOnboardingRoadmap(base).steps;
  const late = buildCreatorOnboardingRoadmap({
    ...base,
    campaignCount: 1,
    driveLinked: true,
    accountCount: 1,
    plannedPostCount: 1,
    publishedPostCount: 1,
    requiresDrive: true,
  }).steps;

  // Parameterized over the exact NAV_RULES table (route → required step →
  // required step's human title) — single source of truth pin. Adding a
  // route to NAV_RULES without a matching case here is a real gap, not a
  // false negative: this table IS the doc for "what should this say".
  //
  // ACCOUNTS_SURFACE_PATH now carries TWO prerequisites (campaign, then the
  // partner call — 2026-08-08). It still reads "Set up your deal" here
  // because `early` has no campaign and the FIRST unmet step wins; the
  // second rule has its own coverage in
  // lib/creator/__tests__/onboarding-gates-fail-safe.test.ts.
  it.each([
    [ACCOUNTS_SURFACE_PATH, "Set up your UGC deal"],
    ["/finances", "Connect your accounts"],
    // ⛳ EVERY REMAINING ROW MOVED TO "Connect your accounts" ON 2026-08-27.
    // /inspiration and /dashboard already read that (owner 2026-08-26). The
    // three that still read "Open your planner" — /tools, /video-feedback,
    // /referrals — did so because they waited on the "plan" step, and that step
    // was deleted (owner: *"open planner shouldnt even be a step"*); NAV_RULES
    // repointed them at "accounts", the surviving prerequisite.
    //
    // /dashboard/portfolio moved from "Set up your UGC deal" for a different
    // reason — owner: *"portoflio should be gated until connect accounts is
    // done"* — i.e. a tightening, not a step deletion.
    //
    // The table is still worth keeping for exactly the reason it always was: it
    // is the single place "what should this lock SAY" is written down, and a
    // NAV_RULES route with no row here is a real gap.
    ["/inspiration", "Connect your accounts"],
    ["/tools", "Connect your accounts"],
    ["/video-feedback", "Connect your accounts"],
    ["/dashboard/portfolio", "Connect your accounts"],
    ["/referrals", "Connect your accounts"],
    ["/dashboard", "Connect your accounts"],
  ] as const)("%s → \"Locked — %s to unlock\" while incomplete", (href, stepTitle) => {
    expect(navLockReason(href, early)).toBe(`Locked: ${stepTitle} to unlock`);
  });

  it.each([
    ACCOUNTS_SURFACE_PATH,
    "/finances",
    "/inspiration",
    "/tools",
    "/video-feedback",
    "/dashboard/portfolio",
    "/referrals",
    "/dashboard",
  ] as const)("%s → null once every step is completed", (href) => {
    expect(navLockReason(href, late)).toBeNull();
  });

  it("/finances unlocks the moment ITS required step (accounts) — not campaign — completes", () => {
    // campaign done, accounts NOT done: still locked (distinguishes the
    // per-route required step from "any earlier step").
    const midLocked = buildCreatorOnboardingRoadmap({
      ...base,
      campaignCount: 1,
      driveLinked: true,
      accountCount: 0,
      requiresDrive: true,
    }).steps;
    expect(navLockReason("/finances", midLocked)).toBe(
      "Locked: Connect your accounts to unlock",
    );

    const midUnlocked = buildCreatorOnboardingRoadmap({
      ...base,
      campaignCount: 1,
      driveLinked: true,
      accountCount: 1,
      requiresDrive: true,
    }).steps;
    expect(navLockReason("/finances", midUnlocked)).toBeNull();
  });

  it("returns null when the required step is SKIPPED (not just completed)", () => {
    // The real roadmap builder never marks "campaign" skippable ("discord" is
    // the only step that CAN be skipped today; "drive" was a second until
    // 2026-08-08 and "partner-call" a third until 2026-09-01, when the owner
    // removed it — *"dont make this a step for onboarding"*) — this synthetic
    // exercises navLockReason's `completed || skipped` branch directly,
    // proving skip alone (without completed=true) also unlocks.
    const steps: CreatorOnboardingStep[] = [
      {
        id: "campaign",
        title: "Set up your UGC deal",
        description: "d",
        href: "/campaigns",
        completed: false,
        skipped: true,
      },
    ];
    expect(navLockReason(ACCOUNTS_SURFACE_PATH, steps)).toBeNull();
  });

  it("returns null for a route with no NAV_RULES entry", () => {
    // "/dashboard" (Analytics) now HAS a NAV_RULES entry — see the dedicated
    // "/dashboard now shares the plan gate" test below. Use routes that
    // genuinely carry no rule.
    expect(navLockReason("/posts/create", early)).toBeNull();
    expect(navLockReason("/campaigns", early)).toBeNull();
  });

  // ⛳ MOVED. The property is LOCKSTEP — Analytics greys out and unlocks at the
  // same instant Referrals does — and that is what still gets asserted, by
  // comparing the two reasons rather than hard-coding one. Both routes waited on
  // the "plan" step; it was deleted 2026-08-27 (owner: *"open planner shouldnt
  // even be a step"*) and both moved together to "accounts", so lockstep held
  // through the change, which is the thing worth proving.
  it("/dashboard (Analytics) now shares the accounts gate with /referrals — owner directive: greyed out + locked in lockstep with the full-dashboard roadmap gate", () => {
    const midLocked = buildCreatorOnboardingRoadmap({
      ...base,
      campaignCount: 1,
      driveLinked: true,
      accountCount: 0,
      plannedPostCount: 0,
      requiresDrive: true,
    }).steps;
    expect(navLockReason("/dashboard", midLocked)).toBe(
      "Locked: Connect your accounts to unlock",
    );
    expect(navLockReason("/dashboard", midLocked)).toBe(
      navLockReason("/referrals", midLocked),
    );

    const midUnlocked = buildCreatorOnboardingRoadmap({
      ...base,
      campaignCount: 1,
      driveLinked: true,
      accountCount: 1,
      plannedPostCount: 0,
      requiresDrive: true,
    }).steps;
    expect(navLockReason("/dashboard", midUnlocked)).toBeNull();
    expect(navLockReason("/referrals", midUnlocked)).toBeNull();
  });

  it("fails open (null) when the required step can't be found in steps", () => {
    expect(navLockReason("/finances", [])).toBeNull();
  });

  // ⛳ FIXTURE MOVED (accountCount 1 → 0). With the moved rules this creator had
  // satisfied every route in the list, so the iff held VACUOUSLY — nothing was
  // locked, so nothing proved the two helpers agree while locked. Withholding
  // the account puts real locks back in the sweep.
  it("mirrors isNavUnlocked exactly: reason is non-null iff isNavUnlocked is false", () => {
    const mid = buildCreatorOnboardingRoadmap({
      ...base,
      campaignCount: 1,
      driveLinked: true,
      accountCount: 0,
      plannedPostCount: 0,
      requiresDrive: true,
    }).steps;
    const routes = [
      ACCOUNTS_SURFACE_PATH,
      "/finances",
      "/inspiration",
      "/tools",
      "/video-feedback",
      "/dashboard/portfolio",
      "/referrals",
      "/dashboard",
    ];
    for (const href of routes) {
      const unlocked = isNavUnlocked(href, mid);
      const reason = navLockReason(href, mid);
      expect(reason === null).toBe(unlocked);
    }
  });
});

// ⛳ RE-KEYED 2026-08-27 from the "plan" step to "accounts" (owner: *"open
// planner shouldnt even be a step"*). The 2026-07-17 directive this block
// exists for is unchanged and is the whole point: these tabs must NOT wait for
// a first published post. Only the earlier step they DO wait on moved.
describe("first-post-gated tabs unlock at accounts, not publish (owner directive 2026-07-17)", () => {
  // "/dashboard" (Analytics) joined this set later (owner directive: grey
  // out + lock Analytics in the sidebar in lockstep with the full-dashboard
  // roadmap gate — the exact condition that already locks Referrals here).
  const ACCOUNT_GATED_ROUTES = ["/tools", "/referrals", "/video-feedback", "/dashboard"] as const;

  it("connected-but-not-published creator: all four account-gated routes are unlocked", () => {
    const steps = buildCreatorOnboardingRoadmap({
      ...base,
      campaignCount: 1,
      driveLinked: true,
      accountCount: 1,
      plannedPostCount: 1,
      publishedPostCount: 0,
      requiresDrive: true,
    }).steps;

    for (const href of ACCOUNT_GATED_ROUTES) {
      expect(isNavUnlocked(href, steps)).toBe(true);
      expect(navLockReason(href, steps)).toBeNull();
    }

    // Routes gated at or before "accounts" are untouched by this change.
    expect(isNavUnlocked("/finances", steps)).toBe(true); // accounts done
    expect(isNavUnlocked("/inspiration", steps)).toBe(true); // accounts done
  });

  // ⛳ MOVED. Was "not-yet-planned creator … stay locked with plan-step copy".
  // The step and its copy are gone (owner 2026-08-27), so the fixture withholds
  // the ACCOUNT instead and the copy is that step's. Surviving property: all
  // four routes lock together and every one of them NAMES its blocking step, so
  // a creator is never told "locked" with no instruction.
  it("not-yet-connected creator: all four account-gated routes stay locked with accounts-step copy", () => {
    const steps = buildCreatorOnboardingRoadmap({
      ...base,
      campaignCount: 1,
      driveLinked: true,
      accountCount: 0,
      plannedPostCount: 0,
      publishedPostCount: 0,
      requiresDrive: true,
    }).steps;

    for (const href of ACCOUNT_GATED_ROUTES) {
      expect(isNavUnlocked(href, steps)).toBe(false);
      expect(navLockReason(href, steps)).toBe("Locked: Connect your accounts to unlock");
    }

    // ⚠️ FLIPPED WITH THE FIXTURE, NOT WEAKENED. /finances has always required
    // "accounts" and was unlocked here only because the old fixture had one.
    // It is withheld now, so /finances is locked — and it locks for the SAME
    // reason, which is the fact worth pinning.
    expect(isNavUnlocked("/finances", steps)).toBe(false);
    expect(navLockReason("/finances", steps)).toBe("Locked: Connect your accounts to unlock");
    // /inspiration waits on the same step — still locked, same as before.
    expect(isNavUnlocked("/inspiration", steps)).toBe(false);
    expect(navLockReason("/inspiration", steps)).toBe("Locked: Connect your accounts to unlock");
  });

  it("REVERSED 2026-08-26: /inspiration now ALSO requires an account, and the plan STEP itself is still untightened", () => {
    // ⛔ THIS PIN WAS DELIBERATELY INVERTED, BY THE OWNER, IN THE SENTENCE IT
    // WARNED ABOUT. It used to read "PINS the current (owner-endorsed)
    // non-transitivity: /inspiration unlocks on plannedPostCount alone, even
    // with accountCount: 0", and said that a future change making the gate
    // transitive "must fail this test loudly rather than silently locking
    // people out". It did fail loudly, which is exactly what it was for — and
    // then: *"same for inspiration page"*, gated on *"connected the social
    // media accounts"*. The gate is now transitive ON PURPOSE.
    //
    // ═══ THE PART THAT SURVIVED, AND IT IS THE SUBTLE HALF ═════════════════
    // The *step* "plan" is STILL `plannedPostCount > 0` and nothing else — no
    // accountCount, no videoId, no targets (lib/creator/onboarding-roadmap.ts).
    // What changed is the ROUTE rule, not the predicate. That distinction is
    // asserted below, because collapsing the two — "the planner needs an
    // account, so make the plan STEP require one" — would mean a creator who
    // planned before connecting could never tick a completed step, and the
    // roadmap would show 4/5 forever.
    const steps = buildCreatorOnboardingRoadmap({
      ...base,
      campaignCount: 1,
      driveLinked: false,
      accountCount: 0,
      plannedPostCount: 1,
      publishedPostCount: 0,
      requiresDrive: false,
    }).steps;

    // The ROUTE is now locked, and it names the account, not the planner.
    expect(isNavUnlocked("/inspiration", steps)).toBe(false);
    expect(navLockReason("/inspiration", steps)).toBe(
      "Locked: Connect your accounts to unlock",
    );
    // ⛔ THE STEP IS GONE (owner, 2026-08-27). The planner is a gated ROUTE now,
    // with no step of its own, so there is nothing left for planning alone to
    // tick. The surviving property is the one below: the route still waits on
    // an account.
    expect(steps.some((s) => (s.id as string) === "plan")).toBe(false);
    // And with an account, the route opens — the plan half was never the
    // blocker here, so nothing about the 2026-07-17 plan gate regressed.
    const connected = buildCreatorOnboardingRoadmap({
      ...base,
      campaignCount: 1,
      driveLinked: false,
      accountCount: 1,
      plannedPostCount: 1,
      publishedPostCount: 0,
      requiresDrive: false,
    }).steps;
    expect(isNavUnlocked("/inspiration", connected)).toBe(true);
  });

  it("/finances still needs accounts specifically (unaffected by the plan-gate move)", () => {
    const accountsIncomplete = buildCreatorOnboardingRoadmap({
      ...base,
      campaignCount: 1,
      driveLinked: true,
      accountCount: 0,
      plannedPostCount: 1,
      publishedPostCount: 1,
      requiresDrive: true,
    }).steps;
    expect(isNavUnlocked("/finances", accountsIncomplete)).toBe(false);
  });
});

describe("isStepComplete", () => {
  // INVERTED 2026-08-08. This used to be `isStepComplete(steps, "drive")` →
  // true, proving a SKIPPED drive step read as complete. "drive" is no longer
  // a `CreatorOnboardingStepId`, so that call will not even compile; the
  // equivalent skipped-step case moved to "discord"/"partner-call". It is now
  // carried by "discord" ALONE: "partner-call" stopped being a step on
  // 2026-09-01 (owner: *"dont make this a step for onboarding"*), so its line
  // below would no longer compile either. Kept (not deleted) so the
  // "skipped ⇒ complete" contract still has coverage in this describe block.
  it("treats a SKIPPED step as complete (the case the drive step used to cover)", () => {
    const steps = buildCreatorOnboardingRoadmap({ ...base, campaignCount: 1 }).steps;
    // Neither gate is configured here, so both are skipped, not completed.
    expect(steps.find((s) => s.id === "discord")?.skipped).toBe(true);
    expect(steps.find((s) => s.id === "discord")?.completed).toBe(false);
    expect(isStepComplete(steps, "discord")).toBe(true);
  });

  it("false for incomplete campaign", () => {
    const steps = buildCreatorOnboardingRoadmap(base).steps;
    expect(isStepComplete(steps, "campaign")).toBe(false);
  });

  it("true when step completed", () => {
    const steps = buildCreatorOnboardingRoadmap({ ...base, campaignCount: 1 }).steps;
    expect(isStepComplete(steps, "campaign")).toBe(true);
  });

  it("false for missing step id", () => {
    expect(isStepComplete([], "campaign")).toBe(false);
  });
});


describe("the discord onboarding step (the surviving half of the 2026-08-08 pair)", () => {
  // ⛳ WAS "the two 2026-08-08 onboarding steps (discord + partner call)". The
  // partner call stopped being a step on 2026-09-01 — owner, verbatim: *"dont
  // make this a step for onboarding"*. `partnerCallRequired: true` is dropped
  // from this fixture because the builder no longer reads it; the signal itself
  // survives (accepted-and-ignored) and is still pinned at the loader in
  // onboarding-roadmap-server.test.ts, which is where it still has meaning.
  const configured = {
    ...base,
    discordJoinConfigured: true,
  };

  it("orders the steps discord → credits → campaign → accounts → inspiration → publish", () => {
    // The ORDER is the product decision, not an implementation detail: the
    // owner tied Discord to account creation ("when they create a new account,
    // force them to join the discord") and the partner call to campaign
    // creation ("whenever a person makes a new campaign"), so each sits
    // immediately at the moment it was asked for.
    //
    // UPDATED 2026-08-08: "drive" sat between "partner-call" and "accounts"
    // until the owner dropped the Google Drive onboarding requirement.
    // UPDATED 2026-08-27: "plan" ("Open your planner") sat between "accounts"
    // and "publish" until the owner deleted it (*"open planner shouldnt even be
    // a step"*).
    // UPDATED 2026-09-01: "partner-call" ("Book your partner call") sat between
    // "campaign" and "accounts" until the owner deleted it (*"dont make this a
    // step for onboarding"*). All three are removals from the MIDDLE of the
    // list, not reshuffles — the surviving order still reads
    // discord-at-signup, then deal, then the accounts that deal needs.
    // UPDATED 2026-08-27 (same day): "inspiration" ("Use the inspiration
    // library") was ADDED between "accounts" and "publish" (owner: *"use
    // inspiration library should be a step just checking out the inspriatoin
    // library"*). Its position is itself the product decision this case exists
    // to pin: NAV_RULES gates "/inspiration" on "accounts", so a creator
    // cannot open the page — and so cannot complete the step — until their
    // accounts are connected. Ordering it BEFORE "accounts" would advertise a
    // step the creator is locked out of, which is why the order is asserted
    // rather than left to the implementation.
    const r = buildCreatorOnboardingRoadmap(
      { ...configured, requiresDrive: true },
      "PRO",
    );
    // ⛳ "editing" JOINED THE LIST 2026-09-04 (owner: *"I need to add, chekc out
    // editing page to it for pro and max plan"*), between "inspiration" and
    // "publish" — you check out the editing page before you publish your first
    // video, not after. This fixture is "PRO", which is why it appears at all:
    // on LITE and FREE the step is skipped and absent.
    // ⛳ "credits" AND "finances" JOINED 2026-09-05, when the owner handed over
    // the step videos: *"these are the videos you need to attach to the
    // onboarding items ... you might need to make more steps on onboarding for
    // some of these"*. `credits.mp4` and `finances.mp4` had no step, so they
    // got one each, both between "editing" and "publish".
    // ⛳ "credits" THEN MOVED TO SECOND, LATER THE SAME DAY, and its position is
    // now a ruling in its own right. Owner, walking their own onboarding:
    // *"For this step rename it to How boosted versus normal UGC deals and
    // credits work: have both the credits video and the boosted video under
    // that. Move this step above the campaign creation thing."* It teaches what
    // a UGC deal IS, so it has to come before the row that says to set one up.
    expect(r.steps.map((s) => s.id)).toEqual([
      "discord",
      "credits",
      "campaign",
      "accounts",
      "inspiration",
      "editing",
      "finances",
      "publish",
    ]);
    // INVERTED: pin the deleted steps GONE, so a resurrected one fails here
    // rather than quietly re-appearing in the checklist. "partner-call" joined
    // this list on 2026-09-01 (owner: *"dont make this a step for
    // onboarding"*) — it is the third id to be pinned absent, after "plan" and
    // "drive", and pinning it is the whole reason this assertion exists.
    for (const gone of ["plan", "drive", "partner-call"]) {
      expect(r.steps.some((st) => (st.id as string) === gone), gone).toBe(false);
    }
  });

  it("the discord step lands in the countable total when it applies", () => {
    // 7 → 6 → 5 → 4 → 5 → 4: three steps left the list, "drive" (2026-08-08),
    // "plan" (2026-08-27, owner: *"open planner shouldnt even be a step"*) and
    // "partner-call" (2026-09-01, owner: *"dont make this a step for
    // onboarding"*), and one joined it, "inspiration" (2026-08-27, owner: *"use
    // inspiration library should be a step just checking out the inspriatoin
    // library"*). The property is unchanged — when discord APPLIES it is
    // countable rather than quietly excluded.
    //
    // ⛳ The integer is now DERIVED from the countable id list rather than
    // hand-maintained. Three checklist edits in one night each cost a manual
    // recount of this line; naming the ids makes the next one self-evident and
    // makes a failure say WHICH step moved.

    //
    // ⚠️ THE DISCORD STEP IS COUNTABLE, AND THAT IS A SEPARATE FACT FROM THE
    // NUMBER. For a few minutes it was a permanent product-level "optional" and
    // dropped out of the count. The owner settled it the other way (2026-08-14:
    // *"joining discord should just be mandatory across all creators"*), so it
    // is counted here. `optional` survives with a narrower meaning —
    // "Discord gave us no usable answer" — which is asserted in
    // onboarding-gates-fail-safe.test.ts rather than here.
    const r = buildCreatorOnboardingRoadmap(
      { ...configured, requiresDrive: true },
      "PRO",
    );
    expect(countableIds(r)).toEqual([
      "discord",
      // ⛳ SECOND SINCE 2026-09-05, and countable on EVERY plan since the same
      // day: the step stopped being plan-skipped when it gained the
      // plan-neutral boosted lesson.
      "credits",
      "campaign",
      "accounts",
      "inspiration",
      // ⛳ ADDED 2026-09-04 — and it is COUNTABLE, not optional, on a PRO
      // fixture. Owner: *"I need to add, chekc out editing page to it for pro
      // and max plan"*. On LITE/FREE it is skipped, so it never lengthens their
      // denominator; see onboarding-roadmap-server.test.ts for that half.
      "editing",
      // ⛳ ADDED 2026-09-05 with its video, countable on every plan.
      "finances",
    ]);
    expect(r.total).toBe(countableIds(r).length);
    expect(r.trail).toHaveLength(countableIds(r).length);
    expect(r.steps.find((s) => s.id === "discord")?.optional).toBe(false);
  });

  it("the partner-call SURFACE is a real page, not an external calendar link", () => {
    // ⛳ RE-POINTED 2026-09-01, NOT DELETED. This used to read the removed
    // "partner-call" STEP's href (owner: *"dont make this a step for
    // onboarding"*). The property it pins has nothing to do with the checklist
    // and is still live: the booking URL is admin-owned data that can change
    // without a deploy, so everything that sends a creator to book points at
    // the in-app card that RESOLVES it rather than embedding a link that goes
    // stale. `PartnerCallCard` is still mounted at this path
    // (app/settings/page.tsx), so asserting the constant asserts the same fact
    // the step's href used to stand in for.
    expect(PARTNER_CALL_SURFACE_PATH).toBe("/settings");
    expect(PARTNER_CALL_SURFACE_PATH.startsWith("http")).toBe(false);
    // And it must stay UNGATEABLE, or the surface the booking lives on could be
    // locked shut by an admin nav rule.
    expect(CREATOR_UNGATEABLE_PATHS).toContain(PARTNER_CALL_SURFACE_PATH);
  });

  it("the discord step's href is the settings PAGE, never the OAuth start route", () => {
    // /api/oauth/discord/link 302s straight to discord.com. Sending a creator
    // there from a checklist would drop them on a consent screen with no
    // context and no way back.
    const step = buildCreatorOnboardingRoadmap(configured).steps.find(
      (s) => s.id === "discord",
    );
    expect(step?.href).toBe("/settings");
    expect(step?.href.startsWith("/api/")).toBe(false);
  });

  it("isStepComplete treats a SKIPPED gate as complete (the unconfigured path)", () => {
    const steps = buildCreatorOnboardingRoadmap(base).steps;
    expect(isStepComplete(steps, "discord")).toBe(true);
  });
});

describe("navLockStep — the one reader of NAV_RULES", () => {
  it("returns the FIRST unmet prerequisite when a route has several", () => {
    const nothingDone = buildCreatorOnboardingRoadmap({
      ...base,
      partnerCallRequired: true,
      partnerCallSatisfied: false,
    }).steps;
    // Campaign is listed first and is also unmet, so the creator is told about
    // the thing they can act on NOW rather than the last rule in the list.
    expect(navLockStep(ACCOUNTS_SURFACE_PATH, nothingDone)?.id).toBe("campaign");
  });

  it("moves to the SECOND prerequisite once the first is met", () => {
    // ⛳ RE-EXPRESSED 2026-09-01 ON THE SURVIVING PAIR, NOT DELETED. The
    // accounts surface used to wait on ["discord", "campaign", "partner-call"]
    // and this walked from the second to the third. The owner removed the
    // partner-call STEP (*"dont make this a step for onboarding"*), so the rule
    // is ["discord", "campaign"] — the SAME property is now the walk from
    // "discord" to "campaign", and it is still a genuine multi-prerequisite
    // route, which is what this case exists to pin.
    const discordDone = buildCreatorOnboardingRoadmap({
      ...base,
      discordJoinConfigured: true,
      discordJoined: true,
      campaignCount: 0,
    }).steps;
    // Discord is FIRST and is met; campaign is second and is not.
    expect(discordDone.find((s) => s.id === "discord")?.completed).toBe(true);
    expect(navLockStep(ACCOUNTS_SURFACE_PATH, discordDone)?.id).toBe("campaign");
  });

  it("is exactly the inverse of isNavUnlocked, and the source of navLockReason", () => {
    const steps = buildCreatorOnboardingRoadmap({
      ...base,
      campaignCount: 1,
    }).steps;
    for (const href of [ACCOUNTS_SURFACE_PATH, "/finances", "/dashboard", "/posts/create"]) {
      const step = navLockStep(href, steps);
      expect(isNavUnlocked(href, steps)).toBe(step === null);
      expect(navLockReason(href, steps)).toBe(
        step === null ? null : `Locked: ${step.title} to unlock`,
      );
    }
  });

  it("still fails OPEN on an empty step list (roadmap not loaded yet)", () => {
    expect(navLockStep(ACCOUNTS_SURFACE_PATH, [])).toBeNull();
    expect(navLockStep("/finances", [])).toBeNull();
  });

  it("a MISSING prerequisite does not mask a PRESENT, unmet one", () => {
    // Half-loaded roadmaps must not lock — but they must not silently UNLOCK a
    // rule that is genuinely visible and unmet either.
    // ⛳ RE-EXPRESSED 2026-09-01 ON A SURVIVING STEP, NOT DELETED. This was
    // built out of the "partner-call" step, which the owner removed (*"dont
    // make this a step for onboarding"*). The property is untouched and is
    // asserted the same way: the accounts rule names ["discord", "campaign"],
    // this array supplies ONLY the second one, and the missing "discord" must
    // fail open for itself WITHOUT masking the present, unmet "campaign".
    const onlyCampaign: CreatorOnboardingStep[] = [
      {
        id: "campaign",
        title: "Set up your UGC deal",
        description: "d",
        href: "/posts/create?tab=campaigns",
        completed: false,
        skipped: false,
      },
    ];
    expect(navLockStep(ACCOUNTS_SURFACE_PATH, onlyCampaign)?.id).toBe("campaign");
  });
});

describe("attachMediaToRoadmap — presentation only, never a completion signal", () => {
  const media: CreatorStepMedia = {
    lessonId: "lesson-1",
    title: "How to connect Instagram",
    videoUrl: "https://signed.example/web.mp4",
    durationSec: 154,
    pdfUrl: null,
    textContent: null,
    links: [],
    resources: [],
  };

  it("returns the same object when nothing is attached", () => {
    const roadmap = buildCreatorOnboardingRoadmap(base, "PRO");
    expect(attachMediaToRoadmap(roadmap, new Map())).toBe(roadmap);
  });

  it("hangs material on the matching step AND re-points nextStep at that same object", () => {
    // ⛳ `creditsVisited` ADDED 2026-09-05 — fixture upkeep, not a change of
    // subject. The "credits" step moved to SECOND that day, so without it the
    // first incomplete step is "credits" and every `nextStep` assertion below
    // would be a statement about the wrong row. The subject is still
    // `attachMediaToRoadmap`.
    const roadmap = buildCreatorOnboardingRoadmap(
      { ...base, campaignCount: 1, accountCount: 0, creditsVisited: true },
      "PRO",
    );
    expect(roadmap.nextStep?.id).toBe("accounts");

    const merged = attachMediaToRoadmap(roadmap, new Map([["accounts", [media]]]));
    const accounts = merged.steps.find((s) => s.id === "accounts");
    expect(accounts?.media).toEqual([media]);
    expect(merged.nextStep?.media).toEqual([media]);
    expect(merged.nextStep).toBe(accounts);
    expect(merged.pct).toBe(roadmap.pct);
    expect(merged.nextStep?.id).toBe("accounts");
    expect(merged.done).toBe(roadmap.done);
  });

  it("a step with no matching media is unchanged, including nextStep", () => {
    const roadmap = buildCreatorOnboardingRoadmap(
      { ...base, campaignCount: 1, accountCount: 0, creditsVisited: true },
      "PRO",
    );
    const merged = attachMediaToRoadmap(roadmap, new Map([["publish", [media]]]));
    expect(merged.steps.find((s) => s.id === "accounts")?.media).toBeUndefined();
    expect(merged.nextStep?.media).toBeUndefined();
    expect(merged.steps.find((s) => s.id === "publish")?.media).toEqual([media]);
  });
});

/**
 * ═══ THE TWO STEPS THE OWNER'S VIDEOS NEEDED (2026-09-05) ═══════════════════
 *
 * Owner, handing the seven step videos over, verbatim: *"these are the videos
 * you need to attach to the onboarding items, use the names of the files to
 * figure out what to attach, you might need to make more steps on onboarding
 * for some of these"*. `credits.mp4` and `finances.mp4` had nowhere to go, so
 * they got a step each.
 *
 * What these cases exist for is the ONE thing that is genuinely new: there are
 * now TWO plan-keyed steps, and they are keyed on DIFFERENT questions.
 */
describe("the credits and finances onboarding steps", () => {
  const configured = {
    ...base,
    campaignCount: 1,
    accountCount: 1,
    discordJoinConfigured: true,
    discordJoined: true,
    inspirationVisited: true,
    editingVisited: true,
  };

  it("credits sits second, immediately above campaign; finances between editing and publish", () => {
    // ⛳ MOVED 2026-09-05, LATER THE SAME DAY IT WAS ADDED. Both steps landed
    // between "editing" and "publish" that morning. Then the owner walked their
    // own onboarding and said, at the credits row: *"For this step rename it to
    // How boosted versus normal UGC deals and credits work: have both the
    // credits video and the boosted video under that. Move this step above the
    // campaign creation thing."*
    //
    // The POSITION is the ruling, not an implementation detail: the step now
    // teaches what a boosted UGC deal is, so it has to be read before the row
    // that says to set one up. "finances" did not move.
    const ids = buildCreatorOnboardingRoadmap(configured, "PRO").steps.map((s) => s.id);
    expect(ids.indexOf("credits")).toBe(ids.indexOf("campaign") - 1);
    expect(ids.indexOf("discord")).toBe(ids.indexOf("credits") - 1);
    expect(ids.slice(ids.indexOf("editing"))).toEqual(["editing", "finances", "publish"]);
  });

  it("credits is RENAMED, and says what both of its videos are about", () => {
    // Owner, verbatim, and this is the string a creator reads: *"rename it to
    // How boosted versus normal UGC deals and credits work"*.
    const step = buildCreatorOnboardingRoadmap(configured, "PRO").steps.find(
      (s) => s.id === "credits",
    );
    expect(step?.title).toBe("How boosted versus normal UGC deals and credits work");
    // The old copy described the credits half only, so it moved with the title.
    expect(step?.description).not.toBe(
      "What you have, what a post and an edit cost, and how to buy more.",
    );
    expect(step?.description).toMatch(/boosted/i);
    expect(step?.description).toMatch(/credits/i);
  });

  it("credits applies on EVERY plan — only its COMPLETION is credit-metered", () => {
    // ⛔ THIS CASE IS INVERTED FROM THE ONE IT REPLACES, AND THE INVERSION IS
    // THE RULING. It used to assert `skipped: true` on LITE, FREE and ADMIN —
    // owner spec Q8, *"LITE isn't credit-metered at all"* — which was right
    // while the step was only about credits.
    //
    // The owner then renamed it *"How boosted versus normal UGC deals and
    // credits work"* and put the boosted lesson on it. That half is
    // plan-neutral AND it is the second thing a creator meets, so skipping the
    // step would hide it from every LITE creator entirely. The step therefore
    // applies to everyone; what stayed plan-keyed is the PREDICATE.
    for (const plan of ["PRO", "MAX", "LITE", "FREE", "ADMIN"] as const) {
      const r = buildCreatorOnboardingRoadmap(configured, plan);
      expect(r.steps.find((s) => s.id === "credits")?.skipped, plan).toBe(false);
      expect(countableIds(r), plan).toContain("credits");
    }

    // METERED: /credits still has to be opened. `configured` does not visit it.
    for (const plan of ["PRO", "MAX"] as const) {
      const r = buildCreatorOnboardingRoadmap(configured, plan);
      expect(r.steps.find((s) => s.id === "credits")?.completed, plan).toBe(false);
      const visited = buildCreatorOnboardingRoadmap({ ...configured, creditsVisited: true }, plan);
      expect(visited.steps.find((s) => s.id === "credits")?.completed, plan).toBe(true);
    }

    // NOT METERED: there is nothing on /credits for them, so the lessons alone
    // finish it. ⚠️ NOT A FREE TICK — with lessons attached the walk still
    // holds the step until every required one is watched; that half is pinned
    // in onboarding-roadmap-sequence.test.ts. With none attached it completes
    // immediately, which is the honest answer for a step with nothing left to
    // ask. What matters here is that NO creator is stranded on it.
    // ⚠️ ULTRA is deliberately absent, and its absence is not a coverage gap.
    // The old `skipped` docblock named it because `isCreditMeteredPlan` takes
    // the full Prisma `Plan`, but `buildCreatorOnboardingRoadmap` takes
    // `CreatorPlan` = "FREE" | "LITE" | "PRO" | "MAX" | "ADMIN", so an ULTRA
    // plan cannot reach this function at all. Passing it here only type-errors.
    for (const plan of ["LITE", "FREE", "ADMIN"] as const) {
      const r = buildCreatorOnboardingRoadmap(configured, plan);
      expect(r.steps.find((s) => s.id === "credits")?.completed, plan).toBe(true);
      expect(r.nextStep?.id, plan).not.toBe("credits");
    }
  });

  it("finances applies to EVERY plan — getting paid is not a tier feature", () => {
    for (const plan of ["FREE", "LITE", "PRO", "MAX", "ADMIN"] as const) {
      const r = buildCreatorOnboardingRoadmap(configured, plan);
      expect(r.steps.find((s) => s.id === "finances")?.skipped, plan).toBe(false);
      expect(countableIds(r), plan).toContain("finances");
    }
  });

  it("both complete on the visit, and ONLY on the visit", () => {
    const unvisited = buildCreatorOnboardingRoadmap(configured, "MAX");
    expect(unvisited.steps.find((s) => s.id === "credits")?.completed).toBe(false);
    expect(unvisited.nextStep?.id).toBe("credits");

    const half = buildCreatorOnboardingRoadmap({ ...configured, creditsVisited: true }, "MAX");
    expect(half.steps.find((s) => s.id === "credits")?.completed).toBe(true);
    // ⛳ WAS "finances". "credits" moved to SECOND on 2026-09-05, so the row
    // after it is no longer the one that follows it in the code literal — every
    // step between them is already complete on this fixture, which is why the
    // next outstanding row is still "finances".
    expect(half.nextStep?.id).toBe("finances");

    const all = buildCreatorOnboardingRoadmap(
      { ...configured, creditsVisited: true, financesVisited: true },
      "MAX",
    );
    expect(all.steps.find((s) => s.id === "finances")?.completed).toBe(true);
    expect(all.nextStep).toBeNull();
    expect(all.pct).toBe(100);
  });

  it("point at the pages their videos are about", () => {
    const r = buildCreatorOnboardingRoadmap(configured, "MAX");
    expect(r.steps.find((s) => s.id === "credits")?.href).toBe("/credits");
    expect(r.steps.find((s) => s.id === "finances")?.href).toBe("/finances");
  });

  it("neither step gates a route, and neither route gained a new lock", () => {
    const r = buildCreatorOnboardingRoadmap(configured, "MAX");

    // ⛔ NEITHER NEW STEP IS A PREREQUISITE FOR ANYTHING. Same ruling as the
    // editing step the day before: these are checklist items, not locks.
    for (const rule of Object.values(r.navRules)) {
      expect(rule).not.toContain("credits");
      expect(rule).not.toContain("finances");
    }

    // ⛔ `/credits` IS UNGATED, AND NOT EVEN IN THE ADMIN'S CATALOGUE. It is
    // where a creator BUYS credits, which puts it in the same class as
    // "/pricing": a creator locked out of it cannot buy their way out of the
    // lock either. The plan story is told where it belongs instead —
    // `SidebarCredits` renders nothing at all on an unmetered plan.
    expect(Object.keys(r.navRules)).not.toContain("/credits");
    expect(CREATOR_GATEABLE_ROUTES.map((x) => x.href)).not.toContain("/credits");

    // ⚠️ `/finances` KEPT THE RULE IT ALREADY HAD, and that is not a trap. It
    // has been gated on "accounts" since before either of these steps existed,
    // and the finances STEP sits BELOW accounts in the sequence — so by the
    // time it is `current`, accounts is `done` and the page is open. A step
    // whose own href is locked when it becomes current is the dead end
    // `resolveCreatorNavRules`' cycle check exists to refuse.
    expect(r.navRules["/finances"]).toEqual(["accounts"]);
    const ids = r.steps.map((st) => st.id);
    expect(ids.indexOf("accounts")).toBeLessThan(ids.indexOf("finances"));
    expect(isNavUnlocked("/finances", r.steps, r.navRules)).toBe(true);
  });
});

/**
 * ═══ THE "CHECK OUT THE EDITING PAGE" STEP (owner, 2026-09-04) ══════════════
 *
 * Owner, verbatim: *"I need to add, chekc out editing page to it for pro and
 * max plan"*.
 *
 * The sibling of "inspiration": completed by GOING AND LOOKING. What is new
 * here, and what these cases exist for, is that it is the ONE tier-keyed step
 * on this checklist — the first since "drive" was deleted on 2026-08-08.
 */
describe("the editing onboarding step", () => {
  const configured = {
    ...base,
    campaignCount: 1,
    accountCount: 1,
    discordJoinConfigured: true,
    discordJoined: true,
    inspirationVisited: true,
    // ⛳ ADDED 2026-09-05, and it is fixture upkeep rather than a change of
    // subject. Every case in this block is about the EDITING step, and each one
    // asserts either `nextStep?.id === "editing"` or `nextStep === null` /
    // `pct === 100`. The two steps the owner's videos brought with them sit
    // AFTER editing, so leaving them unvisited would make every one of those
    // assertions a statement about "credits" instead.
    creditsVisited: true,
    financesVisited: true,
  };

  it("sits after inspiration, and before finances and publish", () => {
    const ids = buildCreatorOnboardingRoadmap(configured, "PRO").steps.map((s) => s.id);
    expect(ids.indexOf("editing")).toBe(ids.indexOf("inspiration") + 1);
    // ⛳ CHANGED 2026-09-05, AND THE OLD LINE WAS
    // `expect(ids.indexOf("editing")).toBe(ids.indexOf("publish") - 1)`.
    // "credits" and "finances" were inserted between them when the owner handed
    // over their videos (*"you might need to make more steps on onboarding for
    // some of these"*), so "editing" is no longer the last row before publish.
    // The property this case is really about — editing comes AFTER inspiration
    // and BEFORE publishing — is unchanged and still asserted.
    expect(ids.indexOf("editing")).toBeLessThan(ids.indexOf("publish"));
    // ⛳ "credits" LEFT THIS TAIL ON 2026-09-05, later the same day it joined
    // it. Owner: *"Move this step above the campaign creation thing."* It now
    // sits second, so what follows "editing" is "finances" and "publish".
    expect(ids.slice(ids.indexOf("editing"))).toEqual(["editing", "finances", "publish"]);
  });

  it("applies on PRO, MAX and ADMIN, and is ABSENT on LITE and FREE", () => {
    // ADMIN is included deliberately: `isLiteEditingLocked` leaves ADMIN open
    // (they run the marketplace), so the checklist agrees with the page guard
    // rather than inventing a third answer about who editing is for.
    for (const plan of ["PRO", "MAX", "ADMIN"] as const) {
      const step = buildCreatorOnboardingRoadmap(configured, plan).steps.find(
        (s) => s.id === "editing",
      );
      expect(step?.skipped, plan).toBe(false);
      expect(countableIds(buildCreatorOnboardingRoadmap(configured, plan)), plan).toContain(
        "editing",
      );
    }
    for (const plan of ["LITE", "FREE"] as const) {
      const r = buildCreatorOnboardingRoadmap(configured, plan);
      expect(r.steps.find((s) => s.id === "editing")?.skipped, plan).toBe(true);
      // ABSENT, not "shown and unticked": `skipped` is what the card filters on
      // and what keeps it out of done/total/pct/trail/nextStep.
      expect(countableIds(r), plan).not.toContain("editing");
      expect(r.nextStep?.id, plan).not.toBe("editing");
    }
  });

  it("a LITE creator's denominator and 100% are untouched by the new step", () => {
    const lite = buildCreatorOnboardingRoadmap(configured, "LITE");
    const free = buildCreatorOnboardingRoadmap(configured, "FREE");
    // ⛳ "finances" ADDED 2026-09-05 — it applies to every plan, LITE included,
    // so it lengthens LITE's denominator by one and the fixture visits it
    // below.
    // ⛳ SO IS "credits", SINCE LATER THAT DAY. It used to be absent here for
    // the same reason "editing" is (LITE is outside the credit system, owner
    // spec Q8). The rename put a plan-neutral boosted lesson on it, so it
    // applies to LITE too — and it still reaches 100%, because on an unmetered
    // plan the step completes without a visit to /credits.
    expect(countableIds(lite)).toEqual([
      "discord",
      "credits",
      "campaign",
      "accounts",
      "inspiration",
      "finances",
    ]);
    expect(lite.total).toBe(countableIds(lite).length);
    expect(lite.pct).toBe(100);
    expect(free.pct).toBe(100);
    expect(lite.nextStep).toBeNull();
  });

  it("completes on the visit, and ONLY on the visit", () => {
    const unvisited = buildCreatorOnboardingRoadmap(configured, "PRO");
    expect(unvisited.steps.find((s) => s.id === "editing")?.completed).toBe(false);
    // It is the outstanding step, so it is what the card's one CTA points at.
    expect(unvisited.nextStep?.id).toBe("editing");
    expect(unvisited.pct).toBeLessThan(100);

    const visited = buildCreatorOnboardingRoadmap(
      { ...configured, editingVisited: true },
      "PRO",
    );
    expect(visited.steps.find((s) => s.id === "editing")?.completed).toBe(true);
    expect(visited.nextStep).toBeNull();
    expect(visited.pct).toBe(100);
  });

  it("points at /editing — the same href the sidebar row carries", () => {
    const step = buildCreatorOnboardingRoadmap(configured, "PRO").steps.find(
      (s) => s.id === "editing",
    );
    expect(step?.href).toBe(LITE_EDITING_NAV_HREF);
    expect(step?.href).toBe("/editing");
  });

  /**
   * ⚠️ THE DEAD END THIS CLOSES. `/editing` redirects a creator whose own
   * auto-editing switch is off (app/editing/require-editing-access.ts). A
   * REQUIRED step pointing at a page that bounces them would hold them in
   * onboarding forever: `creatorOnboardingBounce` lets them onto the step's own
   * pathname, the guard throws them to /posts/create, and the bounce sends them
   * back to /roadmap with the same step outstanding.
   *
   * Same rule as `discordJoinConfigured`: never show a step nobody can complete.
   */
  it("is SKIPPED when the creator turned auto-editing off, so nobody is wedged", () => {
    const off = buildCreatorOnboardingRoadmap(
      { ...configured, editingAutoEnabled: false },
      "PRO",
    );
    expect(off.steps.find((s) => s.id === "editing")?.skipped).toBe(true);
    expect(off.nextStep).toBeNull();
    expect(off.pct).toBe(100);

    // ABSENT ⇒ ON. A caller that does not pass the switch (a fixture, a
    // client-side rebuild) must get the step, matching the column's default and
    // the guard's "a missing row is not a switched-off row" reading.
    expect(
      buildCreatorOnboardingRoadmap(configured, "PRO").steps.find((s) => s.id === "editing")
        ?.skipped,
    ).toBe(false);
  });

  /**
   * IT IS A CHECKLIST ITEM, NOT A GATE. `NAV_RULES` was deliberately left
   * alone: no route waits on this step, and the step's own route waits on
   * nothing. /editing already has two server guards of its own, which is where
   * editing access is actually enforced.
   */
  it("locks no route — NAV_RULES never names it, and /editing is not gated", () => {
    const unvisited = buildCreatorOnboardingRoadmap(configured, "PRO");
    const gatedRoutes = ["/finances", "/tools", "/inspiration", ACCOUNTS_SURFACE_PATH];
    for (const route of gatedRoutes) {
      // Every gated route still opens on the same prerequisites as before —
      // this creator has met them all, and the outstanding editing step does
      // not close any of them.
      expect(isNavUnlocked(route, unvisited.steps, unvisited.navRules), route).toBe(true);
    }
    // No rule names the step, so nothing can be locked BY it.
    expect(Object.values(unvisited.navRules).flat()).not.toContain("editing");
    // And the step's own destination is ungated.
    expect(isNavUnlocked("/editing", unvisited.steps, unvisited.navRules)).toBe(true);
    expect(navLockStep("/editing", unvisited.steps, unvisited.navRules)).toBeNull();
  });
});

describe("creatorBounceNotice — the bounce says why (2026-09-06)", () => {
  /**
   * The bounce itself was never the bug; the SILENCE was. Measured on the QA
   * lanes: `goto /credits` landed on /roadmap and `goto /posts/create?tab=campaigns`
   * landed on /roadmap, both with no message, no toast and no explanation —
   * and neither sidebar row carries a "Locked:" caption, because
   * `/posts/create` is in CREATOR_UNGATEABLE_PATHS and no nav rule can name it.
   */
  it("names the page when the gating catalogue knows it", () => {
    for (const known of CREATOR_GATEABLE_ROUTES) {
      const notice = creatorBounceNotice(known.href);
      expect(notice, known.href).toContain(known.label);
      expect(notice, known.href).toContain("finish setting up");
    }
  });

  it("does NOT label the ungateable page with the gateable MODAL's name", () => {
    // The trap: CREATOR_GATEABLE_ROUTES holds "/posts/create?accounts=1" (the
    // accounts modal, gateable) while "/posts/create" (the page under it) is
    // ungateable. Stripping the query off the catalogue side matches the page
    // against the modal and calls it "Connect accounts panel" — the exact
    // confusion this sentence exists to avoid, and the asymmetry
    // CREATOR_UNGATEABLE_PATHS' docblock calls load-bearing.
    expect(creatorBounceNotice(ACCOUNTS_SURFACE_PATH)).toContain(
      "Connect accounts panel",
    );
    expect(creatorBounceNotice(ACCOUNTS_SURFACE_PATHNAME)).not.toContain(
      "Connect accounts panel",
    );
  });

  it("still explains an UNGATEABLE page, which can never be in the catalogue", () => {
    // `/posts/create` is the case that made this necessary: ungateable, so it
    // is absent from CREATOR_GATEABLE_ROUTES by construction and can never
    // carry a padlock. A creator still deserves a sentence.
    const notice = creatorBounceNotice("/posts/create?tab=campaigns");
    expect(notice).toBe(
      "That page unlocks when you finish setting up. Here is what is left.",
    );
  });

  it("matches on the PATHNAME, so a query does not defeat the label", () => {
    const known = CREATOR_GATEABLE_ROUTES.find((r) => !r.href.includes("?"));
    expect(known).toBeDefined();
    expect(creatorBounceNotice(`${known!.href}?tab=x#y`)).toContain(known!.label);
  });

  it("renders NOTHING for input that is not a plain in-app path", () => {
    // This string arrives from the URL bar. It is only ever read, never
    // followed — but a value that is not a path must produce no sentence
    // rather than an odd one.
    for (const bad of [
      null,
      undefined,
      "",
      "   ",
      "dashboard",
      "//evil.example/x",
      "https://evil.example",
      "javascript:alert(1)",
    ]) {
      expect(creatorBounceNotice(bad as string | null | undefined), String(bad)).toBeNull();
    }
  });

  it("is null-safe for a non-string, so a malformed query cannot throw the page", () => {
    expect(creatorBounceNotice(123 as unknown as string)).toBeNull();
    expect(creatorBounceNotice({} as unknown as string)).toBeNull();
  });
});
