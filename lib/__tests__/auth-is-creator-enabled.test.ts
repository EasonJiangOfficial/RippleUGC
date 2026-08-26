/**
 * Tests for the `isCreatorEnabled` JWT/session claim (lib/auth.ts) — the
 * dual-account opt-in. Unlike showNotificationBell (BRAND-only), this claim is
 * carried on EVERY session (default false) so the middleware wall + the client
 * switcher read one uniform boolean. Propagated at all three set-points:
 * sign-in, the ~5-min periodic re-check, and the `update` trigger; only strict
 * `true` unlocks — undefined/malformed reads as false (locked).
 *
 * Mirrors the harness in lib/__tests__/auth-show-notification-bell.test.ts.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

process.env.NEXTAUTH_SECRET = "test-secret-creator";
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

function callSession(token: Record<string, unknown>) {
  return sessionCallback({
    session: { user: {}, expires: "2099-01-01" },
    token,
  } as unknown as Parameters<SessionCallback>[0]);
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.prisma.brandTeamMember.findMany.mockResolvedValue([]);
});

describe("jwt callback — initial sign-in", () => {
  it("BRAND-role sign-in bakes in isCreatorEnabled=true from the DB row", async () => {
    mocks.prisma.user.findUnique.mockResolvedValue({
      brandName: "Axle",
      orgType: "BRAND",
      showNotificationBell: true,
      isCreatorEnabled: true,
    });
    const token = await callJwt({
      token: {},
      user: { id: "org-1", role: "BRAND" },
    });
    expect(token.isCreatorEnabled).toBe(true);
  });

  it("BRAND-role sign-in defaults to false when the row lacks the field", async () => {
    mocks.prisma.user.findUnique.mockResolvedValue({
      brandName: "Axle",
      orgType: "BRAND",
      showNotificationBell: true,
      isCreatorEnabled: undefined,
    });
    const token = await callJwt({
      token: {},
      user: { id: "org-1", role: "BRAND" },
    });
    expect(token.isCreatorEnabled).toBe(false);
  });

  it("a team-member (non-BRAND) sign-in bakes in the flag from their own row", async () => {
    mocks.prisma.user.findUnique.mockResolvedValue({
      isCoachingAccount: true,
      isCreatorEnabled: true,
    });
    mocks.prisma.brandTeamMember.findMany.mockResolvedValue([]);
    const token = await callJwt({
      token: {},
      user: { id: "editor-1", role: "CREATOR" },
    });
    expect(token.isCreatorEnabled).toBe(true);
  });

  it("a non-BRAND sign-in with a flagless row reads false (not stale-true)", async () => {
    mocks.prisma.user.findUnique.mockResolvedValue({
      isCoachingAccount: false,
      isCreatorEnabled: false,
    });
    const token = await callJwt({
      token: { isCreatorEnabled: true }, // stale claim from a prior enable
      user: { id: "creator-1", role: "CREATOR" },
    });
    expect(token.isCreatorEnabled).toBe(false);
  });
});

describe("jwt callback — periodic re-check (5-min refresh)", () => {
  it("refreshes isCreatorEnabled from the DB once the token is stale", async () => {
    mocks.prisma.user.findUnique.mockResolvedValue({
      role: "BRAND",
      adminRole: "USER",
      orgType: "BRAND",
      brandName: "Axle",
      isCoachingAccount: false,
      showNotificationBell: true,
      isCreatorEnabled: true, // DB now says enabled
    });
    const token = await callJwt({
      token: {
        id: "org-1",
        role: "BRAND",
        isCreatorEnabled: false, // stale
        roleCheckedAt: 0,
      },
    });
    expect(token.isCreatorEnabled).toBe(true);
  });

  it("re-locks on the periodic re-check when the DB flag was turned off", async () => {
    mocks.prisma.user.findUnique.mockResolvedValue({
      role: "BRAND",
      adminRole: "USER",
      orgType: "BRAND",
      brandName: "Axle",
      isCoachingAccount: false,
      showNotificationBell: true,
      isCreatorEnabled: false,
    });
    const token = await callJwt({
      token: {
        id: "org-1",
        role: "BRAND",
        isCreatorEnabled: true, // stale — DB now false
        roleCheckedAt: 0,
      },
    });
    expect(token.isCreatorEnabled).toBe(false);
  });

  it("strips the flag if the user row was deleted (privilege revoke)", async () => {
    mocks.prisma.user.findUnique.mockResolvedValue(null);
    const token = await callJwt({
      token: {
        id: "org-1",
        role: "BRAND",
        isCreatorEnabled: true,
        roleCheckedAt: 0,
      },
    });
    expect(token.isCreatorEnabled).toBe(false);
    expect(token.role).toBe("CREATOR");
  });

  it("does NOT refresh (leaves the claim) while the snapshot is fresh", async () => {
    const token = await callJwt({
      token: {
        id: "org-1",
        role: "BRAND",
        isCreatorEnabled: true,
        roleCheckedAt: Date.now(),
      },
    });
    expect(token.isCreatorEnabled).toBe(true);
    // Assert on the ROLE-refresh query specifically, not on "no query at all":
    // the jwt callback also runs an unconditional session-revocation read
    // (#121, select: { sessionsValidFrom: true }) on every validation, which is
    // deliberately NOT on this 5-minute cadence. This still fails if the role
    // re-check fires, which is what the test is actually about.
    const roleRefreshCalls = mocks.prisma.user.findUnique.mock.calls.filter(
      (c) => (c[0] as { select?: Record<string, unknown> })?.select?.role,
    );
    expect(roleRefreshCalls).toHaveLength(0);
  });
});

describe("jwt callback — `update` trigger (immediate refresh)", () => {
  it("reflects a freshly-enabled flag on an explicit session update", async () => {
    mocks.prisma.user.findUnique.mockResolvedValue({
      image: null,
      role: "BRAND",
      adminRole: "USER",
      onboardingCompleted: true,
      brandName: "Axle",
      orgType: "BRAND",
      isCoachingAccount: false,
      showNotificationBell: true,
      isCreatorEnabled: true,
    });
    const token = await callJwt({
      token: { id: "org-1", isCreatorEnabled: false },
      trigger: "update",
    });
    expect(token.isCreatorEnabled).toBe(true);
  });

  it("reflects a freshly-disabled flag on update", async () => {
    mocks.prisma.user.findUnique.mockResolvedValue({
      image: null,
      role: "BRAND",
      adminRole: "USER",
      onboardingCompleted: true,
      brandName: "Axle",
      orgType: "BRAND",
      isCoachingAccount: false,
      showNotificationBell: true,
      isCreatorEnabled: false,
    });
    const token = await callJwt({
      token: { id: "org-1", isCreatorEnabled: true },
      trigger: "update",
    });
    expect(token.isCreatorEnabled).toBe(false);
  });
});

describe("session callback — exposes the claim on session.user", () => {
  it("propagates isCreatorEnabled=true onto session.user", async () => {
    const session = await callSession({ id: "org-1", isCreatorEnabled: true });
    expect(
      (session.user as { isCreatorEnabled?: boolean }).isCreatorEnabled,
    ).toBe(true);
  });

  it("defaults to false when the token carries no claim (legacy token)", async () => {
    const session = await callSession({ id: "creator-1" });
    expect(
      (session.user as { isCreatorEnabled?: boolean }).isCreatorEnabled,
    ).toBe(false);
  });

  it("never coerces a non-boolean stray value into true (fail closed)", async () => {
    const session = await callSession({
      id: "org-1",
      isCreatorEnabled: "true" as unknown, // malformed token data
    });
    expect(
      (session.user as { isCreatorEnabled?: boolean }).isCreatorEnabled,
    ).toBe(false);
  });
});
