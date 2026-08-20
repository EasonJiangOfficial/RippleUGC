/**
 * Integration tests for the central session guards under admin "Log in as".
 *
 * The act-as swap lives in ONE chokepoint (lib/admin/effective-user.ts) that
 * the central guards consume. These tests pin, per guard, with a REAL signed
 * cookie + fully valid DB state:
 *  - requireSession            → resolves the TARGET's userId/session
 *  - requireBrandSession       → resolves the TARGET's org (brandId)
 *  - requireCommunityLeader    → resolves the TARGET's community
 *  - requireAdmin              → STILL resolves the REAL admin (NO swap —
 *                                the admin panel + exit route must keep
 *                                working mid-impersonation)
 *  - no claim                  → byte-identical behavior (regression pin)
 *
 * getServerSession, prisma, and next/headers are mocked; jose runs live.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

process.env.NEXTAUTH_SECRET = "test-secret-for-admin-impersonation-tests";

const mocks = vi.hoisted(() => ({
  prisma: {
    user: { findUnique: vi.fn() },
    adminImpersonationSession: { findUnique: vi.fn() },
    brandTeamMember: { findMany: vi.fn(), findFirst: vi.fn() },
    editorAssignment: { findMany: vi.fn() },
    vaAssignment: { findMany: vi.fn() },
  },
  getServerSession: vi.fn(),
  cookieStore: { get: vi.fn() },
}));

vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));
vi.mock("next-auth", () => ({ getServerSession: mocks.getServerSession }));
const mockLoadTeamMembershipClaims = vi.hoisted(() => vi.fn());
vi.mock("@/lib/auth", () => ({
  authOptions: {},
  loadTeamMembershipClaims: (id: string) => mockLoadTeamMembershipClaims(id),
}));
vi.mock("next/headers", () => ({
  cookies: vi.fn(async () => mocks.cookieStore),
}));

import { requireSession } from "@/lib/session";
import { requireBrandSession } from "@/lib/brand-auth";
import { requireCommunityLeader } from "@/lib/community/auth";
import { requireAdmin } from "@/lib/admin-auth";
import { requireEditor } from "@/lib/editor/auth";
import { requireVa } from "@/lib/va/auth";
import {
  ADMIN_IMPERSONATION_COOKIE,
  signAdminImpersonationToken,
} from "@/lib/admin/impersonation-cookie";

const ADMIN = "admin-1";
const TARGET = "target-1";
const CLAIM = { sessionId: "row-1", adminId: ADMIN, targetUserId: TARGET };

/** The TARGET is a community org account (BRAND role, COMMUNITY orgType). */
const TARGET_ROW = {
  id: TARGET,
  name: "Catalyst",
  email: "community@x.com",
  image: null,
  role: "BRAND",
  orgType: "COMMUNITY",
  adminRole: "USER",
  onboardingCompleted: true,
  isCoachingAccount: false,
  brandName: "Creator Catalyst",
};

function seedAdminSession() {
  mocks.getServerSession.mockResolvedValue({
    user: {
      id: ADMIN,
      role: "CREATOR",
      adminRole: "ADMIN",
      orgType: "BRAND",
      email: "admin@x.com",
      name: "Admin",
    },
  });
}

async function seedLiveClaim() {
  const token = await signAdminImpersonationToken(CLAIM);
  mocks.cookieStore.get.mockImplementation((name: string) =>
    name === ADMIN_IMPERSONATION_COOKIE ? { value: token } : undefined,
  );
  mocks.prisma.user.findUnique.mockImplementation(
    async (args: { where: { id: string } }) => {
      if (args.where.id === ADMIN)
        return { adminRole: "ADMIN", orgType: "BRAND", brandName: null };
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
  mockLoadTeamMembershipClaims.mockResolvedValue(undefined);
  mocks.cookieStore.get.mockReturnValue(undefined);
  mocks.prisma.brandTeamMember.findMany.mockResolvedValue([]);
});

describe("central guards under a live admin act-as claim", () => {
  it("requireSession resolves the TARGET's identity", async () => {
    seedAdminSession();
    await seedLiveClaim();

    const result = await requireSession();
    expect(result.error).toBeNull();
    expect(result.userId).toBe(TARGET);
    expect((result.session!.user as { role?: string }).role).toBe("BRAND");
    expect((result.session!.user as { adminRole?: string }).adminRole).toBe(
      "USER",
    );
  });

  it("requireBrandSession resolves the TARGET's org", async () => {
    seedAdminSession();
    await seedLiveClaim();

    const result = await requireBrandSession();
    expect(result.error).toBeNull();
    // The target is a BRAND-role org account → it IS its own org.
    expect(result.userId).toBe(TARGET);
    expect(result.brandId).toBe(TARGET);
    expect(result.teamRole).toBe("OWNER");
  });

  it("requireCommunityLeader resolves the TARGET's community", async () => {
    seedAdminSession();
    await seedLiveClaim();

    const result = await requireCommunityLeader();
    expect(result.error).toBeNull();
    expect(result.communityId).toBe(TARGET);
    expect(result.communityName).toBe("Creator Catalyst");
  });

  it("requireAdmin STILL resolves the REAL admin (no swap)", async () => {
    seedAdminSession();
    await seedLiveClaim();

    const result = await requireAdmin();
    expect(result.error).toBeNull();
    expect(result.userId).toBe(ADMIN); // NOT the target
  });

  it("an ended audit row stops the swap on the very next request (mid-flight revocation)", async () => {
    seedAdminSession();
    await seedLiveClaim();
    mocks.prisma.adminImpersonationSession.findUnique.mockResolvedValue({
      endedAt: new Date(),
      adminId: ADMIN,
      targetUserId: TARGET,
    });

    const result = await requireSession();
    expect(result.error).toBeNull();
    expect(result.userId).toBe(ADMIN); // silent fallback to the real admin
  });
});

describe("central guards with NO act-as claim (regression pin)", () => {
  it("requireSession serves the real user", async () => {
    seedAdminSession();
    const result = await requireSession();
    expect(result.error).toBeNull();
    expect(result.userId).toBe(ADMIN);
    // No claim → zero impersonation DB reads.
    expect(
      mocks.prisma.adminImpersonationSession.findUnique,
    ).not.toHaveBeenCalled();
  });

  it("requireSession still 401s anonymous requests", async () => {
    mocks.getServerSession.mockResolvedValue(null);
    const result = await requireSession();
    expect(result.userId).toBeNull();
    expect(result.error?.status).toBe(401);
  });

  it("requireBrandSession keeps its normal 403 for non-org users", async () => {
    seedAdminSession(); // CREATOR role, no team memberships
    const result = await requireBrandSession();
    expect(result.error?.status).toBe(403);
  });
});


const EDITOR_TARGET = "editor-target";
const VA_TARGET = "va-target";

describe("editor + VA guards under a live admin act-as claim", () => {
  it("requireEditor resolves the TARGET editor org + assignments", async () => {
    seedAdminSession();
    const token = await signAdminImpersonationToken({
      sessionId: "row-1",
      adminId: ADMIN,
      targetUserId: EDITOR_TARGET,
    });
    mocks.cookieStore.get.mockImplementation((name: string) =>
      name === ADMIN_IMPERSONATION_COOKIE ? { value: token } : undefined,
    );
    mocks.prisma.user.findUnique.mockImplementation(
      async (args: { where: { id: string } }) => {
        if (args.where.id === ADMIN)
          return { adminRole: "ADMIN", orgType: "BRAND", brandName: null };
        if (args.where.id === EDITOR_TARGET)
          return {
            id: EDITOR_TARGET,
            name: "Editor",
            email: "editor@x.com",
            image: null,
            role: "CREATOR",
            orgType: "BRAND",
            adminRole: "USER",
            onboardingCompleted: true,
            isCoachingAccount: false,
            brandName: null,
          };
        return null;
      },
    );
    mocks.prisma.adminImpersonationSession.findUnique.mockResolvedValue({
      endedAt: null,
      adminId: ADMIN,
      targetUserId: EDITOR_TARGET,
    });
    // requireEditor is MULTI-SEAT: it collects every editor seat with findMany.
    mocks.prisma.brandTeamMember.findMany.mockResolvedValue([
      { brandId: "brand-1", role: "EDITOR", brand: { isPlatformOrg: false } },
    ]);
    mocks.prisma.editorAssignment.findMany.mockResolvedValue([
      { creatorUserId: "creator-1" },
    ]);

    const result = await requireEditor();
    expect(result.error).toBeNull();
    expect(result.userId).toBe(EDITOR_TARGET);
    expect(result.brandId).toBe("brand-1");
    expect(result.brandIds).toEqual(["brand-1"]);
    expect(result.creatorUserIds).toEqual(["creator-1"]);
  });

  it("requireVa resolves the TARGET VA org + assignments", async () => {
    seedAdminSession();
    const token = await signAdminImpersonationToken({
      sessionId: "row-1",
      adminId: ADMIN,
      targetUserId: VA_TARGET,
    });
    mocks.cookieStore.get.mockImplementation((name: string) =>
      name === ADMIN_IMPERSONATION_COOKIE ? { value: token } : undefined,
    );
    mocks.prisma.user.findUnique.mockImplementation(
      async (args: { where: { id: string } }) => {
        if (args.where.id === ADMIN)
          return { adminRole: "ADMIN", orgType: "BRAND", brandName: null };
        if (args.where.id === VA_TARGET)
          return {
            id: VA_TARGET,
            name: "VA",
            email: "va@x.com",
            image: null,
            role: "CREATOR",
            orgType: "BRAND",
            adminRole: "USER",
            onboardingCompleted: true,
            isCoachingAccount: false,
            brandName: null,
          };
        return null;
      },
    );
    mocks.prisma.adminImpersonationSession.findUnique.mockResolvedValue({
      endedAt: null,
      adminId: ADMIN,
      targetUserId: VA_TARGET,
    });
    mocks.prisma.brandTeamMember.findFirst.mockResolvedValue({ brandId: "brand-2" });
    mocks.prisma.vaAssignment.findMany.mockResolvedValue([
      { creatorUserId: "creator-2" },
    ]);

    const result = await requireVa();
    expect(result.error).toBeNull();
    expect(result.vaUserId).toBe(VA_TARGET);
    expect(result.brandId).toBe("brand-2");
    expect(result.creatorIds).toEqual(["creator-2"]);
  });
});
