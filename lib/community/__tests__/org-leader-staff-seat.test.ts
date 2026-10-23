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
import { PLATFORM_STAFF_TEAM_ROLE } from "@/lib/org/staff-content-access";
import {
  refusePlatformStaffWrite,
  refuseStaffWrite,
} from "@/lib/org/staff-write-guard";
import { refuseStaffResourceWrite } from "@/app/api/org/resources/write-guard";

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

/**
 * ═══ THE PLATFORM-ORG ESCALATION ═══════════════════════════════════════════
 *
 * `ensurePlatformEditorSeat` (lib/editor/provisioning.ts) mints an EDITOR seat
 * in the RIPPLE PLATFORM ORG for every self-serve editor an admin approves.
 * `requireOrgStaffSession` takes the OLDEST confined seat with NO org
 * predicate, so for a pool-only editor that seat IS the platform org — and the
 * staff fallback then handed them author + DELETE authority over Ripple's own
 * Resources / Courses / Recorded calls (the training material their seat only
 * entitles them to WATCH), across all of `STAFF_ORG_CONTENT_API_PREFIXES`.
 * Every pool editor resolves the SAME org, so it was cross-write between
 * editors inside one shared tenant too.
 *
 * ⚠️ THE REFUSAL WAS TOO WIDE (2026-08-29). The first cut answered a bare 403
 * `{ error: "Forbidden" }`, which also took away the READ — and reading is the
 * whole reason that seat is minted. The owner opened /editor/resources as
 * `editor@ripple.local` and got a red "Forbidden" with an un-workable "Try
 * again". So the seat is now ADMITTED with a distinct, write-less
 * `teamRole === "PLATFORM_STAFF"`, and the write verbs refuse THAT — see
 * `refusePlatformStaffWrite` and
 * lib/org/__tests__/staff-content-write-guard-parity.test.ts, which is what
 * keeps the escalation closed as new write routes are added.
 *
 * These fail against the unguarded fallback: it returned `teamRole === "STAFF"`
 * with `orgId === PLATFORM_ORG_ID`, i.e. a seat every write handler treats as
 * an author.
 */
const PLATFORM_ORG_ID = "ripple-platform-org";

/** The org row lookup answers per-id, so platform and real orgs coexist. */
function seedOrgRows() {
  mockUserFindUnique.mockImplementation(
    ({ where }: { where: { id: string } }) =>
      Promise.resolve(
        where.id === PLATFORM_ORG_ID
          ? {
              isPlatformOrg: true,
              orgType: "BRAND",
              brandName: "Ripple",
              roadmapEnabled: true,
            }
          : {
              isPlatformOrg: false,
              orgType: "COMMUNITY",
              brandName: "Local Community",
              roadmapEnabled: true,
            },
      ),
  );
}

describe("the staff fallback never resolves the Ripple platform org", () => {
  beforeEach(seedOrgRows);

  for (const role of ["VA", "EDITOR", "HEAD_EDITOR"] as const) {
    it(`lets a pool-only ${role} seat READ the platform library`, async () => {
      seed([{ brandId: PLATFORM_ORG_ID, role }]);
      const res = await requireOrgLeader({ allowStaff: true });
      // ⚠️ FAILS AGAINST 2026-08-28: this answered 403 "Forbidden", which is
      // the owner-reported /editor/resources bug.
      expect(res.error).toBeNull();
      expect(res.orgId).toBe(PLATFORM_ORG_ID);
    });

    it(`never gives a pool-only ${role} seat a WRITE-capable role`, async () => {
      seed([{ brandId: PLATFORM_ORG_ID, role }]);
      const res = await requireOrgLeader({ allowStaff: true });
      // The load-bearing half. Not "STAFF" — a real employing org's STAFF may
      // add content; this seat may not, and every write verb refuses it.
      expect(res.teamRole).toBe(PLATFORM_STAFF_TEAM_ROLE);
      expect(refusePlatformStaffWrite(res.teamRole)?.status).toBe(403);
      expect(refuseStaffWrite(res.teamRole)?.status).toBe(403);
      expect(refuseStaffResourceWrite(res.teamRole)?.status).toBe(403);
    });
  }

  it("an approved pool editor whose platform seat is the OLDEST of several still cannot write", async () => {
    // `requireOrgStaffSession` orders by invitedAt asc, so the seat minted at
    // approval wins — holding a real org seat too does not promote them.
    seed([
      { brandId: PLATFORM_ORG_ID, role: "EDITOR" },
      { brandId: ORG_ID, role: "EDITOR" },
    ]);
    const res = await requireOrgLeader({ allowStaff: true });
    expect(res.orgId).toBe(PLATFORM_ORG_ID);
    expect(res.teamRole).toBe(PLATFORM_STAFF_TEAM_ROLE);
    expect(refusePlatformStaffWrite(res.teamRole)?.status).toBe(403);
  });

  it("a REAL employing org's staff keeps the write it was granted in 2026-08-19", async () => {
    seed([{ brandId: ORG_ID, role: "EDITOR" }]);
    const res = await requireOrgLeader({ allowStaff: true });
    expect(res.teamRole).toBe("STAFF");
    // The narrow guard lets them add content; the broad one still stops them
    // rewriting or destroying an existing row.
    expect(refusePlatformStaffWrite(res.teamRole)).toBeNull();
    expect(refuseStaffWrite(res.teamRole)?.status).toBe(403);
  });

  it("still resolves a staff seat in a REAL employing org", async () => {
    seed([{ brandId: ORG_ID, role: "EDITOR" }]);
    const res = await requireOrgLeader({ allowStaff: true });
    expect(res.error).toBeNull();
    expect(res.orgId).toBe(ORG_ID);
    expect(res.teamRole).toBe("STAFF");
  });

  it("does NOT block a real authority seat on the platform org (admins author there)", async () => {
    // The guard is scoped to the staff FALLBACK: `requireOrgSession` succeeds
    // for an OWNER/MANAGER, so that path never reaches the platform check.
    seed([{ brandId: PLATFORM_ORG_ID, role: "MANAGER" }]);
    const res = await requireOrgLeader({ allowStaff: true });
    expect(res.error).toBeNull();
    expect(res.orgId).toBe(PLATFORM_ORG_ID);
    expect(res.teamRole).toBe("MANAGER");
  });

  it("requireOrgManager still 403s a platform pool editor", async () => {
    seed([{ brandId: PLATFORM_ORG_ID, role: "EDITOR" }]);
    const res = await requireOrgManager();
    expect(res.error?.status).toBe(403);
    expect(res.orgId).toBeNull();
  });
});
