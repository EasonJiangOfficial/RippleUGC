/**
 * ⛳ THE CLIENT GATE MAY NEVER DRIFT FROM THE SERVER GATE AGAIN.
 *
 * ═══ THE BUG THIS EXISTS TO STOP COMING BACK ═══════════════════════════════
 * `rippleAgentAccess` was `plan.isMax ? "full" : "help"` — MAX and ADMIN only.
 * Its server twin, `app/api/inspiration/ask/route.ts`, admits
 * `requireSoftwareFeatureUser()` (LITE / PRO / MAX / ADMIN) and then splits on
 * `isProTierFeatureEligible`. So a creator paying for PRO was routed to the
 * help engine for a question the server would have answered, and a paying LITE
 * creator never saw the research agent at all.
 *
 * It survived because THREE DOCBLOCKS SAID THE OPPOSITE, all asserting the
 * route was guarded by `requireMaxUser()` and that `lib/plan-entitlement.ts`
 * "does not exist here". Comments cannot fail a suite. This file can.
 *
 * ═══ WHY IT READS SOURCE TEXT ══════════════════════════════════════════════
 * The route's own suites MOCK its guard, so no behavioural test can say WHICH
 * gate it reaches for. Reading the source is the only check that fails when
 * someone narrows the server without narrowing the client, or the reverse.
 * This is the same technique `lib/__tests__/plan-pro-max-feature-parity.test.ts`
 * uses, and deliberately so.
 *
 * ⚠️ IF YOU ARE HERE BECAUSE THIS FAILED: the fix is to move BOTH halves, not
 * to relax the assertion. A client gate wider than its server is an enabled
 * button that 403s; a client gate narrower than its server is a paying
 * customer locked out of what they bought. Both have shipped from this file's
 * subject at least once.
 */
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { rippleAgentAccess } from "@/lib/agent/ripple-agent-route";
import {
  SOFTWARE_FEATURE_PLANS,
  isProTierFeatureEligible,
  isSoftwareFeatureEligible,
  type EffectivePlanUser,
} from "@/lib/plan-entitlement";

const REPO_ROOT = path.resolve(__dirname, "..", "..", "..");
const read = (rel: string) =>
  fs.readFileSync(path.join(REPO_ROOT, rel), "utf8");

const ASK_ROUTE = read("app/api/inspiration/ask/route.ts");
const CLIENT_GATE = read("lib/agent/ripple-agent-route.ts");
const PLAN = read("lib/plan.ts");

describe("the ask route's ADMISSION gate is the software-feature set", () => {
  it("both methods admit via requireSoftwareFeatureUser, and neither is Max-gated", () => {
    // Precondition: we really loaded the route, not an empty string.
    expect(ASK_ROUTE.length).toBeGreaterThan(2000);
    expect(ASK_ROUTE).toContain("requireSoftwareFeatureUser()");
    expect(ASK_ROUTE).not.toContain("requireMaxUser");
    // Two call sites — GET and POST. One would mean a method lost its guard.
    const admissions = ASK_ROUTE.split("requireSoftwareFeatureUser()").length - 1;
    expect(admissions).toBeGreaterThanOrEqual(2);
  });

  it("LITE is inside that set — the middle tier is real, not hypothetical", () => {
    expect([...SOFTWARE_FEATURE_PLANS].sort()).toEqual([
      "ADMIN",
      "LITE",
      "MAX",
      "PRO",
    ]);
  });

  it("the TIER SPLIT inside the route is isProTierFeatureEligible", () => {
    expect(ASK_ROUTE).toMatch(/fullAgent\s*=/);
    expect(ASK_ROUTE).toContain("isProTierFeatureEligible");
    // And LITE is capped rather than refused — the third level's whole meaning.
    expect(ASK_ROUTE).toContain("LIMITED_ASK_CITATION_CAP");
    expect(ASK_ROUTE).toContain("capAskContext");
  });
});

describe("the client resolver mirrors those two predicates, field for field", () => {
  it("reads the payload fields getPlanStatus computes FROM them", () => {
    // The link that makes the mirror hold without re-deriving a plan name.
    expect(PLAN).toContain(
      "const proFeaturesAvailable = isProTierFeatureEligible(",
    );
    expect(PLAN).toContain(
      "const softwareFeaturesAvailable = isSoftwareFeatureEligible(",
    );
    expect(CLIENT_GATE).toContain("proFeaturesAvailable");
    expect(CLIENT_GATE).toContain("softwareFeaturesAvailable");
  });

  it("⛔ never re-reads isMax — the flag that caused the lockout", () => {
    // `isMax` is TIER MEMBERSHIP, and `effectivePlan` collapses an active
    // trial into it, so it is both too narrow (no LITE, no PRO) and too wide
    // (trial-funded) to be an entitlement. Excluding comment text, which
    // legitimately explains the correction above.
    const code = CLIENT_GATE.replace(/\/\*[\s\S]*?\*\//g, "").replace(
      /\/\/[^\n]*/g,
      "",
    );
    // Precondition: stripping did not eat the implementation.
    expect(code).toContain("export function rippleAgentAccess");
    expect(code).not.toMatch(/\bisMax\b/);
  });

  /**
   * The table, end to end. Each row builds the user shape the SERVER
   * predicates take, runs the REAL predicates over it, feeds their answers
   * into the REAL client resolver, and asserts the level. A policy change
   * inside either predicate therefore reaches this test on its own.
   */
  const paying = (plan: EffectivePlanUser["plan"]): EffectivePlanUser => ({
    plan,
    stripeSubscriptionId: "sub_live",
    trialEndsAt: null,
    trialDecisionMade: true,
    trialPostsPublished: 0,
  });

  it.each([
    ["LITE", "limited"],
    ["PRO", "full"],
    ["MAX", "full"],
    ["ADMIN", "full"],
    ["FREE", "help"],
  ] as const)("a paying %s account resolves to %s", (plan, expected) => {
    const user = paying(plan);
    expect(
      rippleAgentAccess({
        proFeaturesAvailable: isProTierFeatureEligible(user),
        softwareFeaturesAvailable: isSoftwareFeatureEligible(user),
      }),
    ).toBe(expected);
  });

  it("a TRIAL-FUNDED account resolves to help, exactly as the server refuses it", () => {
    // No stripeSubscriptionId + an undecided trial = `isTrialFunded`.
    // `effectivePlan` reports MAX for this row, which is precisely why reading
    // `isMax` was wrong in BOTH directions.
    const user: EffectivePlanUser = {
      plan: "FREE",
      stripeSubscriptionId: null,
      trialEndsAt: new Date(Date.now() + 86_400_000),
      trialDecisionMade: false,
      trialPostsPublished: 0,
    };
    expect(isSoftwareFeatureEligible(user)).toBe(false);
    expect(
      rippleAgentAccess({
        proFeaturesAvailable: isProTierFeatureEligible(user),
        softwareFeaturesAvailable: isSoftwareFeatureEligible(user),
      }),
    ).toBe("help");
  });

  it("⛔ the client can never be WIDER than the server's admission gate", () => {
    // An incoherent payload — Pro entitlement without software admission —
    // must fall to "help", never "full". Unreachable today (PRO_TIER_PLANS ⊂
    // SOFTWARE_FEATURE_PLANS, both excluding trial-funded), and pinned so the
    // day it becomes reachable is a failure here rather than a silent grant of
    // a metered LLM feature. That ordering is the whole shape of the resolver.
    expect(
      rippleAgentAccess({
        proFeaturesAvailable: true,
        softwareFeaturesAvailable: false,
      }),
    ).toBe("help");
    expect(
      rippleAgentAccess({
        proFeaturesAvailable: false,
        softwareFeaturesAvailable: false,
      }),
    ).toBe("help");
  });
});

describe("the docblocks that hid this bug stay corrected", () => {
  /**
   * Three files asserted `requireMaxUser()` guards the ask route and that
   * `lib/plan-entitlement.ts` "does not exist here". A future builder reading
   * them ships the wrong gate — which is exactly how this survived. Prose is
   * not usually testable, but these two specific false sentences are, and they
   * cost a paying tier its feature.
   */
  it("lib/plan-entitlement.ts exists, so nothing may claim it does not", () => {
    expect(fs.existsSync(path.join(REPO_ROOT, "lib/plan-entitlement.ts"))).toBe(
      true,
    );
    for (const rel of [
      "lib/agent/ripple-agent-route.ts",
      "lib/queue.ts",
      "components/agent/AgentCommandMenu.tsx",
      "components/inspiration/AskPanelFullPage.tsx",
    ]) {
      expect(read(rel), rel).not.toMatch(
        /plan-entitlement\.ts`? does not exist here/,
      );
    }
  });

  it("LITE is in the Plan enum, so nothing may claim the enum lacks it", () => {
    expect(read("prisma/schema.prisma")).toMatch(/^\s*LITE\s*$/m);
    // The old sentence, verbatim in two files: "the plan enum is
    // FREE / PRO / MAX / ADMIN". Both files still QUOTE it — inside the dated
    // correction that says it is false, which is the point of a tombstoned
    // comment and is why this asserts a marker rather than absence. A future
    // edit that drops the marker and leaves the claim standing fails here.
    const CLAIM = /plan enum is (exactly )?FREE \/ PRO \/ MAX \/ ADMIN/;
    for (const rel of [
      "lib/agent/ripple-agent-route.ts",
      "components/agent/AgentCommandMenu.tsx",
    ]) {
      const src = read(rel);
      if (!CLAIM.test(src)) continue;
      expect(src, `${rel} states the dead FREE/PRO/MAX/ADMIN enum claim without
marking it corrected`).toMatch(/CORRECTED 2026-08-29|REVERSED 2026-08-29/);
    }
  });
});
