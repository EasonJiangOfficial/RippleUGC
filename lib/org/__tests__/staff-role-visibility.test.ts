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

  it("legacy coarse Roadmap flag hides all staff until prefixes exist", () => {
    expect(staffRoadmapHiddenForRole([], false, "manager")).toBe(true);
    expect(
      staffRoadmapHiddenForRole(["staff:va:roadmap"], false, "manager"),
    ).toBe(false);
    expect(
      staffRoadmapHiddenForRole(["staff:va:roadmap"], false, "va"),
    ).toBe(true);
    expect(staffRoadmapHiddenForRole([], false, "owner")).toBe(false);
  });
});
