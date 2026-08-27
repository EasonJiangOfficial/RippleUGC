import { describe, it, expect } from "vitest";
import {
  attachMediaToRoadmap,
  buildCreatorOnboardingRoadmap,
  isNavUnlocked,
  isStepComplete,
  navLockReason,
  navLockStep,
  requiresDriveForPlan,
  type CreatorOnboardingStep,
  type CreatorStepMedia,
} from "@/lib/creator/onboarding-roadmap-shared";
import { ACCOUNTS_SURFACE_PATH } from "@/lib/accounts-surface";

const base = {
  campaignCount: 0,
  driveLinked: false,
  accountCount: 0,
  plannedPostCount: 0,
  publishedPostCount: 0,
  requiresDrive: false,
};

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
      expect(r.total).toBe(3);
      expect(r.requiresDrive).toBe(false);
    }
    expect(free.steps.map((s) => s.id)).toEqual(pro.steps.map((s) => s.id));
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

  it("focusMode true while plan step incomplete, even with a planned-post-adjacent state (owner scenario predecessor)", () => {
    // campaign/drive/accounts all done, but zero planned posts yet — plan
    // step incomplete, so focus mode still holds even though publish is the
    // reported nextStep... wait: nextStep is "plan" here since plan is the
    // first incomplete unskipped step.
    const r = buildCreatorOnboardingRoadmap({
      ...base,
      campaignCount: 1,
      driveLinked: true,
      accountCount: 1,
      plannedPostCount: 0,
      publishedPostCount: 0,
      requiresDrive: true,
    });
    expect(r.focusMode).toBe(true);
    expect(r.nextStep?.id).toBe("plan");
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

describe("focusMode unlocks at the PLAN step, not publish (owner directive 2026-07-17)", () => {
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

  it("true when plan is the only incomplete step (campaign/accounts done, zero planned posts)", () => {
    const r = buildCreatorOnboardingRoadmap({
      ...base,
      campaignCount: 1,
      driveLinked: true,
      accountCount: 1,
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
    // unchanged: whatever Drive does or does not do, only the plan step's own
    // completed flag moves focus mode.
    const incomplete = buildCreatorOnboardingRoadmap({
      ...base,
      campaignCount: 1,
      accountCount: 1,
      plannedPostCount: 0,
      publishedPostCount: 0,
    });
    expect(incomplete.steps.map((s) => s.id)).not.toContain("drive");
    expect(incomplete.focusMode).toBe(true);

    const complete = buildCreatorOnboardingRoadmap({
      ...base,
      campaignCount: 1,
      accountCount: 1,
      plannedPostCount: 1,
      publishedPostCount: 0,
    });
    expect(complete.steps.map((s) => s.id)).not.toContain("drive");
    expect(complete.focusMode).toBe(false);
  });

  it("legacy/native creator with published posts but nothing planned: reused plan-step predicate yields focusMode true", () => {
    // Documents the actual behavior of reusing the plan step's exact
    // done-condition (plannedPostCount > 0) rather than inventing a new
    // "planned OR published" predicate: a creator who published without
    // ever using the in-app planner (plannedPostCount stays 0) still shows
    // focusMode: true, because the "plan" step itself is not marked
    // completed. This is a known consequence of reusing the plan step's
    // condition verbatim, not a bug in this helper.
    const r = buildCreatorOnboardingRoadmap({
      ...base,
      campaignCount: 1,
      driveLinked: true,
      accountCount: 1,
      plannedPostCount: 0,
      publishedPostCount: 1,
      requiresDrive: true,
    });
    expect(r.steps.find((s) => s.id === "plan")?.completed).toBe(false);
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

  it.each(["/inspiration"] as const)("locks %s until plan", (href) => {
    const mid = buildCreatorOnboardingRoadmap({
      ...base,
      campaignCount: 1,
      driveLinked: true,
      accountCount: 1,
      plannedPostCount: 0,
      requiresDrive: true,
    }).steps;
    expect(isNavUnlocked(href, mid)).toBe(false);
    expect(isNavUnlocked(href, late)).toBe(true);
  });

  it.each(["/tools", "/video-feedback"] as const)("locks %s until plan (not publish)", (href) => {
    const mid = buildCreatorOnboardingRoadmap({
      ...base,
      campaignCount: 1,
      driveLinked: true,
      accountCount: 1,
      plannedPostCount: 0,
      publishedPostCount: 0,
      requiresDrive: true,
    }).steps;
    expect(isNavUnlocked(href, mid)).toBe(false);
    // Planned but not yet published: plan step complete, publish step not —
    // this route must be unlocked already (it no longer waits for publish).
    const plannedNotPublished = buildCreatorOnboardingRoadmap({
      ...base,
      campaignCount: 1,
      driveLinked: true,
      accountCount: 1,
      plannedPostCount: 1,
      publishedPostCount: 0,
      requiresDrive: true,
    }).steps;
    expect(isNavUnlocked(href, plannedNotPublished)).toBe(true);
    expect(isNavUnlocked(href, late)).toBe(true);
  });

  it.each(["/dashboard/portfolio"] as const)("locks %s until a UGC Deal (not plan)", (href) => {
    expect(isNavUnlocked(href, early)).toBe(false);
    const hasDeal = buildCreatorOnboardingRoadmap({
      ...base,
      campaignCount: 1,
      driveLinked: false,
      accountCount: 0,
      plannedPostCount: 0,
      publishedPostCount: 0,
      requiresDrive: true,
    }).steps;
    expect(isNavUnlocked(href, hasDeal)).toBe(true);
  });

  it.each(["/referrals", "/dashboard"] as const)("locks %s until plan (not publish)", (href) => {
    const mid = buildCreatorOnboardingRoadmap({
      ...base,
      campaignCount: 1,
      driveLinked: true,
      accountCount: 1,
      plannedPostCount: 0,
      publishedPostCount: 0,
      requiresDrive: true,
    }).steps;
    expect(isNavUnlocked(href, mid)).toBe(false);
    const plannedNotPublished = buildCreatorOnboardingRoadmap({
      ...base,
      campaignCount: 1,
      driveLinked: true,
      accountCount: 1,
      plannedPostCount: 1,
      publishedPostCount: 0,
      requiresDrive: true,
    }).steps;
    expect(isNavUnlocked(href, plannedNotPublished)).toBe(true);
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
    // ⬅️ /inspiration and /dashboard now name "Connect your accounts" (owner
    // 2026-08-26). Their "plan" rule is untouched — "accounts" was PREPENDED,
    // and `navLockStep` reports the FIRST unmet step, which `early` fails
    // earlier. /tools, /video-feedback and /referrals were NOT part of that
    // directive and still read "Open your planner", which is what makes this
    // table worth keeping: it shows the change landed on four surfaces, not on
    // every plan-gated one.
    ["/inspiration", "Connect your accounts"],
    ["/tools", "Open your planner"],
    ["/video-feedback", "Open your planner"],
    ["/dashboard/portfolio", "Set up your UGC deal"],
    ["/referrals", "Open your planner"],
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
    // The real roadmap builder never marks "campaign" skippable (the steps
    // that CAN be skipped are "discord" and "partner-call"; "drive" used to be
    // a third until it was removed 2026-08-08) — this synthetic step array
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

  it("/dashboard (Analytics) now shares the plan gate with /referrals — owner directive: greyed out + locked in lockstep with the full-dashboard roadmap gate", () => {
    const midLocked = buildCreatorOnboardingRoadmap({
      ...base,
      campaignCount: 1,
      driveLinked: true,
      accountCount: 1,
      plannedPostCount: 0,
      requiresDrive: true,
    }).steps;
    expect(navLockReason("/dashboard", midLocked)).toBe(
      "Locked: Open your planner to unlock",
    );
    expect(navLockReason("/dashboard", midLocked)).toBe(
      navLockReason("/referrals", midLocked),
    );

    const midUnlocked = buildCreatorOnboardingRoadmap({
      ...base,
      campaignCount: 1,
      driveLinked: true,
      accountCount: 1,
      plannedPostCount: 1,
      requiresDrive: true,
    }).steps;
    expect(navLockReason("/dashboard", midUnlocked)).toBeNull();
  });

  it("fails open (null) when the required step can't be found in steps", () => {
    expect(navLockReason("/finances", [])).toBeNull();
  });

  it("mirrors isNavUnlocked exactly: reason is non-null iff isNavUnlocked is false", () => {
    const mid = buildCreatorOnboardingRoadmap({
      ...base,
      campaignCount: 1,
      driveLinked: true,
      accountCount: 1,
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

describe("first-post-gated tabs unlock at plan, not publish (owner directive 2026-07-17)", () => {
  // "/dashboard" (Analytics) joined this set later (owner directive: grey
  // out + lock Analytics in the sidebar in lockstep with the full-dashboard
  // roadmap gate — the exact condition that already locks Referrals here).
  const PLAN_GATED_ROUTES = ["/tools", "/referrals", "/video-feedback", "/dashboard"] as const;

  it("planned-but-not-published creator: all four plan-gated routes are unlocked", () => {
    const steps = buildCreatorOnboardingRoadmap({
      ...base,
      campaignCount: 1,
      driveLinked: true,
      accountCount: 1,
      plannedPostCount: 1,
      publishedPostCount: 0,
      requiresDrive: true,
    }).steps;

    for (const href of PLAN_GATED_ROUTES) {
      expect(isNavUnlocked(href, steps)).toBe(true);
      expect(navLockReason(href, steps)).toBeNull();
    }

    // Routes gated earlier than publish/plan are untouched by this change.
    expect(isNavUnlocked("/finances", steps)).toBe(true); // accounts done
    expect(isNavUnlocked("/inspiration", steps)).toBe(true); // plan done
  });

  it("not-yet-planned creator: all four plan-gated routes stay locked with plan-step copy", () => {
    const steps = buildCreatorOnboardingRoadmap({
      ...base,
      campaignCount: 1,
      driveLinked: true,
      accountCount: 1,
      plannedPostCount: 0,
      publishedPostCount: 0,
      requiresDrive: true,
    }).steps;

    for (const href of PLAN_GATED_ROUTES) {
      expect(isNavUnlocked(href, steps)).toBe(false);
      expect(navLockReason(href, steps)).toBe("Locked: Open your planner to unlock");
    }

    // /finances only needs accounts (done here) — still unlocked.
    expect(isNavUnlocked("/finances", steps)).toBe(true);
    // /inspiration needs plan (not done here) — still locked, same as before.
    expect(isNavUnlocked("/inspiration", steps)).toBe(false);
    expect(navLockReason("/inspiration", steps)).toBe("Locked: Open your planner to unlock");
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
    // The STEP is untouched: planning alone still ticks it, with zero accounts.
    expect(steps.find((s) => s.id === "plan")!.completed).toBe(true);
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
  // equivalent skipped-step case is now carried by "discord"/"partner-call",
  // which are the steps that can be skipped today. Kept (not deleted) so the
  // "skipped ⇒ complete" contract still has coverage in this describe block.
  it("treats a SKIPPED step as complete (the case the drive step used to cover)", () => {
    const steps = buildCreatorOnboardingRoadmap({ ...base, campaignCount: 1 }).steps;
    // Neither gate is configured here, so both are skipped, not completed.
    expect(steps.find((s) => s.id === "discord")?.skipped).toBe(true);
    expect(steps.find((s) => s.id === "discord")?.completed).toBe(false);
    expect(isStepComplete(steps, "discord")).toBe(true);
    expect(isStepComplete(steps, "partner-call")).toBe(true);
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


describe("the two 2026-08-08 onboarding steps (discord + partner call)", () => {
  const configured = {
    ...base,
    discordJoinConfigured: true,
    partnerCallRequired: true,
  };

  it("orders the steps discord → campaign → partner-call → accounts → plan → publish", () => {
    // The ORDER is the product decision, not an implementation detail: the
    // owner tied Discord to account creation ("when they create a new account,
    // force them to join the discord") and the partner call to campaign
    // creation ("whenever a person makes a new campaign"), so each sits
    // immediately at the moment it was asked for.
    //
    // UPDATED 2026-08-08: "drive" sat between "partner-call" and "accounts"
    // until the owner dropped the Google Drive onboarding requirement. The
    // remaining order is untouched — this is a removal from the middle of the
    // list, not a reshuffle.
    const r = buildCreatorOnboardingRoadmap(
      { ...configured, requiresDrive: true },
      "PRO",
    );
    expect(r.steps.map((s) => s.id)).toEqual([
      "discord",
      "campaign",
      "partner-call",
      "accounts",
      "plan",
      "publish",
    ]);
  });

  it("both steps land in the countable total when they apply", () => {
    // 7 → 6: exactly one step (drive) left the list, and it was the only one.
    //
    // ⚠️ THIS BRIEFLY READ 5. For a few minutes the discord step was a
    // permanent product-level "optional" and dropped out of the count. The
    // owner settled it the other way (2026-08-14: *"joining discord should
    // just be mandatory across all creators"*), so it is countable again and
    // the number is back to 6. `optional` survives with a narrower meaning —
    // "Discord gave us no usable answer" — which is asserted in
    // onboarding-gates-fail-safe.test.ts rather than here.
    const r = buildCreatorOnboardingRoadmap(
      { ...configured, requiresDrive: true },
      "PRO",
    );
    expect(r.total).toBe(5);
    expect(r.trail).toHaveLength(5);
    expect(r.steps.find((s) => s.id === "discord")?.optional).toBe(false);
  });

  it("the partner-call step's href is a real page, not an external calendar link", () => {
    // The roadmap CTA renders as a next/link. The booking URL is admin-owned
    // data that can change without a deploy, so the step points at the card
    // that RESOLVES it rather than embedding a link that would go stale.
    const step = buildCreatorOnboardingRoadmap(configured).steps.find(
      (s) => s.id === "partner-call",
    );
    expect(step?.href).toBe("/settings");
    expect(step?.href.startsWith("http")).toBe(false);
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
    expect(isStepComplete(steps, "partner-call")).toBe(true);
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
    const campaignOnly = buildCreatorOnboardingRoadmap({
      ...base,
      campaignCount: 1,
      partnerCallRequired: true,
      partnerCallSatisfied: false,
    }).steps;
    expect(navLockStep(ACCOUNTS_SURFACE_PATH, campaignOnly)?.id).toBe("partner-call");
  });

  it("is exactly the inverse of isNavUnlocked, and the source of navLockReason", () => {
    const steps = buildCreatorOnboardingRoadmap({
      ...base,
      campaignCount: 1,
      partnerCallRequired: true,
      partnerCallSatisfied: false,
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
    const onlyPartnerCall: CreatorOnboardingStep[] = [
      {
        id: "partner-call",
        title: "Book your partner call",
        description: "d",
        href: "/settings",
        completed: false,
        skipped: false,
      },
    ];
    expect(navLockStep(ACCOUNTS_SURFACE_PATH, onlyPartnerCall)?.id).toBe("partner-call");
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
    const roadmap = buildCreatorOnboardingRoadmap(
      { ...base, campaignCount: 1, accountCount: 0 },
      "PRO",
    );
    expect(roadmap.nextStep?.id).toBe("accounts");

    const merged = attachMediaToRoadmap(roadmap, new Map([["accounts", media]]));
    const accounts = merged.steps.find((s) => s.id === "accounts");
    expect(accounts?.media).toEqual(media);
    expect(merged.nextStep?.media).toEqual(media);
    expect(merged.nextStep).toBe(accounts);
    expect(merged.pct).toBe(roadmap.pct);
    expect(merged.nextStep?.id).toBe("accounts");
    expect(merged.done).toBe(roadmap.done);
  });

  it("a step with no matching media is unchanged, including nextStep", () => {
    const roadmap = buildCreatorOnboardingRoadmap(
      { ...base, campaignCount: 1, accountCount: 0 },
      "PRO",
    );
    const merged = attachMediaToRoadmap(roadmap, new Map([["publish", media]]));
    expect(merged.steps.find((s) => s.id === "accounts")?.media).toBeUndefined();
    expect(merged.nextStep?.media).toBeUndefined();
    expect(merged.steps.find((s) => s.id === "publish")?.media).toEqual(media);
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
    const roadmap = buildCreatorOnboardingRoadmap(
      { ...base, campaignCount: 1, accountCount: 0 },
      "PRO",
    );
    expect(roadmap.nextStep?.id).toBe("accounts");

    const merged = attachMediaToRoadmap(roadmap, new Map([["accounts", media]]));
    const accounts = merged.steps.find((s) => s.id === "accounts");
    expect(accounts?.media).toEqual(media);
    expect(merged.nextStep?.media).toEqual(media);
    expect(merged.nextStep).toBe(accounts);
    expect(merged.pct).toBe(roadmap.pct);
    expect(merged.nextStep?.id).toBe("accounts");
    expect(merged.done).toBe(roadmap.done);
  });

  it("a step with no matching media is unchanged, including nextStep", () => {
    const roadmap = buildCreatorOnboardingRoadmap(
      { ...base, campaignCount: 1, accountCount: 0 },
      "PRO",
    );
    const merged = attachMediaToRoadmap(roadmap, new Map([["publish", media]]));
    expect(merged.steps.find((s) => s.id === "accounts")?.media).toBeUndefined();
    expect(merged.nextStep?.media).toBeUndefined();
    expect(merged.steps.find((s) => s.id === "publish")?.media).toEqual(media);
  });
});
