/**
 * Tests for the 2FA gate + rate-limit metering wired into NextAuth `authorize`
 * (lib/auth.ts).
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
 * Rate-limit metering (Bugbot fix) — `authorize` MUST count the per-email login
 * limiter EXACTLY once per genuine login:
 *   5. it PEEKS the credentials (countTowardRateLimit:false → one bcrypt, no
 *      slot spent up front),
 *   6. a DIRECT trusted-device login (no fresh 2fa-passed flag) consumes one
 *      slot here via countLoginAttempt (this is its password-submission point),
 *   7. a FULL 2FA login (fresh 2fa-passed flag present) does NOT count again —
 *      it already counted at /2fa/start,
 *   8. an over-limit peek denies WITHOUT recording an extra slot.
 *
 * Mocks verifyCredentials/countLoginAttempt, passesTwoFactorGate +
 * deviceIdFromHeaders, and hasPassedFlag so we test the wiring + metering
 * decision, not the underlying checks (those have their own suites).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

process.env.NEXTAUTH_SECRET = "test-secret-auth-gate";
process.env.GOOGLE_CLIENT_ID = "gid";
process.env.GOOGLE_CLIENT_SECRET = "gsecret";

const mockVerifyCredentials = vi.hoisted(() => vi.fn());
const mockCountLoginAttempt = vi.hoisted(() => vi.fn());
const mockPassesGate = vi.hoisted(() => vi.fn());
const mockDeviceIdFromHeaders = vi.hoisted(() => vi.fn());
const mockHasPassedFlag = vi.hoisted(() => vi.fn());

vi.mock("@/lib/auth/credentials", () => ({
  verifyCredentials: (...a: unknown[]) => mockVerifyCredentials(...a),
  countLoginAttempt: (...a: unknown[]) => mockCountLoginAttempt(...a),
}));
vi.mock("@/lib/auth/authorize-gate", () => ({
  passesTwoFactorGate: (...a: unknown[]) => mockPassesGate(...a),
  deviceIdFromHeaders: (...a: unknown[]) => mockDeviceIdFromHeaders(...a),
}));
vi.mock("@/lib/auth/two-factor-store", () => ({
  hasPassedFlag: (...a: unknown[]) => mockHasPassedFlag(...a),
}));
// Prisma + alerts are imported by lib/auth.ts but not exercised here.
vi.mock("@/lib/prisma", () => ({ prisma: {} }));
vi.mock("@/lib/alerts/record", () => ({ recordAlert: vi.fn() }));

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
  mockCountLoginAttempt.mockResolvedValue(true);
  mockPassesGate.mockResolvedValue(true);
  // Default: a valid device cookie, but NO fresh 2fa-passed flag — i.e. the
  // direct trusted-device path (which must count here).
  mockDeviceIdFromHeaders.mockResolvedValue("dev-raw");
  mockHasPassedFlag.mockResolvedValue(false);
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

  it("denies a missing-credentials call (verifyCredentials returns invalid)", async () => {
    mockVerifyCredentials.mockResolvedValue({ ok: false, reason: "invalid" });
    expect(await authorize(undefined)).toBeNull();
  });
});

describe("authorizeCredentials — rate-limit metering (Bugbot fix)", () => {
  function authorize(creds: typeof CREDS | undefined = CREDS, req = REQ) {
    return authorizeCredentials(creds, req);
  }

  it("PEEKS the credentials (countTowardRateLimit:false), never consumes in verifyCredentials", async () => {
    await authorize();
    expect(mockVerifyCredentials).toHaveBeenCalledWith(
      CREDS.email,
      CREDS.password,
      { countTowardRateLimit: false },
    );
  });

  it("DIRECT trusted-device login (no 2fa-passed flag) consumes EXACTLY one slot here", async () => {
    mockHasPassedFlag.mockResolvedValue(false);
    const user = await authorize();
    expect(user).toMatchObject({ id: "u1" });
    // Counted exactly once, under this login's email.
    expect(mockCountLoginAttempt).toHaveBeenCalledTimes(1);
    expect(mockCountLoginAttempt).toHaveBeenCalledWith(CREDS.email);
  });

  it("FULL 2FA login (fresh 2fa-passed flag present) does NOT count again (start already counted)", async () => {
    mockHasPassedFlag.mockResolvedValue(true);
    const user = await authorize();
    expect(user).toMatchObject({ id: "u1" });
    // The funnel already metered at /2fa/start — authorize must not double-count.
    expect(mockCountLoginAttempt).not.toHaveBeenCalled();
  });

  it("checks the 2fa-passed flag for the resolved user + the cookie's deviceId", async () => {
    await authorize();
    expect(mockDeviceIdFromHeaders).toHaveBeenCalledWith(REQ.headers);
    expect(mockHasPassedFlag).toHaveBeenCalledWith("u1", "dev-raw");
  });

  it("an over-limit PEEK denies WITHOUT recording an extra slot", async () => {
    mockVerifyCredentials.mockResolvedValue({ ok: false, reason: "rate_limited" });
    expect(await authorize()).toBeNull();
    // Already over the limit → no further count, no gate consultation.
    expect(mockCountLoginAttempt).not.toHaveBeenCalled();
    expect(mockPassesGate).not.toHaveBeenCalled();
  });

  it("a direct login with an INVALID password still counts the attempt (meters spray), then denies", async () => {
    mockVerifyCredentials.mockResolvedValue({ ok: false, reason: "invalid" });
    expect(await authorize()).toBeNull();
    // No legit flag on an unresolved user → this attempt is metered once.
    expect(mockCountLoginAttempt).toHaveBeenCalledTimes(1);
    expect(mockPassesGate).not.toHaveBeenCalled();
  });

  it("does not double-count: exactly one countLoginAttempt on the direct path, zero on the funnel path", async () => {
    // Direct path → 1 count.
    await authorize();
    expect(mockCountLoginAttempt).toHaveBeenCalledTimes(1);

    // Funnel path → 0 additional counts.
    vi.clearAllMocks();
    mockVerifyCredentials.mockResolvedValue({ ok: true, user: VERIFIED_USER });
    mockPassesGate.mockResolvedValue(true);
    mockDeviceIdFromHeaders.mockResolvedValue("dev-raw");
    mockHasPassedFlag.mockResolvedValue(true);
    await authorize();
    expect(mockCountLoginAttempt).toHaveBeenCalledTimes(0);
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
