/**
 * journey-01 — THE SIDEBAR SAYS OPEN AND THE APP BOUNCES.
 *
 * Reproduced black box on lane `journey` (QA_PORT=3104, db ripplev2_qa_journey):
 * a creator who has joined Discord, created three UGC deals and connected one
 * TikTok account, with a required step video attached to "Set up your UGC deal"
 * and NOT watched, sees five sidebar rows — Inspiration, Editing, Analytics,
 * Portfolio, Finances — rendered with a live `href`, no padlock, no "Locked:"
 * copy and `aria-disabled=null`. Clicking any of them lands back on `/roadmap`,
 * silently, with nothing on the page naming why.
 *
 * ═══ THE TWO PREDICATES THAT DISAGREE ══════════════════════════════════════
 * The padlock reads `stepSatisfied` (line 1686): `completed || skipped ||
 * optional` — the LIVE product predicate, which is true (3 campaigns, 1
 * account). The bounce reads `nextStep`, which is derived from `state`, and
 * `state` is `current` while the step's required video is unwatched (line
 * 1116-1121). The step-video gate (2026-09-04) changed what "finished" means
 * for the sequence and `stepSatisfied` was not moved with it.
 *
 * INVARIANT: a route the creator's own sidebar renders as unlocked must be
 * reachable. Whatever the roadmap decides, the padlock and the bounce must
 * decide it together.
 */
import { describe, expect, it } from "vitest";
import {
  buildCreatorOnboardingRoadmap,
  creatorOnboardingBounce,
  isNavUnlocked,
  navLockReason,
} from "@/lib/creator/onboarding-roadmap-shared";

/** The lane's creator, at the moment the bounce was measured. */
function roadmapWithUnwatchedCampaignVideo() {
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
      // no stepProgress ⇒ the campaign step's video has never been finished
    },
    "MAX",
    { steps: { campaign: { lessonId: "lesson-campaign-qa" } } },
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
    const roadmap = roadmapWithUnwatchedCampaignVideo();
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

  it("FAILS: clicking any of those unlocked rows is bounced back to /roadmap", () => {
    const roadmap = roadmapWithUnwatchedCampaignVideo();
    const bounced = GATED.filter(
      (href) => creatorOnboardingBounce(href, roadmap) !== null,
    );
    // Every route the sidebar shows as open must be reachable.
    expect(bounced).toEqual([]);
  });
});
