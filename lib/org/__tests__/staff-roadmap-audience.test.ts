/**
 * BUG 2 — `showMemberDashboardRoadmap` decides the WRONG audience.
 *
 * Pre-#1331 the Creators tab of "What people see" wrote
 * `showMemberDashboardRoadmap` (confirm at `4c56aa55^:130-131`). #1331
 * re-pointed that toggle to `roadmapEnabled` and shipped NO migration, so
 * every row a customer wrote to hide Roadmap from CREATORS is still on the
 * old column — where the STAFF path still reads it. The result is exactly
 * inverted: managers / editors / VAs lose Roadmap, and the creators the
 * setting was chosen for keep it (`visibleStudentNavTabs` reads only
 * `roadmapEnabled`).
 *
 * Fix = code shim: the staff decision reads ONLY the explicit
 * `staff:<role>:roadmap` keys the Team members tab writes. The old column
 * keeps its CREATOR-facing meaning everywhere else
 * (lib/creator/dashboard-block-visibility.ts, lib/community/member-access.ts)
 * and no database row is touched.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

const findUnique = vi.fn();
const teamFindUnique = vi.fn();

vi.mock("@/lib/prisma", () => ({
  prisma: {
    user: { findUnique: (...a: unknown[]) => findUnique(...a) },
    brandTeamMember: { findUnique: (...a: unknown[]) => teamFindUnique(...a) },
  },
}));

import { refuseHiddenStaffRoadmap } from "@/lib/org/staff-nav-access";
import { staffRoadmapHiddenForRole } from "@/lib/org/staff-role-visibility";

beforeEach(() => {
  findUnique.mockReset();
  teamFindUnique.mockReset();
  teamFindUnique.mockResolvedValue(null);
});

describe("a creators-era showMemberDashboardRoadmap=false is not a staff decision", () => {
  it("does not 404 a MANAGER off the roadmap routes", async () => {
    findUnique.mockResolvedValue({
      hiddenNavItems: [],
      showMemberDashboardRoadmap: false,
    });
    teamFindUnique.mockResolvedValue({ role: "MANAGER" });
    expect(await refuseHiddenStaffRoadmap("org-1", "mgr-1")).toBeNull();
  });

  it("does not 404 an EDITOR or a VA either", async () => {
    findUnique.mockResolvedValue({
      hiddenNavItems: [],
      showMemberDashboardRoadmap: false,
    });
    teamFindUnique.mockResolvedValue({ role: "EDITOR" });
    expect(await refuseHiddenStaffRoadmap("org-1", "ed-1")).toBeNull();
    teamFindUnique.mockResolvedValue({ role: "VA" });
    expect(await refuseHiddenStaffRoadmap("org-1", "va-1")).toBeNull();
  });

  it("does not 404 a seatless coach-only staff viewer", async () => {
    findUnique.mockResolvedValue({
      hiddenNavItems: [],
      showMemberDashboardRoadmap: false,
    });
    teamFindUnique.mockResolvedValue(null);
    expect(await refuseHiddenStaffRoadmap("org-1", "ghost-1")).toBeNull();
  });

  it("the shared predicate ignores the old column for every staff role", () => {
    for (const role of ["manager", "editor", "va"] as const) {
      expect(staffRoadmapHiddenForRole([], role)).toBe(false);
      expect(staffRoadmapHiddenForRole(["course", "team"], role)).toBe(false);
    }
  });
});

describe("an explicit Team-members choice is still honoured", () => {
  it("staff:<role>:roadmap hides Roadmap for that role only", async () => {
    findUnique.mockResolvedValue({ hiddenNavItems: ["staff:va:roadmap"] });
    teamFindUnique.mockResolvedValue({ role: "VA" });
    expect((await refuseHiddenStaffRoadmap("org-1", "va-1"))?.status).toBe(404);
    teamFindUnique.mockResolvedValue({ role: "MANAGER" });
    expect(await refuseHiddenStaffRoadmap("org-1", "mgr-1")).toBeNull();
  });

  it("HEAD_EDITOR shares the editor set; another group's key never refuses the org account", async () => {
    findUnique.mockResolvedValue({ hiddenNavItems: ["staff:editor:roadmap"] });
    teamFindUnique.mockResolvedValue({ role: "HEAD_EDITOR" });
    expect((await refuseHiddenStaffRoadmap("org-1", "he-1"))?.status).toBe(404);
    // The org account is in the OWNER-AND-MANAGER group, so an EDITOR key
    // still does not touch it.
    expect(await refuseHiddenStaffRoadmap("org-1", "org-1")).toBeNull();
  });

  // INVERTED (was "the predicate never hides the owner's own Roadmap"). The
  // owner is inside the Owners & Managers group now, and the ROUTE refuses too
  // — hiding only the nav row is the half-fix that made the toggle look dead.
  it("the owner group's own key hides Roadmap for the org account, route included", async () => {
    expect(
      staffRoadmapHiddenForRole(["staff:manager:roadmap"], "manager"),
    ).toBe(true);
    findUnique.mockResolvedValue({
      hiddenNavItems: ["staff:manager:roadmap"],
    });
    expect((await refuseHiddenStaffRoadmap("org-1", "org-1"))?.status).toBe(
      404,
    );
  });
});

/**
 * The guard had ZERO production callers until this branch — its docstring
 * promised a 404 that never happened, and the only real gate was the layout's
 * client redirect, which fails OPEN on a settings-read error. An ungated
 * leader roadmap route is reachable by a MANAGER seat the owner hid it from
 * (confined staff seats are refused by `requireOrgLeader` outright — roadmap
 * does not opt into `allowStaff`). This walks the tree instead of naming files,
 * so a NEW roadmap route cannot quietly ship without the guard.
 */
describe("every leader roadmap route is actually wired to the guard", () => {
  const ROADMAP_API = path.join(process.cwd(), "app/api/community/roadmap");

  function routeFiles(dir: string): string[] {
    return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) return routeFiles(full);
      return entry.name === "route.ts" ? [full] : [];
    });
  }

  const files = routeFiles(ROADMAP_API);

  it("finds the roadmap API routes at all", () => {
    expect(files.length).toBeGreaterThanOrEqual(8);
  });

  it.each(files.map((f) => [path.relative(process.cwd(), f), f]))(
    "%s",
    (_label, file) => {
      const src = readFileSync(file, "utf8");
      // Member-facing routes gate through requireCommunityMember instead —
      // this staff guard is only meaningful on the LEADER surface.
      if (!src.includes("requireOrgLeader()")) return;
      const leaderCalls = src.match(/await requireOrgLeader\(\)/g)?.length ?? 0;
      const guardCalls =
        src.match(/await refuseHiddenStaffRoadmap\(/g)?.length ?? 0;
      expect(guardCalls).toBe(leaderCalls);
    },
  );
});
