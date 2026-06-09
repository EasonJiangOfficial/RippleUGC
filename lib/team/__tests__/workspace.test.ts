/**
 * Tests for the ONE deterministic home-workspace rule (lib/team/workspace.ts)
 * used by the /login landing, AppLayout's coach reroute, the Sidebar nav, and
 * the /brand + /community layout guards.
 *
 * The two Bugbot regressions pinned here:
 *   - multi-org routing must NOT depend on claim-array order
 *     (`teamMemberships[0]` was row-order-dependent);
 *   - a membership claim with a MISSING `orgType` (stale pre-coaching JWT)
 *     must FAIL CLOSED — it must never open the brand workspace.
 */
import { describe, it, expect } from "vitest";
import {
  BRAND_ORG_TYPE,
  hasBrandMembership,
  hasCommunityMembership,
  resolveHomeWorkspace,
  sessionBelongsInCommunity,
  sessionHasBrandAccess,
  sessionHasCommunityAccess,
  workspaceDashboard,
} from "@/lib/team/workspace";

const brand = { orgType: "BRAND" };
const community = { orgType: "COMMUNITY" };
const stale = {}; // claim minted before orgType existed on the token

describe("resolveHomeWorkspace — deterministic home rule", () => {
  it("picks BRAND for a brand-only membership", () => {
    expect(resolveHomeWorkspace([brand])).toBe("BRAND");
  });

  it("picks COMMUNITY for a community-only membership", () => {
    expect(resolveHomeWorkspace([community])).toBe("COMMUNITY");
  });

  it("prefers BRAND over COMMUNITY regardless of array order", () => {
    expect(resolveHomeWorkspace([brand, community])).toBe("BRAND");
    expect(resolveHomeWorkspace([community, brand])).toBe("BRAND");
  });

  it("returns null when there are no memberships", () => {
    expect(resolveHomeWorkspace([])).toBeNull();
  });

  it("FAILS CLOSED: memberships with missing orgType pick nothing", () => {
    expect(resolveHomeWorkspace([stale])).toBeNull();
    expect(resolveHomeWorkspace([stale, stale])).toBeNull();
  });

  it("ignores stale claims but still honors verifiable ones", () => {
    expect(resolveHomeWorkspace([stale, community])).toBe("COMMUNITY");
    expect(resolveHomeWorkspace([stale, brand, community])).toBe("BRAND");
  });
});

describe("workspaceDashboard", () => {
  it("maps each workspace kind to its dashboard", () => {
    expect(workspaceDashboard(BRAND_ORG_TYPE)).toBe("/brand/dashboard");
    expect(workspaceDashboard("COMMUNITY")).toBe("/community/dashboard");
  });
});

describe("membership predicates", () => {
  it("hasBrandMembership requires an EXPLICIT BRAND orgType", () => {
    expect(hasBrandMembership([brand])).toBe(true);
    expect(hasBrandMembership([community])).toBe(false);
    expect(hasBrandMembership([stale])).toBe(false); // fail closed
    expect(hasBrandMembership([])).toBe(false);
  });

  it("hasCommunityMembership requires an explicit COMMUNITY orgType", () => {
    expect(hasCommunityMembership([community, brand])).toBe(true);
    expect(hasCommunityMembership([brand, stale])).toBe(false);
  });
});

describe("sessionHasBrandAccess — /brand/* guard", () => {
  it("admits a BRAND-role org that is not a community", () => {
    expect(sessionHasBrandAccess({ role: "BRAND", orgType: "BRAND" })).toBe(
      true,
    );
  });

  it("bounces a COMMUNITY org account", () => {
    expect(sessionHasBrandAccess({ role: "BRAND", orgType: "COMMUNITY" })).toBe(
      false,
    );
  });

  it("admits a team member with a verifiable BRAND membership", () => {
    expect(
      sessionHasBrandAccess({ role: "CREATOR", teamMemberships: [brand] }),
    ).toBe(true);
  });

  it("FAILS CLOSED for a stale-token membership with missing orgType (Bugbot)", () => {
    expect(
      sessionHasBrandAccess({ role: "CREATOR", teamMemberships: [stale] }),
    ).toBe(false);
  });

  it("denies community-only members, plain creators, and missing users", () => {
    expect(
      sessionHasBrandAccess({ role: "CREATOR", teamMemberships: [community] }),
    ).toBe(false);
    expect(sessionHasBrandAccess({ role: "CREATOR" })).toBe(false);
    expect(sessionHasBrandAccess(undefined)).toBe(false);
  });
});

describe("sessionHasCommunityAccess — /community/* guard", () => {
  it("admits the community org account itself", () => {
    expect(
      sessionHasCommunityAccess({ role: "BRAND", orgType: "COMMUNITY" }),
    ).toBe(true);
  });

  it("denies a plain brand org account", () => {
    expect(sessionHasCommunityAccess({ role: "BRAND", orgType: "BRAND" })).toBe(
      false,
    );
  });

  it("admits a member with ANY community membership — even alongside a brand one (multi-org, Bugbot)", () => {
    expect(
      sessionHasCommunityAccess({
        role: "CREATOR",
        teamMemberships: [brand, community],
      }),
    ).toBe(true);
  });

  it("fails closed on stale membership claims", () => {
    expect(
      sessionHasCommunityAccess({ role: "CREATOR", teamMemberships: [stale] }),
    ).toBe(false);
    expect(sessionHasCommunityAccess(undefined)).toBe(false);
  });
});

describe("sessionBelongsInCommunity — /brand/* bounce target", () => {
  it("true for the community org account", () => {
    expect(
      sessionBelongsInCommunity({ role: "BRAND", orgType: "COMMUNITY" }),
    ).toBe(true);
  });

  it("true for a community-only member (home rule: no brand membership)", () => {
    expect(
      sessionBelongsInCommunity({
        role: "CREATOR",
        teamMemberships: [community],
      }),
    ).toBe(true);
    // A stale extra claim doesn't change the home — community is still the
    // only VERIFIABLE workspace.
    expect(
      sessionBelongsInCommunity({
        role: "CREATOR",
        teamMemberships: [stale, community],
      }),
    ).toBe(true);
  });

  it("false when a brand membership exists (brand wins) or nothing is verifiable", () => {
    expect(
      sessionBelongsInCommunity({
        role: "CREATOR",
        teamMemberships: [community, brand],
      }),
    ).toBe(false);
    expect(
      sessionBelongsInCommunity({ role: "CREATOR", teamMemberships: [stale] }),
    ).toBe(false);
    expect(sessionBelongsInCommunity(undefined)).toBe(false);
  });
});
