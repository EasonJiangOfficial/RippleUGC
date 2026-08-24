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
