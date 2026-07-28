/**
 * Integration tests for POST /api/auth/reset-password.
 *
 * Focus: the route validates the reset code (proving email ownership) and only
 * AFTER updating the password establishes this device's trust + 2fa-passed state
 * SERVER-SIDE (lib/auth/establish-device.ts), so the post-reset auto sign-in is
 * admitted by the credential 2FA gate WITHOUT a redundant emailed code. There is
 * no public password-only trust endpoint.
 *
 * Asserts:
 *  - valid code → 200, password updated, establishTrustedDeviceForUser called
 *    with the proven user's id + request IP.
 *  - establish is BEST-EFFORT: when it throws, the reset still returns 200.
 *  - establish is NOT called on a failed proof (wrong/expired code, no pending
 *    request) — a bad reset code must never trust a device.
 *
 * Mocks prisma, rate-limit, bcrypt, and the establish-device helper.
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
vi.mock("bcryptjs", () => ({
  default: { hash: vi.fn().mockResolvedValue("new-hash") },
}));
vi.mock("@/lib/auth/establish-device", () => ({
  establishTrustedDeviceForUser: (...a: unknown[]) => mockEstablish(...a),
}));

import { POST } from "@/app/api/auth/reset-password/route";

function req(body: Record<string, unknown>, ip = "5.6.7.8") {
  return new NextRequest("http://localhost/api/auth/reset-password", {
    method: "POST",
    headers: { "content-type": "application/json", "x-real-ip": ip },
    body: JSON.stringify(body),
  });
}

const PENDING_USER = {
  id: "u9",
  email: "user@example.com",
  verificationCode: "654321",
  verificationExpiry: new Date(Date.now() + 10 * 60 * 1000),
};

const GOOD = {
  email: "user@example.com",
  code: "654321",
  newPassword: "newpass123",
};

beforeEach(() => {
  vi.clearAllMocks();
  mockCheckRateLimit.mockResolvedValue({ allowed: true });
  mockPrisma.user.findUnique.mockResolvedValue(PENDING_USER);
  mockPrisma.user.updateMany.mockResolvedValue({ count: 1 });
  mockEstablish.mockResolvedValue(undefined);
});

describe("POST /api/auth/reset-password", () => {
  it("valid code → 200, updates password, establishes device trust server-side", async () => {
    const res = await POST(req(GOOD));
    expect(res.status).toBe(200);

    expect(mockPrisma.user.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          email: "user@example.com",
          verificationCode: expect.anything(),
        }),
        data: expect.objectContaining({
          passwordHash: "new-hash",
          verificationCode: null,
        }),
      }),
    );

    expect(mockEstablish).toHaveBeenCalledTimes(1);
    const [userId, , , ip] = mockEstablish.mock.calls[0];
    expect(userId).toBe("u9");
    expect(ip).toBe("5.6.7.8");
  });

  it("still returns 200 when establishing trust throws (best-effort)", async () => {
    mockEstablish.mockRejectedValue(new Error("redis down"));
    const res = await POST(req(GOOD));
    expect(res.status).toBe(200);
  });

  it("wrong code → 400, does NOT update password or establish trust", async () => {
    const res = await POST(req({ ...GOOD, code: "000000" }));
    expect(res.status).toBe(400);
    expect(mockPrisma.user.updateMany).not.toHaveBeenCalled();
    expect(mockEstablish).not.toHaveBeenCalled();
  });

  it("no pending reset → 400, no trust", async () => {
    mockPrisma.user.findUnique.mockResolvedValue(null);
    const res = await POST(req(GOOD));
    expect(res.status).toBe(400);
    expect(mockEstablish).not.toHaveBeenCalled();
  });

  it("expired code → 400, no trust", async () => {
    mockPrisma.user.findUnique.mockResolvedValue({
      ...PENDING_USER,
      verificationExpiry: new Date(Date.now() - 1000),
    });
    const res = await POST(req(GOOD));
    expect(res.status).toBe(400);
    expect(mockEstablish).not.toHaveBeenCalled();
  });

  it("canonicalizes a mixed-case/padded email before the lookup (#17)", async () => {
    const res = await POST(req({ ...GOOD, email: "  User@Example.COM " }));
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
