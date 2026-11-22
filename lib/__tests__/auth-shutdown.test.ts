import { beforeEach, describe, expect, it, vi } from "vitest";

process.env.NEXTAUTH_SECRET = "test-secret-shutdown";
process.env.GOOGLE_CLIENT_ID = "gid";
process.env.GOOGLE_CLIENT_SECRET = "gsecret";

const mocks = vi.hoisted(() => ({
  prisma: {
    user: { findUnique: vi.fn(), update: vi.fn(), create: vi.fn() },
    account: { create: vi.fn() },
    brandTeamMember: { findMany: vi.fn() },
    siteSettings: { findUnique: vi.fn() },
  },
  verifyCredentials: vi.fn(),
  passesTwoFactorGate: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));
vi.mock("@/lib/alerts/record", async () =>
  (await import("@/__tests__/helpers/alerts-record-mock")).alertsRecordMock({
    recordAlert: vi.fn(),
  }),
);
vi.mock("@/lib/auth/credentials", () => ({ verifyCredentials: mocks.verifyCredentials }));
vi.mock("@/lib/auth/authorize-gate", () => ({ passesTwoFactorGate: mocks.passesTwoFactorGate }));

import { authOptions, authorizeCredentials } from "@/lib/auth";
import { resetShutdownCache } from "@/lib/shutdown";

type Callbacks = NonNullable<typeof authOptions.callbacks>;
const signIn = authOptions.callbacks!.signIn! as Callbacks["signIn"] & ((a: unknown) => Promise<unknown>);
const jwt = authOptions.callbacks!.jwt! as (a: unknown) => Promise<Record<string, unknown>>;
const session = authOptions.callbacks!.session! as (a: unknown) => Promise<unknown>;

function verified(adminRole: string) {
  return {
    ok: true,
    user: {
      id: `${adminRole}-1`,
      email: "x@example.com",
      name: null,
      image: null,
      role: "CREATOR",
      adminRole,
      adminCapabilities: [],
      onboardingCompleted: true,
      orgType: "BRAND",
    },
  };
}

function liveToken(adminRole: string) {
  return { id: "u1", role: "CREATOR", adminRole, roleCheckedAt: Date.now(), authAt: 1 };
}

beforeEach(() => {
  vi.clearAllMocks();
  resetShutdownCache();
  mocks.prisma.siteSettings.findUnique.mockResolvedValue({ maintenanceMode: true });
  mocks.passesTwoFactorGate.mockResolvedValue(true);
  mocks.prisma.brandTeamMember.findMany.mockResolvedValue([]);
});

describe("sign-in while shut down", () => {
  it("credentials: a non-admin is refused before the 2FA gate", async () => {
    mocks.verifyCredentials.mockResolvedValue(verified("USER"));
    expect(await authorizeCredentials({ email: "x@example.com", password: "pw" }, undefined)).toBeNull();
    expect(mocks.passesTwoFactorGate).not.toHaveBeenCalled();
  });

  it("credentials: a full admin signs in", async () => {
    mocks.verifyCredentials.mockResolvedValue(verified("ADMIN"));
    expect(await authorizeCredentials({ email: "x@example.com", password: "pw" }, undefined)).toMatchObject({
      adminRole: "ADMIN",
    });
  });

  it("Google: a non-admin lands on /shutdown and nothing is linked or created", async () => {
    mocks.prisma.user.findUnique.mockResolvedValue({ id: "u1", adminRole: "USER", accounts: [] });
    const result = await signIn({
      user: { id: "g" },
      account: { provider: "google", type: "oauth", providerAccountId: "p" },
      profile: { email: "x@example.com" },
    });
    expect(result).toBe("/shutdown");
    expect(mocks.prisma.account.create).not.toHaveBeenCalled();
    expect(mocks.prisma.user.update).not.toHaveBeenCalled();
  });

  it("Google: a new account is not created", async () => {
    mocks.prisma.user.findUnique.mockResolvedValue(null);
    const result = await signIn({
      user: { id: "g" },
      account: { provider: "google", type: "oauth", providerAccountId: "p" },
      profile: { email: "new@example.com" },
    });
    expect(result).toBe("/shutdown");
    expect(mocks.prisma.user.create).not.toHaveBeenCalled();
  });

  it("Google: a full admin signs in", async () => {
    mocks.prisma.user.findUnique.mockResolvedValue({
      id: "a1",
      adminRole: "ADMIN",
      role: "CREATOR",
      adminCapabilities: [],
      onboardingCompleted: true,
      accounts: [{ provider: "google" }],
    });
    const result = await signIn({
      user: { id: "g" },
      account: { provider: "google", type: "oauth", providerAccountId: "p" },
      profile: { email: "admin@example.com" },
    });
    expect(result).toBe(true);
  });

  it("the callback refuses a non-admin from any other provider", async () => {
    expect(await signIn({ user: { id: "u", adminRole: "USER" }, account: { provider: "credentials" } })).toBe(false);
    expect(await signIn({ user: { id: "a", adminRole: "ADMIN" }, account: { provider: "credentials" } })).toBe(true);
  });

  it("signs in normally while Ripple runs", async () => {
    mocks.prisma.siteSettings.findUnique.mockResolvedValue({ maintenanceMode: false });
    mocks.verifyCredentials.mockResolvedValue(verified("USER"));
    expect(await authorizeCredentials({ email: "x@example.com", password: "pw" }, undefined)).not.toBeNull();
  });
});

describe("existing sessions while shut down", () => {
  it("a non-admin cookie yields no session, read from the row (not the token)", async () => {
    mocks.prisma.user.findUnique.mockResolvedValue({ sessionsValidFrom: null, adminRole: "USER" });
    // The token claims ADMIN; the row decides.
    const token = await jwt({ token: liveToken("ADMIN") });
    expect(token.shutDown).toBe(true);
    expect(mocks.prisma.user.findUnique.mock.calls[0][0]).toMatchObject({
      select: { sessionsValidFrom: true, adminRole: true },
    });
    expect(await session({ session: { user: {}, expires: "" }, token })).toBeNull();
  });

  it("a full admin keeps the session", async () => {
    mocks.prisma.user.findUnique.mockResolvedValue({ sessionsValidFrom: null, adminRole: "ADMIN" });
    const token = await jwt({ token: liveToken("ADMIN") });
    expect(token.shutDown).toBeUndefined();
    expect(await session({ session: { user: {}, expires: "" }, token })).toMatchObject({
      user: { id: "u1", adminRole: "ADMIN" },
    });
  });

  it("the role-refresh read (roleDue) applies the same rule", async () => {
    const stale = { ...liveToken("ADMIN"), roleCheckedAt: 0 };
    const row = (adminRole: string) => ({
      sessionsValidFrom: null,
      role: "CREATOR",
      adminRole,
      adminCapabilities: [],
      orgType: "BRAND",
      brandName: null,
      isCoachingAccount: false,
      showNotificationBell: true,
      isCreatorEnabled: true,
    });
    mocks.prisma.user.findUnique.mockResolvedValue(row("ADMIN"));
    expect((await jwt({ token: { ...stale } })).shutDown).toBeUndefined();
    mocks.prisma.user.findUnique.mockResolvedValue(row("USER"));
    expect((await jwt({ token: { ...stale } })).shutDown).toBe(true);
  });

  it("an unreadable row falls back to the token's role, not open", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    mocks.prisma.user.findUnique.mockRejectedValue(new Error("db down"));
    expect((await jwt({ token: liveToken("USER") })).shutDown).toBe(true);
    expect((await jwt({ token: liveToken("ADMIN") })).shutDown).toBeUndefined();
  });

  it("a deleted user's cookie is shut out too", async () => {
    mocks.prisma.user.findUnique.mockResolvedValue(null);
    expect((await jwt({ token: liveToken("ADMIN") })).shutDown).toBe(true);
  });

  it("while Ripple runs the per-request read stays narrow", async () => {
    mocks.prisma.siteSettings.findUnique.mockResolvedValue({ maintenanceMode: false });
    mocks.prisma.user.findUnique.mockResolvedValue({ sessionsValidFrom: null });
    const token = await jwt({ token: liveToken("USER") });
    expect(token.shutDown).toBeUndefined();
    expect(mocks.prisma.user.findUnique.mock.calls[0][0]).toMatchObject({
      select: { sessionsValidFrom: true },
    });
    expect(mocks.prisma.user.findUnique.mock.calls[0][0].select).not.toHaveProperty("adminRole");
  });
});
