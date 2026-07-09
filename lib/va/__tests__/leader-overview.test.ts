/**
 * ADVERSARIAL — getOrgVaDetail cross-org double-scope (round-4 [5.0]).
 *
 * The leader drill-down (GET /api/brand/team/vas/[vaId] → getOrgVaDetail) is
 * org-A-manager-guarded. Its per-VA creator list MUST be double-scoped by org
 * exactly like resolveVaCreatorIds / getOrgVasOverview: only creators who are
 * members of THIS org may surface. A cross-org VaAssignment (admin-created —
 * VaAssignment.creatorUserId is @unique with no brandId column) must NOT leak a
 * foreign creator's id/name/email/image to an org-A manager.
 *
 * Probes:
 *  - IDOR at the gate: a vaUserId that is NOT a VA member of org A → null (no
 *    identity, no drill-down).
 *  - Cross-org creator leak: a VA in org A holding an assignment to a creator
 *    who is a member of org B ONLY → creators[] empty, user.findMany never
 *    pulls the foreign creator's PII, and the vulnerable findMany carries the
 *    org-membership filter.
 *  - Same-org creator still surfaces (the fix is a filter, not a blanket block).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const brandTeamMemberFindFirst = vi.hoisted(() => vi.fn());
const brandTeamMemberFindMany = vi.hoisted(() => vi.fn());
const brandMembershipFindMany = vi.hoisted(() => vi.fn());
const vaAssignmentFindMany = vi.hoisted(() => vi.fn());
const userFindMany = vi.hoisted(() => vi.fn());
const userFindUnique = vi.hoisted(() => vi.fn());

vi.mock("@/lib/prisma", () => ({
  prisma: {
    brandTeamMember: {
      findFirst: (...a: unknown[]) => brandTeamMemberFindFirst(...a),
      findMany: (...a: unknown[]) => brandTeamMemberFindMany(...a),
    },
    brandMembership: {
      findMany: (...a: unknown[]) => brandMembershipFindMany(...a),
    },
    vaAssignment: {
      findMany: (...a: unknown[]) => vaAssignmentFindMany(...a),
    },
    user: {
      findMany: (...a: unknown[]) => userFindMany(...a),
      findUnique: (...a: unknown[]) => userFindUnique(...a),
    },
  },
}));

const selfPerfMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/va/analytics", () => ({
  getVaSelfPerformance: (...a: unknown[]) => selfPerfMock(...a),
}));

const creatorStatsMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/va/creator-stats", () => ({
  getVaCreatorStats: (...a: unknown[]) => creatorStatsMock(...a),
}));

import { getOrgVaDetail } from "@/lib/va/leader-overview";

const ORG_A = "org-A";
const ORG_B = "org-B";
const VA = "va-A";

// In-memory "DB": one VA in org A, plus an assignment to a FOREIGN creator who
// belongs to org B only (the admin-mis-assigned cross-org row).
type Assignment = { vaUserId: string; creatorUserId: string };
type Membership = { creatorId: string; brandId: string };
let assignmentsDb: Assignment[];
let membershipsDb: Membership[];

interface AssignWhere {
  vaUserId?: string | { in?: string[] };
  creatorUserId?: { in?: string[] };
  creator?: { creatorMemberships?: { some?: { brandId?: string } } };
}

beforeEach(() => {
  vi.clearAllMocks();

  assignmentsDb = [{ vaUserId: VA, creatorUserId: "c2-foreign" }];
  membershipsDb = [{ creatorId: "c2-foreign", brandId: ORG_B }];

  // VA is a legit VA member of org A.
  brandTeamMemberFindFirst.mockResolvedValue({ userId: VA });
  brandTeamMemberFindMany.mockResolvedValue([
    { userId: VA, user: { name: "Vera VA", email: "vera@va.com", image: null } },
  ]);
  // Org A's own creator memberships drive the overview intersection.
  brandMembershipFindMany.mockImplementation(async (args: { where: { brandId: string } }) =>
    membershipsDb
      .filter((m) => m.brandId === args.where.brandId)
      .map((m) => ({ creatorId: m.creatorId })),
  );
  // Honors BOTH shapes: the overview intersection (vaUserId {in}, creatorUserId
  // {in}) AND the detail path's org-membership filter (creator.creatorMemberships).
  vaAssignmentFindMany.mockImplementation(async (args: { where: AssignWhere }) => {
    const w = args.where;
    const orgFilter = w.creator?.creatorMemberships?.some?.brandId;
    return assignmentsDb.filter((a) => {
      const vaMatch =
        typeof w.vaUserId === "object" && w.vaUserId?.in
          ? w.vaUserId.in.includes(a.vaUserId)
          : a.vaUserId === w.vaUserId;
      if (!vaMatch) return false;
      if (w.creatorUserId?.in && !w.creatorUserId.in.includes(a.creatorUserId)) {
        return false;
      }
      if (orgFilter !== undefined) {
        const isMember = membershipsDb.some(
          (m) => m.creatorId === a.creatorUserId && m.brandId === orgFilter,
        );
        if (!isMember) return false;
      }
      return true;
    });
  });
  userFindMany.mockImplementation(async (args: { where: { id: { in: string[] } } }) =>
    args.where.id.in.map((id) => ({
      id,
      name: `Name ${id}`,
      email: `${id}@leak.com`,
      image: null,
    })),
  );
  userFindUnique.mockResolvedValue({ name: "Vera VA", email: "vera@va.com", image: null });
  selfPerfMock.mockResolvedValue({
    warmupCompleted: 0,
    warmupTodayTotal: 0,
    warmupTodayDone: 0,
    assignedCreators: 0,
  });
  creatorStatsMock.mockResolvedValue({
    warmupTodayDone: 0,
    warmupTodayTotal: 0,
    connectedAccounts: 0,
    upcomingPosts: 0,
  });
});

describe("getOrgVaDetail — IDOR gate", () => {
  it("returns null for a vaUserId that is NOT a VA member of the requesting org (no identity leak)", async () => {
    brandTeamMemberFindFirst.mockResolvedValueOnce(null);
    const result = await getOrgVaDetail(ORG_A, "va-in-another-org");
    expect(result).toBeNull();
    // Never reaches the creator read — no foreign PII fetched.
    expect(vaAssignmentFindMany).not.toHaveBeenCalled();
    expect(userFindMany).not.toHaveBeenCalled();
  });

  it("gates on BOTH brandId AND the VA role (findFirst where is org+user+role)", async () => {
    await getOrgVaDetail(ORG_A, VA);
    expect(brandTeamMemberFindFirst).toHaveBeenCalledWith({
      where: { brandId: ORG_A, userId: VA, role: "VA" },
      select: { userId: true },
    });
  });
});

describe("getOrgVaDetail — cross-org creator leak (the fix)", () => {
  it("does NOT surface a foreign-org creator and never fetches their PII", async () => {
    const result = await getOrgVaDetail(ORG_A, VA);
    expect(result).not.toBeNull();
    // The cross-org creator (member of org B only) is filtered out.
    expect(result!.creators).toEqual([]);
    // user.findMany is only reached with a non-empty creatorIds list — here it
    // must NOT be called with the foreign id (empty list short-circuits).
    for (const call of userFindMany.mock.calls) {
      const ids = (call[0] as { where: { id: { in: string[] } } }).where.id.in;
      expect(ids).not.toContain("c2-foreign");
    }
    expect(creatorStatsMock).not.toHaveBeenCalledWith(VA, "c2-foreign");
  });

  it("the vulnerable vaAssignment.findMany carries the org-membership double-scope", async () => {
    await getOrgVaDetail(ORG_A, VA);
    // The detail-path query (the one selecting only creatorUserId) MUST include
    // the creator-membership filter scoped to THIS org — mirrors auth.ts.
    const detailCall = vaAssignmentFindMany.mock.calls.find((c) => {
      const w = (c[0] as { where: AssignWhere }).where;
      return typeof w.vaUserId === "string" && w.creator !== undefined;
    });
    expect(detailCall).toBeTruthy();
    expect((detailCall![0] as { where: AssignWhere }).where).toEqual({
      vaUserId: VA,
      creator: { creatorMemberships: { some: { brandId: ORG_A } } },
    });
  });

  it("a SAME-org creator DOES surface with stats (filter, not a blanket block)", async () => {
    assignmentsDb = [
      { vaUserId: VA, creatorUserId: "c1-local" },
      { vaUserId: VA, creatorUserId: "c2-foreign" },
    ];
    membershipsDb = [
      { creatorId: "c1-local", brandId: ORG_A },
      { creatorId: "c2-foreign", brandId: ORG_B },
    ];
    creatorStatsMock.mockResolvedValue({
      warmupTodayDone: 1,
      warmupTodayTotal: 2,
      connectedAccounts: 3,
      upcomingPosts: 4,
    });

    const result = await getOrgVaDetail(ORG_A, VA);
    expect(result!.creators.map((c) => c.id)).toEqual(["c1-local"]);
    expect(result!.creators[0]).toMatchObject({
      id: "c1-local",
      connectedAccounts: 3,
      upcomingPosts: 4,
    });
    // The foreign creator is still excluded even when a local one exists.
    expect(result!.creators.map((c) => c.id)).not.toContain("c2-foreign");
    expect(creatorStatsMock).toHaveBeenCalledWith(VA, "c1-local");
    expect(creatorStatsMock).not.toHaveBeenCalledWith(VA, "c2-foreign");
  });
});
