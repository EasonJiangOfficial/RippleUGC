import { execSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { ACCOUNTS_SURFACE_PATH } from "@/lib/accounts-surface";
import {
  buildCreatorOnboardingRoadmap,
  isNavUnlocked,
  navLockStep,
} from "@/lib/creator/onboarding-roadmap-shared";

// EVERY REQUIRED STEP DONE, PUBLISH ALONE OUTSTANDING. That is the whole
// premise of this file, so the fixture has to keep meaning it as the required
// set grows.
// ⛳ `inspirationVisited: true` ADDED 2026-08-27 for the new "Use the
// inspiration library" step (owner: *"use inspiration library should be a step
// just checking out the inspriatoin library"*). Without it the fixture quietly
// stopped meaning "every required step is done" and `nextStep` became
// `inspiration` — which would have proven nothing about `publish`. The
// property under test is unchanged: publish is `optional`, so even with every
// OTHER step complete it never becomes `nextStep`.
const noPublish = {
  campaignCount: 1,
  accountCount: 1,
  plannedPostCount: 1,
  publishedPostCount: 0,
  inspirationVisited: true,
  // ⛳ ADDED 2026-09-05 with the two steps the owner's videos needed (*"you
  // might need to make more steps on onboarding for some of these"* —
  // `credits.mp4`, `finances.mp4`). This fixture's job is "every REQUIRED step
  // is done and publish still is not nextStep", so a new required step has to
  // be satisfied here or the case silently becomes a statement about that step
  // instead. No plan argument ⇒ FREE, which skips "credits" anyway; it is set
  // for the same reason `driveLinked` is — the fixture states the whole world.
  creditsVisited: true,
  financesVisited: true,
};

describe("first published video is a checklist item, never a lock", () => {
  it("does not become nextStep even when every required step is done", () => {
    const r = buildCreatorOnboardingRoadmap(noPublish);
    expect(r.steps.find((s) => s.id === "publish")?.optional).toBe(true);
    expect(r.nextStep).toBeNull();
  });

  it("leaves planner, deals, accounts, finances, and dashboard unlocked", () => {
    const r = buildCreatorOnboardingRoadmap(noPublish);
    expect(isNavUnlocked("/posts/create?tab=planner", r.steps, r.navRules)).toBe(true);
    expect(isNavUnlocked("/campaigns", r.steps, r.navRules)).toBe(true);
    expect(isNavUnlocked(ACCOUNTS_SURFACE_PATH, r.steps, r.navRules)).toBe(true);
    expect(isNavUnlocked("/finances", r.steps, r.navRules)).toBe(true);
    expect(isNavUnlocked("/dashboard", r.steps, r.navRules)).toBe(true);
    expect(navLockStep("/tools", r.steps, r.navRules)).toBeNull();
  });

  it("refuses an admin rule that would wait on publish", () => {
    const r = buildCreatorOnboardingRoadmap(noPublish, "LITE", {
      navRules: { "/tools": ["publish", "campaign"] },
    });
    expect(navLockStep("/tools", r.steps, r.navRules)?.id).not.toBe("publish");
  });
});

/**
 * ⛔ RE-EXPRESSED 2026-08-26. This block used to be titled "Auto Poster is the
 * only Ripple onboarding home" and pinned the OPPOSITE arrangement: /roadmap
 * was `redirect("/posts/create")` and the checklist mounted on the Auto Poster.
 *
 * The owner reversed that: *"make onboarding into a page… then move the
 * onboarding component onto the page instead having it be everywhere in auto
 * poster page"*.
 *
 * ═══ WHAT SURVIVED, AND IT IS MOST OF WHAT THESE TESTS WERE FOR ═════════════
 * The 2026-08-17 bug was TWO stacked onboarding lists on one screen. The
 * invariant that fixed it — there is EXACTLY ONE onboarding list, and
 * `FirstRunChecklist` is never the thing rendering it — is unchanged and is
 * still asserted below. Only its ADDRESS moved, from the Auto Poster to
 * /roadmap. The assertions are inverted rather than deleted so that re-mounting
 * a second list on the Auto Poster is still a red test, which was the whole
 * point of scanning the source.
 */
describe("/roadmap is the only Ripple onboarding home", () => {
  it("/roadmap RENDERS the roadmap instead of redirecting away", () => {
    const src = readFileSync(resolve("app/roadmap/page.tsx"), "utf8");
    expect(src).toContain("CreatorRoadmapPageBody");
    expect(src).not.toContain('redirect("/posts/create")');
  });

  it("Auto Poster mounts NEITHER onboarding list — not the card, not FirstRunChecklist", () => {
    const src = readFileSync(resolve("app/posts/create/page.tsx"), "utf8");
    // Both names are absent, so a second list cannot come back by either route.
    expect(src).not.toContain("CreatorOnboardingRoadmapCard");
    expect(src).not.toContain("FirstRunChecklist");
  });

  it("exactly ONE non-test source file renders the card", () => {
    // The generalisation of the original "one list" rule: proven by counting
    // render sites across the tree rather than by scanning one known file, so a
    // third surface mounting it is caught wherever it appears.
    const sites = execSync(
      "grep -rl '<CreatorOnboardingRoadmapCard' app components || true",
      { cwd: resolve("."), encoding: "utf8" },
    )
      .split("\n")
      .filter((f) => f.length > 0 && !f.includes("__tests__"));
    expect(sites).toEqual(["components/creator/CreatorRoadmapPageBody.tsx"]);
  });
});
