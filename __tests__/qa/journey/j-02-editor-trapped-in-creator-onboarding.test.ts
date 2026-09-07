/**
 * journey-02 — AN APPROVED EDITOR CANNOT REACH THE EDITOR WORKSPACE.
 *
 * Reproduced black box on lane `journey` (QA_PORT=3104, db ripplev2_qa_journey):
 * sign up from /editors → /become-editor → /register?callbackUrl=%2Fbecome-editor,
 * verify the e-mail, then approve the application (EditorProfile.status
 * APPROVED, active true). Every editor route then lands on `/roadmap`:
 *
 *   /editor/onboarding  -> /roadmap
 *   /editor/dashboard   -> /roadmap
 *   /editor/jobs        -> /roadmap
 *   /editor/assignments -> /roadmap
 *   /editor/earnings    -> /roadmap
 *   /editor/settings    -> /roadmap
 *
 * WHAT THE EDITOR IS TOLD, verbatim from the page they land on: "Onboarding —
 * Everything to set up on Ripple, in order." / "Join the Ripple Discord" /
 * "Set up your UGC deal — Finish the steps above first" / "Connect your
 * accounts" / "Publish your first video" / "27.5 credits in your trial" /
 * "Stay Max". Not one word about editing, and no link to the editor workspace.
 *
 * CAUSE: an editor account is `role: "CREATOR"` with `isCreatorEnabled: false`
 * and an untouched creator roadmap, so `nextStep` is non-null and
 * `creatorOnboardingBounce` (lib/creator/onboarding-roadmap-shared.ts:1964)
 * returns `/roadmap` for every path that is not roadmap / next-step /
 * CREATOR_ONBOARDING_BOUNCE_EXEMPT. `/editor/**` is in none of those sets.
 *
 * INVARIANT: an approved editor's own workspace is never gated on CREATOR
 * onboarding. Editing is a different job; a person who applied to edit has no
 * UGC deal to make and no social account to connect.
 */
import { describe, expect, it } from "vitest";
import {
  buildCreatorOnboardingRoadmap,
  creatorOnboardingBounce,
} from "@/lib/creator/onboarding-roadmap-shared";

/** A freshly approved editor: no deals, no accounts, no Discord, no videos. */
function freshEditorRoadmap() {
  return buildCreatorOnboardingRoadmap(
    {
      campaignCount: 0,
      accountCount: 0,
      plannedPostCount: 0,
      publishedPostCount: 0,
      discordJoinConfigured: true,
      discordJoined: false,
    },
    "MAX",
  );
}

const EDITOR_ROUTES = [
  "/editor/onboarding",
  "/editor/dashboard",
  "/editor/jobs",
  "/editor/assignments",
  "/editor/earnings",
  "/editor/settings",
];

describe("journey-02 — the editor workspace is not creator homework", () => {
  it("FAILS: every editor route bounces an approved editor into /roadmap", () => {
    const roadmap = freshEditorRoadmap();
    const bounced = EDITOR_ROUTES.filter(
      (href) => creatorOnboardingBounce(href, roadmap) !== null,
    );
    expect(bounced).toEqual([]);
  });
});
