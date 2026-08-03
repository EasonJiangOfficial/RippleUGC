/**
 * C1 (CRITICAL) — a STAFF-ONLY org seat must never resolve an org session.
 *
 * The bug: `requireOrgSession` queried BrandTeamMember with NO role predicate
 * and then collapsed every non-OWNER row to `teamRole: "MANAGER"`. An EDITOR /
 * HEAD_EDITOR / VA seat that reached any of the ~80 `requireBrandSession`
 * routes was therefore served as a brand MANAGER — with write access to a
 * creator's paymentPerVideo / cpmRate, their payout info, the payments ledger,
 * pay cycles and "view as". The only thing standing in the way was the
 * middleware /editor|/va confinement, and that was liftable with a forged
 * `admin_impersonation` cookie (see
 * __tests__/middleware-admin-impersonation-forgery.test.ts).
 *
 * These tests pin the DATA-layer half: middleware is no longer load-bearing for
 * this authorization decision, and a legitimate OWNER/MANAGER is untouched.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const mockGetServerSession = vi.hoisted(() => vi.fn());

vi.mock("next-auth", () => ({
  getServerSession: (...args: unknown[]) => mockGetServerSession(...args),
}));

vi.mock("@/lib/auth", () => ({ authOptions: { providers: [] } }));

const { mockPrisma, mockFindMany, mockFindFirst } = vi.hoisted(() => {
  const mockFindMany = vi.fn();
  const mockFindFirst = vi.fn();
  return {
    mockFindMany,
    mockFindFirst,
    mockPrisma: {
      brandTeamMember: { findMany: mockFindMany, findFirst: mockFindFirst },
    },
  };
});

vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

import {
  requireBrandSession,
  requireBrandManager,
  requireOrgSession,
} from "@/lib/brand-auth";

const STAFF_ONLY_ROLES = ["EDITOR", "HEAD_EDITOR", "VA"] as const;

function sessionFor(id: string, role = "CREATOR") {
  mockGetServerSession.mockResolvedValue({ user: { id, role } });
}

/**
 * Simulate the DATABASE, not the mapper: apply the query's own `role`
 * predicate to the seeded rows. This is what makes the test a real proof —
 * dropping the predicate from the query makes these rows come back.
 */
function seedMemberships(
  rows: { brandId: string; role: string; orgType: "BRAND" | "COMMUNITY" }[],
) {
  mockFindMany.mockImplementation(
    (args: {
      where?: { role?: { in?: string[] }; brand?: { orgType?: string } };
    }) => {
      const allowed = args?.where?.role?.in;
      const orgType = args?.where?.brand?.orgType;
      return Promise.resolve(
        rows
          .filter((r) => (allowed ? allowed.includes(r.role) : true))
          .filter((r) => (orgType ? r.orgType === orgType : true))
          .map((r) => ({
            brandId: r.brandId,
            role: r.role,
            brand: { orgType: r.orgType },
          })),
      );
    },
  );
}

describe("requireOrgSession — staff-only seats resolve NO org", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  for (const role of STAFF_ONLY_ROLES) {
    it(`403s a ${role}-only seat on a BRAND org (was: teamRole MANAGER)`, async () => {
      sessionFor("staff-1");
      seedMemberships([{ brandId: "brand-1", role, orgType: "BRAND" }]);

      const result = await requireBrandSession();

      expect(result.error).not.toBeNull();
      expect(result.error!.status).toBe(403);
      expect(result.brandId).toBeNull();
      expect(result.teamRole).toBeNull();
    });

    it(`403s a ${role}-only seat on a COMMUNITY org`, async () => {
      sessionFor("staff-1");
      seedMemberships([{ brandId: "comm-1", role, orgType: "COMMUNITY" }]);

      // Both the brand-preferred resolver and the community-scoped one.
      expect((await requireBrandSession()).error!.status).toBe(403);
      expect((await requireOrgSession("COMMUNITY")).error!.status).toBe(403);
    });
  }

  it("resolves the MANAGER org for a user who is EDITOR on one org and MANAGER on another", async () => {
    sessionFor("dual-1");
    // The EDITOR row is listed first (older invite) — it must not win.
    seedMemberships([
      { brandId: "brand-editor", role: "EDITOR", orgType: "BRAND" },
      { brandId: "brand-manager", role: "MANAGER", orgType: "BRAND" },
    ]);

    const result = await requireBrandSession();

    expect(result.error).toBeNull();
    expect(result.brandId).toBe("brand-manager");
    expect(result.teamRole).toBe("MANAGER");
  });

  it("carries the role allowlist in the QUERY (not a post-filter)", async () => {
    sessionFor("mgr-1");
    seedMemberships([{ brandId: "brand-1", role: "MANAGER", orgType: "BRAND" }]);

    await requireBrandSession();

    expect(mockFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          role: { in: ["OWNER", "MANAGER"] },
        }),
      }),
    );
  });

  it("denies an UNKNOWN role too (allowlist, not a staff denylist)", async () => {
    sessionFor("weird-1");
    seedMemberships([
      { brandId: "brand-1", role: "SOME_FUTURE_ROLE", orgType: "BRAND" },
    ]);

    expect((await requireBrandSession()).error!.status).toBe(403);
  });
});

describe("requireOrgSession — legitimate seats are UNCHANGED", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("still admits a MANAGER seat", async () => {
    sessionFor("mgr-1");
    seedMemberships([{ brandId: "brand-1", role: "MANAGER", orgType: "BRAND" }]);

    const result = await requireBrandSession();

    expect(result.error).toBeNull();
    expect(result.brandId).toBe("brand-1");
    expect(result.teamRole).toBe("MANAGER");
  });

  it("still admits an OWNER seat", async () => {
    sessionFor("own-1");
    seedMemberships([{ brandId: "brand-1", role: "OWNER", orgType: "BRAND" }]);

    const result = await requireBrandSession();

    expect(result.error).toBeNull();
    expect(result.teamRole).toBe("OWNER");
  });

  it("still admits the org ACCOUNT itself with no membership query", async () => {
    sessionFor("brand-1", "BRAND");

    const result = await requireBrandSession();

    expect(result.error).toBeNull();
    expect(result.brandId).toBe("brand-1");
    expect(result.teamRole).toBe("OWNER");
    expect(mockFindMany).not.toHaveBeenCalled();
  });
});

describe("requireBrandManager — independent raw-role assertion", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("admits the org account without a second query", async () => {
    sessionFor("brand-1", "BRAND");

    const result = await requireBrandManager();

    expect(result.error).toBeNull();
    expect(result.brandId).toBe("brand-1");
    expect(mockFindFirst).not.toHaveBeenCalled();
  });

  it("admits a true MANAGER seat", async () => {
    sessionFor("mgr-1");
    seedMemberships([{ brandId: "brand-1", role: "MANAGER", orgType: "BRAND" }]);
    mockFindFirst.mockResolvedValue({ role: "MANAGER" });

    const result = await requireBrandManager();

    expect(result.error).toBeNull();
    expect(result.brandId).toBe("brand-1");
    expect(mockFindFirst).toHaveBeenCalledWith({
      where: { brandId: "brand-1", userId: "mgr-1" },
      select: { role: true },
    });
  });

  it("403s when the raw role is staff-only even if the session resolver returned an org", async () => {
    // Belt-and-braces: simulate a REGRESSION in requireOrgSession (the role
    // predicate silently dropped) and prove the money routes still refuse.
    sessionFor("editor-1");
    mockFindMany.mockResolvedValue([
      { brandId: "brand-1", role: "EDITOR", brand: { orgType: "BRAND" } },
    ]);
    mockFindFirst.mockResolvedValue({ role: "EDITOR" });

    const result = await requireBrandManager();

    expect(result.error).not.toBeNull();
    expect(result.error!.status).toBe(403);
    expect((await result.error!.json()).error).toBe(
      "Owner or manager access required",
    );
  });

  it("fails CLOSED when the raw-role read throws", async () => {
    sessionFor("mgr-1");
    seedMemberships([{ brandId: "brand-1", role: "MANAGER", orgType: "BRAND" }]);
    mockFindFirst.mockRejectedValue(new Error("DB error"));

    const result = await requireBrandManager();

    expect(result.error!.status).toBe(403);
  });

  it("propagates the 401 from an unauthenticated session", async () => {
    mockGetServerSession.mockResolvedValue(null);

    const result = await requireBrandManager();

    expect(result.error!.status).toBe(401);
    expect(mockFindFirst).not.toHaveBeenCalled();
  });
});
