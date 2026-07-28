/**
 * Integration tests for POST /api/auth/forgot-password.
 *
 * Focus:
 *  - Email is canonicalized (trim + lowercase) at the SAME boundary as
 *    register, BEFORE the Prisma lookup (#17).
 *  - Reset codes land in passwordResetCode/passwordResetExpiry — NEVER in
 *    verificationCode/verificationExpiry — so email-verify and password-reset
 *    cannot silently invalidate or cross-accept each other (#15).
 *
 * Mocks prisma, rate-limit, and the password-reset email sender.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const mockPrisma = vi.hoisted(() => ({
  user: { findUnique: vi.fn(), update: vi.fn() },
}));
const mockCheckRateLimit = vi.hoisted(() => vi.fn());
const mockSendPasswordResetEmail = vi.hoisted(() => vi.fn());

vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));
vi.mock("@/lib/rate-limit", () => ({
  checkRateLimit: (...a: unknown[]) => mockCheckRateLimit(...a),
  getClientIp: (req: Request) => req.headers.get("x-real-ip") ?? "unknown",
}));
vi.mock("@/lib/notifications", () => ({
  sendPasswordResetEmail: (...a: unknown[]) => mockSendPasswordResetEmail(...a),
}));

import { POST } from "@/app/api/auth/forgot-password/route";

function req(body: Record<string, unknown>, ip = "4.5.6.7") {
  return new NextRequest("http://localhost/api/auth/forgot-password", {
    method: "POST",
    headers: { "content-type": "application/json", "x-real-ip": ip },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mockCheckRateLimit.mockResolvedValue({ allowed: true });
  mockPrisma.user.update.mockResolvedValue({ id: "u1" });
  mockSendPasswordResetEmail.mockResolvedValue(undefined);
});

describe("POST /api/auth/forgot-password — email canonicalization (#17)", () => {
  it("looks up a mixed-case/padded address by its lowercased, trimmed form", async () => {
    mockPrisma.user.findUnique.mockResolvedValue({
      id: "u1",
      email: "foo@bar.com",
      emailVerified: new Date(),
    });

    const res = await POST(req({ email: "  Foo@Bar.COM  " }));
    expect(res.status).toBe(200);

    expect(mockPrisma.user.findUnique).toHaveBeenCalledWith({
      where: { email: "foo@bar.com" },
    });
    // A verified row under the canonical email is found → a code IS sent.
    expect(mockSendPasswordResetEmail).toHaveBeenCalledTimes(1);
    expect(mockSendPasswordResetEmail.mock.calls[0][0]).toBe("foo@bar.com");
  });

  it("still returns the generic 200 for an unknown address (no enumeration)", async () => {
    mockPrisma.user.findUnique.mockResolvedValue(null);
    const res = await POST(req({ email: "Nobody@Example.COM" }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ message: "If that email exists, a code was sent" });
    expect(mockSendPasswordResetEmail).not.toHaveBeenCalled();
  });
});

describe("POST /api/auth/forgot-password — dedicated passwordReset columns (#15)", () => {
  it("writes passwordResetCode/Expiry and never touches verificationCode/Expiry", async () => {
    mockPrisma.user.findUnique.mockResolvedValue({
      id: "u1",
      email: "foo@bar.com",
      emailVerified: true,
      // Simulate an unrelated in-flight verify code — must not be overwritten.
      verificationCode: "111111",
      verificationExpiry: new Date(Date.now() + 10 * 60 * 1000),
    });

    const res = await POST(req({ email: "foo@bar.com" }));
    expect(res.status).toBe(200);

    expect(mockPrisma.user.update).toHaveBeenCalledTimes(1);
    const updateArg = mockPrisma.user.update.mock.calls[0][0];
    expect(updateArg.data.passwordResetCode).toMatch(/^\d{6}$/);
    expect(updateArg.data.passwordResetExpiry).toBeInstanceOf(Date);
    expect(updateArg.data).not.toHaveProperty("verificationCode");
    expect(updateArg.data).not.toHaveProperty("verificationExpiry");
  });
});
