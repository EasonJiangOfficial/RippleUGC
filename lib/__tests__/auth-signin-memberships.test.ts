/**
 * Tests for team-membership claims on the JWT (lib/auth.ts).
 *
 * Bugbot regression: on credential sign-in, `teamMemberships` was assigned
 * only when findMany returned rows — a returning user removed from every
 * team kept STALE membership claims (workspace nav/access) until the next
 * periodic refresh. Every claim-building path must now assign
 * unconditionally via `loadTeamMembershipClaims`, which returns `undefined`
 * (clearing the claim) when no rows exist, and deterministically ordered
 * claims otherwise.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

process.env.NEXTAUTH_SECRET = "test-secret-memberships";
process.env.GOOGLE_CLIENT_ID = "gid";
process.env.GOOGLE_CLIENT_SECRET = "gsecret";

const mocks = vi.hoisted(() => ({
  prisma: {
    user: { findUnique: vi.fn() },
    brandTeamMember: { findMany: vi.fn() },
  },
}));

vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));
vi.mock("@/lib/alerts/record", async () =>
  (await import("@/__tests__/helpers/alerts-record-mock")).alertsRecordMock({
    recordAlert: vi.fn(),
  }),
);
vi.mock("@/lib/auth/credentials", () => ({ verifyCredentials: vi.fn() }));
vi.mock("@/lib/auth/authorize-gate", () => ({ passesTwoFactorGate: vi.fn() }));

import { authOptions, loadTeamMembershipClaims } from "@/lib/auth";

type JwtCallback = NonNullable<
  NonNullable<typeof authOptions.callbacks>["jwt"]
>;
const jwtCallback: JwtCallback = authOptions.callbacks!.jwt!;

function callJwt(args: {
  token: Record<string, unknown>;
  user?: Record<string, unknown>;
  trigger?: string;
}) {
  return jwtCallback({
    token: args.token,
    user: args.user,
    account: args.user ? { provider: "credentials" } : null,
    trigger: args.trigger ?? (args.user ? "signIn" : undefined),
  } as unknown as Parameters<JwtCallback>[0]);
}

const MEMBERSHIP_ROW = {
  brandId: "brand-1",
  role: "MANAGER",
  brand: { brandName: "Acme", orgType: "BRAND" },
};

const STALE_CLAIMS = [
  { brandId: "old-brand", role: "MANAGER", brandName: "Old", orgType: "BRAND" },
];

beforeEach(() => {
  vi.clearAllMocks();
  mocks.prisma.user.findUnique.mockResolvedValue({ isCoachingAccount: false });
});

describe("loadTeamMembershipClaims", () => {
  it("returns undefined (NOT []) when the user has no memberships", async () => {
    mocks.prisma.brandTeamMember.findMany.mockResolvedValue([]);

    expect(await loadTeamMembershipClaims("u1")).toBeUndefined();
  });

  it("maps rows to claims and queries with a deterministic order", async () => {
    mocks.prisma.brandTeamMember.findMany.mockResolvedValue([MEMBERSHIP_ROW]);

    const claims = await loadTeamMembershipClaims("u1");

    expect(claims).toEqual([
      { brandId: "brand-1", role: "MANAGER", brandName: "Acme", orgType: "BRAND" },
    ]);
    expect(mocks.prisma.brandTeamMember.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { userId: "u1" },
        orderBy: [{ invitedAt: "asc" }, { id: "asc" }],
      }),
    );
  });
});

describe("jwt callback — sign-in refreshes membership claims", () => {
  it("CLEARS stale teamMemberships when the user has no rows anymore (Bugbot)", async () => {
    mocks.prisma.brandTeamMember.findMany.mockResolvedValue([]);

    const token = await callJwt({
      // A token that somehow still carries old claims (e.g. cookie reuse) —
      // sign-in must overwrite, never keep them.
      token: { teamMemberships: STALE_CLAIMS },
      user: { id: "u1", role: "CREATOR" },
    });

    expect(token.teamMemberships).toBeUndefined();
  });

  it("sets fresh claims (with orgType) when memberships exist", async () => {
    mocks.prisma.brandTeamMember.findMany.mockResolvedValue([MEMBERSHIP_ROW]);

    const token = await callJwt({
      token: {},
      user: { id: "u1", role: "CREATOR" },
    });

    expect(token.teamMemberships).toEqual([
      { brandId: "brand-1", role: "MANAGER", brandName: "Acme", orgType: "BRAND" },
    ]);
  });

  it("loads the coaching-account flag alongside the claims", async () => {
    mocks.prisma.brandTeamMember.findMany.mockResolvedValue([MEMBERSHIP_ROW]);
    mocks.prisma.user.findUnique.mockResolvedValue({ isCoachingAccount: true });

    const token = await callJwt({
      token: {},
      user: { id: "u1", role: "CREATOR" },
    });

    expect(token.isCoachingAccount).toBe(true);
  });

  it("gives BRAND-role orgs their own OWNER seat claim (no membership query)", async () => {
    mocks.prisma.user.findUnique.mockResolvedValue({
      brandName: "Acme",
      orgType: "BRAND",
    });

    const token = await callJwt({
      token: { teamMemberships: STALE_CLAIMS },
      user: { id: "org-1", role: "BRAND" },
    });

    expect(token.teamMemberships).toEqual([
      { brandId: "org-1", role: "OWNER", brandName: "Acme", orgType: "BRAND" },
    ]);
    expect(mocks.prisma.brandTeamMember.findMany).not.toHaveBeenCalled();
  });
});

describe("jwt callback — `update` trigger also clears removed memberships", () => {
  it("sets teamMemberships to undefined when the DB has no rows", async () => {
    mocks.prisma.user.findUnique.mockResolvedValue({
      image: null,
      role: "CREATOR",
      adminRole: "USER",
      onboardingCompleted: true,
      brandName: null,
      orgType: "BRAND",
      isCoachingAccount: false,
    });
    mocks.prisma.brandTeamMember.findMany.mockResolvedValue([]);

    const token = await callJwt({
      token: { id: "u1", teamMemberships: STALE_CLAIMS },
      trigger: "update",
    });

    expect(token.teamMemberships).toBeUndefined();
  });
});

describe("jwt callback — periodic re-check strips a DELETED user's coaching claims", () => {
  it("clears isCoachingAccount + teamMemberships when the User row is gone (Bugbot)", async () => {
    // No `user`/trigger → the periodic role re-check path. roleCheckedAt: 0 is
    // stale, so the re-check fires; the user row is gone (deleted account).
    mocks.prisma.user.findUnique.mockResolvedValue(null);

    const token = await callJwt({
      token: {
        id: "u1",
        role: "BRAND",
        adminRole: "SUPER_ADMIN",
        isCoachingAccount: true,
        teamMemberships: STALE_CLAIMS,
        roleCheckedAt: 0,
      },
    });

    // Every privilege AND every coaching claim stripped — a deleted coach's
    // lingering cookie must not keep org-workspace routing/layout access.
    expect(token.role).toBe("CREATOR");
    expect(token.adminRole).toBe("USER");
    expect(token.isCoachingAccount).toBe(false);
    expect(token.teamMemberships).toBeUndefined();
  });
});
