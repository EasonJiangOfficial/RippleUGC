/**
 * THE PADLOCK AND THE BOUNCE DECIDE TOGETHER.
 *
 * `creatorOnboardingBounce` is CHROME — its own docblock says so, and names
 * `redirectIfCreatorNavLocked` as the boundary. That guard redirects on exactly
 * one condition: `isNavUnlocked(href, steps, navRules)` is false. Bouncing off
 * MORE than the boundary refuses is the defect this file pins, measured twice
 * on the QA lanes:
 *
 *   · FIVE SIDEBAR ROWS OPEN AND BOUNCING. A creator with Discord joined, three
 *     UGC deals and a connected account saw Inspiration, Editing, Analytics,
 *     Portfolio and Finances with no padlock, no "Locked:" caption and
 *     `aria-disabled=null` — and every click returned them to /roadmap with no
 *     message. The padlock reads `stepSatisfied` (`completed || skipped ||
 *     optional`); the bounce read `nextStep`, which the 2026-09-04 step-video
 *     gate had redefined. Two predicates, one route.
 *   · A LITE→PRO UPGRADE. `editing` and `credits` are plan-keyed and appear
 *     mid-sequence, so a creator who had finished onboarding was thrown back
 *     into it the moment their payment landed — off pages their own `accounts`
 *     step had already unlocked.
 *
 * ⚠️ ONLY A ROUTE THE TABLE ACTUALLY NAMES. `navLockStep` fails OPEN on an
 * unruled route, so reading it bare would exempt every ungated pathname in the
 * product and turn the owner's landing rule off. The last two cases pin that.
 */
import { describe, expect, it } from "vitest";
import {
  buildCreatorOnboardingRoadmap,
  creatorOnboardingBounce,
  isNavUnlocked,
  type CreatorOnboardingRoadmap,
  type CreatorOnboardingSignals,
} from "@/lib/creator/onboarding-roadmap-shared";

const BASE: CreatorOnboardingSignals = {
  campaignCount: 0,
  accountCount: 0,
  plannedPostCount: 0,
  publishedPostCount: 0,
  discordJoinConfigured: true,
  discordJoined: false,
};

const build = (
  over: Partial<CreatorOnboardingSignals> = {},
  overrides?: Parameters<typeof buildCreatorOnboardingRoadmap>[2],
): CreatorOnboardingRoadmap =>
  buildCreatorOnboardingRoadmap({ ...BASE, ...over }, "MAX", overrides);

/** Every step's live predicate met, with an unwatched required video on one. */
const setUpButUnwatched = () =>
  build(
    { campaignCount: 3, accountCount: 1, discordJoined: true },
    { steps: { campaign: { lessonId: "lesson-campaign" } } },
  );

/** The five rows the QA lane measured, all gated on satisfied steps. */
const GATED_AND_EARNED = [
  "/inspiration",
  "/editing",
  "/dashboard",
  "/dashboard/portfolio",
  "/finances",
];

describe("creatorOnboardingBounce agrees with the nav rules", () => {
  it("does not bounce off a gated route whose own rule is satisfied", () => {
    const roadmap = setUpButUnwatched();
    // The premise: the sidebar renders every one of these OPEN.
    for (const href of GATED_AND_EARNED) {
      expect(isNavUnlocked(href, roadmap.steps, roadmap.navRules), href).toBe(true);
      expect(creatorOnboardingBounce(href, roadmap), href).toBeNull();
    }
    // …and the roadmap really is unfinished, so this is the escape doing the
    // work rather than the "finished" short-circuit above it.
    // ⬅️ MOVED TO THE NEW RULING 2026-09-05, NOT WEAKENED. The owner put the
    // credits step ABOVE campaign — *"Move this step above the campaign creation
    // thing"* — so the first unfinished step is now `credits`. The point of the
    // line is unchanged: it proves the roadmap really is unfinished, so the
    // escape above is doing the work rather than a "finished" short-circuit.
    expect(roadmap.nextStep?.id).toBe("credits");
  });

  it("still bounces off a gated route whose rule is NOT satisfied", () => {
    const roadmap = build();
    expect(isNavUnlocked("/finances", roadmap.steps, roadmap.navRules)).toBe(false);
    expect(creatorOnboardingBounce("/finances", roadmap)).toBe("/roadmap");
    expect(creatorOnboardingBounce("/dashboard", roadmap)).toBe("/roadmap");
  });

  it("still bounces off a route the rule table does not name", () => {
    // `navLockStep` fails OPEN here, so a bare `isNavUnlocked` read would let
    // every ungated pathname through and delete the landing rule.
    const roadmap = setUpButUnwatched();
    // ⬅️ SPLIT IN TWO 2026-09-05, AND BOTH HALVES ARE STRONGER THAN THE ONE
    // THEY REPLACE. This used to use `/credits` as its "ungated pathname" and
    // assert it bounced. After the owner moved the credits step above campaign
    // — *"Move this step above the campaign creation thing"* — `/credits` is the
    // CURRENT step's own destination, and `creatorOnboardingBounce` deliberately
    // never bounces a creator off that (onboarding-roadmap-shared.ts:2149). So
    // the old line was asserting the opposite of the rule.
    //
    // (a) the current step's destination is LET THROUGH, on purpose:
    expect(isNavUnlocked("/credits", roadmap.steps, roadmap.navRules)).toBe(true);
    expect(creatorOnboardingBounce("/credits", roadmap)).toBeNull();
    expect(roadmap.nextStep?.href.split(/[?#]/)[0]).toBe("/credits");
    // (b) and an ungated pathname the table does NOT name still bounces, which
    // is the original point — `navLockStep` fails OPEN, so a bare
    // `isNavUnlocked` read would let every such pathname through:
    expect(creatorOnboardingBounce("/campaigns/abc/settings", roadmap)).toBe("/roadmap");
  });

  it("bounces as before when the caller hands over no steps", () => {
    // A re-hydrated payload or a fixture that carries only `nextStep` cannot be
    // evaluated against the table, and must not silently gain the escape.
    const roadmap = setUpButUnwatched();
    expect(creatorOnboardingBounce("/finances", { nextStep: roadmap.nextStep })).toBe(
      "/roadmap",
    );
  });
});

describe("a staff workspace is never creator homework", () => {
  const roadmap = build();

  it("never bounces an editor or a VA off their own workspace", () => {
    for (const pathname of [
      "/editor",
      "/editor/onboarding",
      "/editor/dashboard",
      "/editor/jobs",
      "/editor/assignments",
      "/editor/earnings",
      "/editor/settings",
      "/va",
      "/va/queue",
    ]) {
      expect(creatorOnboardingBounce(pathname, roadmap), pathname).toBeNull();
    }
  });

  it("does not exempt the PUBLIC pitch page by prefix collision", () => {
    // "/editors" is the logged-out marketing surface, not the workspace — and
    // a prefix match rather than an exact-or-slash one would swallow it.
    expect(creatorOnboardingBounce("/editors", roadmap)).toBe("/roadmap");
  });
});
