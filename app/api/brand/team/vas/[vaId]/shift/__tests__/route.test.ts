/**
 * app/api/brand/team/vas/[vaId]/shift/__tests__/route.test.ts
 *
 * Adversarial tests for the BRAND-MANAGER per-VA shift editor. This route is a
 * cross-tenant write surface, so the tests are negative-heavy: the fences that
 * keep a brand manager from touching an Ultra (platform-org) VA or another
 * brand's VA are the point.
 *
 * The REAL auth chain runs (requireOrgManager → requireOrgSession +
 * requireOrgLeader + canManageTeamInvites) against a mocked Prisma — a stubbed
 * guard would prove nothing. `@prisma/client` is left real so `Prisma.DbNull`
 * (the null-hours fallback) is the genuine sentinel, and the real dispatch parser
 * `buildShiftProfile` verifies the persisted shape.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";
import { Prisma } from "@prisma/client";

const getServerSessionMock = vi.hoisted(() => vi.fn());
const brandTeamFindManyMock = vi.hoisted(() => vi.fn());
const brandTeamFindFirstMock = vi.hoisted(() => vi.fn());
const vaAssignmentFindFirstMock = vi.hoisted(() => vi.fn());
const userFindUniqueMock = vi.hoisted(() => vi.fn());
const vaProfileFindUniqueMock = vi.hoisted(() => vi.fn());
const vaProfileUpsertMock = vi.hoisted(() => vi.fn());
const transactionMock = vi.hoisted(() => vi.fn());

vi.mock("next-auth", () => ({ getServerSession: getServerSessionMock }));
vi.mock("@/lib/auth", () => ({ authOptions: { providers: [] } }));
vi.mock("@/lib/admin/effective-user", () => ({
  resolveEffectiveSession: async (session: unknown) => ({ session }),
}));
vi.mock("@/lib/prisma", () => ({
  prisma: {
    brandTeamMember: {
      findMany: (...a: unknown[]) => brandTeamFindManyMock(...a),
      findFirst: (...a: unknown[]) => brandTeamFindFirstMock(...a),
    },
    vaAssignment: {
      findFirst: (...a: unknown[]) => vaAssignmentFindFirstMock(...a),
    },
    user: { findUnique: (...a: unknown[]) => userFindUniqueMock(...a) },
    vaProfile: {
      findUnique: (...a: unknown[]) => vaProfileFindUniqueMock(...a),
      upsert: (...a: unknown[]) => vaProfileUpsertMock(...a),
    },
    $transaction: (...a: unknown[]) => transactionMock(...a),
  },
}));

import { GET, PUT } from "../route";
import { buildShiftProfile } from "@/lib/ultra/schedule-context";

const BRAND_ID = "brand-1";
const BRAND2_ID = "brand-2";
const PLATFORM_ID = "platform-org";

/** user.findUnique rows keyed by id — orgType/brandName for requireOrgLeader,
 *  isPlatformOrg for isPlatformOrgId. Merged so one row serves both selects. */
const USERS: Record<string, { orgType: string; brandName: string; isPlatformOrg: boolean }> = {
  [BRAND_ID]: { orgType: "BRAND", brandName: "Acme", isPlatformOrg: false },
  [BRAND2_ID]: { orgType: "BRAND", brandName: "Other", isPlatformOrg: false },
  [PLATFORM_ID]: { orgType: "BRAND", brandName: "Ripple", isPlatformOrg: true },
};

/** The OLDEST VA seat the fence resolves for the TARGET VA — set per test. */
let seatRow: { brandId: string } | null;
/** Result of the "ANY platform-org VA seat" scan (Ultra fence a) — set per test. */
let platformSeatRow: { id: string } | null;
/** Result of the "ANY plan=ULTRA creator assignment" scan (Ultra fence b). */
let ultraAssignmentRow: { id: string } | null;
/** Result canManageTeamInvites reads for a team-member caller (raw role). */
let canManageRow: { role: string };

function params(vaId: string) {
  return { params: Promise.resolve({ vaId }) };
}

function putReq(body: unknown): NextRequest {
  return new NextRequest("http://localhost/api/brand/team/vas/va-a/shift", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

function getReq(): NextRequest {
  return new NextRequest("http://localhost/api/brand/team/vas/va-a/shift", {
    method: "GET",
  });
}

/** Acting user is the BRAND ORG account itself → OWNER, no membership lookups. */
function authBrandOwner() {
  getServerSessionMock.mockResolvedValue({ user: { id: BRAND_ID, role: "BRAND" } });
}

/** Acting user is a team member with the given TRUE role on BRAND_ID. */
function authTeamMember(userId: string, role: string, orgId = BRAND_ID) {
  getServerSessionMock.mockResolvedValue({ user: { id: userId, role: "CREATOR" } });
  brandTeamFindManyMock.mockResolvedValue([
    { brandId: orgId, role, brand: { orgType: "BRAND" } },
  ]);
}

const VALID_WH = { start: "12:00", end: "20:00" };

beforeEach(() => {
  vi.clearAllMocks();
  seatRow = { brandId: BRAND_ID }; // default: VA seated in the acting brand
  platformSeatRow = null; // default: NOT Ultra staff (no platform seat)
  ultraAssignmentRow = null; // default: manages NO Ultra creator
  canManageRow = { role: "MANAGER" }; // default: a team-member caller is allowed

  userFindUniqueMock.mockImplementation((args: { where: { id: string } }) =>
    Promise.resolve(USERS[args.where.id] ?? null),
  );
  // findFirst serves THREE callers, distinguished by args:
  //   - the platform-seat scan (Ultra fence a): where.brand.isPlatformOrg === true
  //   - the oldest-seat resolver:               where.role === "VA" (no brand filter)
  //   - canManageTeamInvites (raw role):         no role filter
  brandTeamFindFirstMock.mockImplementation(
    (args: {
      where?: { role?: string; brand?: { isPlatformOrg?: boolean } };
    }) => {
      if (args?.where?.brand?.isPlatformOrg === true) {
        return Promise.resolve(platformSeatRow);
      }
      if (args?.where?.role === "VA") return Promise.resolve(seatRow);
      return Promise.resolve(canManageRow);
    },
  );
  vaAssignmentFindFirstMock.mockImplementation(() =>
    Promise.resolve(ultraAssignmentRow),
  );
  brandTeamFindManyMock.mockResolvedValue([]);
  vaProfileFindUniqueMock.mockResolvedValue(null);
  vaProfileUpsertMock.mockImplementation((a: { create: { timezone: string; workingHours: unknown } }) => {
    const wh = a.create.workingHours;
    return Promise.resolve({
      timezone: a.create.timezone,
      workingHours: wh === Prisma.DbNull ? null : wh,
    });
  });
  transactionMock.mockImplementation((fn: (tx: unknown) => unknown) =>
    fn({ vaProfile: { upsert: (...a: unknown[]) => vaProfileUpsertMock(...a) } }),
  );
  authBrandOwner();
});

// ─────────────────────────────────────────────────────────────────────────────
// PUT — happy paths (owner + manager) persist a dispatch-safe per-VA shift.
// ─────────────────────────────────────────────────────────────────────────────
describe("PUT — a brand OWNER/MANAGER edits their own VA's shift", () => {
  it("OWNER: upserts EXACTLY this VA's row inside a Serializable tx", async () => {
    const res = await PUT(
      putReq({ timezone: "America/Los_Angeles", workingHours: VALID_WH }),
      params("va-a"),
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.ok).toBe(true);

    expect(vaProfileUpsertMock).toHaveBeenCalledTimes(1);
    const args = vaProfileUpsertMock.mock.calls[0][0];
    // Write is scoped to THIS VA only (the "per-VA, not system-wide" core).
    expect(args.where).toEqual({ vaUserId: "va-a" });
    expect(args.create.vaUserId).toBe("va-a");
    // Persisted JSON round-trips through the real dispatch parser.
    const profile = buildShiftProfile({
      timezone: "America/Los_Angeles",
      workingHours: args.create.workingHours,
    });
    expect(profile.shiftStartMin).toBe(720);
    expect(profile.shiftEndMin).toBe(1200);
    // Serializable isolation on the write tx.
    expect(transactionMock.mock.calls[0][1]).toEqual({
      isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
    });
  });

  it("MANAGER (true role) may edit — canManage + seat fence both consulted", async () => {
    authTeamMember("mgr-user", "MANAGER");
    const res = await PUT(
      putReq({ timezone: "UTC", workingHours: VALID_WH }),
      params("va-a"),
    );
    expect(res.status).toBe(200);
    expect(vaProfileUpsertMock).toHaveBeenCalledTimes(1);
    // The seat fence ran with the VA-role filter + oldest-seat ordering.
    const seatCall = brandTeamFindFirstMock.mock.calls.find(
      (c) => c[0]?.where?.role === "VA",
    );
    expect(seatCall?.[0]).toMatchObject({
      where: { userId: "va-a", role: "VA" },
      orderBy: { invitedAt: "asc" },
    });
  });

  it("per-VA isolation: editing va-a then va-b writes two DISTINCT rows", async () => {
    await PUT(putReq({ timezone: "UTC", workingHours: VALID_WH }), params("va-a"));
    await PUT(putReq({ timezone: "UTC", workingHours: VALID_WH }), params("va-b"));
    const wheres = vaProfileUpsertMock.mock.calls.map((c) => c[0].where.vaUserId);
    expect(wheres).toEqual(["va-a", "va-b"]);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// PUT — authorization + cross-tenant fences (the reason this route exists).
// ─────────────────────────────────────────────────────────────────────────────
describe("PUT — fences", () => {
  it("401s when unauthenticated (no write)", async () => {
    getServerSessionMock.mockResolvedValue(null);
    const res = await PUT(putReq({ timezone: "UTC", workingHours: null }), params("va-a"));
    expect(res.status).toBe(401);
    expect(vaProfileUpsertMock).not.toHaveBeenCalled();
  });

  it("403s a team member whose TRUE role is VA (session teamRole collapses to MANAGER)", async () => {
    authTeamMember("va-staff", "VA");
    // canManage re-reads the raw role → VA → denied. Seat fence never reached.
    canManageRow = { role: "VA" }; // a VA is NOT a manager
    const res = await PUT(putReq({ timezone: "UTC", workingHours: null }), params("va-a"));
    expect(res.status).toBe(403);
    expect(vaProfileUpsertMock).not.toHaveBeenCalled();
  });

  it("404s a brand-org VA that MANAGES a plan=ULTRA creator (Ultra fence b — THE blocker)", async () => {
    // Own-brand seat, isPlatformOrg false — but assigned to an Ultra creator whose
    // dispatch is timed off this VA's VaProfile. Must NOT be editable here.
    seatRow = { brandId: BRAND_ID };
    platformSeatRow = null;
    ultraAssignmentRow = { id: "assign-ultra" };
    const res = await PUT(putReq({ timezone: "UTC", workingHours: VALID_WH }), params("va-a"));
    expect(res.status).toBe(404);
    expect(vaProfileUpsertMock).not.toHaveBeenCalled();
  });

  it("404s a MIXED-SEAT VA (older brand seat + a platform seat) — Ultra fence a", async () => {
    // Oldest seat is the brand (so cross-brand alone would let it through), but the
    // VA ALSO holds a platform-org VA seat → Ultra staff → 404.
    seatRow = { brandId: BRAND_ID };
    platformSeatRow = { id: "platform-seat" };
    ultraAssignmentRow = null;
    const res = await PUT(putReq({ timezone: "UTC", workingHours: VALID_WH }), params("va-a"));
    expect(res.status).toBe(404);
    expect(vaProfileUpsertMock).not.toHaveBeenCalled();
  });

  it("404s (never reveals) when editing ANOTHER brand's VA — cross-brand fence", async () => {
    seatRow = { brandId: BRAND2_ID };
    const res = await PUT(putReq({ timezone: "UTC", workingHours: VALID_WH }), params("va-a"));
    expect(res.status).toBe(404);
    expect(vaProfileUpsertMock).not.toHaveBeenCalled();
  });

  /**
   * ⚠️ SPEC Q17 WIDENED FENCE (b), AND THAT IS DELIBERATE.
   *
   * The scan used to be `{ vaUserId, creator: { plan: "ULTRA" } }` — a VA could
   * hold VaAssignment rows and still be editable here so long as none of the
   * creators were on the ULTRA plan. With the plan deleted, a VaAssignment row
   * IS the roster membership the fence cares about, so the creator-plan term is
   * dropped and the query is `{ vaUserId }` alone. The fence therefore gets
   * STRICTLY WIDER: any assigned VA is now fenced, not just one assigned to an
   * ULTRA creator.
   *
   * Fail-CLOSED is the correct direction here — the fence exists because managed
   * dispatch is timed off this VA's global VaProfile.workingHours, and that is
   * true of every assignment regardless of the creator's plan. The old narrower
   * predicate was arguably a hole; the plan value was never what made the shift
   * load-bearing.
   */
  it("404s a brand-org VA that holds ANY assignment (fence b, widened)", async () => {
    seatRow = { brandId: BRAND_ID };
    platformSeatRow = null;
    ultraAssignmentRow = { id: "assign-any" };
    const res = await PUT(putReq({ timezone: "UTC", workingHours: VALID_WH }), params("va-a"));
    expect(res.status).toBe(404);
    expect(vaProfileUpsertMock).not.toHaveBeenCalled();
    // …and the scan carries NO creator-plan term any more.
    expect(vaAssignmentFindFirstMock).toHaveBeenCalledWith({
      where: { vaUserId: "va-a" },
      select: { id: true },
    });
  });

  it("EDITS (200) a brand-org VA that holds no assignment at all", async () => {
    // The owner's ALLOWED case must keep working.
    seatRow = { brandId: BRAND_ID };
    platformSeatRow = null;
    ultraAssignmentRow = null; // the roster scan finds nothing
    const res = await PUT(putReq({ timezone: "UTC", workingHours: VALID_WH }), params("va-a"));
    expect(res.status).toBe(200);
    expect(vaProfileUpsertMock).toHaveBeenCalledTimes(1);
    expect(vaAssignmentFindFirstMock).toHaveBeenCalledWith({
      where: { vaUserId: "va-a" },
      select: { id: true },
    });
  });

  it("EDITS (200) a brand-org VA with ZERO assignments", async () => {
    seatRow = { brandId: BRAND_ID };
    platformSeatRow = null;
    ultraAssignmentRow = null;
    const res = await PUT(putReq({ timezone: "UTC", workingHours: VALID_WH }), params("va-a"));
    expect(res.status).toBe(200);
    expect(vaProfileUpsertMock).toHaveBeenCalledTimes(1);
  });

  it("404s when the target is not a VA at all (no seat)", async () => {
    seatRow = null;
    const res = await PUT(putReq({ timezone: "UTC", workingHours: null }), params("nope"));
    expect(res.status).toBe(404);
    expect(vaProfileUpsertMock).not.toHaveBeenCalled();
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// PUT — validation (reuses the shared dispatch contract) + B4 shrink policy.
// ─────────────────────────────────────────────────────────────────────────────
describe("PUT — validation + shrink policy", () => {
  it("rejects start >= end with 400 and no write", async () => {
    const res = await PUT(
      putReq({ timezone: "UTC", workingHours: { start: "17:00", end: "17:00" } }),
      params("va-a"),
    );
    expect(res.status).toBe(400);
    expect(vaProfileUpsertMock).not.toHaveBeenCalled();
  });

  it('rejects an out-of-range HH:MM ("25:00") with 400', async () => {
    const res = await PUT(
      putReq({ timezone: "UTC", workingHours: { start: "25:00", end: "17:00" } }),
      params("va-a"),
    );
    expect(res.status).toBe(400);
    expect(vaProfileUpsertMock).not.toHaveBeenCalled();
  });

  it("rejects a bad IANA timezone with 400", async () => {
    const res = await PUT(
      putReq({ timezone: "Mars/Phobos", workingHours: VALID_WH }),
      params("va-a"),
    );
    expect(res.status).toBe(400);
    expect(vaProfileUpsertMock).not.toHaveBeenCalled();
  });

  it("rejects a non-JSON body with 400", async () => {
    const res = await PUT(putReq("this is not json{{{"), params("va-a"));
    expect(res.status).toBe(400);
    expect(vaProfileUpsertMock).not.toHaveBeenCalled();
  });

  it("workingHours: null persists Prisma.DbNull (the default-hours fallback)", async () => {
    const res = await PUT(putReq({ timezone: "UTC", workingHours: null }), params("va-a"));
    expect(res.status).toBe(200);
    expect(vaProfileUpsertMock.mock.calls[0][0].create.workingHours).toBe(Prisma.DbNull);
  });

  it("ALLOWS a shrunk shift (09:00–09:30) with 200 — shrink is advisory, not blocked", async () => {
    const res = await PUT(
      putReq({ timezone: "UTC", workingHours: { start: "09:00", end: "09:30" } }),
      params("va-a"),
    );
    expect(res.status).toBe(200);
    expect(vaProfileUpsertMock).toHaveBeenCalledTimes(1);
  });

  it("preserves admin-set breaks a client passes back through unchanged", async () => {
    const wh = {
      start: "09:00",
      end: "18:00",
      breaks: [{ start: "12:00", end: "13:00" }],
      prePostScrollMin: 12,
    };
    const res = await PUT(putReq({ timezone: "UTC", workingHours: wh }), params("va-a"));
    expect(res.status).toBe(200);
    const persisted = vaProfileUpsertMock.mock.calls[0][0].create.workingHours;
    expect(persisted).toEqual({
      start: "09:00",
      end: "18:00",
      breaks: [{ start: "12:00", end: "13:00" }],
      prePostScrollMin: 12,
    });
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// GET — same fences; returns the shift with NO capacity report.
// ─────────────────────────────────────────────────────────────────────────────
describe("GET — read the VA's shift (fenced)", () => {
  it("returns the profile (no capacity key) for an own-brand VA", async () => {
    vaProfileFindUniqueMock.mockResolvedValue({
      timezone: "America/New_York",
      workingHours: { start: "10:00", end: "18:00", breaks: [] },
    });
    const res = await GET(getReq(), params("va-a"));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.profile).toEqual({
      timezone: "America/New_York",
      workingHours: { start: "10:00", end: "18:00", breaks: [] },
    });
    expect("capacity" in body).toBe(false);
  });

  it("returns null profile when the VA has no VaProfile row yet", async () => {
    vaProfileFindUniqueMock.mockResolvedValue(null);
    const res = await GET(getReq(), params("va-a"));
    expect(res.status).toBe(200);
    expect((await res.json()).profile).toBeNull();
  });

  it("404s reading a platform-org (Ultra) VA (holds a platform seat)", async () => {
    seatRow = { brandId: PLATFORM_ID };
    platformSeatRow = { id: "platform-seat" };
    const res = await GET(getReq(), params("va-a"));
    expect(res.status).toBe(404);
    expect(vaProfileFindUniqueMock).not.toHaveBeenCalled();
  });

  it("404s reading a brand-org VA that manages an Ultra creator", async () => {
    seatRow = { brandId: BRAND_ID };
    ultraAssignmentRow = { id: "assign-ultra" };
    const res = await GET(getReq(), params("va-a"));
    expect(res.status).toBe(404);
    expect(vaProfileFindUniqueMock).not.toHaveBeenCalled();
  });

  it("404s reading another brand's VA", async () => {
    seatRow = { brandId: BRAND2_ID };
    const res = await GET(getReq(), params("va-a"));
    expect(res.status).toBe(404);
  });

  it("401s when unauthenticated", async () => {
    getServerSessionMock.mockResolvedValue(null);
    const res = await GET(getReq(), params("va-a"));
    expect(res.status).toBe(401);
  });
});
