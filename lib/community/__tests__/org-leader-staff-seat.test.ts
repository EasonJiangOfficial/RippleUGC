/**
 * requireOrgLeader admits a CONFINED STAFF seat (owner report 2026-08-19).
 *
 * "editors and VAs should have their own dashboards and things shouldn't be
 * gated or locked for them since they're not a creator."
 *
 * A VA / EDITOR / HEAD_EDITOR seat is refused by `requireOrgSession` on
 * purpose (the C1 escalation — it would hand them a MANAGER seat across ~80
 * money/roster routes). That refusal also locked them out of the org CONTENT
 * surfaces that funnel through `requireOrgLeader`: Resources, Courses and
 * Recorded calls. The staff fallback lives on THIS guard alone AND is opt-in
 * (`{ allowStaff: true }`), so it only widens the routes the edge allowlist in
 * lib/org/staff-content-access.ts already names — #1358 made it unconditional,
 * which also widened Roadmap and editor-productivity at the server layer.
 * Which route files pass the opt-in is audited by
 * lib/org/__tests__/staff-content-guard-parity.test.ts.
 *
 * The second describe is the load-bearing half: `requireOrgManager` — the
 * money/QA guard layered on top of the same function — must still deny them.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const mockGetServerSession = vi.hoisted(() => vi.fn());
vi.mock("next-auth", () => ({
  getServerSession: (...args: unknown[]) => mockGetServerSession(...args),
}));
vi.mock("@/lib/auth", () => ({ authOptions: { providers: [] } }));
vi.mock("@/lib/admin/effective-user", () => ({
  resolveEffectiveSession: (s: unknown) => Promise.resolve({ session: s }),
}));
vi.mock("@/lib/org/preview-role", () => ({
  applyPreviewRoleCap: (_o: string, _k: unknown, role: string) =>
    Promise.resolve(role),
}));

const mockCanManageTeamInvites = vi.hoisted(() => vi.fn());
vi.mock("@/lib/team/invite-link-http", () => ({
  canManageTeamInvites: (...a: unknown[]) => mockCanManageTeamInvites(...a),
}));

const { mockPrisma, mockFindMany, mockFindFirst, mockUserFindUnique } =
  vi.hoisted(() => {
    const mockFindMany = vi.fn();
    const mockFindFirst = vi.fn();
    const mockUserFindUnique = vi.fn();
    return {
      mockFindMany,
      mockFindFirst,
      mockUserFindUnique,
      mockPrisma: {
        brandTeamMember: { findMany: mockFindMany, findFirst: mockFindFirst },
        user: { findUnique: mockUserFindUnique },
      },
    };
  });
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

import { requireOrgLeader, requireOrgManager } from "@/lib/community/auth";

const ORG_ID = "org-1";
const STAFF_ID = "staff-1";

/** Apply the query's own `role` predicate, so the test proves the QUERY. */
function seed(rows: { brandId: string; role: string }[]) {
  const apply = (args: { where?: { role?: { in?: string[] } } }) =>
    rows.filter((r) => {
      const allowed = args?.where?.role?.in;
      return allowed ? allowed.includes(r.role) : true;
    });
  mockFindMany.mockImplementation((args: never) =>
    Promise.resolve(
      apply(args).map((r) => ({ ...r, brand: { orgType: "COMMUNITY" } })),
    ),
  );
  mockFindFirst.mockImplementation((args: never) =>
    Promise.resolve(apply(args)[0] ?? null),
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  mockGetServerSession.mockResolvedValue({
    user: { id: STAFF_ID, role: "CREATOR" },
  });
  mockUserFindUnique.mockResolvedValue({
    orgType: "COMMUNITY",
    brandName: "Local Community",
    roadmapEnabled: true,
  });
  mockCanManageTeamInvites.mockResolvedValue(false);
});

describe("requireOrgLeader({ allowStaff: true }) — the CONTENT routes", () => {
  for (const role of ["VA", "EDITOR", "HEAD_EDITOR"] as const) {
    it(`resolves the employing org for a ${role} seat`, async () => {
      seed([{ brandId: ORG_ID, role }]);
      const res = await requireOrgLeader({ allowStaff: true });
      expect(res.error).toBeNull();
      expect(res.orgId).toBe(ORG_ID);
      expect(res.userId).toBe(STAFF_ID);
      // Never an authority seat — every money gate reads `!== "OWNER"`.
      expect(res.teamRole).toBe("STAFF");
    });
  }

  it("still 403s an account with NO membership at all", async () => {
    seed([]);
    const res = await requireOrgLeader({ allowStaff: true });
    expect(res.error?.status).toBe(403);
  });

  it("still 401s an unauthenticated caller (never retried as staff)", async () => {
    mockGetServerSession.mockResolvedValue(null);
    seed([]);
    const res = await requireOrgLeader({ allowStaff: true });
    expect(res.error?.status).toBe(401);
  });

  it("leaves a real MANAGER seat resolving as MANAGER", async () => {
    seed([{ brandId: ORG_ID, role: "MANAGER" }]);
    const res = await requireOrgLeader({ allowStaff: true });
    expect(res.teamRole).toBe("MANAGER");
  });
});

/**
 * The DEFAULT is staff-denied, so the routes the edge allowlist does NOT name
 * — /api/community/roadmap/**, /api/community/editor-productivity — refuse a
 * staff seat at the SERVER too, instead of leaning on the middleware alone.
 * These fail against #1358, where the fallback ran on every call.
 */
describe("requireOrgLeader() — the default denies staff", () => {
  for (const role of ["VA", "EDITOR", "HEAD_EDITOR"] as const) {
    it(`403s a ${role} seat with no options at all`, async () => {
      seed([{ brandId: ORG_ID, role }]);
      const res = await requireOrgLeader();
      expect(res.error?.status).toBe(403);
      expect(res.orgId).toBeNull();
    });

    it(`403s a ${role} seat on an explicit allowStaff: false`, async () => {
      seed([{ brandId: ORG_ID, role }]);
      const res = await requireOrgLeader({ allowStaff: false });
      expect(res.error?.status).toBe(403);
    });
  }

  it("never consults the staff resolver when staff is not allowed", async () => {
    seed([{ brandId: ORG_ID, role: "VA" }]);
    await requireOrgLeader();
    expect(mockFindFirst).not.toHaveBeenCalled();
  });

  it("still 401s an unauthenticated caller (a 401 is never a 403)", async () => {
    mockGetServerSession.mockResolvedValue(null);
    seed([]);
    const res = await requireOrgLeader();
    expect(res.error?.status).toBe(401);
  });

  for (const role of ["OWNER", "MANAGER"] as const) {
    it(`an org ${role} is unaffected by the default`, async () => {
      seed([{ brandId: ORG_ID, role }]);
      const res = await requireOrgLeader();
      expect(res.error).toBeNull();
      expect(res.orgId).toBe(ORG_ID);
      expect(res.teamRole).toBe(role);
    });
  }
});

describe("the widening is CONTENT ONLY", () => {
  for (const role of ["VA", "EDITOR", "HEAD_EDITOR"] as const) {
    it(`requireOrgManager still 403s a ${role} seat`, async () => {
      seed([{ brandId: ORG_ID, role }]);
      const res = await requireOrgManager();
      expect(res.error?.status).toBe(403);
      expect(res.orgId).toBeNull();
    });
  }
});
