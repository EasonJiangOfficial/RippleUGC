/**
 * Integration tests for POST /api/auth/verify-email.
 *
 * Focus: the route proves email ownership (correct emailed code) and, only
 * AFTER marking the account verified, establishes this device's trust +
 * 2fa-passed state SERVER-SIDE (lib/auth/establish-device.ts) so the
 * post-registration auto sign-in is admitted by the credential 2FA gate WITHOUT
 * a redundant emailed code. There is no public password-only trust endpoint.
 *
 * Asserts:
 *  - correct code → 200, emailVerified set, establishTrustedDeviceForUser called
 *    with the user's id (the proven account).
 *  - establish is BEST-EFFORT: when it throws, verification still returns 200.
 *  - establish is NOT called on a failed proof (wrong/expired code, unknown
 *    user) — a bad code must never trust a device.
 *
 * Mocks prisma, rate-limit, and the establish-device helper.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const mockPrisma = vi.hoisted(() => ({
  user: { findUnique: vi.fn(), update: vi.fn(), updateMany: vi.fn() },
}));
const mockCheckRateLimit = vi.hoisted(() => vi.fn());
const mockEstablish = vi.hoisted(() => vi.fn());

vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));
vi.mock("@/lib/rate-limit", () => ({
  checkRateLimit: (...a: unknown[]) => mockCheckRateLimit(...a),
  getClientIp: (req: Request) => req.headers.get("x-real-ip") ?? "unknown",
}));
vi.mock("@/lib/auth/establish-device", () => ({
  establishTrustedDeviceForUser: (...a: unknown[]) => mockEstablish(...a),
}));

import { POST } from "@/app/api/auth/verify-email/route";

function req(body: Record<string, unknown>, ip = "1.2.3.4") {
  return new NextRequest("http://localhost/api/auth/verify-email", {
    method: "POST",
    headers: { "content-type": "application/json", "x-real-ip": ip },
    body: JSON.stringify(body),
  });
}

const PENDING_USER = {
  id: "u1",
  email: "user@example.com",
  verificationCode: "123456",
  verificationExpiry: new Date(Date.now() + 10 * 60 * 1000),
};

beforeEach(() => {
  vi.clearAllMocks();
  mockCheckRateLimit.mockResolvedValue({ allowed: true });
  mockPrisma.user.findUnique.mockResolvedValue(PENDING_USER);
  mockPrisma.user.updateMany.mockResolvedValue({ count: 1 });
  mockEstablish.mockResolvedValue(undefined);
});

describe("POST /api/auth/verify-email", () => {
  it("correct code → 200, marks verified, establishes device trust server-side", async () => {
    const res = await POST(req({ email: "user@example.com", code: "123456" }));
    expect(res.status).toBe(200);

    // Account marked verified via an atomic conditional update (still-present code).
    expect(mockPrisma.user.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          email: "user@example.com",
          verificationCode: expect.anything(),
        }),
        data: expect.objectContaining({ emailVerified: true }),
      }),
    );

    // Trust established for the proven account, with the request IP.
    expect(mockEstablish).toHaveBeenCalledTimes(1);
    const [userId, , , ip] = mockEstablish.mock.calls[0];
    expect(userId).toBe("u1");
    expect(ip).toBe("1.2.3.4");
  });

  it("still returns 200 when establishing trust throws (best-effort)", async () => {
    mockEstablish.mockRejectedValue(new Error("redis down"));
    const res = await POST(req({ email: "user@example.com", code: "123456" }));
    expect(res.status).toBe(200);
  });

  it("wrong code → 400, does NOT establish device trust", async () => {
    const res = await POST(req({ email: "user@example.com", code: "000000" }));
    expect(res.status).toBe(400);
    expect(mockEstablish).not.toHaveBeenCalled();
    expect(mockPrisma.user.updateMany).not.toHaveBeenCalled();
  });

  it("no pending verification → 400, no trust", async () => {
    mockPrisma.user.findUnique.mockResolvedValue(null);
    const res = await POST(req({ email: "nobody@example.com", code: "123456" }));
    expect(res.status).toBe(400);
    expect(mockEstablish).not.toHaveBeenCalled();
  });

  it("expired code → 400, no trust", async () => {
    mockPrisma.user.findUnique.mockResolvedValue({
      ...PENDING_USER,
      verificationExpiry: new Date(Date.now() - 1000),
    });
    const res = await POST(req({ email: "user@example.com", code: "123456" }));
    expect(res.status).toBe(400);
    expect(mockEstablish).not.toHaveBeenCalled();
  });

  it("canonicalizes a mixed-case/padded email before the lookup (#17)", async () => {
    const res = await POST(req({ email: "  User@Example.COM ", code: "123456" }));
    expect(res.status).toBe(200);

    expect(mockPrisma.user.findUnique).toHaveBeenCalledWith({
      where: { email: "user@example.com" },
    });
    expect(mockPrisma.user.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ email: "user@example.com" }),
      }),
    );
  });
});
