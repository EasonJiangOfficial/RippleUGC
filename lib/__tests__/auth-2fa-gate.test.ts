/**
 * Tests for the 2FA gate wired into NextAuth `authorize` (lib/auth.ts).
 *
 * The credential provider's `authorize` MUST:
 *   1. reject when the password check fails (verifyCredentials not ok),
 *   2. reject when the password is right but the device gate fails
 *      (untrusted device + no 2fa-passed flag) — so signIn("credentials")
 *      can't bypass the email-code step,
 *   3. return the user only when BOTH pass,
 *   4. NOT gate the Google provider (it has no authorize; its login flows
 *      through the signIn callback, which is not 2FA-gated).
 *
 * Mocks verifyCredentials + passesTwoFactorGate so we test the wiring, not the
 * underlying checks (those have their own suites).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

process.env.NEXTAUTH_SECRET = "test-secret-auth-gate";
process.env.GOOGLE_CLIENT_ID = "gid";
process.env.GOOGLE_CLIENT_SECRET = "gsecret";

const mockVerifyCredentials = vi.hoisted(() => vi.fn());
const mockPassesGate = vi.hoisted(() => vi.fn());

vi.mock("@/lib/auth/credentials", () => ({
  verifyCredentials: (...a: unknown[]) => mockVerifyCredentials(...a),
}));
vi.mock("@/lib/auth/authorize-gate", () => ({
  passesTwoFactorGate: (...a: unknown[]) => mockPassesGate(...a),
}));
// Prisma + alerts are imported by lib/auth.ts but not exercised here.
vi.mock("@/lib/prisma", () => ({ prisma: {} }));
vi.mock("@/lib/alerts/record", async () =>
  (await import("@/__tests__/helpers/alerts-record-mock")).alertsRecordMock({
    recordAlert: vi.fn(),
  }),
);

import { authOptions, authorizeCredentials } from "@/lib/auth";

const CREDS = { email: "user@example.com", password: "pw" };
const REQ = { headers: { cookie: "rc_device=tok", "x-real-ip": "1.2.3.4" } };
const VERIFIED_USER = {
  id: "u1",
  email: "user@example.com",
  name: "User",
  image: null,
  role: "CREATOR",
  adminRole: "USER",
  onboardingCompleted: true,
  orgType: "BRAND",
};

beforeEach(() => {
  vi.clearAllMocks();
  mockVerifyCredentials.mockResolvedValue({ ok: true, user: VERIFIED_USER });
  mockPassesGate.mockResolvedValue(true);
});

describe("authorizeCredentials — 2FA gate", () => {
  function authorize(creds: typeof CREDS | undefined = CREDS, req = REQ) {
    return authorizeCredentials(creds, req);
  }

  it("returns null when the password check fails", async () => {
    mockVerifyCredentials.mockResolvedValue({ ok: false, reason: "invalid" });
    expect(await authorize()).toBeNull();
    // Never even consults the device gate on a bad password.
    expect(mockPassesGate).not.toHaveBeenCalled();
  });

  it("returns null when the password is right but the device gate FAILS", async () => {
    mockPassesGate.mockResolvedValue(false);
    expect(await authorize()).toBeNull();
  });

  it("returns the user when password + device gate both pass", async () => {
    const user = await authorize();
    expect(user).toMatchObject({ id: "u1", role: "CREATOR" });
  });

  it("passes the request headers to the device gate (cookie + IP reach it)", async () => {
    await authorize();
    expect(mockPassesGate).toHaveBeenCalledWith("u1", REQ.headers);
  });

  it("does NOT consume a per-email login slot (continuation of /2fa/start)", async () => {
    // The triple-count fix: this signIn re-checks the same password the user
    // already submitted at /2fa/start (which counted it). authorize passes
    // countTowardRateLimit:false so one login isn't metered three times.
    await authorize();
    expect(mockVerifyCredentials).toHaveBeenCalledWith(
      CREDS.email,
      CREDS.password,
      expect.objectContaining({ countTowardRateLimit: false }),
    );
  });

  it("denies a missing-credentials call (verifyCredentials returns invalid)", async () => {
    mockVerifyCredentials.mockResolvedValue({ ok: false, reason: "invalid" });
    expect(await authorize(undefined)).toBeNull();
  });
});

describe("Google provider is NOT 2FA-gated", () => {
  it("only the credentials provider carries an authorize; google is oauth", () => {
    const google = authOptions.providers.find(
      (p) => (p as { id?: string }).id === "google",
    ) as { type?: string } | undefined;
    const credentials = authOptions.providers.find(
      (p) => (p as { id?: string }).id === "credentials",
    ) as { type?: string } | undefined;
    expect(google?.type).toBe("oauth");
    expect(credentials?.type).toBe("credentials");
  });
});
