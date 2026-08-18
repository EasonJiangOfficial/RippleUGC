/**
 * Tests lib/org/staff-nav-access.ts. No other test covers staff-only hide
 * vs leader keep for Team / Editors / VAs / Roadmap.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const findUnique = vi.fn();
const teamFindUnique = vi.fn();
vi.mock("@/lib/prisma", () => ({
  prisma: {
    user: { findUnique: (...a: unknown[]) => findUnique(...a) },
    brandTeamMember: { findUnique: (...a: unknown[]) => teamFindUnique(...a) },
  },
}));

import {
  isCoachOnlyStaff,
  isOrgLeaderRole,
  isStaffRoadmapPath,
  refuseHiddenStaffNav,
  refuseHiddenStaffRoadmap,
  staffNavHiddenForViewer,
  staffNavKeyFromPath,
} from "@/lib/org/staff-nav-access";

const LEADER = { role: "BRAND", isCoachingAccount: false };
const STAFF = { role: "CREATOR", isCoachingAccount: true };
const CREATOR = { role: "CREATOR", isCoachingAccount: false };

describe("staffNavKeyFromPath", () => {
  it("maps team / editors / VA routes", () => {
    expect(staffNavKeyFromPath("/community/team")).toBe("team");
    expect(staffNavKeyFromPath("/brand/team/editors/abc")).toBe("editors");
    expect(staffNavKeyFromPath("/community/team/va/x")).toBe("vas");
    expect(staffNavKeyFromPath("/community/dashboard")).toBeNull();
  });
});

describe("isStaffRoadmapPath", () => {
  it("matches org roadmap pages only", () => {
    expect(isStaffRoadmapPath("/community/roadmap")).toBe(true);
    expect(isStaffRoadmapPath("/brand/roadmap")).toBe(true);
    expect(isStaffRoadmapPath("/community-view/c1?tab=roadmap")).toBe(false);
  });
});

describe("staffNavHiddenForViewer", () => {
  it("never hides staff chrome for the leader", () => {
    expect(staffNavHiddenForViewer("team", ["team", "editors", "vas"], LEADER)).toBe(
      false,
    );
    expect(isOrgLeaderRole(LEADER.role)).toBe(true);
  });

  it("hides staff chrome for coach-only staff when the key is hidden", () => {
    expect(isCoachOnlyStaff(STAFF)).toBe(true);
    expect(staffNavHiddenForViewer("team", ["team"], STAFF)).toBe(true);
    expect(staffNavHiddenForViewer("editors", ["team"], STAFF)).toBe(false);
    expect(staffNavHiddenForViewer("vas", ["vas"], STAFF)).toBe(true);
  });

  it("does not treat creators as staff (they already lose chrome via sessionSeesStaffNav)", () => {
    expect(isCoachOnlyStaff(CREATOR)).toBe(false);
    expect(staffNavHiddenForViewer("team", ["team"], CREATOR)).toBe(false);
  });

  it("ignores non-staff keys", () => {
    expect(staffNavHiddenForViewer("course", ["course"], STAFF)).toBe(false);
  });

  it("VA prefix hides Roadmap for a VA and not a manager", () => {
    const hidden = ["staff:va:roadmap"];
    expect(
      staffNavHiddenForViewer("roadmap", hidden, {
        ...STAFF,
        staffSeat: "VA",
      }),
    ).toBe(true);
    expect(
      staffNavHiddenForViewer("roadmap", hidden, {
        ...STAFF,
        staffSeat: "MANAGER",
      }),
    ).toBe(false);
    expect(
      staffNavHiddenForViewer("roadmap", hidden, LEADER),
    ).toBe(false);
  });
});

describe("refuseHiddenStaffNav", () => {
  beforeEach(() => {
    findUnique.mockReset();
    teamFindUnique.mockReset();
    teamFindUnique.mockResolvedValue(null);
  });

  it("lets the org account through even when the key is hidden", async () => {
    const denied = await refuseHiddenStaffNav("org-1", "org-1", "team");
    expect(denied).toBeNull();
    expect(findUnique).not.toHaveBeenCalled();
  });

  it("404s a team member when the key is hidden", async () => {
    findUnique.mockResolvedValue({ hiddenNavItems: ["editors"] });
    const denied = await refuseHiddenStaffNav("org-1", "staff-1", "editors");
    expect(denied?.status).toBe(404);
    expect(await denied?.json()).toEqual({ error: "editors_hidden" });
  });

  it("lets a team member through when the key is shown", async () => {
    findUnique.mockResolvedValue({ hiddenNavItems: ["vas"] });
    expect(await refuseHiddenStaffNav("org-1", "staff-1", "team")).toBeNull();
  });
});

describe("refuseHiddenStaffRoadmap", () => {
  beforeEach(() => {
    findUnique.mockReset();
    teamFindUnique.mockReset();
    teamFindUnique.mockResolvedValue(null);
  });

  it("lets the org account through when the member Roadmap toggle is off", async () => {
    expect(await refuseHiddenStaffRoadmap("org-1", "org-1")).toBeNull();
    expect(findUnique).not.toHaveBeenCalled();
  });

  // INVERTED (was "404s a team member when showMemberDashboardRoadmap is
  // false"). That column is CREATOR-facing: the Creators tab wrote it until
  // #1331 re-pointed the toggle to `roadmapEnabled` with no migration, so
  // honouring it here 404'd managers/editors/VAs off a roadmap the customer
  // meant to hide from creators. Only the Team members tab's own
  // `staff:<role>:roadmap` keys decide this now.
  it("does NOT 404 a team member on the legacy showMemberDashboardRoadmap column", async () => {
    findUnique.mockResolvedValue({
      hiddenNavItems: [],
      showMemberDashboardRoadmap: false,
    });
    expect(await refuseHiddenStaffRoadmap("org-1", "staff-1")).toBeNull();
  });

  it("404s a team member when a staff:<role>:roadmap key is set", async () => {
    findUnique.mockResolvedValue({ hiddenNavItems: ["staff:manager:roadmap"] });
    teamFindUnique.mockResolvedValue({ role: "MANAGER" });
    const denied = await refuseHiddenStaffRoadmap("org-1", "staff-1");
    expect(denied?.status).toBe(404);
    expect(await denied?.json()).toEqual({ error: "roadmap_hidden" });
  });

  it("fails open when nothing is hidden, and when the org row is missing", async () => {
    findUnique.mockResolvedValue({ hiddenNavItems: [] });
    expect(await refuseHiddenStaffRoadmap("org-1", "staff-1")).toBeNull();
    findUnique.mockResolvedValue(null);
    expect(await refuseHiddenStaffRoadmap("org-1", "staff-1")).toBeNull();
  });

  it("VA prefix hides Roadmap for a VA and not a manager", async () => {
    findUnique.mockResolvedValue({
      hiddenNavItems: ["staff:va:roadmap"],
      showMemberDashboardRoadmap: true,
    });
    teamFindUnique.mockResolvedValue({ role: "VA" });
    const denied = await refuseHiddenStaffRoadmap("org-1", "va-1");
    expect(denied?.status).toBe(404);
    teamFindUnique.mockResolvedValue({ role: "MANAGER" });
    expect(await refuseHiddenStaffRoadmap("org-1", "mgr-1")).toBeNull();
  });
});
