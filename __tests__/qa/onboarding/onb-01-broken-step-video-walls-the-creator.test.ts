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
  it("does not hold a creator whose every step predicate is already true", () => {
    const roadmap = buildCreatorOnboardingRoadmap(FULLY_SET_UP, "MAX", BROKEN);

    const accounts = roadmap.steps.find((s) => s.id === "accounts")!;
    expect(accounts.completed).toBe(true);

    // THE DEFECT: the step stays `current` on the strength of a video that
    // cannot be fetched, cannot be progressed and cannot be finished.
    expect(accounts.state).toBe("done");
    expect(roadmap.nextStep).toBeNull();
    expect(roadmap.pct).toBe(100);
  });

  it("does not bounce that creator off every page in the product", () => {
    const roadmap = buildCreatorOnboardingRoadmap(FULLY_SET_UP, "MAX", BROKEN);

    // Every one of these answers "/roadmap" today, on every navigation, forever.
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

  it("never marks a step's video required when the step cannot report it watched", () => {
    // The narrow statement of the same rule: `required` is asserted from the
    // overrides blob with no evidence the lesson is playable. A fix may keep
    // `required` and add a fail-open, or resolve playability before asserting
    // it; either way this step must not be able to sit un-satisfiable.
    const roadmap = buildCreatorOnboardingRoadmap(FULLY_SET_UP, "MAX", BROKEN);
    const accounts = roadmap.steps.find((s) => s.id === "accounts")!;
    // ⬅️ PLURALISED AT THE MERGE, NOT WEAKENED (2026-09-05). This was written on
    // `v2/qa`, where a step carried ONE `video`. On `v2/catchup` a step carries
    // `videos: CreatorStepVideo[]`, because the owner put two recordings on the
    // credits step. The question is identical — can this step's video gate EVER
    // be satisfied — and over a list that is "every required lesson is
    // watchable", which is the same predicate `stepVideos` uses to decide the
    // step. An empty list is vacuously satisfiable, which is the fail-open
    // direction this whole module takes.
    const gateIsSatisfiable = (accounts.videos ?? []).every(
      (v) => v.required !== true || v.watchedAt !== null,
    );
    expect(gateIsSatisfiable).toBe(true);
  });
});
