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
    expect(staffRoleFromSeat("OWNER")).toBe("owner");
    expect(staffRoleFromSeat("BRAND")).toBe("owner");
    expect(staffRoleFromSeat("MANAGER")).toBe("manager");
    expect(staffRoleFromSeat("EDITOR")).toBe("editor");
    expect(staffRoleFromSeat("HEAD_EDITOR")).toBe("editor");
    expect(staffRoleFromSeat("VA")).toBe("va");
    expect(staffRoleFromSeat("INTERN")).toBeNull();
  });
});

describe("per-role navbar", () => {
  it("owner is ungated", () => {
    expect(
      staffNavHiddenForRole("roadmap", ["staff:va:roadmap"], "owner"),
    ).toBe(false);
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
    expect(staffRoadmapHiddenForRole([], "owner")).toBe(false);
    expect(staffRoadmapHiddenForRole(["staff:manager:roadmap"], "owner")).toBe(
      false,
    );
  });
});
