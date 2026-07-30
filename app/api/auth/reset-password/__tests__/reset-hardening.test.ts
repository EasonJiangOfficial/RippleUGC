/**
 * Task #121 — password-reset hardening.
 *
 * Two reported defects, both covered here at the route boundary:
 *
 *  DEFECT 1 — completing a reset revoked NOTHING. This app runs
 *  `session: { strategy: "jwt" }` with NO adapter (lib/auth.ts), so there are
 *  no session rows to delete: the only possible fix is a server-side
 *  invalidation stamp (`User.sessionsValidFrom`) that the jwt/session callback
 *  compares against. These tests assert the reset STAMPS it, and additionally
 *  drops the durable "remember me" artifact (TrustedDevice rows, which let a
 *  device skip the emailed 2FA code) BEFORE re-trusting the resetter's own
 *  browser.
 *
 *  DEFECT 2 — the 6-digit code (randomInt(100000, 1000000) ⇒ 900,000
 *  possibilities, ~19.8 bits) had NO attempt cap. These tests assert failed
 *  attempts are counted server-side, that exceeding the cap INVALIDATES the
 *  code (not merely delays), that requesting a fresh code does not hand the
 *  attacker a fresh budget, and that no failure mode is distinguishable from
 *  any other (no account / code / cap enumeration).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const mockPrisma = vi.hoisted(() => ({
  user: { findUnique: vi.fn(), update: vi.fn(), updateMany: vi.fn() },
  trustedDevice: { deleteMany: vi.fn() },
}));
const mockCheckRateLimit = vi.hoisted(() => vi.fn());
const mockEstablish = vi.hoisted(() => vi.fn());
const mockSendResetEmail = vi.hoisted(() => vi.fn());

vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));
vi.mock("@/lib/rate-limit", () => ({
  checkRateLimit: (...a: unknown[]) => mockCheckRateLimit(...a),
  getClientIp: (req: Request) => req.headers.get("x-real-ip") ?? "unknown",
}));
vi.mock("bcryptjs", () => ({
  default: { hash: vi.fn().mockResolvedValue("new-hash") },
}));
vi.mock("@/lib/auth/establish-device", () => ({
  establishTrustedDeviceForUser: (...a: unknown[]) => mockEstablish(...a),
}));
vi.mock("@/lib/notifications", () => ({
  sendPasswordResetEmail: (...a: unknown[]) => mockSendResetEmail(...a),
}));

import { POST } from "@/app/api/auth/reset-password/route";
import { POST as FORGOT_POST } from "@/app/api/auth/forgot-password/route";

/** Must match MAX_RESET_CODE_ATTEMPTS in lib/auth/reset-code-policy.ts. */
const CAP = 10;

function req(body: Record<string, unknown>, ip = "5.6.7.8") {
  return new NextRequest("http://localhost/api/auth/reset-password", {
    method: "POST",
    headers: { "content-type": "application/json", "x-real-ip": ip },
    body: JSON.stringify(body),
  });
}

function forgotReq(body: Record<string, unknown>, ip = "5.6.7.8") {
  return new NextRequest("http://localhost/api/auth/forgot-password", {
    method: "POST",
    headers: { "content-type": "application/json", "x-real-ip": ip },
    body: JSON.stringify(body),
  });
}

const PENDING_USER = {
  id: "u9",
  email: "user@example.com",
  passwordResetCode: "654321",
  passwordResetExpiry: new Date(Date.now() + 10 * 60 * 1000),
  passwordResetAttempts: 0,
  passwordResetLockedUntil: null,
  emailVerified: true,
};

const GOOD = {
  email: "user@example.com",
  code: "654321",
  newPassword: "newpass123",
};
const WRONG = { ...GOOD, code: "000000" };

beforeEach(() => {
  vi.clearAllMocks();
  mockCheckRateLimit.mockResolvedValue({ allowed: true });
  mockPrisma.user.findUnique.mockResolvedValue(PENDING_USER);
  mockPrisma.user.updateMany.mockResolvedValue({ count: 1 });
  mockPrisma.user.update.mockResolvedValue({ passwordResetAttempts: 1 });
  mockPrisma.trustedDevice.deleteMany.mockResolvedValue({ count: 0 });
  mockEstablish.mockResolvedValue(undefined);
  mockSendResetEmail.mockResolvedValue(undefined);
});

// ── DEFECT 1: a completed reset must revoke what the attacker already holds ──
describe("reset-password revokes pre-existing sessions (defect 1)", () => {
  it("stamps sessionsValidFrom so every JWT minted before the reset is dead", async () => {
    const before = Date.now();
    const res = await POST(req(GOOD));
    expect(res.status).toBe(200);

    // Non-vacuous: read the REAL data payload handed to Prisma, not a matcher
    // that would pass against an empty object.
    const call = mockPrisma.user.updateMany.mock.calls[0][0];
    expect(call.data.sessionsValidFrom).toBeInstanceOf(Date);
    expect((call.data.sessionsValidFrom as Date).getTime()).toBeGreaterThanOrEqual(before);
    // Stamped in the SAME conditional update that consumes the code, so a
    // reset can never half-apply (password changed, sessions left alive).
    expect(call.data.passwordHash).toBe("new-hash");
    expect(call.where.passwordResetCode).toBe("654321");
  });

  it("drops the user's trusted devices, and does so BEFORE re-trusting this browser", async () => {
    const res = await POST(req(GOOD));
    expect(res.status).toBe(200);

    expect(mockPrisma.trustedDevice.deleteMany).toHaveBeenCalledTimes(1);
    // The where clause must actually scope to this user — the fake-prisma
    // harness would happily accept `{}` and wipe every device in the table.
    expect(mockPrisma.trustedDevice.deleteMany.mock.calls[0][0]).toEqual({
      where: { userId: "u9" },
    });

    // Ordering matters: revoke-then-establish. The reverse would delete the
    // row the legitimate resetter just earned and re-prompt them for a code.
    const deleteOrder = mockPrisma.trustedDevice.deleteMany.mock
      .invocationCallOrder[0];
    const establishOrder = mockEstablish.mock.invocationCallOrder[0];
    expect(deleteOrder).toBeLessThan(establishOrder);
  });

  it("does not revoke anything when the reset FAILS", async () => {
    const res = await POST(req(WRONG));
    expect(res.status).toBe(400);
    expect(mockPrisma.trustedDevice.deleteMany).not.toHaveBeenCalled();
    expect(mockPrisma.user.updateMany).not.toHaveBeenCalled();
  });
});

// ── DEFECT 2: the reset code needs a server-side attempt cap ─────────────────
describe("reset code attempt cap (defect 2)", () => {
  it("a wrong code increments the failed-attempt counter server-side", async () => {
    const res = await POST(req(WRONG));
    expect(res.status).toBe(400);

    const incrementCall = mockPrisma.user.update.mock.calls.find(
      (c) => c[0]?.data?.passwordResetAttempts?.increment !== undefined,
    );
    expect(incrementCall).toBeDefined();
    // Scoped to the right account, and an atomic increment (not a read-modify-
    // write, which two concurrent guesses would collapse into one).
    expect(incrementCall![0].where).toEqual({ id: "u9" });
    expect(incrementCall![0].data.passwordResetAttempts).toEqual({ increment: 1 });
  });

  it("a CORRECT code does not increment the counter", async () => {
    await POST(req(GOOD));
    const incrementCall = mockPrisma.user.update.mock.calls.find(
      (c) => c[0]?.data?.passwordResetAttempts?.increment !== undefined,
    );
    expect(incrementCall).toBeUndefined();
  });

  it("exceeding the cap INVALIDATES the code entirely (not merely delays)", async () => {
    // The increment that tips the account over the cap.
    mockPrisma.user.update.mockResolvedValue({ passwordResetAttempts: CAP });

    const res = await POST(req(WRONG));
    expect(res.status).toBe(400);

    const killCall = mockPrisma.user.update.mock.calls.find(
      (c) => c[0]?.data && "passwordResetCode" in c[0].data,
    );
    expect(killCall).toBeDefined();
    expect(killCall![0].where).toEqual({ id: "u9" });
    // The code is destroyed, so even the CORRECT value is now worthless.
    expect(killCall![0].data.passwordResetCode).toBeNull();
    expect(killCall![0].data.passwordResetExpiry).toBeNull();
    expect(killCall![0].data.passwordResetLockedUntil).toBeInstanceOf(Date);
  });

  it("under the cap, the code is NOT invalidated", async () => {
    mockPrisma.user.update.mockResolvedValue({ passwordResetAttempts: CAP - 1 });
    await POST(req(WRONG));
    const killCall = mockPrisma.user.update.mock.calls.find(
      (c) => c[0]?.data && "passwordResetCode" in c[0].data,
    );
    expect(killCall).toBeUndefined();
  });

  it("a locked account rejects even the CORRECT code", async () => {
    mockPrisma.user.findUnique.mockResolvedValue({
      ...PENDING_USER,
      passwordResetAttempts: CAP,
      passwordResetLockedUntil: new Date(Date.now() + 30 * 60 * 1000),
    });
    const res = await POST(req(GOOD));
    expect(res.status).toBe(400);
    expect(mockPrisma.user.updateMany).not.toHaveBeenCalled();
    expect(mockEstablish).not.toHaveBeenCalled();
  });

  it("requesting a NEW code does not hand the attacker a fresh budget", async () => {
    const res = await FORGOT_POST(forgotReq({ email: "user@example.com" }));
    expect(res.status).toBe(200);

    expect(mockPrisma.user.update).toHaveBeenCalledTimes(1);
    const data = mockPrisma.user.update.mock.calls[0][0].data;
    // Issuing a fresh code rotates the code, and NOTHING else. Zeroing the
    // counter here is exactly the bypass the cap has to survive.
    expect(data).not.toHaveProperty("passwordResetAttempts");
    expect(data).not.toHaveProperty("passwordResetLockedUntil");
  });

  it("forgot-password will not mint a new code while the account is locked", async () => {
    mockPrisma.user.findUnique.mockResolvedValue({
      ...PENDING_USER,
      passwordResetLockedUntil: new Date(Date.now() + 30 * 60 * 1000),
    });
    const res = await FORGOT_POST(forgotReq({ email: "user@example.com" }));
    // Same generic 200 as always — a lock must not become an enumeration oracle.
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      message: "If that email exists, a code was sent",
    });
    expect(mockPrisma.user.update).not.toHaveBeenCalled();
    expect(mockSendResetEmail).not.toHaveBeenCalled();
  });
});

// ── No failure mode may be distinguishable from any other ───────────────────
describe("reset-password failure responses are indistinguishable", () => {
  const cases: Record<string, () => void> = {
    "unknown account": () => mockPrisma.user.findUnique.mockResolvedValue(null),
    "account exists, no pending reset": () =>
      mockPrisma.user.findUnique.mockResolvedValue({
        ...PENDING_USER,
        passwordResetCode: null,
        passwordResetExpiry: null,
      }),
    "expired code": () =>
      mockPrisma.user.findUnique.mockResolvedValue({
        ...PENDING_USER,
        passwordResetExpiry: new Date(Date.now() - 1000),
      }),
    "wrong code": () => mockPrisma.user.findUnique.mockResolvedValue(PENDING_USER),
    "cap exceeded / locked": () =>
      mockPrisma.user.findUnique.mockResolvedValue({
        ...PENDING_USER,
        passwordResetAttempts: CAP,
        passwordResetLockedUntil: new Date(Date.now() + 30 * 60 * 1000),
      }),
    "email-verification code offered as a reset code (#15)": () =>
      mockPrisma.user.findUnique.mockResolvedValue({
        ...PENDING_USER,
        passwordResetCode: null,
        passwordResetExpiry: null,
        verificationCode: "000000",
      }),
  };

  it("every failure reason returns a byte-identical status and body", async () => {
    const seen: { label: string; status: number; body: unknown }[] = [];

    for (const [label, arrange] of Object.entries(cases)) {
      vi.clearAllMocks();
      mockCheckRateLimit.mockResolvedValue({ allowed: true });
      mockPrisma.user.updateMany.mockResolvedValue({ count: 1 });
      mockPrisma.user.update.mockResolvedValue({ passwordResetAttempts: 1 });
      mockPrisma.trustedDevice.deleteMany.mockResolvedValue({ count: 0 });
      arrange();

      // Always submit a WRONG code so the only variable is the account state.
      const res = await POST(req(WRONG));
      seen.push({ label, status: res.status, body: await res.json() });
    }

    const [first, ...rest] = seen;
    for (const s of rest) {
      expect(
        { status: s.status, body: s.body },
        `"${s.label}" is distinguishable from "${first.label}" — that is a user-enumeration oracle`,
      ).toEqual({ status: first.status, body: first.body });
    }
  });
});
