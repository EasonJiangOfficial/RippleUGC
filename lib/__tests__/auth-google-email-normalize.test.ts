/**
 * Tests for the Google OAuth branch of the `signIn` callback (lib/auth.ts).
 *
 * Focus (#17): `profile.email` from Google is normalized (trim + lowercase)
 * BEFORE both the existing-user lookup and the new-user create. Register and
 * credentials login already canonicalize to lowercase (plain `String
 * @unique` column, not citext) — without this, a Google profile email that
 * comes back mixed-case (`Foo@Bar.COM`) would miss an existing lowercase row
 * entirely and spin up a second, disconnected User for the same real address.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

process.env.NEXTAUTH_SECRET = "test-secret-google-normalize";
process.env.GOOGLE_CLIENT_ID = "gid";
process.env.GOOGLE_CLIENT_SECRET = "gsecret";

const mocks = vi.hoisted(() => ({
  prisma: {
    user: { findUnique: vi.fn(), update: vi.fn(), create: vi.fn() },
    account: { create: vi.fn() },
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
// Real implementation (trim + lowercase) without pulling in outbox.ts's
// heavier transitive imports (usage metering, alert fingerprinting, etc).
vi.mock("@/lib/email/outbox", () => ({
  normaliseEmail: (email: string) => email.trim().toLowerCase(),
}));

const grantTrialCredits = vi.hoisted(() => vi.fn());
vi.mock("@/lib/credits", () => ({ grantTrialCredits }));

import { authOptions } from "@/lib/auth";

type SignInCallback = NonNullable<NonNullable<typeof authOptions.callbacks>["signIn"]>;
const signInCallback: SignInCallback = authOptions.callbacks!.signIn!;

async function callSignIn(profile: Record<string, unknown>) {
  const user: Record<string, unknown> = {};
  const result = await signInCallback({
    user,
    account: { provider: "google", type: "oauth", providerAccountId: "g-123" },
    profile,
  } as unknown as Parameters<SignInCallback>[0]);
  return { result, user };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.prisma.account.create.mockResolvedValue({});
  mocks.prisma.user.update.mockResolvedValue({});
  mocks.prisma.user.create.mockResolvedValue({
    id: "new-user-1",
    email: "foo@bar.com",
    name: "Foo",
    role: "CREATOR",
    adminRole: "USER",
    onboardingCompleted: false,
  });
});

describe("signIn (google) — email normalization (#17)", () => {
  it("looks up the existing user by the LOWERCASED profile email", async () => {
    mocks.prisma.user.findUnique.mockResolvedValue({
      id: "existing-1",
      email: "foo@bar.com",
      accounts: [{ provider: "google" }],
      role: "CREATOR",
      adminRole: "USER",
      onboardingCompleted: true,
    });

    const { result } = await callSignIn({ email: "Foo@Bar.COM", name: "Foo" });

    expect(result).toBe(true);
    expect(mocks.prisma.user.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({ where: { email: "foo@bar.com" } }),
    );
  });

  it("creates a NEW user with the lowercased email — never the raw mixed-case one", async () => {
    mocks.prisma.user.findUnique.mockResolvedValue(null);

    await callSignIn({ email: "Foo@Bar.COM", name: "Foo" });

    expect(mocks.prisma.user.create).toHaveBeenCalledTimes(1);
    const createArg = mocks.prisma.user.create.mock.calls[0][0] as {
      data: { email: string };
    };
    expect(createArg.data.email).toBe("foo@bar.com");
  });
});


describe("new Google creator Decide offer", () => {
  beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(new Date("2026-09-07T07:05:00.000Z")); });
  afterEach(() => vi.useRealTimers());
  it("offers new Google creators immediately after rollout, waiting for acceptance", async () => {
    mocks.prisma.user.findUnique.mockResolvedValue(null);
    const { result } = await callSignIn({ email: "new@example.com", name: "New" });
    expect(result).toBe(true);
    const data = mocks.prisma.user.create.mock.calls[0][0].data;
    expect(data.creatorTrialOfferAt).toEqual(new Date("2026-09-07T07:05:00.000Z"));
    expect(data.trialEndsAt).toBeNull();
    expect(data.plan).toBe("FREE");
    expect(grantTrialCredits).not.toHaveBeenCalled();
    expect(data.creatorTrialAcceptedAt).toBeUndefined();
    expect(data.creatorTrialCompletedAt).toBeUndefined();
  });
  it("never resets a returning Google creator's trial decisions", async () => {
    mocks.prisma.user.findUnique.mockResolvedValue({ id: "existing", role: "CREATOR", accounts: [{ provider: "google" }], name: "Existing" });
    await callSignIn({ email: "existing@example.com", name: "Existing" });
    const data = mocks.prisma.user.update.mock.calls[0][0].data;
    expect(grantTrialCredits).not.toHaveBeenCalled();
    expect(data.creatorTrialOfferAt).toBeUndefined();
    expect(data.creatorTrialAcceptedAt).toBeUndefined();
    expect(data.creatorTrialCompletedAt).toBeUndefined();
    expect(mocks.prisma.user.create).not.toHaveBeenCalled();
  });
});
