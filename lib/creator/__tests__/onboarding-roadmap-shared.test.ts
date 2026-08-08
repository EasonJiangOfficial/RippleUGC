import { describe, it, expect } from "vitest";
import {
  buildCreatorOnboardingRoadmap,
  isNavUnlocked,
  isStepComplete,
  navLockReason,
  navLockStep,
  requiresDriveForPlan,
  type CreatorOnboardingStep,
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

describe("requiresDriveForPlan", () => {
  // ULTRA is absent: spec Q17 deleted the tier, and `CreatorPlan` is the
  // app-level `PlanTier` union, so naming it here would not even compile.
  // A residual DB row narrows to MAX before it reaches this function.
  it.each([
    ["FREE", false, false],
    ["FREE", true, true],
    ["PRO", false, true],
    ["MAX", false, true],
    ["ADMIN", false, true],
  ] as const)("plan=%s trialing=%s → %s", (plan, trialing, expected) => {
    expect(requiresDriveForPlan(plan, trialing)).toBe(expected);
  });
});

describe("buildCreatorOnboardingRoadmap", () => {
  it("skips drive for free non-trial", () => {
    const r = buildCreatorOnboardingRoadmap({ ...base, campaignCount: 1 });
    expect(r.steps.find((s) => s.id === "drive")?.skipped).toBe(true);
    expect(r.total).toBe(4);
  });

  it("includes drive for PRO users", () => {
    const r = buildCreatorOnboardingRoadmap(
      { ...base, campaignCount: 1, requiresDrive: true },
      "PRO",
    );
    expect(r.steps.find((s) => s.id === "drive")?.skipped).toBe(false);
    expect(r.total).toBe(5);
  });

  it("drive step title is 'Connect posting source', never 'Connect Google Drive' (owner directive 2026-07-22, matches PR #924's Auto Poster copy)", () => {
    const r = buildCreatorOnboardingRoadmap({ ...base, campaignCount: 1, requiresDrive: true }, "PRO");
    expect(r.steps.find((s) => s.id === "drive")?.title).toBe("Connect posting source");
    expect(r.steps.some((s) => s.title === "Connect Google Drive")).toBe(false);
  });

  it("marks drive complete when linked or not required", () => {
    const r = buildCreatorOnboardingRoadmap({
      ...base,
      campaignCount: 1,
      requiresDrive: true,
      driveLinked: true,
    });
    expect(r.steps.find((s) => s.id === "drive")?.completed).toBe(true);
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
    expect(r.nextStep?.id).toBe("publish");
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

  it("the skipped-drive path does not change focusMode semantics (FREE non-trial: drive auto-skipped)", () => {
    // base has requiresDrive: false, so drive is skipped for a FREE
    // non-trialing creator — this must not itself unlock or lock focus
    // mode; only the plan step's own completed flag does.
    const incomplete = buildCreatorOnboardingRoadmap({
      ...base,
      campaignCount: 1,
      accountCount: 1,
      plannedPostCount: 0,
      publishedPostCount: 0,
    });
    expect(incomplete.steps.find((s) => s.id === "drive")?.skipped).toBe(true);
    expect(incomplete.focusMode).toBe(true);

    const complete = buildCreatorOnboardingRoadmap({
      ...base,
      campaignCount: 1,
      accountCount: 1,
      plannedPostCount: 1,
      publishedPostCount: 0,
    });
    expect(complete.steps.find((s) => s.id === "drive")?.skipped).toBe(true);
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

  it.each(["/dashboard/portfolio", "/referrals", "/dashboard"] as const)("locks %s until plan (not publish)", (href) => {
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
  // partner call — 2026-08-08). It still reads "Set up your campaign" here
  // because `early` has no campaign and the FIRST unmet step wins; the
  // second rule has its own coverage in
  // lib/creator/__tests__/onboarding-gates-fail-safe.test.ts.
  it.each([
    [ACCOUNTS_SURFACE_PATH, "Set up your campaign"],
    ["/finances", "Connect your accounts"],
    ["/inspiration", "Open your planner"],
    ["/tools", "Open your planner"],
    ["/video-feedback", "Open your planner"],
    ["/dashboard/portfolio", "Open your planner"],
    ["/referrals", "Open your planner"],
    ["/dashboard", "Open your planner"],
  ] as const)("%s → \"Locked — %s to unlock\" while incomplete", (href, stepTitle) => {
    expect(navLockReason(href, early)).toBe(`Locked — ${stepTitle} to unlock`);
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
      "Locked — Connect your accounts to unlock",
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
    // The real roadmap builder never marks "campaign" skippable (only
    // "drive" can be skipped) — this synthetic step array exercises
    // navLockReason's `completed || skipped` branch directly, proving skip
    // alone (without completed=true) also unlocks.
    const steps: CreatorOnboardingStep[] = [
      {
        id: "campaign",
        title: "Set up your campaign",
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
      "Locked — Open your planner to unlock",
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
  const PLAN_GATED_ROUTES = ["/tools", "/dashboard/portfolio", "/referrals", "/video-feedback", "/dashboard"] as const;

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
      expect(navLockReason(href, steps)).toBe("Locked — Open your planner to unlock");
    }

    // /finances only needs accounts (done here) — still unlocked.
    expect(isNavUnlocked("/finances", steps)).toBe(true);
    // /inspiration needs plan (not done here) — still locked, same as before.
    expect(isNavUnlocked("/inspiration", steps)).toBe(false);
    expect(navLockReason("/inspiration", steps)).toBe("Locked — Open your planner to unlock");
  });

  it("PINS the current (owner-endorsed) non-transitivity: /inspiration unlocks on plannedPostCount alone, even with accountCount: 0 — the plan gate is NOT tightened to also require a working account", () => {
    // Owner directive: plannedPostCount > 0 is the ENTIRE predicate for the
    // "plan" step (lib/creator/onboarding-roadmap.ts counts SCHEDULED /
    // PENDING_APPROVAL / PUBLISHING / PUBLISHED / PARTIALLY_PUBLISHED / FAILED
    // rows with no accountCount / videoId / targets requirement). A creator
    // with zero connected accounts and no linked Drive can still satisfy it
    // and reach /inspiration. This is intentionally NOT locked further — a
    // future change that makes the gate transitive (e.g. requiring accounts
    // too) must fail this test loudly rather than silently locking people out.
    const steps = buildCreatorOnboardingRoadmap({
      ...base,
      campaignCount: 1,
      driveLinked: false,
      accountCount: 0,
      plannedPostCount: 1,
      publishedPostCount: 0,
      requiresDrive: false,
    }).steps;

    expect(isNavUnlocked("/inspiration", steps)).toBe(true);
    expect(navLockReason("/inspiration", steps)).toBeNull();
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
  it("treats skipped drive as complete", () => {
    const steps = buildCreatorOnboardingRoadmap({ ...base, campaignCount: 1 }).steps;
    expect(isStepComplete(steps, "drive")).toBe(true);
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
    discordLinkConfigured: true,
    partnerCallRequired: true,
  };

  it("orders the steps discord → campaign → partner-call → drive → accounts → plan → publish", () => {
    // The ORDER is the product decision, not an implementation detail: the
    // owner tied Discord to account creation ("when they create a new account,
    // force them to join the discord") and the partner call to campaign
    // creation ("whenever a person makes a new campaign"), so each sits
    // immediately at the moment it was asked for.
    const r = buildCreatorOnboardingRoadmap(
      { ...configured, requiresDrive: true },
      "PRO",
    );
    expect(r.steps.map((s) => s.id)).toEqual([
      "discord",
      "campaign",
      "partner-call",
      "drive",
      "accounts",
      "plan",
      "publish",
    ]);
  });

  it("both steps land in the countable total when they apply", () => {
    const r = buildCreatorOnboardingRoadmap(
      { ...configured, requiresDrive: true },
      "PRO",
    );
    expect(r.total).toBe(7);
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
        step === null ? null : `Locked — ${step.title} to unlock`,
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
