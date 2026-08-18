import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { ACCOUNTS_SURFACE_PATH } from "@/lib/accounts-surface";
import {
  buildCreatorOnboardingRoadmap,
  isNavUnlocked,
  navLockStep,
} from "@/lib/creator/onboarding-roadmap-shared";

const noPublish = {
  campaignCount: 1,
  accountCount: 1,
  plannedPostCount: 1,
  publishedPostCount: 0,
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

describe("Auto Poster is the only Ripple onboarding home", () => {
  it("/roadmap redirects to Auto Poster", () => {
    const src = readFileSync(resolve("app/roadmap/page.tsx"), "utf8");
    expect(src).toContain('redirect("/posts/create")');
    expect(src).not.toContain("CreatorRoadmapPageBody");
  });

  it("mounts Getting started on both New video and Planner, and never FirstRunChecklist", () => {
    const src = readFileSync(resolve("app/posts/create/page.tsx"), "utf8");
    expect(src).toContain("CreatorOnboardingRoadmapCard");
    expect(src).toContain('activeTab === "new" || activeTab === "planner"');
    expect(src).not.toContain("FirstRunChecklist");
  });
});
