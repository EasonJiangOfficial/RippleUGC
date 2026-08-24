/**
 * Tests for the `showNotificationBell` JWT/session claim (lib/auth.ts) —
 * propagated exactly like `orgType`: baked in at sign-in, refreshed on the
 * same ~5-min periodic re-check and on the `update` trigger, and only ever
 * set for a role=BRAND (org OWNER) session. Every other session carries no
 * claim at all (`undefined`), which lib/notification-bell-visibility.ts
 * treats as "show" — see that module's own tests for the render-side gate.
 *
 * Mirrors the harness in lib/__tests__/auth-signin-memberships.test.ts
 * (jwt callback invoked directly, prisma mocked underneath).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

process.env.NEXTAUTH_SECRET = "test-secret-bell";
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
  it("BRAND-role sign-in bakes in showNotificationBell=false from the DB row", async () => {
    mocks.prisma.user.findUnique.mockResolvedValue({
      brandName: "Axle",
      orgType: "BRAND",
      showNotificationBell: false,
    });

    const token = await callJwt({
      token: {},
      user: { id: "org-1", role: "BRAND" },
    });

    expect(token.showNotificationBell).toBe(false);
  });

  it("BRAND-role sign-in defaults to true when the DB row is missing the field", async () => {
    mocks.prisma.user.findUnique.mockResolvedValue({
      brandName: "Axle",
      orgType: "BRAND",
      showNotificationBell: undefined,
    });

    const token = await callJwt({
      token: {},
      user: { id: "org-1", role: "BRAND" },
    });

    expect(token.showNotificationBell).toBe(true);
  });

  it("a non-BRAND (creator / team member) sign-in carries NO claim, even if the token had a stale one", async () => {
    mocks.prisma.user.findUnique.mockResolvedValue({ isCoachingAccount: false });
    mocks.prisma.brandTeamMember.findMany.mockResolvedValue([]);

    const token = await callJwt({
      token: { showNotificationBell: false }, // stale claim from a role flip
      user: { id: "coach-1", role: "CREATOR" },
    });

    expect(token.showNotificationBell).toBeUndefined();
  });
});

describe("jwt callback — periodic re-check (5-min refresh)", () => {
  it("refreshes showNotificationBell from the DB once the token is stale", async () => {
    mocks.prisma.user.findUnique.mockResolvedValue({
      role: "BRAND",
      adminRole: "USER",
      orgType: "BRAND",
      brandName: "Axle",
      isCoachingAccount: false,
      showNotificationBell: false,
    });

    const token = await callJwt({
      token: {
        id: "org-1",
        role: "BRAND",
        showNotificationBell: true, // stale — DB now says false
        roleCheckedAt: 0, // definitely stale
      },
    });

    expect(token.showNotificationBell).toBe(false);
  });

  it("clears the claim on the periodic re-check if the role flipped away from BRAND", async () => {
    mocks.prisma.user.findUnique.mockResolvedValue({
      role: "CREATOR",
      adminRole: "USER",
      orgType: "BRAND",
      brandName: null,
      isCoachingAccount: false,
      showNotificationBell: false,
    });
    mocks.prisma.brandTeamMember.findMany.mockResolvedValue([]);

    const token = await callJwt({
      token: {
        id: "org-1",
        role: "BRAND",
        showNotificationBell: false,
        roleCheckedAt: 0,
      },
    });

    expect(token.showNotificationBell).toBeUndefined();
  });

  it("does NOT refresh (and does not overwrite) while the snapshot is still fresh", async () => {
    const token = await callJwt({
      token: {
        id: "org-1",
        role: "BRAND",
        showNotificationBell: false,
        roleCheckedAt: Date.now(), // fresh — no re-check
      },
    });

    expect(token.showNotificationBell).toBe(false);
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

describe("jwt callback — `update` trigger", () => {
  it("refreshes showNotificationBell on an explicit session update", async () => {
    mocks.prisma.user.findUnique.mockResolvedValue({
      image: null,
      role: "BRAND",
      adminRole: "USER",
      onboardingCompleted: true,
      brandName: "Axle",
      orgType: "BRAND",
      isCoachingAccount: false,
      showNotificationBell: false,
    });

    const token = await callJwt({
      token: { id: "org-1", showNotificationBell: true },
      trigger: "update",
    });

    expect(token.showNotificationBell).toBe(false);
  });

  it("clears the claim on `update` if the DB role is not BRAND", async () => {
    mocks.prisma.user.findUnique.mockResolvedValue({
      image: null,
      role: "CREATOR",
      adminRole: "USER",
      onboardingCompleted: true,
      brandName: null,
      orgType: "BRAND",
      isCoachingAccount: false,
      showNotificationBell: true,
    });
    mocks.prisma.brandTeamMember.findMany.mockResolvedValue([]);

    const token = await callJwt({
      token: { id: "u1", showNotificationBell: true },
      trigger: "update",
    });

    expect(token.showNotificationBell).toBeUndefined();
  });
});

describe("session callback — exposes the claim on session.user", () => {
  it("propagates showNotificationBell=false onto session.user", async () => {
    const session = await callSession({ id: "org-1", showNotificationBell: false });
    expect((session.user as { showNotificationBell?: boolean }).showNotificationBell).toBe(
      false,
    );
  });

  it("propagates showNotificationBell=true onto session.user", async () => {
    const session = await callSession({ id: "org-1", showNotificationBell: true });
    expect((session.user as { showNotificationBell?: boolean }).showNotificationBell).toBe(
      true,
    );
  });

  it("leaves showNotificationBell undefined when the token carries no claim (creator/admin)", async () => {
    const session = await callSession({ id: "creator-1" });
    expect(
      (session.user as { showNotificationBell?: boolean }).showNotificationBell,
    ).toBeUndefined();
  });

  it("does not coerce a non-boolean stray value into a boolean", async () => {
    const session = await callSession({
      id: "org-1",
      showNotificationBell: "false" as unknown, // malformed token data
    });
    expect(
      (session.user as { showNotificationBell?: boolean }).showNotificationBell,
    ).toBeUndefined();
  });
});
