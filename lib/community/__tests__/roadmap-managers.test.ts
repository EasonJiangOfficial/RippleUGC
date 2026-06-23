import { describe, it, expect, vi, beforeEach } from "vitest";
import { resolveRoadmapManagers, MAX_MANAGER_RECIPIENTS } from "@/lib/community/roadmap-managers";

// A minimal stand-in for the Prisma client surface the resolver touches.
function makeDb(opts: {
  owner: { email: string | null; name: string | null; brandName: string | null } | null;
  team: { email: string; name: string | null }[];
}) {
  return {
    user: { findUnique: vi.fn().mockResolvedValue(opts.owner) },
    brandTeamMember: {
      findMany: vi.fn().mockResolvedValue(opts.team.map((t) => ({ user: t }))),
    },
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
  } as any;
}

describe("resolveRoadmapManagers", () => {
  beforeEach(() => vi.clearAllMocks());

  it("always includes the owner; communityName prefers brandName", async () => {
    const db = makeDb({ owner: { email: "Owner@X.com", name: "Coach", brandName: "Cool Co" }, team: [] });
    const r = await resolveRoadmapManagers(db, "brand1");
    expect(r.communityName).toBe("Cool Co");
    expect(r.leaderName).toBe("Coach");
    expect(r.managers).toEqual([{ email: "Owner@X.com", norm: "owner@x.com", name: "Coach" }]);
  });

  it("adds opted-in team members after the owner", async () => {
    const db = makeDb({
      owner: { email: "owner@x.com", name: "Coach", brandName: null },
      team: [{ email: "t1@x.com", name: "Tee" }],
    });
    const r = await resolveRoadmapManagers(db, "brand1");
    expect(r.managers.map((m) => m.norm)).toEqual(["owner@x.com", "t1@x.com"]);
    // Only opted-in team members are queried.
    expect(db.brandTeamMember.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { brandId: "brand1", roadmapAlertsEnabled: true } }),
    );
  });

  it("dedups a team member who shares the owner's email (case-insensitive; owner wins)", async () => {
    const db = makeDb({
      owner: { email: "owner@x.com", name: "Coach", brandName: "Co" },
      team: [{ email: "OWNER@x.com", name: "Owner Alt" }],
    });
    const r = await resolveRoadmapManagers(db, "brand1");
    expect(r.managers).toEqual([{ email: "owner@x.com", norm: "owner@x.com", name: "Coach" }]);
  });

  it("skips a null owner email but still resolves communityName", async () => {
    const db = makeDb({ owner: { email: null, name: null, brandName: "Just Brand" }, team: [{ email: "t@x.com", name: null }] });
    const r = await resolveRoadmapManagers(db, "brand1");
    expect(r.communityName).toBe("Just Brand");
    expect(r.managers.map((m) => m.norm)).toEqual(["t@x.com"]);
  });

  it("falls back to 'your community' when the owner row is missing entirely", async () => {
    const db = makeDb({ owner: null, team: [] });
    const r = await resolveRoadmapManagers(db, "brand1");
    expect(r.communityName).toBe("your community");
    expect(r.managers).toEqual([]);
  });

  it("caps the manager fan-out at MAX_MANAGER_RECIPIENTS", async () => {
    const team = Array.from({ length: MAX_MANAGER_RECIPIENTS + 10 }, (_, i) => ({ email: `t${i}@x.com`, name: `T${i}` }));
    const db = makeDb({ owner: { email: "owner@x.com", name: "Coach", brandName: "Co" }, team });
    const r = await resolveRoadmapManagers(db, "brand1");
    expect(r.managers.length).toBe(MAX_MANAGER_RECIPIENTS);
    expect(r.managers[0].norm).toBe("owner@x.com"); // owner always first
  });
});
