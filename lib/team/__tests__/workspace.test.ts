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
  sessionIsOrgManagerOrOwner,
  sessionManagesBrandOrg,
  sessionManagesCommunityOrg,
  sessionOwnsBrandOrg,
  sessionOwnsCommunityOrg,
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

describe("sessionOwnsBrandOrg / sessionOwnsCommunityOrg — /settings ownership gate", () => {
  const ownerBrandSeat = { role: "OWNER", orgType: "BRAND" };
  const ownerCommunitySeat = { role: "OWNER", orgType: "COMMUNITY" };
  const vaCommunitySeat = { role: "VA", orgType: "COMMUNITY" };
  const editorBrandSeat = { role: "EDITOR", orgType: "BRAND" };
  const staleOwnerSeat = { role: "OWNER" }; // OWNER but no orgType claim

  it("admits the brand org's own record (role BRAND, non-community)", () => {
    expect(sessionOwnsBrandOrg({ role: "BRAND", orgType: "BRAND" })).toBe(true);
    expect(sessionOwnsCommunityOrg({ role: "BRAND", orgType: "BRAND" })).toBe(
      false,
    );
  });

  it("admits the community org's own record (role BRAND + COMMUNITY orgType)", () => {
    expect(
      sessionOwnsCommunityOrg({ role: "BRAND", orgType: "COMMUNITY" }),
    ).toBe(true);
    expect(sessionOwnsBrandOrg({ role: "BRAND", orgType: "COMMUNITY" })).toBe(
      false,
    );
  });

  it("admits a creator-primary session holding an OWNER seat (dual account)", () => {
    expect(
      sessionOwnsCommunityOrg({
        role: "CREATOR",
        teamMemberships: [ownerCommunitySeat],
      }),
    ).toBe(true);
    expect(
      sessionOwnsBrandOrg({
        role: "CREATOR",
        teamMemberships: [ownerBrandSeat],
      }),
    ).toBe(true);
  });

  it("admits BOTH when a creator-primary session owns a brand AND a community org", () => {
    const user = {
      role: "CREATOR",
      teamMemberships: [ownerBrandSeat, ownerCommunitySeat],
    };
    expect(sessionOwnsBrandOrg(user)).toBe(true);
    expect(sessionOwnsCommunityOrg(user)).toBe(true);
  });

  it("DENIES a non-owner staff seat (VA / editor) — the load-bearing confinement", () => {
    expect(
      sessionOwnsCommunityOrg({
        role: "CREATOR",
        teamMemberships: [vaCommunitySeat],
      }),
    ).toBe(false);
    expect(
      sessionOwnsBrandOrg({
        role: "CREATOR",
        teamMemberships: [editorBrandSeat],
      }),
    ).toBe(false);
  });

  it("keys on the OWNED org's kind: editor of brand B + OWNER of community A → community only", () => {
    const user = {
      role: "CREATOR",
      teamMemberships: [editorBrandSeat, ownerCommunitySeat],
    };
    expect(sessionOwnsCommunityOrg(user)).toBe(true);
    expect(sessionOwnsBrandOrg(user)).toBe(false);
  });

  it("FAILS CLOSED on an OWNER seat with a missing orgType (stale claim)", () => {
    expect(
      sessionOwnsBrandOrg({
        role: "CREATOR",
        teamMemberships: [staleOwnerSeat],
      }),
    ).toBe(false);
    expect(
      sessionOwnsCommunityOrg({
        role: "CREATOR",
        teamMemberships: [staleOwnerSeat],
      }),
    ).toBe(false);
  });

  it("denies plain creators and missing users", () => {
    expect(sessionOwnsBrandOrg({ role: "CREATOR" })).toBe(false);
    expect(sessionOwnsCommunityOrg({ role: "CREATOR" })).toBe(false);
    expect(sessionOwnsBrandOrg(undefined)).toBe(false);
    expect(sessionOwnsCommunityOrg(undefined)).toBe(false);
  });
});

describe("sessionManagesBrandOrg / sessionManagesCommunityOrg — /settings MANAGE gate (OWNER|MANAGER)", () => {
  // The settings org groups gate on who can MANAGE the org via its API surface.
  // requireOrgSession (lib/brand-auth.ts) grants a session teamRole OWNER|MANAGER
  // — so a creator holding a MANAGER seat can already drive every org-settings
  // API but saw no UI. These per-kind helpers admit OWNER OR MANAGER of the
  // matching org kind; EDITOR / HEAD_EDITOR / VA stay confined; a missing
  // orgType claim grants nothing (fail closed).
  const ownerBrand = { role: "OWNER", orgType: "BRAND" };
  const managerBrand = { role: "MANAGER", orgType: "BRAND" };
  const ownerCommunity = { role: "OWNER", orgType: "COMMUNITY" };
  const managerCommunity = { role: "MANAGER", orgType: "COMMUNITY" };
  const editorBrand = { role: "EDITOR", orgType: "BRAND" };
  const headEditorCommunity = { role: "HEAD_EDITOR", orgType: "COMMUNITY" };
  const vaCommunity = { role: "VA", orgType: "COMMUNITY" };
  const staleManager = { role: "MANAGER" }; // MANAGER but no orgType claim
  const staleOwner = { role: "OWNER" }; // OWNER but no orgType claim

  it("role=BRAND is UNCHANGED: brand org → brand only, community org → community only", () => {
    expect(sessionManagesBrandOrg({ role: "BRAND", orgType: "BRAND" })).toBe(true);
    expect(sessionManagesCommunityOrg({ role: "BRAND", orgType: "BRAND" })).toBe(
      false,
    );
    expect(
      sessionManagesCommunityOrg({ role: "BRAND", orgType: "COMMUNITY" }),
    ).toBe(true);
    expect(sessionManagesBrandOrg({ role: "BRAND", orgType: "COMMUNITY" })).toBe(
      false,
    );
  });

  it("admits a creator-primary MANAGER seat (case (a): creator assigned to a brand/community)", () => {
    expect(
      sessionManagesBrandOrg({ role: "CREATOR", teamMemberships: [managerBrand] }),
    ).toBe(true);
    expect(
      sessionManagesCommunityOrg({
        role: "CREATOR",
        teamMemberships: [managerCommunity],
      }),
    ).toBe(true);
  });

  it("admits a creator-primary OWNER seat too (OWNER|MANAGER superset of the old owner-only gate)", () => {
    expect(
      sessionManagesBrandOrg({ role: "CREATOR", teamMemberships: [ownerBrand] }),
    ).toBe(true);
    expect(
      sessionManagesCommunityOrg({
        role: "CREATOR",
        teamMemberships: [ownerCommunity],
      }),
    ).toBe(true);
  });

  it("keys on the org kind: a brand MANAGER does not unlock community, and vice-versa", () => {
    expect(
      sessionManagesCommunityOrg({
        role: "CREATOR",
        teamMemberships: [managerBrand],
      }),
    ).toBe(false);
    expect(
      sessionManagesBrandOrg({
        role: "CREATOR",
        teamMemberships: [managerCommunity],
      }),
    ).toBe(false);
  });

  it("DENIES EDITOR / HEAD_EDITOR / VA seats — staff confinement holds", () => {
    expect(
      sessionManagesBrandOrg({ role: "CREATOR", teamMemberships: [editorBrand] }),
    ).toBe(false);
    expect(
      sessionManagesCommunityOrg({
        role: "CREATOR",
        teamMemberships: [headEditorCommunity],
      }),
    ).toBe(false);
    expect(
      sessionManagesCommunityOrg({
        role: "CREATOR",
        teamMemberships: [vaCommunity],
      }),
    ).toBe(false);
  });

  it("FAILS CLOSED on a stale (missing-orgType) OWNER or MANAGER claim", () => {
    expect(
      sessionManagesBrandOrg({ role: "CREATOR", teamMemberships: [staleManager] }),
    ).toBe(false);
    expect(
      sessionManagesCommunityOrg({
        role: "CREATOR",
        teamMemberships: [staleManager],
      }),
    ).toBe(false);
    expect(
      sessionManagesBrandOrg({ role: "CREATOR", teamMemberships: [staleOwner] }),
    ).toBe(false);
    expect(
      sessionManagesCommunityOrg({
        role: "CREATOR",
        teamMemberships: [staleOwner],
      }),
    ).toBe(false);
  });

  it("admits BOTH when a creator manages a brand AND a community org (mixed roster)", () => {
    const user = {
      role: "CREATOR",
      teamMemberships: [managerBrand, managerCommunity],
    };
    expect(sessionManagesBrandOrg(user)).toBe(true);
    expect(sessionManagesCommunityOrg(user)).toBe(true);
  });

  it("is CASE-EXACT: lower-case 'manager' does not qualify", () => {
    expect(
      sessionManagesBrandOrg({
        role: "CREATOR",
        teamMemberships: [{ role: "manager", orgType: "BRAND" }],
      }),
    ).toBe(false);
  });

  it("denies plain creators (no memberships) and undefined", () => {
    expect(
      sessionManagesBrandOrg({ role: "CREATOR", teamMemberships: [] }),
    ).toBe(false);
    expect(sessionManagesCommunityOrg({ role: "CREATOR" })).toBe(false);
    expect(sessionManagesBrandOrg(undefined)).toBe(false);
    expect(sessionManagesCommunityOrg(undefined)).toBe(false);
  });
});

describe("sessionIsOrgManagerOrOwner — creator-opt-in role rail (owner directive)", () => {
  const managerBrand = { orgType: "BRAND", role: "MANAGER" };
  const ownerBrand = { orgType: "BRAND", role: "OWNER" };
  const managerCommunity = { orgType: "COMMUNITY", role: "MANAGER" };
  const editorBrand = { orgType: "BRAND", role: "EDITOR" };
  const vaBrand = { orgType: "BRAND", role: "VA" };
  const headEditorBrand = { orgType: "BRAND", role: "HEAD_EDITOR" };

  it("true for the org owner (role BRAND), both org types, no memberships", () => {
    expect(sessionIsOrgManagerOrOwner({ role: "BRAND", orgType: "BRAND" })).toBe(true);
    expect(
      sessionIsOrgManagerOrOwner({ role: "BRAND", orgType: "COMMUNITY" }),
    ).toBe(true);
  });

  it("true for a MANAGER or OWNER team seat (brand OR community org)", () => {
    expect(
      sessionIsOrgManagerOrOwner({ role: "CREATOR", teamMemberships: [managerBrand] }),
    ).toBe(true);
    expect(
      sessionIsOrgManagerOrOwner({ role: "CREATOR", teamMemberships: [ownerBrand] }),
    ).toBe(true);
    expect(
      sessionIsOrgManagerOrOwner({
        role: "CREATOR",
        teamMemberships: [managerCommunity],
      }),
    ).toBe(true);
  });

  it("true when ANY membership is a manager/owner (mixed roster)", () => {
    expect(
      sessionIsOrgManagerOrOwner({
        role: "CREATOR",
        teamMemberships: [vaBrand, managerBrand],
      }),
    ).toBe(true);
  });

  it("FALSE for editor / head-editor / VA seats — the whole point of the gate", () => {
    expect(
      sessionIsOrgManagerOrOwner({ role: "CREATOR", teamMemberships: [editorBrand] }),
    ).toBe(false);
    expect(
      sessionIsOrgManagerOrOwner({
        role: "CREATOR",
        teamMemberships: [headEditorBrand],
      }),
    ).toBe(false);
    expect(
      sessionIsOrgManagerOrOwner({ role: "CREATOR", teamMemberships: [vaBrand] }),
    ).toBe(false);
  });

  it("FAILS CLOSED on a stale (missing-orgType) MANAGER claim", () => {
    expect(
      sessionIsOrgManagerOrOwner({ role: "CREATOR", teamMemberships: [{ role: "MANAGER" }] }),
    ).toBe(false);
  });

  it("false for a plain creator (no memberships) and for undefined", () => {
    expect(sessionIsOrgManagerOrOwner({ role: "CREATOR", teamMemberships: [] })).toBe(
      false,
    );
    expect(sessionIsOrgManagerOrOwner(undefined)).toBe(false);
  });

  it("is CASE-EXACT: lower-case 'manager' does not qualify", () => {
    expect(
      sessionIsOrgManagerOrOwner({
        role: "CREATOR",
        teamMemberships: [{ orgType: "BRAND", role: "manager" }],
      }),
    ).toBe(false);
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
