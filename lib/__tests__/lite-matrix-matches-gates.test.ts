/**
 * ═══ THE MARKETED LITE COLUMN AND THE ENFORCED LITE GATES MUST AGREE ═══════
 *
 * The failure this exists to catch is the one that has bitten this repo from
 * both directions and is invisible in code review either way:
 *
 *   · A row says `lite: true` while the route behind it still calls
 *     `requireProUser()` → the pricing page SELLS a feature the server 403s.
 *   · A row says `lite: false` while its route admits LITE → the pricing page
 *     hides a feature the customer has already paid for.
 *
 * `PLAN_FEATURES` (lib/plan-features.ts) is a data table and the gates are
 * scattered across ~24 route files, so nothing but a source scan can hold them
 * together. This is that scan. It reads the files off disk deliberately — a
 * mocked import would pass while the shipped route did the opposite.
 *
 * WHY IT IS A ROUTE-FILE SCAN AND NOT A CALL: importing these routes would drag
 * in `next-auth`, Prisma and a session, i.e. it would test the harness. The
 * question here is narrower and entirely textual — "which guard does this file
 * call?" — and that is exactly what a scan answers without a database.
 *
 * ⚠️ ADDING A FEATURE ROW? Add it to `FEATURE_ROW_GATES` below with the files
 * that enforce it. An unmapped row is a FAILURE, not a skip: "nobody added it
 * to the map" is precisely how a gate and a price drift apart.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import {
  isProTierPlan,
  isSoftwareFeatureEligible,
  isSoftwareFeaturePlan,
  PRO_TIER_PLANS,
  SOFTWARE_FEATURE_PLANS,
} from "@/lib/plan-entitlement";
import { PLAN_FEATURES, PLAN_LIMITS } from "@/lib/plan-features";

const ROOT = process.cwd();

function read(rel: string): string {
  return readFileSync(join(ROOT, rel), "utf8");
}

/**
 * The guard each kind of gate uses. Both are session route guards from
 * lib/plan.ts; the only difference is the tier set they enforce.
 */
const SOFTWARE_GUARD = "requireSoftwareFeatureUser";
const PRO_GUARD = "requireProUser";

/**
 * Marketed row name → the source files that ENFORCE it.
 *
 * Every file listed must call {@link SOFTWARE_GUARD} (or, for the sessionless
 * helpers, the `isSoftwareFeature*` predicate) when the row is `lite: true`,
 * and must NOT call {@link PRO_GUARD}.
 */
const FEATURE_ROW_GATES: Readonly<Record<string, readonly string[]>> = {
  // 2026-09-04, owner: *"Editing is only included in the Pro and Max plans."*
  // The row is `lite: false`, and these two routes are where LITE is refused
  // (`isEditRequestEligiblePlan`, 403 PLAN_NOT_ELIGIBLE).
  // SPEC CHANGE 2026-10-23: the row is named "Video editing done for you" (the
  // parenthetical went with the credits row; owner: *"Just offer editing
  // services for Pro and Max. Don't offer any credits."*).
  "Video editing done for you": [
    "app/api/editing/requests/route.ts",
    "app/api/editing/requests/upload-url/route.ts",
  ],
  "Video inspiration scraper": [
    "app/api/inspiration/videos/route.ts",
    "app/api/inspiration/search/route.ts",
    "app/api/inspiration/trending/route.ts",
    "app/api/inspiration/trending-formats/route.ts",
    "app/api/inspiration/format-rankings/route.ts",
    "app/api/inspiration/niches/route.ts",
    "app/api/inspiration/deals/route.ts",
    "app/api/inspiration/popular-creators/route.ts",
    "app/api/campaigns/[id]/inspiration/route.ts",
    "app/api/campaigns/[id]/inspiration/scrape-all/route.ts",
    "app/api/campaigns/[id]/inspiration/niche-videos/route.ts",
    "app/api/campaigns/[id]/inspiration/[sourceId]/scrape/route.ts",
    "app/api/campaigns/[id]/inspiration/[sourceId]/retry/route.ts",
    "app/api/posts/[id]/reference-video/route.ts",
    "app/api/posts/[id]/reference-video/from-url/route.ts",
  ],
  // ⚠️ LITE-FALSE SINCE 2026-08-31, so both loops below SKIP this row. Owner,
  // verbatim: *"Allow the new pro plan to have the inspiration page but don't
  // allow them to have the ripple agent"*. The skip is why the dedicated
  // positive case further down exists: without it, a row flipped to `false`
  // would be unchecked in both directions and the routes could quietly stay
  // open to LITE and PRO while the table said Max-only.
  "Research agent": [
    "app/api/inspiration/ask/route.ts",
    "app/api/inspiration/ask/[id]/route.ts",
    "app/api/inspiration/ask/proposal/[id]/route.ts",
  ],
  "Google Drive batch auto-import": [
    "app/api/drive/folders/route.ts",
    "app/api/oauth/google-drive/route.ts",
    "app/api/oauth/google-drive/callback/route.ts",
    "app/api/videos/from-drive-folder/route.ts",
    "app/api/campaigns/[id]/drive-watch/route.ts",
  ],
  "Auto-feedback via Discord & Slack": [
    "app/api/brand/messaging/[platform]/feedback-channel/route.ts",
    "lib/messaging/feedback.ts",
  ],
  "Daily view refreshes": [
    "app/api/dashboard/route.ts",
    "app/api/campaigns/[id]/refresh-views/route.ts",
  ],
};

/**
 * Rows the scan does NOT map to a route guard, each for a stated reason. A
 * blanket "skip anything unmapped" would let a new Pro-gated row in unnoticed,
 * so exclusions are enumerated and justified one by one.
 */
const UNMAPPED_ROWS: Readonly<Record<string, string>> = {
  "Schedule & auto-post to Instagram, TikTok, YouTube & Facebook":
    "every plan; bounded by postsPerDay, not by a plan guard",
  // Renamed "Campaigns" -> "UGC Deals" product-wide on production (2026-08).
  "UGC Deals": "a numeric quota (PLAN_LIMITS.campaigns), not a gate",
  // Renamed from "Non-phone posting: no credits, ever" on 2026-10-21, when the
  // phone (boosted) rail went and the row became the plain posts/day row.
  "Posts per day":
    "a numeric quota (PLAN_LIMITS.postsPerDay), not a gate",
  "Creator portfolio website":
    "included on every plan since 2026-08-08; no gate remains",
};

describe("the LITE column and the LITE gates agree", () => {
  it("maps every marketed row to a gate or a stated reason it has none", () => {
    const unaccounted = PLAN_FEATURES.map((r) => r.name).filter(
      (name) =>
        !(name in FEATURE_ROW_GATES) &&
        !(name in UNMAPPED_ROWS) &&
        // Derived names carry live numbers, so they are matched by prefix.
        // ⬅️ "Boosted campaigns" -> "Boosted UGC Deals" (2026-09-02): the row
        // sits directly under the "UGC Deals" row and the two count one thing,
        // so they may not use two names for it.
        !name.startsWith("Boosted UGC Deals") &&
        !name.startsWith("Planner runway"),
    );
    expect(
      unaccounted,
      "a PLAN_FEATURES row is not in FEATURE_ROW_GATES or UNMAPPED_ROWS — add it to one, do not widen the filter",
    ).toEqual([]);
  });

  it("no row claims LITE while its route still refuses LITE", () => {
    const lying: string[] = [];
    for (const [name, files] of Object.entries(FEATURE_ROW_GATES)) {
      const row = PLAN_FEATURES.find((f) => f.name === name);
      expect(row, `missing row: ${name}`).toBeDefined();
      // `false` is the table's "not available"; anything else (true, or a
      // rendered number like "1 / day") is a CLAIM the gate has to honour.
      if (row!.lite === false) continue;
      for (const file of files) {
        const src = read(file);
        if (src.includes(`${PRO_GUARD}(`)) {
          lying.push(`${name} → ${file} still calls ${PRO_GUARD}()`);
        }
      }
    }
    expect(
      lying,
      "the pricing table sells these to LITE and the server refuses them",
    ).toEqual([]);
  });

  it("the Research agent row is MAX-only in the table AND on every one of its routes", () => {
    // ⚠️ THE HOLE THIS FILLS. Both loops above `continue` on `lite === false`,
    // so the day the owner narrowed this row (2026-08-31) it stopped being
    // checked at all — the table could say Max-only while the server happily
    // admitted LITE and PRO, which is the exact class of drift this whole file
    // exists to catch, just running in the opposite direction.
    const row = PLAN_FEATURES.find((f) => f.name === "Research agent");
    expect(row).toBeDefined();
    expect(row!.lite).toBe(false);
    expect(row!.pro).toBe(false);
    expect(row!.max).toBe(true);

    for (const file of FEATURE_ROW_GATES["Research agent"]!) {
      const src = read(file);
      expect(src, `${file} must gate on the research-agent guard`).toContain(
        "requireResearchAgentUser(",
      );
      expect(
        src,
        `${file} still admits LITE and PRO via ${SOFTWARE_GUARD}`,
      ).not.toContain(`${SOFTWARE_GUARD}(`);
      // ⛔ And it is still not the tombstone.
      expect(src, file).not.toContain("requireMaxUser");
    }

    // The LIBRARY did not move with it. The owner's sentence gives PRO the
    // inspiration page in the same breath as it takes the agent away, so the
    // scraper routes must still be on the software guard.
    for (const file of FEATURE_ROW_GATES["Video inspiration scraper"]!) {
      expect(read(file), file).not.toContain("requireResearchAgentUser(");
    }
  });

  it("every unlocked route actually calls the software guard", () => {
    // The other half: a route that dropped its guard ENTIRELY would pass the
    // test above (no `requireProUser`) while being wide open. Each mapped
    // ROUTE file must positively call the software guard; the two sessionless
    // helpers use the predicate instead and are checked separately below.
    const SESSIONLESS = new Set([
      "lib/sapient/access.ts",
      "lib/messaging/feedback.ts",
      // Gates the OWNING BRAND of a campaign, resolved by id — there is no
      // creator session to check, so it calls `isSoftwareFeatureEligible` on
      // the looked-up owner (via its local `requireSoftwareFeatureBrand`)
      // rather than the session guard. Asserted positively below.
      "app/api/brand/messaging/[platform]/feedback-channel/route.ts",
      // The refresh cap is a NUMBER, not an admission guard — a LITE user
      // reaches these routes and is bounded by PLAN_LIMITS.LITE.refreshesPerDay.
      "app/api/dashboard/route.ts",
      "app/api/campaigns/[id]/refresh-views/route.ts",
    ]);
    const ungated: string[] = [];
    for (const [name, files] of Object.entries(FEATURE_ROW_GATES)) {
      const row = PLAN_FEATURES.find((f) => f.name === name)!;
      if (row.lite === false) continue;
      for (const file of files) {
        if (SESSIONLESS.has(file)) continue;
        if (!read(file).includes(`${SOFTWARE_GUARD}(`)) {
          ungated.push(`${file} calls neither guard`);
        }
      }
    }
    expect(ungated, "an unlocked route lost its plan gate entirely").toEqual([]);
  });

  it("the sessionless gates use the software predicate, not the Pro one", () => {
    for (const file of [
      "lib/sapient/access.ts",
      "lib/messaging/feedback.ts",
      // The SETUP end of auto-feedback. It and the send end above must move
      // together or a brand switches a channel on that never posts.
      "app/api/brand/messaging/[platform]/feedback-channel/route.ts",
    ]) {
      const src = read(file);
      expect(src, file).toContain("isSoftwareFeatureEligible(");
      expect(src, file).not.toContain("isProTierFeatureEligible(");
    }
    // The drive-watch worker poller re-checks the OWNER'S plan every tick. If
    // it kept the PRO predicate it would pause, on the next tick, a folder the
    // route had just let a LITE creator create.
    const poller = read("lib/drive/plan-gate.ts");
    expect(poller).toContain("isSoftwareFeaturePlan(");
    expect(poller).not.toContain("isProTierPlan(");
  });

  it("the refresh cap the routes enforce is the number the table markets", () => {
    // LITE's cap is NOT operator-tunable via SiteSettings (there is no
    // `maxLiteRefreshes` column), so both entry points must read the marketed
    // constant. If someone hardcodes a literal here, the pricing table and the
    // 429 drift apart silently.
    for (const file of [
      "app/api/dashboard/route.ts",
      "app/api/campaigns/[id]/refresh-views/route.ts",
    ]) {
      expect(read(file), file).toContain("PLAN_LIMITS.LITE.refreshesPerDay");
    }
    const row = PLAN_FEATURES.find((f) => f.name === "Daily view refreshes")!;
    expect(row.lite).toBe(`${PLAN_LIMITS.lite.refreshesPerDay} / day`);
  });
});

describe("what LITE must NOT gain", () => {
  it("the VA / managed seats stay on the PRO tier set", () => {
    // A HUMAN BEING doing work — the same basis on which the owner excluded
    // boosted campaigns. This is the single reason `PRO_TIER_PLANS` still
    // exists as a distinct set, so if this goes red the mechanism has been
    // collapsed and LITE is buying staff hours for $49.
    expect(PRO_TIER_PLANS).not.toContain("LITE");
    expect(isProTierPlan("LITE")).toBe(false);
    // ⚠️ THE FILE LOOP THAT USED TO LIVE HERE IS GONE (merge repair). It read
    // app/api/ultra/va-invites/** and app/api/admin/ultra/va-assignments and
    // asserted each called `isProTierFeatureEligible`. PR #1376 ("Remove the
    // ULTRA plan and the Ultra editor pool") DELETED all four routes on
    // production, and the owner's standing ruling is that no ULTRA surface may
    // come back — so the loop could only ever ENOENT. The VA seat product moved
    // to org-scoped staff (app/api/brand/team/va-assignments/route.ts), which is
    // gated by org leadership (`requireBrandSession` + `refuseHiddenNavFeature`),
    // NOT by a plan tier, so there is no successor call site to re-point at.
    // The predicate assertions above and below are the surviving coverage.
    // ⛳ OWNER/ORCHESTRATOR: reverse this hunk if you want the guard re-pointed
    // instead of narrowed.
  });

  it("the shared PRO helper was not widened to admit LITE", () => {
    // The lazy fix for every denial in this change would have been to add LITE
    // to PRO_TIER_PLANS. That would have silently unlocked the VA seats and
    // anything else keyed on the helper — which is why a SEPARATE predicate
    // exists instead.
    expect([...PRO_TIER_PLANS].sort()).toEqual(["ADMIN", "MAX", "PRO"]);
    expect([...SOFTWARE_FEATURE_PLANS].sort()).toEqual([
      "ADMIN",
      "LITE",
      "MAX",
      "PRO",
    ]);
  });

  it("LITE is admitted by the software predicate and refused by the Pro one", () => {
    expect(isSoftwareFeaturePlan("LITE")).toBe(true);
    expect(isProTierPlan("LITE")).toBe(false);
    // FREE is the terminal lapsed state, not a sold tier — refused by both.
    expect(isSoftwareFeaturePlan("FREE")).toBe(false);
  });
});

// ── REWRITTEN 2026-08-31 ────────────────────────────────────────────────────
// WAS `describe("the trial gains nothing from LITE's widened access")`. Owner,
// 2026-08-31, verbatim: *"Trial gets max feature set"* — reported after the
// Inspiration nav row was hidden from the owner's own trial account, which is
// exactly what the assertions below used to pin.
//
// The 2026-08-14 ruling they encoded (*"the trial shouldnt give the max
// capability for seven days... the trial is changing to posting five videos...
// with auto-posting, auto-warm up, and auto editing"*) is superseded and
// recorded in full on `isProTierFeatureEligible` (lib/plan-entitlement.ts).
// Inverted, not deleted, and the case that still matters — a SPENT trial keeps
// nothing — is added below, because that is the boundary the supersession did
// NOT move.
describe("the trial now gets the MAX feature set, and a spent trial still gets nothing", () => {
  const TRIAL_FUNDED = {
    // Registration writes MAX for every signup, so an active trial resolves to
    // MAX — this is the exact shape that made the VA incident possible.
    //
    // ⚠️ THIS FIXTURE IS SHAPED BY `isTrialFunded` (lib/trial-gate.ts), WHICH
    // IS NOT OWNED BY THIS UNIT. It currently keys on "no real subscription AND
    // `trialEndsAt` in the future". If the trial is re-defined as N free posts
    // with NO time limit, `isTrialFunded` stops keying on a date and THIS
    // FIXTURE STOPS DESCRIBING A TRIAL — the assertions below would then pass
    // vacuously, which is the worst outcome available: a green test that no
    // longer proves the trial is excluded. Re-shape it to whatever the new
    // predicate reads; do NOT relax the assertions.
    //
    // Nothing in the LITE unlock reads a trial date directly. Both
    // `isSoftwareFeatureEligible` and `requireSoftwareFeatureUser` delegate to
    // `isTrialFunded`, so they inherit any redefinition automatically.
    plan: "MAX" as const,
    trialEndsAt: new Date(Date.now() + 3 * 24 * 60 * 60 * 1000),
    stripeSubscriptionId: null,
    trialDecisionMade: false,
  };
  const PAYING_LITE = {
    plan: "LITE" as const,
    trialEndsAt: null,
    stripeSubscriptionId: "sub_real_customer",
    trialDecisionMade: true,
  };

  it("ADMITS a trial-funded account, exactly as it resolves to MAX (was: refused)", () => {
    expect(isSoftwareFeatureEligible(TRIAL_FUNDED)).toBe(true);
  });

  it("a trial that has published five videos KEEPS it — but a LAPSED one loses it", () => {
    // ⚠️ INVERTED 2026-08-31 (later), NOT DELETED. It read "a SPENT trial is
    // refused — the five-video budget is what ends it". The owner struck that
    // bound: *"it should be 7 days, theres no 5 posts and the trial is over,
    // the person can use normal api posting, they have enough credits for 5
    // boosted posts"*. So five published videos keep the MAX feature set, and
    // what still collapses the row to FREE is the CLOCK — asserted below, so
    // this file still proves the trial ENDS as well as that it was widened.
    const fivePublished = Array.from({ length: 5 }, (_, i) => ({
      id: `p${i}`,
      status: "POSTED" as const,
      postedAt: new Date(),
      scheduledFor: new Date(),
      createdAt: new Date(),
    }));
    // ⛳ THE OWNER'S CASE: five out, days left, still MAX.
    expect(
      isSoftwareFeatureEligible({ ...TRIAL_FUNDED, scheduledPosts: fivePublished }),
    ).toBe(true);
    // …and the CLOCK is what refuses, with nothing published at all.
    expect(
      isSoftwareFeatureEligible({
        ...TRIAL_FUNDED,
        trialEndsAt: new Date(Date.now() - 86_400_000),
      }),
    ).toBe(false);
  });

  it("admits a genuinely paying LITE subscriber", () => {
    expect(isSoftwareFeatureEligible(PAYING_LITE)).toBe(true);
  });

  it("still admits a paying MAX subscriber", () => {
    expect(
      isSoftwareFeatureEligible({
        plan: "MAX",
        trialEndsAt: null,
        stripeSubscriptionId: "sub_real_customer",
        trialDecisionMade: true,
      }),
    ).toBe(true);
  });

  it("the route guard's trial denial is GONE, and the tier set is now the whole gate", () => {
    // WAS: `requirePlanAccess` denies on `isTrialFunded` REGARDLESS of the tier
    // set it was handed. That denial is what hid the Inspiration nav row from a
    // trialling creator; the owner removed it on 2026-08-31. The tier set is
    // now the entire admission decision, and a spent trial is refused because
    // `effectivePlan` reports FREE for it, not because of a second predicate.
    const src = read("lib/plan.ts");
    expect(src).not.toContain("isTrialFunded(user as EffectivePlanUser)");
    expect(src).toContain("requirePlanAccess(SOFTWARE_FEATURE_PLANS");
    expect(src).toContain("requirePlanAccess(RESEARCH_AGENT_PLANS");
  });
});
