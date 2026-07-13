/**
 * Tests for `sessionCanSwitchToCreator` (lib/team/workspace.ts) — the pure rule
 * behind the WorkspaceSidebar "Creator" jump link. BOTH halves are required:
 * the `isCreatorEnabled` opt-in AND verifiable brand access. The flag alone (on
 * a pure creator) or brand access alone (no opt-in) must NOT surface the switch.
 */
import { describe, it, expect } from "vitest";
import {
  sessionCanSwitchToCreator,
  sessionIsBrandTeamMember,
  CREATOR_WORKSPACE_HOME,
} from "@/lib/team/workspace";

const brandMember = { orgType: "BRAND", role: "EDITOR" };
const communityMember = { orgType: "COMMUNITY", role: "VA" };
const staleMember = { role: "EDITOR" }; // pre-orgType claim — fails closed

describe("sessionCanSwitchToCreator", () => {
  it("true for a BRAND owner who enabled the creator account", () => {
    expect(
      sessionCanSwitchToCreator({ role: "BRAND", orgType: "BRAND", isCreatorEnabled: true }),
    ).toBe(true);
  });

  it("true for a BRAND-org team member (editor/VA) who enabled it", () => {
    expect(
      sessionCanSwitchToCreator({
        role: "CREATOR",
        isCreatorEnabled: true,
        teamMemberships: [brandMember],
      }),
    ).toBe(true);
  });

  it("false when the flag is off, even with brand access (no opt-in)", () => {
    expect(
      sessionCanSwitchToCreator({
        role: "CREATOR",
        teamMemberships: [brandMember],
      }),
    ).toBe(false);
    expect(
      sessionCanSwitchToCreator({ role: "BRAND", orgType: "BRAND", isCreatorEnabled: false }),
    ).toBe(false);
  });

  it("false for a pure creator with the flag but NO brand access", () => {
    // A plain creator already lives in the creator app — no switch needed, and
    // the flag on its own must not fabricate brand access.
    expect(
      sessionCanSwitchToCreator({ role: "CREATOR", isCreatorEnabled: true, teamMemberships: [] }),
    ).toBe(false);
  });

  it("false for a community-only member with the flag (brand access required)", () => {
    expect(
      sessionCanSwitchToCreator({
        role: "CREATOR",
        isCreatorEnabled: true,
        teamMemberships: [communityMember],
      }),
    ).toBe(false);
  });

  it("false for a stale membership claim (missing orgType) even with the flag — fail closed", () => {
    expect(
      sessionCanSwitchToCreator({
        role: "CREATOR",
        isCreatorEnabled: true,
        teamMemberships: [staleMember],
      }),
    ).toBe(false);
  });

  it("false for undefined / a non-true flag value", () => {
    expect(sessionCanSwitchToCreator(undefined)).toBe(false);
    expect(
      sessionCanSwitchToCreator({
        role: "BRAND",
        orgType: "BRAND",
        isCreatorEnabled: "true" as unknown as boolean,
      }),
    ).toBe(false);
  });

  it("routes to the creator dashboard", () => {
    expect(CREATOR_WORKSPACE_HOME).toBe("/dashboard");
  });
});

describe("sessionIsBrandTeamMember — staff-sidebar Enable eligibility (GAP A)", () => {
  it("true for a BRAND-org team member (manager/editor/VA), regardless of the flag", () => {
    expect(
      sessionIsBrandTeamMember({ role: "CREATOR", teamMemberships: [brandMember] }),
    ).toBe(true);
    // Eligibility is membership-only — the flag toggles the affordance's DIRECTION
    // (enable vs disable) in the UI, not eligibility itself.
    expect(
      sessionIsBrandTeamMember({
        role: "CREATOR",
        isCreatorEnabled: true,
        teamMemberships: [{ orgType: "BRAND", role: "MANAGER" }],
      }),
    ).toBe(true);
  });

  it("false for the org OWNER (role BRAND) — the owner opts in via the settings card", () => {
    expect(
      sessionIsBrandTeamMember({ role: "BRAND", orgType: "BRAND" }),
    ).toBe(false);
    expect(
      sessionIsBrandTeamMember({ role: "BRAND", orgType: "BRAND", isCreatorEnabled: true }),
    ).toBe(false);
  });

  it("false for a plain standalone creator (no membership) — affordance would be meaningless", () => {
    expect(sessionIsBrandTeamMember({ role: "CREATOR", teamMemberships: [] })).toBe(false);
    expect(sessionIsBrandTeamMember({ role: "CREATOR" })).toBe(false);
  });

  it("false for a community-only team member (brand membership required)", () => {
    expect(
      sessionIsBrandTeamMember({ role: "CREATOR", teamMemberships: [communityMember] }),
    ).toBe(false);
  });

  it("false for a stale membership claim (missing orgType) — fail closed", () => {
    expect(
      sessionIsBrandTeamMember({ role: "CREATOR", teamMemberships: [staleMember] }),
    ).toBe(false);
  });

  it("false for undefined", () => {
    expect(sessionIsBrandTeamMember(undefined)).toBe(false);
  });
});
