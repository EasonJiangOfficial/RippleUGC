/**
 * journey-01 — THE SIDEBAR SAYS OPEN AND THE APP BOUNCES.
 *
 * Reproduced black box on lane `journey` (QA_PORT=3104, db ripplev2_qa_journey):
 * a creator who had joined Discord, created three UGC deals and connected one
 * TikTok account, with a required step video attached to "Set up your UGC deal"
 * and NOT watched, saw five sidebar rows — Inspiration, Editing, Analytics,
 * Portfolio, Finances — rendered with a live `href`, no padlock, no "Locked:"
 * copy and `aria-disabled=null`. Clicking any of them landed back on `/roadmap`,
 * silently, with nothing on the page naming why.
 *
 * ═══ THE TWO PREDICATES THAT DISAGREED ═════════════════════════════════════
 * The padlock read `stepSatisfied`: `completed || skipped || optional` — the
 * LIVE product predicate, which was true (3 campaigns, 1 account). The bounce
 * read `nextStep`, derived from `state`, and `state` was `current` while the
 * step's required video was unwatched. The step-video gate (2026-09-04) changed
 * what "finished" meant for the sequence and `stepSatisfied` was not moved with
 * it.
 *
 * ⛳ THE CAUSE IS GONE, THE INVARIANT IS NOT (2026-09-16). The owner retired the
 * per-step videos — *"get rid of all the other onboarding videos"* — so the
 * second predicate no longer exists and the disagreement has nothing to stand
 * on. This file keeps the INVARIANT rather than the repro, because the invariant
 * is what a future gate would break: a route the creator's own sidebar renders
 * as unlocked must be reachable. The padlock and the bounce must decide it
 * together, whatever either of them reads.
 */
import { describe, expect, it } from "vitest";
import {
  buildCreatorOnboardingRoadmap,
  creatorOnboardingBounce,
  isNavUnlocked,
  navLockReason,
} from "@/lib/creator/onboarding-roadmap-shared";

/** The lane's creator, at the moment the bounce was measured. */
function laneRoadmap() {
  return buildCreatorOnboardingRoadmap(
    {
      campaignCount: 3,
      accountCount: 1,
      plannedPostCount: 0,
      publishedPostCount: 0,
      discordJoinConfigured: true,
      discordJoined: true,
      inspirationVisited: false,
      editingVisited: false,
      creditsVisited: false,
      financesVisited: false,
    },
    "MAX",
  );
}

describe("journey-01 — an unlocked sidebar row must not bounce", () => {
  const GATED = [
    "/inspiration",
    "/editing",
    "/dashboard",
    "/dashboard/portfolio",
    "/finances",
  ];

  it("the campaign step's predicate is met, so every padlock is open", () => {
    const roadmap = laneRoadmap();
    const campaign = roadmap.steps.find((s) => s.id === "campaign")!;
    expect(campaign.completed).toBe(true);
    for (const href of GATED) {
      expect(
        navLockReason(href, roadmap.steps, roadmap.navRules),
        `${href} should render no padlock`,
      ).toBeNull();
      expect(isNavUnlocked(href, roadmap.steps, roadmap.navRules)).toBe(true);
    }
  });

  it("clicking any of those unlocked rows reaches it — no silent bounce", () => {
    const roadmap = laneRoadmap();
    const bounced = GATED.filter(
      (href) => creatorOnboardingBounce(href, roadmap) !== null,
    );
    // Every route the sidebar shows as open must be reachable.
    expect(bounced).toEqual([]);
  });
});
