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
  RESEARCH_AGENT_PLANS,
  SOFTWARE_FEATURE_PLANS,
  isProTierFeatureEligible,
  isResearchAgentEligible,
  isSoftwareFeatureEligible,
  type EffectivePlanUser,
} from "@/lib/plan-entitlement";

const REPO_ROOT = path.resolve(__dirname, "..", "..", "..");
const read = (rel: string) =>
  fs.readFileSync(path.join(REPO_ROOT, rel), "utf8");

const ASK_ROUTE = read("app/api/inspiration/ask/route.ts");
const CLIENT_GATE = read("lib/agent/ripple-agent-route.ts");
const PLAN = read("lib/plan.ts");

describe("the ask route's ADMISSION gate is the RESEARCH-AGENT set", () => {
  /**
   * ═══ NARROWED 2026-08-31, SERVER FIRST ═════════════════════════════════
   * Owner, verbatim: *"Allow the new pro plan to have the inspiration page but
   * don't allow them to have the ripple agent"*. Admission moved from
   * `requireSoftwareFeatureUser()` (LITE / PRO / MAX / ADMIN) to
   * `requireResearchAgentUser()` (MAX / ADMIN, plus an active trial, which
   * `effectivePlan` resolves to MAX).
   *
   * This is NOT the 2026-08-29 bug returning. That bug was a CLIENT-ONLY
   * narrowing against a wider server. Here the SERVER moved first and the
   * client still reads shipped booleans rather than a plan name — the
   * assertions below pin both halves of that.
   */
  it("both methods admit via requireResearchAgentUser, and it is not the tombstone", () => {
    // Precondition: we really loaded the route, not an empty string.
    expect(ASK_ROUTE.length).toBeGreaterThan(2000);
    expect(ASK_ROUTE).toContain("requireResearchAgentUser()");
    // ⛔ requireMaxUser stays a tombstone with zero non-test callers. A MAX-only
    // rule gets its own named guard; it does not revive that one.
    expect(ASK_ROUTE).not.toContain("requireMaxUser");
    // Two call sites — GET and POST. One would mean a method lost its guard.
    const admissions = ASK_ROUTE.split("requireResearchAgentUser()").length - 1;
    expect(admissions).toBeGreaterThanOrEqual(2);
  });

  it("the SIBLING ask routes moved with it — a proposal you can hold but not read is the old bug", () => {
    for (const rel of [
      "app/api/inspiration/ask/[id]/route.ts",
      "app/api/inspiration/ask/proposal/[id]/route.ts",
    ]) {
      const src = read(rel);
      expect(src, rel).toContain("await requireResearchAgentUser()");
      expect(src, rel).not.toContain("await requireSoftwareFeatureUser()");
    }
  });

  it("the LIBRARY is NOT gated by it — PRO and LITE keep the inspiration page", () => {
    // The owner's ruling is about the AGENT, not the corpus. Every other
    // /api/inspiration/* route stays on the software gate.
    for (const rel of [
      "app/api/inspiration/search/route.ts",
      "app/api/inspiration/videos/route.ts",
      "app/api/inspiration/trending/route.ts",
      "app/api/inspiration/popular-creators/route.ts",
    ]) {
      const src = read(rel);
      expect(src, rel).toContain("requireSoftwareFeatureUser");
      expect(src, rel).not.toContain("requireResearchAgentUser");
    }
  });

  it("RESEARCH_AGENT_PLANS is MAX + ADMIN, and LITE/PRO are still in the software set", () => {
    expect([...RESEARCH_AGENT_PLANS].sort()).toEqual(["ADMIN", "MAX"]);
    expect([...SOFTWARE_FEATURE_PLANS].sort()).toEqual([
      "ADMIN",
      "LITE",
      "MAX",
      "PRO",
    ]);
  });

  it("the depth split inside the route is still a PREDICATE, not a hard-coded true", () => {
    expect(ASK_ROUTE).toMatch(/fullAgent\s*=/);
    expect(ASK_ROUTE).toContain("isProTierFeatureEligible");
  });
});

describe("the client resolver mirrors the server predicates, field for field", () => {
  it("reads the payload fields getPlanStatus computes FROM them", () => {
    // The link that makes the mirror hold without re-deriving a plan name.
    expect(PLAN).toContain(
      "const softwareFeaturesAvailable = isSoftwareFeatureEligible(",
    );
    expect(PLAN).toContain(
      "const researchAgentAvailable = isResearchAgentEligible(",
    );
    expect(CLIENT_GATE).toContain("researchAgentAvailable");
    expect(CLIENT_GATE).toContain("softwareFeaturesAvailable");
  });

  it("⛔ names no plan anywhere in its body — that is the anti-drift property", () => {
    const code = CLIENT_GATE.slice(
      CLIENT_GATE.indexOf("export function rippleAgentAccess"),
    );
    const body = code.slice(0, code.indexOf("\n}\n") + 3).replace(
      /\/\/[^\n]*/g,
      "",
    );
    expect(body).toContain("softwareFeaturesAvailable");
    for (const name of ["MAX", "PRO", "LITE", "ADMIN", "isMax"]) {
      expect(body, `rippleAgentAccess must not read ${name}`).not.toContain(
        name,
      );
    }
  });

  /**
   * The table, end to end, for EVERY tier — the owner's rulings 1 and 2 in one
   * place. Each row builds the user shape the SERVER predicates take, runs the
   * REAL predicates over it, feeds their answers into the REAL client
   * resolver, and asserts the level. A policy change inside either predicate
   * therefore reaches this test on its own, which is what stops the two halves
   * drifting.
   */
  const paying = (plan: EffectivePlanUser["plan"]): EffectivePlanUser => ({
    plan,
    stripeSubscriptionId: "sub_live",
    trialEndsAt: null,
    trialDecisionMade: true,
    trialPostsPublished: 0,
  });

  /** An active, undecided, unspent trial. `effectivePlan` resolves it to MAX. */
  const TRIAL: EffectivePlanUser = {
    plan: "FREE",
    stripeSubscriptionId: null,
    trialEndsAt: new Date(Date.now() + 86_400_000),
    trialDecisionMade: false,
    trialPostsPublished: 0,
  };

  it.each([
    // tier, software (library), research agent, client level
    ["FREE", false, false, "help"],
    // ⚠️ LITE MOVED 2026-08-31. It used to resolve to "limited" — a capped
    // research agent. PRO is now denied the agent outright, and the cheaper
    // tier cannot keep a feature the tier above it is refused, so LITE moves
    // with it. Nothing resolves to "limited" today.
    ["LITE", true, false, "help"],
    // ⚠️ PRO IS THE RULING: *"Allow the new pro plan to have the inspiration
    // page but don't allow them to have the ripple agent"* (owner, 2026-08-31).
    ["PRO", true, false, "help"],
    ["MAX", true, true, "full"],
    ["ADMIN", true, true, "full"],
  ] as const)(
    "a paying %s account: software=%s research=%s -> %s",
    (plan, software, research, expected) => {
      const user = paying(plan);
      expect(isSoftwareFeatureEligible(user)).toBe(software);
      expect(isResearchAgentEligible(user)).toBe(research);
      expect(
        rippleAgentAccess({
          researchAgentAvailable: isResearchAgentEligible(user),
          softwareFeaturesAvailable: isSoftwareFeatureEligible(user),
        }),
      ).toBe(expected);
    },
  );

  it("a TRIAL account gets the FULL agent — owner, 2026-08-31: 'Trial gets max feature set'", () => {
    // ⚠️ THIS REVERSES THE 2026-08-14 RULING recorded in lib/plan-entitlement.ts.
    // Both predicates used to open with `if (isTrialFunded(user)) return false`,
    // which is what hid the Inspiration nav row from the owner's own trial
    // account. `effectivePlan` reports MAX for this row, and now every gate
    // agrees with it.
    expect(isSoftwareFeatureEligible(TRIAL)).toBe(true);
    expect(isProTierFeatureEligible(TRIAL)).toBe(true);
    expect(isResearchAgentEligible(TRIAL)).toBe(true);
    expect(
      rippleAgentAccess({
        researchAgentAvailable: isResearchAgentEligible(TRIAL),
        softwareFeaturesAvailable: isSoftwareFeatureEligible(TRIAL),
      }),
    ).toBe("full");
  });

  it("a LAPSED trial loses everything — the CLOCK is what takes it", () => {
    // ⚠️ INVERTED 2026-08-31 (later), NOT DELETED. It read "a SPENT trial is
    // refused — the five-video budget is what ends it". The owner struck that
    // bound: *"it should be 7 days, theres no 5 posts and the trial is over,
    // the person can use normal api posting, they have enough credits for 5
    // boosted posts"*. So five published videos keep the MAX feature set, and
    // what still collapses the row to FREE is the CLOCK — asserted below, so
    // this file still proves the trial ENDS as well as that it was widened.
    // ⛳ THE OWNER'S CASE first: five published, days left, full access.
    const fiveOut: EffectivePlanUser = { ...TRIAL, trialPostsPublished: 5 };
    expect(isSoftwareFeatureEligible(fiveOut)).toBe(true);
    expect(isResearchAgentEligible(fiveOut)).toBe(true);

    const spent: EffectivePlanUser = {
      ...TRIAL,
      trialEndsAt: new Date(Date.now() - 86_400_000),
    };
    expect(isSoftwareFeatureEligible(spent)).toBe(false);
    expect(isResearchAgentEligible(spent)).toBe(false);
    expect(
      rippleAgentAccess({
        researchAgentAvailable: isResearchAgentEligible(spent),
        softwareFeaturesAvailable: isSoftwareFeatureEligible(spent),
      }),
    ).toBe("help");
  });

  it("⛔ the client can never be WIDER than the server's admission gate", () => {
    // An incoherent payload — research entitlement without library admission —
    // must fall to "help", never "full". Unreachable today
    // (RESEARCH_AGENT_PLANS ⊂ SOFTWARE_FEATURE_PLANS), and pinned so the day it
    // becomes reachable is a failure here rather than a silent grant of a
    // metered LLM feature. That ordering is the whole shape of the resolver.
    expect(
      rippleAgentAccess({
        researchAgentAvailable: true,
        softwareFeaturesAvailable: false,
      }),
    ).toBe("help");
    expect(
      rippleAgentAccess({
        researchAgentAvailable: false,
        softwareFeaturesAvailable: false,
      }),
    ).toBe("help");
    // And a payload with neither field (an unreadable /api/user/plan) fails
    // closed to the help agent.
    expect(rippleAgentAccess({})).toBe("help");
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
