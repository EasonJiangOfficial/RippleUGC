/**
 * Task #121 defect 1 — server-side revocation of JWT sessions.
 *
 * This app is `session: { strategy: "jwt" }` with NO NextAuth adapter, so a
 * "session" is a self-contained signed cookie: there is no row to delete and
 * `prisma.session` is referenced nowhere in the codebase. The ONLY way to kill
 * an outstanding session is a server-side signal the callbacks consult.
 *
 * The signal: `User.sessionsValidFrom`, stamped when a password reset
 * completes. Every token carries `authAt` — the instant the user actually
 * authenticated — which, unlike the JWT's own `iat`, is NEVER rolled forward
 * when NextAuth re-issues the cookie. A token is revoked iff it was minted
 * before the stamp.
 *
 * Enforcement lands in the `jwt` callback, which `getServerSession` runs on
 * every server request (next-auth/core/routes/session.js calls `callbacks.jwt`
 * then `callbacks.session`, and `getServerSession` returns null for an empty
 * body) — so a revoked token 401s at `requireSession` app-wide.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

process.env.NEXTAUTH_SECRET = "test-secret-revocation";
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

import { authOptions } from "@/lib/auth";

type JwtCallback = NonNullable<NonNullable<typeof authOptions.callbacks>["jwt"]>;
type SessionCallback = NonNullable<
  NonNullable<typeof authOptions.callbacks>["session"]
>;
const jwtCallback: JwtCallback = authOptions.callbacks!.jwt!;
const sessionCallback: SessionCallback = authOptions.callbacks!.session!;

const T0 = 1_800_000_000_000;

function callJwt(token: Record<string, unknown>, user?: Record<string, unknown>) {
  return jwtCallback({
    token,
    user,
    account: user ? { provider: "credentials" } : null,
    trigger: user ? "signIn" : undefined,
  } as unknown as Parameters<JwtCallback>[0]);
}

function callSession(token: Record<string, unknown>) {
  return sessionCallback({
    session: { user: {}, expires: "" },
    token,
  } as unknown as Parameters<SessionCallback>[0]);
}

/** A live token, role snapshot fresh so the periodic role re-check is skipped. */
function liveToken(overrides: Record<string, unknown> = {}) {
  return {
    id: "u1",
    role: "CREATOR",
    adminRole: "USER",
    roleCheckedAt: Date.now(),
    authAt: T0,
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.prisma.brandTeamMember.findMany.mockResolvedValue([]);
  mocks.prisma.user.findUnique.mockResolvedValue({
    role: "CREATOR",
    adminRole: "USER",
    orgType: "BRAND",
    brandName: null,
    isCoachingAccount: false,
    showNotificationBell: true,
    isCreatorEnabled: false,
    sessionsValidFrom: null,
  });
});

describe("password-reset session revocation (JWT strategy)", () => {
  it("this app really is stateless-JWT — the fix cannot be 'delete session rows'", () => {
    expect(authOptions.session?.strategy).toBe("jwt");
    expect(authOptions.adapter).toBeUndefined();
  });

  it("stamps authAt at sign-in", async () => {
    const token = await callJwt({}, { id: "u1", role: "CREATOR" });
    expect(typeof (token as Record<string, unknown>).authAt).toBe("number");
  });

  it("REVOKES a token minted before the reset", async () => {
    mocks.prisma.user.findUnique.mockResolvedValue({
      sessionsValidFrom: new Date(T0 + 60_000),
    });

    const token = (await callJwt(liveToken())) as Record<string, unknown>;
    expect(token.revoked).toBe(true);

    // …and the session callback turns that into "no session at all", which is
    // what getServerSession reports as null ⇒ requireSession 401.
    const session = await callSession(token);
    expect(session).toBeNull();
  });

  it("keeps a token minted AFTER the reset (the resetter's own new session)", async () => {
    mocks.prisma.user.findUnique.mockResolvedValue({
      sessionsValidFrom: new Date(T0 - 60_000),
    });

    const token = (await callJwt(liveToken())) as Record<string, unknown>;
    expect(token.revoked).toBeFalsy();

    const session = await callSession(token);
    expect(session).not.toBeNull();
    expect((session!.user as { id?: string }).id).toBe("u1");
  });

  it("does not log anyone out when the user has never reset (no mass logout on deploy)", async () => {
    mocks.prisma.user.findUnique.mockResolvedValue({ sessionsValidFrom: null });

    const token = (await callJwt(liveToken())) as Record<string, unknown>;
    expect(token.revoked).toBeFalsy();
    expect(await callSession(token)).not.toBeNull();
  });

  it("revokes a legacy token that predates the authAt claim once a reset exists", async () => {
    mocks.prisma.user.findUnique.mockResolvedValue({
      sessionsValidFrom: new Date(T0),
    });

    const token = (await callJwt(
      liveToken({ authAt: undefined }),
    )) as Record<string, unknown>;
    expect(token.revoked).toBe(true);
  });

  it("checks on EVERY call, not on the 5-minute role-refresh cadence", async () => {
    // A token whose role snapshot was taken moments ago skips the role
    // re-check entirely; the revocation read must still happen, or a stolen
    // token stays live for up to ROLE_REFRESH_INTERVAL_MS after the reset.
    mocks.prisma.user.findUnique.mockResolvedValue({
      sessionsValidFrom: new Date(T0 + 1),
    });
    const token = (await callJwt(
      liveToken({ roleCheckedAt: Date.now() }),
    )) as Record<string, unknown>;
    expect(token.revoked).toBe(true);
  });

  it("fails OPEN on a transient DB error (a blip must not log the world out)", async () => {
    mocks.prisma.user.findUnique.mockRejectedValue(new Error("db down"));
    const token = (await callJwt(liveToken())) as Record<string, unknown>;
    expect(token.revoked).toBeFalsy();
    expect(await callSession(token)).not.toBeNull();
  });
});

/**
 * One read of the User row per request (2026-11-16 data-architecture audit,
 * R7). Once the cookie's role stamp was over ROLE_REFRESH_INTERVAL_MS old, the
 * jwt callback read the same row twice in a row: `sessionsValidFrom` for
 * revocation, then the role fields. It now reads both in one statement, and
 * revocation still runs first, on every call, from that row.
 */
describe("one User read per validation, revocation intact", () => {
  const userSelects = () =>
    mocks.prisma.user.findUnique.mock.calls.map(
      (c) => (c[0] as { select: Record<string, unknown> }).select,
    );

  it("a stale role stamp costs ONE read of the User row, carrying both the revocation and the role fields", async () => {
    const token = (await callJwt(
      liveToken({ roleCheckedAt: 0 }),
    )) as Record<string, unknown>;

    expect(mocks.prisma.user.findUnique).toHaveBeenCalledTimes(1);
    expect(userSelects()[0]).toMatchObject({
      sessionsValidFrom: true,
      role: true,
      adminRole: true,
      adminCapabilities: true,
      isCreatorEnabled: true,
    });
    expect(token.revoked).toBeFalsy();
    expect(token.roleCheckedAt as number).toBeGreaterThan(0);
  });

  it("a fresh role stamp still reads the row once, for revocation only", async () => {
    await callJwt(liveToken({ roleCheckedAt: Date.now() }));
    expect(userSelects()).toEqual([{ sessionsValidFrom: true }]);
  });

  it("a reset after sign-in still revokes on the next request when the role stamp is stale, and the role is not refreshed", async () => {
    mocks.prisma.user.findUnique.mockResolvedValue({
      sessionsValidFrom: new Date(T0 + 60_000),
      role: "BRAND",
      adminRole: "SUPER_ADMIN",
      adminCapabilities: [],
      orgType: "BRAND",
      brandName: null,
      isCoachingAccount: false,
      showNotificationBell: true,
      isCreatorEnabled: false,
    });
    const token = (await callJwt(
      liveToken({ roleCheckedAt: 0 }),
    )) as Record<string, unknown>;

    expect(token.revoked).toBe(true);
    expect(await callSession(token)).toBeNull();
    // Returned before the role refresh, exactly as before: no new claims, no
    // bumped stamp on a revoked token.
    expect(token.role).toBe("CREATOR");
    expect(token.adminRole).toBe("USER");
    expect(token.roleCheckedAt).toBe(0);
    expect(mocks.prisma.user.findUnique).toHaveBeenCalledTimes(1);
  });

  it("a role change (admin demotion) takes effect on the next request once the stamp is stale", async () => {
    mocks.prisma.user.findUnique.mockResolvedValue({
      sessionsValidFrom: null,
      role: "CREATOR",
      adminRole: "USER",
      adminCapabilities: [],
      orgType: "BRAND",
      brandName: null,
      isCoachingAccount: false,
      showNotificationBell: true,
      isCreatorEnabled: false,
    });
    const token = (await callJwt(
      liveToken({ adminRole: "SUPER_ADMIN", roleCheckedAt: 0 }),
    )) as Record<string, unknown>;

    expect(token.adminRole).toBe("USER");
    const session = await callSession(token);
    expect((session!.user as { adminRole?: string }).adminRole).toBe("USER");
    expect(mocks.prisma.user.findUnique).toHaveBeenCalledTimes(1);
  });

  it("a deleted user's stale token is stripped from the same one read", async () => {
    mocks.prisma.user.findUnique.mockResolvedValue(null);
    const token = (await callJwt(
      liveToken({ adminRole: "SUPER_ADMIN", roleCheckedAt: 0 }),
    )) as Record<string, unknown>;
    expect(token.revoked).toBeFalsy();
    expect(token.adminRole).toBe("USER");
    expect(token.role).toBe("CREATOR");
    expect(mocks.prisma.user.findUnique).toHaveBeenCalledTimes(1);
  });

  it("a failed read fails open, keeps the snapshot, and re-checks the role on the very next request", async () => {
    mocks.prisma.user.findUnique.mockRejectedValueOnce(new Error("db down"));
    const first = (await callJwt(
      liveToken({ adminRole: "SUPER_ADMIN", roleCheckedAt: 0 }),
    )) as Record<string, unknown>;
    expect(first.revoked).toBeFalsy();
    expect(first.adminRole).toBe("SUPER_ADMIN");
    expect(first.roleCheckedAt).toBe(0);

    // Default row (beforeEach): adminRole USER. The next request applies it.
    const second = (await callJwt(first)) as Record<string, unknown>;
    expect(second.adminRole).toBe("USER");
    expect(second.roleCheckedAt as number).toBeGreaterThan(0);
    // 1 failed combined read + 1 narrow revocation fallback, then 1 combined.
    expect(mocks.prisma.user.findUnique).toHaveBeenCalledTimes(3);
  });
  it("a failed combined read falls back to the narrow revocation read, and revokes a token minted before a reset", async () => {
    // Deploy skew: a role column holds an enum value the deployed client
    // cannot decode, so the wide read throws on every request. The narrow
    // read must still revoke.
    mocks.prisma.user.findUnique
      .mockRejectedValueOnce(new Error("cannot decode enum"))
      .mockResolvedValueOnce({ sessionsValidFrom: new Date(T0 + 60_000) });
    const token = (await callJwt(
      liveToken({ roleCheckedAt: 0 }),
    )) as Record<string, unknown>;

    expect(token.revoked).toBe(true);
    expect(await callSession(token)).toBeNull();
    expect(mocks.prisma.user.findUnique).toHaveBeenCalledTimes(2);
    expect(userSelects()[1]).toEqual({ sessionsValidFrom: true });
  });

  it("a failed combined read with an older stamp keeps the token and leaves the role snapshot untouched", async () => {
    mocks.prisma.user.findUnique
      .mockRejectedValueOnce(new Error("cannot decode enum"))
      .mockResolvedValueOnce({ sessionsValidFrom: new Date(T0 - 60_000) });
    const token = (await callJwt(
      liveToken({ adminRole: "SUPER_ADMIN", roleCheckedAt: 0, revoked: true }),
    )) as Record<string, unknown>;

    expect(token.revoked).toBeUndefined();
    expect(token.role).toBe("CREATOR");
    expect(token.adminRole).toBe("SUPER_ADMIN");
    expect(token.roleCheckedAt).toBe(0);
    expect(mocks.prisma.user.findUnique).toHaveBeenCalledTimes(2);
  });

  it("both reads failing fails open, exactly as before", async () => {
    mocks.prisma.user.findUnique.mockRejectedValue(new Error("db down"));
    const token = (await callJwt(
      liveToken({ adminRole: "SUPER_ADMIN", roleCheckedAt: 0 }),
    )) as Record<string, unknown>;
    expect(token.revoked).toBeFalsy();
    expect(token.adminRole).toBe("SUPER_ADMIN");
    expect(token.roleCheckedAt).toBe(0);
    expect(await callSession(token)).not.toBeNull();
    expect(mocks.prisma.user.findUnique).toHaveBeenCalledTimes(2);
  });
});
