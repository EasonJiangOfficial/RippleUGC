/**
 * Three act-as regressions from the V2 QA campaign, in one place because they
 * are three failures of the SAME sentence — lib/admin/impersonation.ts:222-226,
 * "ONE live act-as session per admin", and lib/admin/effective-user.ts:131-133,
 * "the admin's own privileges must not leak into the acted-as identity".
 *
 *  1. tenancy-and-security-07 — CONCURRENT STARTS ORPHAN LIVE ROWS.
 *     `startAdminImpersonation` supersedes-then-creates in one transaction, but
 *     under READ COMMITTED (Postgres's default, and Prisma's) each concurrent
 *     transaction's `updateMany` sees only the PRE-EXISTING live set and none
 *     sees the others' uncommitted inserts — so an admin double-clicking
 *     "Log in as" left N live rows, and Exit closed only the one whose id was in
 *     the cookie the browser kept. There is no unique partial index to lean on,
 *     so the fix is a transaction-scoped advisory lock keyed on the admin.
 *
 *  2. tenancy-and-security-03 — A DEMOTED ADMIN COULD NEVER CLEAR THE COOKIE.
 *     Every /api/admin/** route 403s once the JWT refreshes, including
 *     `impersonate/exit` (whose own docblock says it is exempt from
 *     `requireAdmin` precisely so this cannot happen), and
 *     /api/auth/clear-impersonation — the one endpoint that still answered 200
 *     — deleted only `rc_impersonate`. So the signed `admin_impersonation`
 *     cookie sat in the browser for the rest of its 2 h life and the audit row
 *     stayed `endedAt: null` permanently. `clearAdminImpersonationByCookie`
 *     closes it using the COOKIE as the authority, which is safe because the
 *     only thing it can do is REVOKE.
 *
 *  3. tenancy-and-security-10 — TWO FIELDS SURVIVED THE IDENTITY SWAP.
 *     `resolveEffectiveSession` builds the swapped user by spreading the real
 *     admin's session user and overriding a named list. `adminCapabilities`
 *     (the fine-grained grant array) and `isCreatorEnabled` were in neither the
 *     list nor `SessionUserShape`, so they rode through at runtime with
 *     TypeScript unable to see the omission.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

process.env.NEXTAUTH_SECRET = "test-secret-for-actas-revocation-tests";

const mocks = vi.hoisted(() => ({
  prisma: {
    user: { findUnique: vi.fn() },
    adminImpersonationSession: {
      create: vi.fn(),
      findUnique: vi.fn(),
      updateMany: vi.fn(),
    },
    $transaction: vi.fn(),
    $executeRaw: vi.fn(async () => 1),
  },
  getServerSession: vi.fn(),
  cookieStore: { get: vi.fn() },
  loadTeamMembershipClaims: vi.fn(async () => []),
}));

vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));
vi.mock("next-auth", () => ({ getServerSession: mocks.getServerSession }));
vi.mock("@/lib/auth", () => ({
  authOptions: {},
  loadTeamMembershipClaims: mocks.loadTeamMembershipClaims,
}));
vi.mock("next/headers", () => ({ cookies: vi.fn(async () => mocks.cookieStore) }));

import {
  startAdminImpersonation,
  clearAdminImpersonationByCookie,
  ADMIN_IMPERSONATION_COOKIE,
} from "@/lib/admin/impersonation";
import { signAdminImpersonationToken } from "@/lib/admin/impersonation-cookie";
import { resolveEffectiveSession } from "@/lib/admin/effective-user";

const ADMIN = "admin-1";
const TARGET = "target-1";
const SESSION_ID = "row-1";

beforeEach(() => {
  vi.clearAllMocks();
  mocks.prisma.$transaction.mockImplementation(
    async (fn: (tx: unknown) => Promise<unknown>) => fn(mocks.prisma),
  );
  mocks.prisma.$executeRaw.mockResolvedValue(1);
  mocks.prisma.adminImpersonationSession.updateMany.mockResolvedValue({ count: 0 });
  mocks.cookieStore.get.mockReturnValue(undefined);
});

describe("ts-07 — concurrent act-as starts must not orphan live audit rows", () => {
  it("takes a per-admin advisory lock INSIDE the transaction, before the supersede sweep", async () => {
    mocks.getServerSession.mockResolvedValue({ user: { id: ADMIN } });
    mocks.prisma.user.findUnique.mockResolvedValue({
      id: TARGET,
      name: "Creator",
      email: "c@x.com",
      role: "CREATOR",
      orgType: "BRAND",
      adminRole: "USER",
    });
    mocks.prisma.adminImpersonationSession.create.mockResolvedValue({ id: SESSION_ID });

    const result = await startAdminImpersonation(ADMIN, TARGET, null);
    expect(result.error).toBeNull();

    // The lock is what makes the supersede sweep see a concurrent start's row:
    // without it, each transaction reads only the pre-existing live set.
    expect(mocks.prisma.$executeRaw).toHaveBeenCalledTimes(1);
    const lockOrder = mocks.prisma.$executeRaw.mock.invocationCallOrder[0];
    const sweepOrder =
      mocks.prisma.adminImpersonationSession.updateMany.mock.invocationCallOrder[0];
    const createOrder =
      mocks.prisma.adminImpersonationSession.create.mock.invocationCallOrder[0];
    expect(lockOrder).toBeLessThan(sweepOrder);
    expect(sweepOrder).toBeLessThan(createOrder);

    // Keyed on the ADMIN, so two DIFFERENT admins starting at once never contend.
    const sql = mocks.prisma.$executeRaw.mock.calls[0] as unknown[];
    expect(JSON.stringify(sql)).toContain("pg_advisory_xact_lock");
    expect(JSON.stringify(sql)).toContain(ADMIN);
  });
});

describe("ts-03 — a demoted admin can always clear the act-as cookie", () => {
  it("closes the audit row bound to the claim and returns a max-age-0 cookie", async () => {
    const token = await signAdminImpersonationToken({
      sessionId: SESSION_ID,
      adminId: ADMIN,
      targetUserId: TARGET,
    });
    mocks.cookieStore.get.mockImplementation((name: string) =>
      name === ADMIN_IMPERSONATION_COOKIE ? { value: token } : undefined,
    );
    mocks.prisma.adminImpersonationSession.updateMany.mockResolvedValue({ count: 1 });

    const cleared = await clearAdminImpersonationByCookie();

    // No session is consulted at all — the demoted admin's JWT is worthless
    // here, and this route must still work for them.
    expect(mocks.getServerSession).not.toHaveBeenCalled();
    expect(mocks.prisma.adminImpersonationSession.updateMany).toHaveBeenCalledWith({
      where: { id: SESSION_ID, adminId: ADMIN, endedAt: null },
      data: { endedAt: expect.any(Date) },
    });
    expect(cleared?.cookie.name).toBe(ADMIN_IMPERSONATION_COOKIE);
    expect(cleared?.cookie.maxAge).toBe(0);
  });

  it("is a no-op with no cookie set (an anonymous caller mid-logout)", async () => {
    expect(await clearAdminImpersonationByCookie()).toBeNull();
    expect(mocks.prisma.adminImpersonationSession.updateMany).not.toHaveBeenCalled();
  });

  it("clears an UNVERIFIABLE cookie from the browser without touching any row", async () => {
    mocks.cookieStore.get.mockImplementation((name: string) =>
      name === ADMIN_IMPERSONATION_COOKIE ? { value: "not-a-jwt" } : undefined,
    );
    const cleared = await clearAdminImpersonationByCookie();
    expect(cleared?.cookie.maxAge).toBe(0);
    expect(mocks.prisma.adminImpersonationSession.updateMany).not.toHaveBeenCalled();
  });
});

describe("ts-10 — the acted-as identity carries none of the admin's privileges", () => {
  it("clears adminCapabilities and takes isCreatorEnabled from the TARGET", async () => {
    const token = await signAdminImpersonationToken({
      sessionId: SESSION_ID,
      adminId: ADMIN,
      targetUserId: TARGET,
    });
    mocks.cookieStore.get.mockImplementation((name: string) =>
      name === ADMIN_IMPERSONATION_COOKIE ? { value: token } : undefined,
    );
    // validateAdminImpersonationClaimForSession: the admin is still an ADMIN…
    mocks.prisma.user.findUnique.mockImplementation(
      async ({ where }: { where: { id: string } }) =>
        where.id === ADMIN
          ? { adminRole: "ADMIN" }
          : {
              id: TARGET,
              name: "Creator",
              email: "c@x.com",
              image: null,
              role: "CREATOR",
              orgType: "BRAND",
              adminRole: "USER",
              onboardingCompleted: true,
              isCoachingAccount: false,
              isCreatorEnabled: true,
            },
    );
    // …and the audit row is live.
    mocks.prisma.adminImpersonationSession.findUnique.mockResolvedValue({
      id: SESSION_ID,
      adminId: ADMIN,
      targetUserId: TARGET,
      endedAt: null,
    });

    const realAdminSession = {
      user: {
        id: ADMIN,
        role: "CREATOR",
        adminRole: "ADMIN",
        // The two fields that used to survive the spread.
        adminCapabilities: ["page:escrow", "escrow.adjust", "page:manage"],
        isCreatorEnabled: false,
      },
    } as never;

    const { session, actingAsTarget, userId } =
      await resolveEffectiveSession(realAdminSession);
    expect(actingAsTarget).toBe(true);
    expect(userId).toBe(TARGET);

    const swapped = session.user as unknown as {
      adminRole: string;
      adminCapabilities: unknown[];
      isCreatorEnabled: boolean;
    };
    expect(swapped.adminRole).toBe("USER");
    // The whole point: an acted-as identity holds NO admin grants.
    expect(swapped.adminCapabilities).toEqual([]);
    // And the dual-account flag is the TARGET's, not the admin's `false`.
    expect(swapped.isCreatorEnabled).toBe(true);
  });
});
