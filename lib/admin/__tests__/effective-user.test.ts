/**
 * Unit tests for lib/admin/effective-user.ts — THE act-as swap chokepoint.
 *
 * Pins the core contract the central session guards rely on:
 *  - NO claim → the ORIGINAL session object is returned (same reference —
 *    byte-identical behavior, the regression pin for every existing route).
 *  - Valid live claim → a NEW session whose user is the TARGET (id/role/
 *    orgType/name/email swapped; adminRole forced to USER; admin team
 *    memberships dropped). The original session object is NEVER mutated.
 *  - Claim bound to a different login / ended audit row / demoted admin /
 *    deleted target → NO swap (original reference back).
 *
 * jose runs live (real signed cookies); prisma + next/headers are mocked.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import type { Session } from "next-auth";

process.env.NEXTAUTH_SECRET = "test-secret-for-admin-impersonation-tests";

const mocks = vi.hoisted(() => ({
  prisma: {
    user: { findUnique: vi.fn() },
    adminImpersonationSession: { findUnique: vi.fn() },
  },
  cookieStore: { get: vi.fn() },
}));

vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));
vi.mock("next-auth", () => ({ getServerSession: vi.fn() }));
const mockLoadTeamMembershipClaims = vi.hoisted(() => vi.fn());
vi.mock("@/lib/auth", () => ({
  authOptions: {},
  loadTeamMembershipClaims: (id: string) => mockLoadTeamMembershipClaims(id),
}));
vi.mock("next/headers", () => ({
  cookies: vi.fn(async () => mocks.cookieStore),
}));

import { resolveEffectiveSession } from "@/lib/admin/effective-user";
import {
  ADMIN_IMPERSONATION_COOKIE,
  signAdminImpersonationToken,
} from "@/lib/admin/impersonation-cookie";

const ADMIN = "admin-1";
const TARGET = "target-1";
const SESSION_ID = "row-1";
const CLAIM = { sessionId: SESSION_ID, adminId: ADMIN, targetUserId: TARGET };

const TARGET_ROW = {
  id: TARGET,
  name: "Brandy",
  email: "brand@x.com",
  image: "img.png",
  role: "BRAND",
  orgType: "COMMUNITY",
  adminRole: "USER",
  onboardingCompleted: true,
  isCoachingAccount: false,
};

function adminSession(): Session {
  return {
    user: {
      id: ADMIN,
      name: "Admin",
      email: "admin@x.com",
      image: null,
      role: "CREATOR",
      adminRole: "ADMIN",
      orgType: "BRAND",
      onboardingCompleted: true,
      isCoachingAccount: false,
      teamMemberships: [{ brandId: "admins-own-org", role: "OWNER" }],
    },
    expires: "2099-01-01T00:00:00.000Z",
  } as unknown as Session;
}

async function seedCookie(claim = CLAIM) {
  const token = await signAdminImpersonationToken(claim);
  mocks.cookieStore.get.mockImplementation((name: string) =>
    name === ADMIN_IMPERSONATION_COOKIE ? { value: token } : undefined,
  );
}

/** Seed DB so the claim fully validates and the target row resolves. */
function seedValidDb() {
  mocks.prisma.user.findUnique.mockImplementation(
    async (args: { where: { id: string } }) => {
      if (args.where.id === ADMIN) return { adminRole: "ADMIN" };
      if (args.where.id === TARGET) return TARGET_ROW;
      return null;
    },
  );
  mocks.prisma.adminImpersonationSession.findUnique.mockResolvedValue({
    endedAt: null,
    adminId: ADMIN,
    targetUserId: TARGET,
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.cookieStore.get.mockReturnValue(undefined);
  mockLoadTeamMembershipClaims.mockResolvedValue(undefined);
});

describe("resolveEffectiveSession", () => {
  it("returns the ORIGINAL session reference when no cookie is present (regression pin)", async () => {
    const session = adminSession();
    const result = await resolveEffectiveSession(session);
    expect(result.session).toBe(session); // same reference — zero divergence
    expect(result.userId).toBe(ADMIN);
    expect(result.actingAsTarget).toBe(false);
    expect(result.realAdminId).toBeNull();
    expect(mocks.prisma.user.findUnique).not.toHaveBeenCalled();
  });

  it("swaps to the TARGET identity under a fully valid live claim", async () => {
    await seedCookie();
    seedValidDb();
    const session = adminSession();

    const result = await resolveEffectiveSession(session);
    expect(result.actingAsTarget).toBe(true);
    expect(result.userId).toBe(TARGET);
    expect(result.realAdminId).toBe(ADMIN);

    const u = result.session.user as Record<string, unknown>;
    expect(u.id).toBe(TARGET);
    expect(u.role).toBe("BRAND");
    expect(u.orgType).toBe("COMMUNITY");
    expect(u.name).toBe("Brandy");
    expect(u.email).toBe("brand@x.com");
    // Privileges and org claims of the REAL admin must not leak through.
    expect(u.adminRole).toBe("USER");
    expect(u.teamMemberships).toEqual([]);
  });

  it("NEVER mutates the original session object (immutability)", async () => {
    await seedCookie();
    seedValidDb();
    const session = adminSession();
    const snapshot = JSON.parse(JSON.stringify(session));

    const result = await resolveEffectiveSession(session);
    expect(result.session).not.toBe(session);
    expect(JSON.parse(JSON.stringify(session))).toEqual(snapshot);
    expect((session.user as { id?: string }).id).toBe(ADMIN);
  });

  it("does NOT swap when the cookie's adminId is not the live session user (stolen cookie)", async () => {
    await seedCookie({ ...CLAIM, adminId: "someone-else" });
    seedValidDb();
    const session = adminSession();
    const result = await resolveEffectiveSession(session);
    expect(result.session).toBe(session);
    expect(result.actingAsTarget).toBe(false);
    expect(result.userId).toBe(ADMIN);
  });

  it("does NOT swap when the audit row is ended (server-side revocation, mid-flight)", async () => {
    await seedCookie();
    seedValidDb();
    mocks.prisma.adminImpersonationSession.findUnique.mockResolvedValue({
      endedAt: new Date(),
      adminId: ADMIN,
      targetUserId: TARGET,
    });
    const session = adminSession();
    const result = await resolveEffectiveSession(session);
    // Falls back to the real admin silently — the claim just stops validating.
    expect(result.session).toBe(session);
    expect(result.userId).toBe(ADMIN);
  });

  it("does NOT swap when the DB says the user is no longer an admin (stale JWT)", async () => {
    await seedCookie();
    seedValidDb();
    mocks.prisma.user.findUnique.mockImplementation(
      async (args: { where: { id: string } }) => {
        if (args.where.id === ADMIN) return { adminRole: "USER" }; // demoted
        if (args.where.id === TARGET) return TARGET_ROW;
        return null;
      },
    );
    const session = adminSession();
    const result = await resolveEffectiveSession(session);
    expect(result.session).toBe(session);
    expect(result.userId).toBe(ADMIN);
  });

  it("does NOT swap when the target user was deleted mid-session", async () => {
    await seedCookie();
    seedValidDb();
    mocks.prisma.user.findUnique.mockImplementation(
      async (args: { where: { id: string } }) => {
        if (args.where.id === ADMIN) return { adminRole: "ADMIN" };
        return null; // target gone
      },
    );
    const session = adminSession();
    const result = await resolveEffectiveSession(session);
    expect(result.session).toBe(session);
    expect(result.userId).toBe(ADMIN);
  });

  it("loads the target's team memberships for non-BRAND staff (EDITOR/VA routing)", async () => {
    await seedCookie();
    seedValidDb();
    mocks.prisma.user.findUnique.mockImplementation(
      async (args: { where: { id: string } }) => {
        if (args.where.id === ADMIN) return { adminRole: "ADMIN" };
        if (args.where.id === TARGET)
          return {
            ...TARGET_ROW,
            role: "CREATOR",
            orgType: "BRAND",
          };
        return null;
      },
    );
    mockLoadTeamMembershipClaims.mockResolvedValue([
      { brandId: "b1", role: "EDITOR", brandName: "Acme", orgType: "BRAND" },
    ]);
    const session = adminSession();
    const result = await resolveEffectiveSession(session);
    expect(result.actingAsTarget).toBe(true);
    expect((result.session.user as { teamMemberships?: unknown[] }).teamMemberships).toEqual([
      { brandId: "b1", role: "EDITOR", brandName: "Acme", orgType: "BRAND" },
    ]);
  });

  it("does NOT swap for a tampered cookie", async () => {
    mocks.cookieStore.get.mockReturnValue({ value: "tampered.token.value" });
    seedValidDb();
    const session = adminSession();
    const result = await resolveEffectiveSession(session);
    expect(result.session).toBe(session);
    expect(mocks.prisma.user.findUnique).not.toHaveBeenCalled();
  });
});
