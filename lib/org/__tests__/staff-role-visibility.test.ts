import { describe, expect, it } from "vitest";
import {
  encodeStaffVisibility,
  hiddenNavForRole,
  staffNavHiddenForRole,
  staffNavbarItemsFor,
  staffRoleFromSeat,
  staffRoadmapHiddenForRole,
} from "@/lib/org/staff-role-visibility";

describe("staffRoleFromSeat", () => {
  it("maps real BrandTeamMember seats and folds HEAD_EDITOR into editor", () => {
    // INVERTED: OWNER / role=BRAND / MANAGER are ONE group now (owner:
    // "include owners what they see with managers, they should be grouped"),
    // so all three fold into "manager" and there is no ungated bucket left.
    expect(staffRoleFromSeat("OWNER")).toBe("manager");
    expect(staffRoleFromSeat("BRAND")).toBe("manager");
    expect(staffRoleFromSeat("MANAGER")).toBe("manager");
    expect(staffRoleFromSeat("EDITOR")).toBe("editor");
    expect(staffRoleFromSeat("HEAD_EDITOR")).toBe("editor");
    expect(staffRoleFromSeat("VA")).toBe("va");
    expect(staffRoleFromSeat("INTERN")).toBeNull();
  });
});

describe("per-role navbar", () => {
  // INVERTED (was "owner is ungated"). The owner is now judged by the
  // Owners & Managers group — that exemption is the reported bug: an owner
  // switched VAs off and kept seeing VAs.
  it("the owner group's own key hides the item for the owner", () => {
    const ownerRole = staffRoleFromSeat("OWNER");
    expect(staffNavHiddenForRole("vas", ["staff:manager:vas"], ownerRole)).toBe(
      true,
    );
    // ...but another group's key never reaches them.
    expect(
      staffNavHiddenForRole("roadmap", ["staff:va:roadmap"], ownerRole),
    ).toBe(false);
  });

  it("⛔ settings can NEVER be hidden from the owner-and-manager group", () => {
    const ownerRole = staffRoleFromSeat("OWNER");
    // Layer 3: even a hand-crafted row is inert.
    expect(
      staffNavHiddenForRole("settings", ["staff:manager:settings"], ownerRole),
    ).toBe(false);
    // Layer 1: the switch is never even offered.
    for (const kind of ["brand", "community"] as const) {
      expect(
        staffNavbarItemsFor(kind, "manager").some((i) => i.key === "settings"),
      ).toBe(false);
      // Editors and VAs keep it — a locked-out editor still has a leader.
      expect(
        staffNavbarItemsFor(kind, "editor").some((i) => i.key === "settings"),
      ).toBe(true);
    }
    // Layer 2: it is never persisted.
    const encoded = encodeStaffVisibility(
      [],
      {
        manager: new Set(["settings", "vas"]),
        editor: new Set(),
        va: new Set(),
      },
      { manager: new Set(), editor: new Set(), va: new Set() },
    );
    expect(encoded).toContain("staff:manager:vas");
    expect(encoded).not.toContain("staff:manager:settings");
  });

  it("the owner group's switch does NOT touch editors or VAs", () => {
    const hidden = ["staff:manager:vas"];
    expect(staffNavHiddenForRole("vas", hidden, "editor")).toBe(false);
    expect(staffNavHiddenForRole("vas", hidden, "va")).toBe(false);
  });

  it("editor and VA switches do NOT touch the owner group", () => {
    const hidden = ["staff:editor:team", "staff:va:team"];
    expect(staffNavHiddenForRole("team", hidden, "manager")).toBe(false);
    expect(staffNavHiddenForRole("team", hidden, "editor")).toBe(true);
    expect(staffNavHiddenForRole("team", hidden, "va")).toBe(true);
  });

  it("VA can lose Roadmap while a manager keeps it", () => {
    const hidden = ["staff:va:roadmap"];
    expect(staffNavHiddenForRole("roadmap", hidden, "va")).toBe(true);
    expect(staffNavHiddenForRole("roadmap", hidden, "manager")).toBe(false);
    expect(hiddenNavForRole(hidden, "editor").has("roadmap")).toBe(false);
  });

  it("community navbar has no Payments; brand has no Opportunities", () => {
    expect(
      staffNavbarItemsFor("community").some((item) => item.key === "payments"),
    ).toBe(false);
    expect(
      staffNavbarItemsFor("brand").some((item) => item.key === "opportunities"),
    ).toBe(false);
  });

  it("encode writes prefixes and keeps unrelated keys", () => {
    const encoded = encodeStaffVisibility(
      ["course", "team"],
      {
        manager: new Set(),
        editor: new Set(),
        va: new Set(["roadmap"]),
      },
      {
        manager: new Set(),
        editor: new Set(),
        va: new Set(["analytics"]),
      },
    );
    expect(encoded).toContain("course");
    expect(encoded).toContain("staff:va:roadmap");
    expect(encoded).toContain("staff:va:card:analytics");
    expect(encoded).not.toContain("team");
  });

  // INVERTED (was "legacy coarse Roadmap flag hides all staff until prefixes
  // exist"). That fallback read `showMemberDashboardRoadmap`, which the
  // CREATORS tab wrote until #1331 re-pointed the toggle to `roadmapEnabled`
  // with no migration - so it applied a creator-audience choice to managers,
  // editors and VAs. The staff decision now reads ONLY the prefixed keys the
  // Team members tab writes, and the old column is no longer an argument.
  it("only an explicit staff:<role>:roadmap key hides Roadmap for a staff seat", () => {
    expect(staffRoadmapHiddenForRole([], "manager")).toBe(false);
    expect(staffRoadmapHiddenForRole(["staff:va:roadmap"], "manager")).toBe(
      false,
    );
    expect(staffRoadmapHiddenForRole(["staff:va:roadmap"], "va")).toBe(true);
    // INVERTED: the owner reads the manager set now.
    expect(staffRoadmapHiddenForRole([], "manager")).toBe(false);
    expect(
      staffRoadmapHiddenForRole(["staff:manager:roadmap"], "manager"),
    ).toBe(true);
  });
});
