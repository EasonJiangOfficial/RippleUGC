/**
 * Tests for lib/onboarding/home.ts — the post-onboarding home rule shared by
 * the skip and finish paths of both tours.
 */
import { describe, it, expect } from "vitest";
import { resolveOnboardingHome, CREATOR_HOME } from "../home";

describe("resolveOnboardingHome", () => {
  it("routes creators to the post planner", () => {
    expect(resolveOnboardingHome({ role: "CREATOR" })).toBe("/posts/create");
    expect(CREATOR_HOME).toBe("/posts/create");
  });

  it("defensively defaults a missing user to the post planner", () => {
    expect(resolveOnboardingHome(undefined)).toBe("/posts/create");
    expect(resolveOnboardingHome(null)).toBe("/posts/create");
    expect(resolveOnboardingHome({})).toBe("/posts/create");
  });

  it("routes brand org accounts to the brand workspace", () => {
    expect(resolveOnboardingHome({ role: "BRAND", orgType: "BRAND" })).toBe(
      "/brand/dashboard",
    );
  });

  it("treats a BRAND-role user with a missing orgType as a standard brand (matches the session default)", () => {
    expect(resolveOnboardingHome({ role: "BRAND" })).toBe("/brand/dashboard");
  });

  it("routes community org accounts straight to the community workspace", () => {
    expect(
      resolveOnboardingHome({ role: "BRAND", orgType: "COMMUNITY" }),
    ).toBe("/community/dashboard");
  });

  it("never routes a non-BRAND role into an org workspace, whatever the orgType claims", () => {
    expect(
      resolveOnboardingHome({ role: "CREATOR", orgType: "COMMUNITY" }),
    ).toBe("/posts/create");
  });
});
