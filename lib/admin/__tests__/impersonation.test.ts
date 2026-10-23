/**
 * Unit tests for lib/admin/impersonation.ts — admin "Log in as" trust model.
 *
 * Mirrors the rigor of lib/community/__tests__/impersonation.test.ts. jose
 * (cookie sign/verify) runs LIVE with a test NEXTAUTH_SECRET so the cookie
 * produced by startAdminImpersonation is the same value the validators read.
 * prisma, next-auth getServerSession, and next/headers cookies are mocked.
 *
 * Trust model pinned here:
 *  - start: 404 unknown target, 400 self-target, 403 ADMIN target (foot-gun),
 *    happy path creates the audit row + a signed httpOnly cookie + the
 *    target's natural home redirect.
 *  - validate: claim is honored ONLY when the live session user === adminId,
 *    the admin is STILL an admin per the DB, and the audit row is live and
 *    matches — every other combination returns null.
 *  - end: stamps endedAt on the live row (bound to the session user) and
 *    clears the cookie; a stale cookie still gets cleared.
 *  - guardAdminImpersonation: 403s guarded mutations only for a fully valid
 *    live claim.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

process.env.NEXTAUTH_SECRET = "test-secret-for-admin-impersonation-tests";

// ── Hoisted mocks ──────────────────────────────────────────────────────────
const mocks = vi.hoisted(() => ({
  prisma: {
    user: { findUnique: vi.fn() },
    adminImpersonationSession: {
      create: vi.fn(),
      findUnique: vi.fn(),
      updateMany: vi.fn(),
    },
    // start runs supersede-then-create in a transaction whose tx client is
    // this same mock (passthrough impl set in beforeEach).
    $transaction: vi.fn(),
    // The advisory lock that makes "one live session per admin" hold under
    // READ COMMITTED — see startAdminImpersonation. Concurrent starts
    // otherwise each see only the PRE-EXISTING live set and all N inserts land
    // live.
    $executeRaw: vi.fn(async () => 1),
  },
  getServerSession: vi.fn(),
  cookieStore: { get: vi.fn() },
}));

vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));
vi.mock("next-auth", () => ({ getServerSession: mocks.getServerSession }));
vi.mock("@/lib/auth", () => ({
  authOptions: {},
  loadTeamMembershipClaims: vi.fn(),
}));
vi.mock("next/headers", () => ({
  cookies: vi.fn(async () => mocks.cookieStore),
}));

// ── Imports (after mocks) ──────────────────────────────────────────────────
import {
  startAdminImpersonation,
  validateAdminImpersonationClaimForSession,
  endAdminImpersonation,
  guardAdminImpersonation,
  readAdminImpersonationClaim,
  targetHomePath,
  ADMIN_IMPERSONATION_COOKIE,
} from "@/lib/admin/impersonation";
import {
  signAdminImpersonationToken,
  verifyAdminImpersonationToken,
} from "@/lib/admin/impersonation-cookie";
import { loadTeamMembershipClaims } from "@/lib/auth";
import { resolveAccountHomePath } from "@/lib/account-home";

const ADMIN = "admin-1";
const TARGET = "target-1";
const SESSION_ID = "row-1";

const CLAIM = { sessionId: SESSION_ID, adminId: ADMIN, targetUserId: TARGET };

/** Seed the cookie store with a (real, signed) admin act-as token. */
async function seedCookie(claim = CLAIM) {
  const token = await signAdminImpersonationToken(claim);
  mocks.cookieStore.get.mockImplementation((name: string) =>
    name === ADMIN_IMPERSONATION_COOKIE ? { value: token } : undefined,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(loadTeamMembershipClaims).mockResolvedValue(undefined);
  // start runs supersede-then-create in a transaction; the tx client is this
  // same mock. Re-primed AFTER clearAllMocks so it survives the reset.
  mocks.prisma.$transaction.mockImplementation(
    async (fn: (tx: unknown) => unknown) => fn(mocks.prisma),
  );
  mocks.cookieStore.get.mockReturnValue(undefined);
});

// ─── startAdminImpersonation ────────────────────────────────────────────────

describe("startAdminImpersonation", () => {
  it("404s when the target user does not exist", async () => {
    mocks.prisma.user.findUnique.mockResolvedValue(null);
    const result = await startAdminImpersonation(ADMIN, "ghost");
    expect(result.error?.status).toBe(404);
    expect(mocks.prisma.adminImpersonationSession.create).not.toHaveBeenCalled();
  });

  it("400s when the admin targets themself", async () => {
    mocks.prisma.user.findUnique.mockResolvedValue({
      id: ADMIN,
      name: "Me",
      email: "me@x.com",
      role: "CREATOR",
      orgType: "BRAND",
      adminRole: "ADMIN",
    });
    const result = await startAdminImpersonation(ADMIN, ADMIN);
    expect(result.error?.status).toBe(400);
    expect(mocks.prisma.adminImpersonationSession.create).not.toHaveBeenCalled();
  });

  it("403s when the target is another ADMIN (foot-gun guard)", async () => {
    mocks.prisma.user.findUnique.mockResolvedValue({
      id: "admin-2",
      name: "Other admin",
      email: "o@x.com",
      role: "CREATOR",
      orgType: "BRAND",
      adminRole: "ADMIN",
    });
    const result = await startAdminImpersonation(ADMIN, "admin-2");
    expect(result.error?.status).toBe(403);
    const body = await result.error!.json();
    expect(body.error).toMatch(/another admin/i);
    expect(mocks.prisma.adminImpersonationSession.create).not.toHaveBeenCalled();
  });

  it("creates an audit row and returns a signed httpOnly cookie + creator home", async () => {
    mocks.prisma.user.findUnique.mockResolvedValue({
      id: TARGET,
      name: "Creator",
      email: "c@x.com",
      role: "CREATOR",
      orgType: "BRAND",
      adminRole: "USER",
    });
    mocks.prisma.adminImpersonationSession.create.mockResolvedValue({
      id: SESSION_ID,
    });

    const result = await startAdminImpersonation(ADMIN, TARGET, "support");
    expect(result.error).toBeNull();
    expect(result.redirect).toBe("/posts/create");
    expect(result.target).toEqual({
      id: TARGET,
      name: "Creator",
      email: "c@x.com",
    });

    // Audit row records admin → target (+ optional reason).
    expect(mocks.prisma.adminImpersonationSession.create).toHaveBeenCalledWith({
      data: { adminId: ADMIN, targetUserId: TARGET, reason: "support" },
      select: { id: true },
    });

    // Cookie directive: httpOnly, lax, rooted, 2h, distinct name.
    const cookie = result.cookie!;
    expect(cookie.name).toBe(ADMIN_IMPERSONATION_COOKIE);
    expect(cookie.httpOnly).toBe(true);
    expect(cookie.sameSite).toBe("lax");
    expect(cookie.path).toBe("/");
    expect(cookie.maxAge).toBe(2 * 60 * 60);

    // Cookie value is a real, verifiable signed claim.
    const decoded = await verifyAdminImpersonationToken(cookie.value);
    expect(decoded).toEqual(CLAIM);
  });

  it("routes brand targets to /brand/dashboard and community targets to /community/dashboard", () => {
    expect(targetHomePath({ role: "BRAND", orgType: "BRAND" })).toBe(
      "/brand/dashboard",
    );
    expect(targetHomePath({ role: "BRAND", orgType: "COMMUNITY" })).toBe(
      "/community/dashboard",
    );
    expect(targetHomePath({ role: "CREATOR", orgType: "BRAND" })).toBe(
      "/posts/create",
    );
  });

  it("routes EDITOR, VA, and coaching-only targets to their workspace homes", () => {
    expect(
      targetHomePath({
        role: "CREATOR",
        teamMemberships: [{ role: "EDITOR", orgType: "BRAND" }],
      }),
    ).toBe("/editor/dashboard");
    expect(
      targetHomePath({
        role: "CREATOR",
        teamMemberships: [{ role: "VA", orgType: "COMMUNITY" }],
      }),
    ).toBe("/va/dashboard");
    expect(
      targetHomePath({
        role: "CREATOR",
        isCoachingAccount: true,
        teamMemberships: [{ role: "MANAGER", orgType: "BRAND" }],
      }),
    ).toBe("/brand/dashboard");
  });

  it("startAdminImpersonation lands an EDITOR target on /editor", async () => {
    mocks.prisma.user.findUnique.mockResolvedValue({
      id: TARGET,
      name: "Editor",
      email: "e@x.com",
      role: "CREATOR",
      orgType: "BRAND",
      adminRole: "USER",
      isCoachingAccount: false,
    });
    vi.mocked(loadTeamMembershipClaims).mockResolvedValue([
      { brandId: "b1", role: "EDITOR", brandName: "Acme", orgType: "BRAND" },
    ]);
    mocks.prisma.adminImpersonationSession.create.mockResolvedValue({ id: SESSION_ID });
    const result = await startAdminImpersonation(ADMIN, TARGET);
    expect(result.error).toBeNull();
    expect(result.redirect).toBe("/editor/dashboard");
  });

  it("startAdminImpersonation lands a VA target on /va", async () => {
    mocks.prisma.user.findUnique.mockResolvedValue({
      id: TARGET,
      name: "VA",
      email: "v@x.com",
      role: "CREATOR",
      orgType: "BRAND",
      adminRole: "USER",
      isCoachingAccount: false,
    });
    vi.mocked(loadTeamMembershipClaims).mockResolvedValue([
      { brandId: "b1", role: "VA", brandName: "Acme", orgType: "BRAND" },
    ]);
    mocks.prisma.adminImpersonationSession.create.mockResolvedValue({ id: SESSION_ID });
    const result = await startAdminImpersonation(ADMIN, TARGET);
    expect(result.error).toBeNull();
    expect(result.redirect).toBe("/va/dashboard");
  });

  it("resolveAccountHomePath matches targetHomePath for the role matrix", () => {
    const cases = [
      { role: "BRAND", orgType: "COMMUNITY" },
      { role: "BRAND", orgType: "BRAND" },
      {
        role: "CREATOR",
        teamMemberships: [{ role: "EDITOR", orgType: "BRAND" }],
      },
      {
        role: "CREATOR",
        isCoachingAccount: true,
        teamMemberships: [{ role: "MANAGER", orgType: "BRAND" }],
      },
    ];
    for (const user of cases) {
      expect(targetHomePath(user)).toBe(resolveAccountHomePath(user));
    }
  });
});

// ─── validateAdminImpersonationClaimForSession ──────────────────────────────

describe("validateAdminImpersonationClaimForSession", () => {
  function seedValidDb() {
    // Validation re-reads BOTH sides: the admin must still be an ADMIN and
    // the target must still be a non-admin (rule 4 — mid-session promotion
    // kills the claim). Key the mock by the looked-up id.
    mocks.prisma.user.findUnique.mockImplementation(
      async ({ where }: { where: { id: string } }) =>
        where.id === ADMIN ? { adminRole: "ADMIN" } : { adminRole: "USER" },
    );
    mocks.prisma.adminImpersonationSession.findUnique.mockResolvedValue({
      endedAt: null,
      adminId: ADMIN,
      targetUserId: TARGET,
    });
  }

  it("accepts a live claim bound to the live session admin", async () => {
    seedValidDb();
    const valid = await validateAdminImpersonationClaimForSession(ADMIN, CLAIM);
    expect(valid).toEqual(CLAIM);
  });

  it("rejects when the TARGET was promoted to admin mid-session (no half-state)", async () => {
    // The swap refuses to act as an admin; the guard must agree — otherwise
    // requests run as the real admin while mutations still 403.
    mocks.prisma.user.findUnique.mockImplementation(
      async () => ({ adminRole: "ADMIN" }),
    );
    mocks.prisma.adminImpersonationSession.findUnique.mockResolvedValue({
      endedAt: null,
      adminId: ADMIN,
      targetUserId: TARGET,
    });
    expect(
      await validateAdminImpersonationClaimForSession(ADMIN, CLAIM),
    ).toBeNull();
  });

  it("rejects when the live session user is not the claim's adminId (stolen cookie)", async () => {
    seedValidDb();
    expect(
      await validateAdminImpersonationClaimForSession("someone-else", CLAIM),
    ).toBeNull();
    // Short-circuits before any DB read.
    expect(mocks.prisma.user.findUnique).not.toHaveBeenCalled();
  });

  it("rejects when there is no session user or no claim", async () => {
    seedValidDb();
    expect(await validateAdminImpersonationClaimForSession(null, CLAIM)).toBeNull();
    expect(await validateAdminImpersonationClaimForSession(ADMIN, null)).toBeNull();
  });

  it("rejects when the DB says the user is no longer an admin (stale JWT can't lie)", async () => {
    mocks.prisma.user.findUnique.mockResolvedValue({ adminRole: "USER" });
    mocks.prisma.adminImpersonationSession.findUnique.mockResolvedValue({
      endedAt: null,
      adminId: ADMIN,
      targetUserId: TARGET,
    });
    expect(
      await validateAdminImpersonationClaimForSession(ADMIN, CLAIM),
    ).toBeNull();
  });

  it("rejects when the audit row is ENDED (server-side revocation)", async () => {
    mocks.prisma.user.findUnique.mockResolvedValue({ adminRole: "ADMIN" });
    mocks.prisma.adminImpersonationSession.findUnique.mockResolvedValue({
      endedAt: new Date(),
      adminId: ADMIN,
      targetUserId: TARGET,
    });
    expect(
      await validateAdminImpersonationClaimForSession(ADMIN, CLAIM),
    ).toBeNull();
  });

  it("rejects when the audit row is missing or does not match the claim", async () => {
    mocks.prisma.user.findUnique.mockResolvedValue({ adminRole: "ADMIN" });

    mocks.prisma.adminImpersonationSession.findUnique.mockResolvedValue(null);
    expect(
      await validateAdminImpersonationClaimForSession(ADMIN, CLAIM),
    ).toBeNull();

    mocks.prisma.adminImpersonationSession.findUnique.mockResolvedValue({
      endedAt: null,
      adminId: "other-admin",
      targetUserId: TARGET,
    });
    expect(
      await validateAdminImpersonationClaimForSession(ADMIN, CLAIM),
    ).toBeNull();

    mocks.prisma.adminImpersonationSession.findUnique.mockResolvedValue({
      endedAt: null,
      adminId: ADMIN,
      targetUserId: "other-target",
    });
    expect(
      await validateAdminImpersonationClaimForSession(ADMIN, CLAIM),
    ).toBeNull();
  });
});

// ─── readAdminImpersonationClaim ────────────────────────────────────────────

describe("readAdminImpersonationClaim", () => {
  it("returns the claim for a signed cookie", async () => {
    await seedCookie();
    expect(await readAdminImpersonationClaim()).toEqual(CLAIM);
  });

  it("returns null when the cookie is absent or tampered", async () => {
    expect(await readAdminImpersonationClaim()).toBeNull();
    mocks.cookieStore.get.mockReturnValue({ value: "tampered.jwt.value" });
    expect(await readAdminImpersonationClaim()).toBeNull();
  });
});

// ─── endAdminImpersonation ──────────────────────────────────────────────────

describe("startAdminImpersonation — single live session per admin", () => {
  it("ends every earlier live row for this admin before opening the new one", async () => {
    mocks.getServerSession.mockResolvedValue({ user: { id: ADMIN } });
    mocks.prisma.user.findUnique.mockResolvedValue({
      id: TARGET,
      name: "Creator",
      email: "c@x.com",
      role: "CREATOR",
      orgType: "BRAND",
      adminRole: "USER",
    });
    mocks.prisma.adminImpersonationSession.create.mockResolvedValue({
      id: SESSION_ID,
    });

    const result = await startAdminImpersonation(ADMIN, TARGET, null);
    expect(result.error).toBeNull();

    // The supersede sweep ran, scoped to THIS admin's live rows, before the
    // create — a replaced/cleared cookie can never orphan a live audit row.
    expect(
      mocks.prisma.adminImpersonationSession.updateMany,
    ).toHaveBeenCalledWith({
      where: { adminId: ADMIN, endedAt: null },
      data: { endedAt: expect.any(Date) },
    });
    const updateOrder =
      mocks.prisma.adminImpersonationSession.updateMany.mock
        .invocationCallOrder[0];
    const createOrder =
      mocks.prisma.adminImpersonationSession.create.mock
        .invocationCallOrder[0];
    expect(updateOrder).toBeLessThan(createOrder);
  });
});

describe("endAdminImpersonation", () => {
  it("stamps endedAt on the live row (bound to the session admin) and clears the cookie", async () => {
    await seedCookie();
    mocks.prisma.adminImpersonationSession.updateMany.mockResolvedValue({
      count: 1,
    });

    const result = await endAdminImpersonation(ADMIN);
    expect(result).not.toBeNull();
    expect(result!.cookie.name).toBe(ADMIN_IMPERSONATION_COOKIE);
    expect(result!.cookie.value).toBe("");
    expect(result!.cookie.maxAge).toBe(0);

    expect(
      mocks.prisma.adminImpersonationSession.updateMany,
    ).toHaveBeenCalledWith({
      where: { id: SESSION_ID, adminId: ADMIN, endedAt: null },
      data: { endedAt: expect.any(Date) },
    });
  });

  it("still clears a stale/invalid cookie without touching the DB", async () => {
    mocks.cookieStore.get.mockReturnValue({ value: "stale.invalid.token" });
    const result = await endAdminImpersonation(ADMIN);
    expect(result).not.toBeNull();
    expect(result!.cookie.maxAge).toBe(0);
    expect(
      mocks.prisma.adminImpersonationSession.updateMany,
    ).not.toHaveBeenCalled();
  });

  it("returns null when no cookie is present", async () => {
    expect(await endAdminImpersonation(ADMIN)).toBeNull();
  });
});

// ─── guardAdminImpersonation ────────────────────────────────────────────────

describe("guardAdminImpersonation", () => {
  it("returns null when no act-as cookie is present (normal users unaffected)", async () => {
    expect(await guardAdminImpersonation()).toBeNull();
    expect(mocks.getServerSession).not.toHaveBeenCalled();
  });

  it("403s a guarded mutation while a fully valid act-as session is live", async () => {
    await seedCookie();
    mocks.getServerSession.mockResolvedValue({ user: { id: ADMIN } });
    // Admin still ADMIN, target still non-admin (validation rule 4).
    mocks.prisma.user.findUnique.mockImplementation(
      async ({ where }: { where: { id: string } }) =>
        where.id === ADMIN ? { adminRole: "ADMIN" } : { adminRole: "USER" },
    );
    mocks.prisma.adminImpersonationSession.findUnique.mockResolvedValue({
      endedAt: null,
      adminId: ADMIN,
      targetUserId: TARGET,
    });

    const res = await guardAdminImpersonation();
    expect(res).not.toBeNull();
    expect(res!.status).toBe(403);
    const body = await res!.json();
    expect(body.error).toMatch(/admin impersonation/i);
  });

  it("returns null for a stale cookie whose audit row is ended (revoked)", async () => {
    await seedCookie();
    mocks.getServerSession.mockResolvedValue({ user: { id: ADMIN } });
    mocks.prisma.user.findUnique.mockResolvedValue({ adminRole: "ADMIN" });
    mocks.prisma.adminImpersonationSession.findUnique.mockResolvedValue({
      endedAt: new Date(),
      adminId: ADMIN,
      targetUserId: TARGET,
    });
    expect(await guardAdminImpersonation()).toBeNull();
  });

  it("returns null when the cookie belongs to a different login (stolen cookie)", async () => {
    await seedCookie();
    mocks.getServerSession.mockResolvedValue({ user: { id: "not-the-admin" } });
    expect(await guardAdminImpersonation()).toBeNull();
  });
});
