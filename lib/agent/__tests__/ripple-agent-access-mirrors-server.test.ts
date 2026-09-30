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
  INSPIRATION_PLANS,
  RESEARCH_AGENT_PLANS,
  SOFTWARE_FEATURE_PLANS,
  isInspirationEligible,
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

  it("the LIBRARY is NOT gated by it — PRO keeps the inspiration page", () => {
    // The 2026-08-31 ruling is about the AGENT, not the corpus, and that is
    // still true: no library route may borrow the agent's guard, or PRO loses
    // the page the owner explicitly gave it.
    //
    // ⬅️ THE ASSERTED GUARD CHANGED 2026-09-03. It was
    // `requireSoftwareFeatureUser` (which admits LITE); it is now
    // `requireInspirationUser` (PRO / MAX / ADMIN / trial), because the owner
    // moved the library one rung up: *"limit the inspiration page to pro and
    // max plan no lite"*, *"also adjust the gating"*.
    //
    // ⚠️ THE POINT OF THE CASE IS UNCHANGED AND IS THE `not` LINE. The library
    // and the agent must sit on DIFFERENT guards; PRO is the tier that proves
    // it, and collapsing these routes onto `requireResearchAgentUser` would
    // silently take the page off PRO again.
    for (const rel of [
      "app/api/inspiration/search/route.ts",
      "app/api/inspiration/videos/route.ts",
      "app/api/inspiration/trending/route.ts",
      "app/api/inspiration/popular-creators/route.ts",
    ]) {
      const src = read(rel);
      expect(src, rel).toContain("requireInspirationUser");
      expect(src, rel).not.toContain("requireResearchAgentUser");
    }
  });

  it("EVERY library route is on the ONE named library guard — no session-only holes", () => {
    // ⬅️ NEW 2026-09-03. Owner: *"also adjust the gating"*. The routes below
    // were NOT on a plan gate before today — three were `requireSession()`-only
    // and one was `requireProUser()` — each for a reason that was correct while
    // the corpus was open to every sold tier and expired the moment it was not.
    // Enumerated by name because that reasoning ("it only replays rows the
    // caller can already list") is exactly the argument that will be made again
    // for the next route, and it is only ever as true as the listing gate.
    for (const rel of [
      // was requireSession()
      // ⬅️ `.../play/route.ts` LEFT THIS LIST 2026-09-06 — see the block below.
      // It moved to the SAME union as its sibling `.../insights`, for the same
      // measured reason, so holding it to the plan-only guard here would now
      // fail on the fix rather than on a regression.
      "app/api/transcribe/route.ts",
      // was requireProUser() — same three plans, wrong question
      "app/api/inspiration/transcribe-url/route.ts",
      // library-wide listing reached through a campaign id
      "app/api/campaigns/[id]/inspiration/niche-videos/route.ts",
    ]) {
      const src = read(rel);
      expect(src, rel).toContain("await requireInspirationUser()");
      expect(src, `${rel} must not fall back to a session-only gate`).not.toContain(
        "await requireSession()",
      );
    }

    // ⬅️ MOVED TO THE NEW RULING, NOT WEAKENED (tenancy-and-security-08).
    // The insights route used to sit in the list above on the plain library
    // guard. `requireInspirationUser` is PRO/MAX/ADMIN/trial only, and the edge
    // exempts `.../insights` precisely so a CONFINED EDITOR can open the panel
    // the marketplace shows — but every editor seat is LITE, so the plan-only
    // gate 403'd exactly the caller the exemption exists for.
    //
    // ⛳ AND ON 2026-09-06 THE SIBLING `.../play` JOINED IT. The insights route
    // had solved this locally as `requireInsightsAudience` and its own docblock
    // said the play route "still refuses them … Fixing it needs the same union
    // there". It measured 403 on the QA lane as a confined EDITOR seat:
    // `{"error":"This is a Pro feature. Upgrade to access it."}` — a creator
    // upsell shown to staff who cannot buy a plan, on the reference video a
    // claim decision rests on, while /api/thumbnail still rendered so the card
    // LOOKED playable. Two copies of one rule is how they drift, so the union
    // is now `requireReferenceVideoViewer` in
    // lib/inspiration/reference-video-access.ts and BOTH routes call it.
    //
    // THE RULE THIS CASE PROTECTS IS UNCHANGED — a library route must sit on a
    // NAMED, plan-aware guard and must never fall back to session-only. That is
    // still asserted, against the stricter guard's own name.
    // ⚠️ The string check the sibling routes use does NOT transfer here. The
    // guard calls `await requireSession()` INSIDE itself and only then reads the
    // plan, which is correct — so asserting the ABSENCE of that string would
    // fail on a route that is properly gated. What must be true is that the
    // HANDLER goes through the named guard and that the guard is plan-aware, so
    // assert those directly.
    for (const rel of [
      "app/api/inspiration/video/[id]/insights/route.ts",
      "app/api/inspiration/video/[id]/play/route.ts",
    ]) {
      const src = read(rel);
      expect(src, `${rel} handler must go through the named guard`).toContain(
        "await requireReferenceVideoViewer()",
      );
      expect(src, `${rel} must not borrow the agent's guard`).not.toContain(
        "requireResearchAgentUser",
      );
    }

    // And the shared guard is plan-aware — asserted ONCE, where it now lives,
    // rather than per route against a string the routes no longer contain.
    expect(
      read("lib/inspiration/reference-video-access.ts"),
      "the reference-video guard must be plan-aware, not session-only",
      // ⬅️ 2026-09-30: the one library rule is `hasInspirationAccess` (plan
      // set + the LITE UGM carve-in), lib/inspiration/ugm-access.ts.
    ).toContain("hasInspirationAccess(");
  });

  it("CAMPAIGN inspiration did NOT move — a UGC Deal's own sources stay on LITE", () => {
    // ⬅️ NEW 2026-09-03, and it is the scope fence for today's ruling. The
    // owner narrowed the shared LIBRARY. A campaign's own scraped reference
    // videos are a different feature that LITE pays for with its UGC Deals, and
    // "finish the job by moving every route with `inspiration` in its path"
    // would take those away from a paying tier without anybody asking.
    for (const rel of [
      "app/api/campaigns/[id]/inspiration/route.ts",
      "app/api/campaigns/[id]/inspiration/scrape-all/route.ts",
      "app/api/campaigns/[id]/inspiration/[sourceId]/scrape/route.ts",
      "app/api/campaigns/[id]/inspiration/[sourceId]/retry/route.ts",
    ]) {
      const src = read(rel);
      expect(src, rel).toContain("requireSoftwareFeatureUser");
      expect(src, rel).not.toContain("requireInspirationUser");
    }
  });

  it("the three sets are a strict LADDER, and LITE sits on exactly one rung", () => {
    expect([...RESEARCH_AGENT_PLANS].sort()).toEqual(["ADMIN", "MAX"]);
    // ⛳ NEW RUNG, 2026-09-03 (owner: *"limit the inspiration page to pro and
    // max plan no lite"*). It sits BETWEEN the two that already existed.
    expect([...INSPIRATION_PLANS].sort()).toEqual(["ADMIN", "MAX", "PRO"]);
    // ⚠️ AND LITE IS STILL HERE. Today's ruling took ONE feature out of the
    // software set's marketed list; it did not take LITE out of the set. If
    // this line ever has to change, four other paid features moved with it.
    expect([...SOFTWARE_FEATURE_PLANS].sort()).toEqual([
      "ADMIN",
      "LITE",
      "MAX",
      "PRO",
    ]);
    // The containments the resolver's admission-then-depth order depends on.
    for (const p of RESEARCH_AGENT_PLANS) {
      expect(INSPIRATION_PLANS).toContain(p);
    }
    for (const p of INSPIRATION_PLANS) {
      expect(SOFTWARE_FEATURE_PLANS).toContain(p);
    }
  });

  it("the depth split inside the route is still a PREDICATE, not a hard-coded true", () => {
    expect(ASK_ROUTE).toMatch(/fullAgent\s*=/);
    expect(ASK_ROUTE).toContain("isProTierFeatureEligible");
  });
});

describe("the client resolver mirrors the server predicates, field for field", () => {
  it("reads the payload fields getPlanStatus computes FROM them", () => {
    // The link that makes the mirror hold without re-deriving a plan name.
    // ⬅️ THE ADMISSION FIELD IS `inspirationAvailable` SINCE 2026-09-03. The
    // resolver's door is the LIBRARY's, and the library left the software set
    // that day, so pinning `softwareFeaturesAvailable` here would pin the
    // client to a boolean that still admits LITE.
    // ⬅️ 2026-09-30: through `hasInspirationAccess`, the same rule
    // `requireInspirationUser` runs (LITE UGM students are admitted by both).
    expect(PLAN).toContain(
      "const inspirationAvailable = await hasInspirationAccess(",
    );
    expect(PLAN).toContain("hasInspirationAccess(userId, plan)");
    expect(PLAN).toContain(
      "const researchAgentAvailable = isResearchAgentEligible(",
    );
    // The software field is still computed and still shipped — it answers for
    // the four features that did NOT move — so its absence would be a real
    // regression even though the resolver no longer reads it.
    expect(PLAN).toContain(
      "const softwareFeaturesAvailable = isSoftwareFeatureEligible(",
    );
    expect(CLIENT_GATE).toContain("researchAgentAvailable");
    expect(CLIENT_GATE).toContain("inspirationAvailable");
  });

  it("⛔ names no plan anywhere in its body — that is the anti-drift property", () => {
    const code = CLIENT_GATE.slice(
      CLIENT_GATE.indexOf("export function rippleAgentAccess"),
    );
    const body = code.slice(0, code.indexOf("\n}\n") + 3).replace(
      /\/\/[^\n]*/g,
      "",
    );
    expect(body).toContain("inspirationAvailable");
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
    // tier, library (inspiration), research agent, client level
    ["FREE", false, false, "help"],
    // ⚠️ LITE'S LIBRARY COLUMN FLIPPED true -> false ON 2026-09-03. Owner,
    // verbatim: *"limit the inspiration page to pro and max plan no lite"*.
    // The row already read `false` for the agent (2026-08-31, when the agent
    // stopped at MAX and LITE moved with PRO rather than keep a feature the
    // tier above it is refused); today LITE loses the corpus underneath it too,
    // so it is refused at the door rather than admitted and handed the help bot.
    //
    // ⛳ THE COLUMN ITSELF CHANGED MEANING. It was `isSoftwareFeatureEligible`
    // — which still admits LITE and still must, for Drive batch import, AI
    // Video Feedback, Discord/Slack auto-feedback and view refreshes. The
    // resolver's admission question is the LIBRARY's, so the column is
    // `isInspirationEligible` now and the two are asserted separately below.
    ["LITE", false, false, "help"],
    // ⚠️ PRO IS THE 2026-08-31 RULING, AND IT SURVIVES TODAY'S: *"Allow the new
    // pro plan to have the inspiration page but don't allow them to have the
    // ripple agent"*. PRO is now the ONLY tier where the two columns disagree.
    ["PRO", true, false, "help"],
    ["MAX", true, true, "full"],
    ["ADMIN", true, true, "full"],
  ] as const)(
    "a paying %s account: library=%s research=%s -> %s",
    (plan, library, research, expected) => {
      const user = paying(plan);
      expect(isInspirationEligible(user)).toBe(library);
      expect(isResearchAgentEligible(user)).toBe(research);
      expect(
        rippleAgentAccess({
          researchAgentAvailable: isResearchAgentEligible(user),
          inspirationAvailable: isInspirationEligible(user),
        }),
      ).toBe(expected);
    },
  );

  /**
   * ⛳ THE SOFTWARE SET DID NOT MOVE, AND LITE STILL HAS IT (2026-09-03).
   *
   * Pinned as its own case because the row above stopped asserting it, and an
   * absent assertion is how a scoped ruling silently becomes a broad one. The
   * owner narrowed ONE feature out of `SOFTWARE_FEATURE_PLANS`; if a later
   * change drops LITE from that set entirely, Drive batch import, AI Video
   * Feedback, Discord/Slack auto-feedback and daily view refreshes all vanish
   * for a paying subscriber at once, and nothing else in the tree would say so.
   */
  it.each([
    ["FREE", false],
    ["LITE", true],
    ["PRO", true],
    ["MAX", true],
    ["ADMIN", true],
  ] as const)("a paying %s account keeps software features: %s", (plan, ok) => {
    expect(isSoftwareFeatureEligible(paying(plan))).toBe(ok);
  });

  it("a TRIAL account gets the FULL agent — owner, 2026-08-31: 'Trial gets max feature set'", () => {
    // ⚠️ THIS REVERSES THE 2026-08-14 RULING recorded in lib/plan-entitlement.ts.
    // Both predicates used to open with `if (isTrialFunded(user)) return false`,
    // which is what hid the Inspiration nav row from the owner's own trial
    // account. `effectivePlan` reports MAX for this row, and now every gate
    // agrees with it.
    expect(isSoftwareFeatureEligible(TRIAL)).toBe(true);
    expect(isProTierFeatureEligible(TRIAL)).toBe(true);
    // ⛳ ADDED 2026-09-03: the trial keeps the LIBRARY through the same
    // mechanism — `effectivePlan` resolves it to MAX, and MAX is in
    // INSPIRATION_PLANS. Pinned because today's narrowing is the exact kind of
    // change that re-hides the Inspiration row from a trialling account, which
    // is the live bug the 2026-08-31 ruling was reported against.
    expect(isInspirationEligible(TRIAL)).toBe(true);
    expect(isResearchAgentEligible(TRIAL)).toBe(true);
    expect(
      rippleAgentAccess({
        researchAgentAvailable: isResearchAgentEligible(TRIAL),
        inspirationAvailable: isInspirationEligible(TRIAL),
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
    expect(isInspirationEligible(fiveOut)).toBe(true);
    expect(isResearchAgentEligible(fiveOut)).toBe(true);

    const spent: EffectivePlanUser = {
      ...TRIAL,
      trialEndsAt: new Date(Date.now() - 86_400_000),
    };
    expect(isSoftwareFeatureEligible(spent)).toBe(false);
    // FREE is in no set in lib/plan-entitlement.ts, INSPIRATION_PLANS included,
    // so a lapsed trial loses the library with everything else — it does not
    // fall back to LITE's (now smaller) entitlement.
    expect(isInspirationEligible(spent)).toBe(false);
    expect(isResearchAgentEligible(spent)).toBe(false);
    expect(
      rippleAgentAccess({
        researchAgentAvailable: isResearchAgentEligible(spent),
        inspirationAvailable: isInspirationEligible(spent),
      }),
    ).toBe("help");
  });

  it("⛔ the client can never be WIDER than the server's admission gate", () => {
    // An incoherent payload — research entitlement without library admission —
    // must fall to "help", never "full". Unreachable today
    // (RESEARCH_AGENT_PLANS ⊂ INSPIRATION_PLANS), and pinned so the day it
    // becomes reachable is a failure here rather than a silent grant of a
    // metered LLM feature. That ordering is the whole shape of the resolver.
    expect(
      rippleAgentAccess({
        researchAgentAvailable: true,
        inspirationAvailable: false,
      }),
    ).toBe("help");
    expect(
      rippleAgentAccess({
        researchAgentAvailable: false,
        inspirationAvailable: false,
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
