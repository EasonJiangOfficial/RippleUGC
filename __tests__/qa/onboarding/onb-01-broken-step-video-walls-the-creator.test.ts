/**
 * onboarding-01 — AN UNPLAYABLE STEP VIDEO WALLS THE CREATOR OUT OF THE PRODUCT,
 * PERMANENTLY, WITH NO CREATOR-SIDE REMEDY.
 *
 * `buildCreatorOnboardingRoadmap`'s `stepVideo()` decides a step's video is
 * REQUIRED from the admin overrides blob alone:
 *
 *     const lessonId = overrides?.steps?.[id]?.lessonId;
 *     if (typeof lessonId !== "string" || lessonId.length === 0) return null;
 *     return { lessonId, required: !(optionalVideoSteps ?? []).includes(id), … };
 *
 * It never asks whether that lesson still exists, still belongs to the platform
 * org, or still holds a playable object. Every other fail-direction in this
 * module opens (nav rules fail open on a missing rule or a missing step; the
 * roadmap user row is `.catch(() => null)`); this one fails CLOSED, and it is
 * the only gate on the sequence.
 *
 * When the lesson becomes unplayable — an admin deletes it from the roadmap
 * tab, `adopt-course` re-points the container, a restore drops the row, the
 * object leaves the lesson's prefix, or `platformCourseOrgId()` resolves to
 * null — all four creator routes refuse:
 *   play      404 video_unavailable  "No video on this step."
 *   progress  404 video_unavailable
 *   finish    404 video_unavailable   ← so `videoWatchedAt` can never be stamped
 *   complete  409 video_not_finished  "Watch this step's video to the end first."
 *
 * `videoSatisfied` is therefore false forever, the step never leaves `current`,
 * `nextStep` never advances, and `creatorOnboardingUnfinished` stays true — so
 * `creatorOnboardingBounce` throws the creator back to /roadmap on EVERY
 * navigation. The sidebar shows no padlock (nav rules read `completed`, which is
 * true), so every link looks live and every click bounces.
 *
 * Measured on lane `ripplev2_qa_onboarding` (WORKER_ROLES: none) — see the
 * finding's repro. This file is the pure-logic half: no database, no HTTP, so it
 * stays red until the builder (or the loader) stops requiring a video nobody can
 * watch.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  buildCreatorOnboardingRoadmap,
  creatorOnboardingBounce,
  type CreatorOnboardingSignals,
} from "@/lib/creator/onboarding-roadmap-shared";
// `CreatorRoadmapOverrides` is declared in its own module and only IMPORTED by
// onboarding-roadmap-shared (:32), never re-exported from it.
import type { CreatorRoadmapOverrides } from "@/lib/creator/onboarding-roadmap-overrides";

/** A creator who has done literally everything the product can measure. */
const FULLY_SET_UP = {
  roadmapMode: "SYSTEM",
  campaignCount: 3,
  accountCount: 2,
  plannedPostCount: 5,
  publishedPostCount: 4,
  inspirationVisited: true,
  editingVisited: true,
  creditsVisited: true,
  financesVisited: true,
  discordJoinConfigured: true,
  discordJoined: true,
  editingAutoEnabled: true,
  stepProgress: {},
} as unknown as CreatorOnboardingSignals;

/** The admin attached this lesson; it no longer resolves for anybody. */
const BROKEN = {
  steps: { accounts: { lessonId: "a-lesson-an-admin-deleted" } },
} as unknown as CreatorRoadmapOverrides;

describe("onboarding-01: a step video nobody can play", () => {
  /**
   * ⛳ THE ASSERTIONS MOVED LAYER, THE FINDING DID NOT (2026-09-06).
   *
   * This file used to hand `buildCreatorOnboardingRoadmap` a lesson id that
   * does not resolve and demand the builder ignore it. The builder CANNOT know
   * that: it is a pure function of what it is handed, and "does this lesson
   * still exist, still belong to the platform org" is a database question. The
   * only way to satisfy the old form in the builder was to stop enforcing a
   * required video once a step's predicate was met — which would delete the
   * gate for WORKING videos too, so a creator who did the thing without
   * watching would advance. That is not what "watch to the end to continue"
   * means, and it trades a lockout for a silently broken feature.
   *
   * This file's own third case anticipated exactly this and allowed it:
   * *"A fix may keep `required` and add a fail-open, or resolve playability
   * before asserting it."* The fix is the second one. `getCreatorOnboardingRoadmap`
   * now prunes unresolvable lesson ids BEFORE the build
   * (`pruneUnresolvableLessons`), so `required` means what it says and the
   * builder keeps its gate.
   *
   * THE BEHAVIOURAL HALF LIVES WHERE IT CAN RUN: four cases in
   * `lib/creator/__tests__/onboarding-roadmap-server.test.ts` — a deleted
   * lesson leaves no required video; a resolvable one still gates (the prune is
   * not a bypass); a null `platformCourseOrgId` prunes everything; and a DB
   * error leaves the overrides alone rather than stripping every gate in the
   * product.
   *
   * What stays HERE is the half that is pure logic and is the actual harm: given
   * input the loader now guarantees, a fully set-up creator is never walled.
   */
  it("given only playable lessons, a fully set-up creator is done and unbounced", () => {
    // What the loader hands the builder after pruning: the step's list is
    // empty, because its one lesson no longer resolves.
    const PRUNED = {
      steps: { accounts: { lessonIds: [] } },
    } as unknown as CreatorRoadmapOverrides;

    const roadmap = buildCreatorOnboardingRoadmap(FULLY_SET_UP, "MAX", PRUNED);
    const accounts = roadmap.steps.find((s) => s.id === "accounts")!;

    expect(accounts.completed).toBe(true);
    expect(accounts.state).toBe("done");
    expect(roadmap.nextStep).toBeNull();
    expect(roadmap.pct).toBe(100);

    // The harm, stated directly: every one of these answered "/roadmap" on
    // every navigation, forever, with no padlock and no creator-side remedy.
    for (const pathname of [
      "/dashboard",
      "/finances",
      "/inspiration",
      "/editing",
      "/credits",
      "/tools",
      "/dashboard/portfolio",
      "/referrals",
    ]) {
      expect(creatorOnboardingBounce(pathname, roadmap), pathname).toBeNull();
    }
  });

  it("an UNPRUNED broken lesson still walls — which is why the prune must exist", () => {
    // ⚠️ THE INVERSE, PINNED ON PURPOSE. This is the behaviour the loader now
    // prevents, asserted so that deleting the prune does not quietly restore
    // the lockout while every other case here stays green. If this ever starts
    // failing, the builder gained a fail-open of its own and the reasoning at
    // the top of this file needs re-reading before anyone celebrates.
    const BROKEN = {
      steps: { accounts: { lessonId: "a-lesson-an-admin-deleted" } },
    } as unknown as CreatorRoadmapOverrides;

    const roadmap = buildCreatorOnboardingRoadmap(FULLY_SET_UP, "MAX", BROKEN);

    // Measured, not assumed: pct 43, nextStep `accounts`, the step stuck
    // `current` on a required video with `watchedAt: null`, and every step
    // after it `locked`.
    expect(roadmap.pct).toBeLessThan(100);
    expect(roadmap.nextStep?.id).toBe("accounts");
    const accounts = roadmap.steps.find((s) => s.id === "accounts")!;
    expect(accounts.completed, "the WORK is done").toBe(true);
    expect(accounts.state, "and the step is held anyway").toBe("current");

    // ⚠️ AND THE BOUNCE IS NARROWER THAN THIS FILE ORIGINALLY CLAIMED — I
    // measured it rather than trusting the write-up. `/dashboard` comes back
    // NULL, because escape 5 in `creatorOnboardingBounce` ("a route the
    // creator's own sidebar renders as OPEN must be reachable") already
    // rescues any route the nav-rules table NAMES, and nav rules read
    // `completed`, which is true here.
    //
    // What still walls is a route with NO rule, which escape 5 cannot reach.
    // `/credits` is exactly that — `CREATOR_GATEABLE_ROUTES` deliberately
    // excludes it — and it is the path the creator-journey lane measured
    // landing on /roadmap silently.
    expect(creatorOnboardingBounce("/dashboard", roadmap)).toBeNull();
    expect(creatorOnboardingBounce("/credits", roadmap)).toBe("/roadmap");
  });

  it("the loader prunes before it builds", () => {
    // The seam that connects the two halves. Cheap, and it is the thing whose
    // absence re-arms the lockout.
    const src = readFileSync(
      join(process.cwd(), "lib/creator/onboarding-roadmap.ts"),
      "utf8",
    );
    const prune = src.indexOf("pruneUnresolvableLessons(overrides)");
    const build = src.indexOf("buildCreatorOnboardingRoadmap(signals");
    expect(prune, "the loader no longer prunes unresolvable lessons").toBeGreaterThan(-1);
    expect(build).toBeGreaterThan(-1);
    expect(prune, "the prune must run BEFORE the build").toBeLessThan(build);
  });
});
