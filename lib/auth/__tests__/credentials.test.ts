/**
 * Tests for lib/auth/credentials.ts — the shared verifyCredentials() used by
 * both NextAuth authorize and /api/auth/2fa/start.
 *
 * Mocks prisma, the rate limiter, and bcrypt.compare. Covers: good password,
 * bad password, unknown user, no passwordHash, unverified email, rate-limited,
 * missing fields, and email normalisation.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const mockPrisma = vi.hoisted(() => ({
  user: { findUnique: vi.fn() },
}));
const mockCheckRateLimit = vi.hoisted(() => vi.fn());
const mockBcryptCompare = vi.hoisted(() => vi.fn());

vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));
vi.mock("@/lib/rate-limit", () => ({
  checkRateLimit: (...a: unknown[]) => mockCheckRateLimit(...a),
}));
vi.mock("bcryptjs", () => ({
  default: { compare: (...a: unknown[]) => mockBcryptCompare(...a) },
}));

import { verifyCredentials } from "@/lib/auth/credentials";

const USER = {
  id: "u1",
  email: "user@example.com",
  name: "User",
  image: null,
  passwordHash: "hash",
  emailVerified: true,
  role: "CREATOR",
  adminRole: "USER",
  onboardingCompleted: true,
  orgType: "BRAND",
};

beforeEach(() => {
  vi.clearAllMocks();
  mockCheckRateLimit.mockResolvedValue({ allowed: true });
  mockPrisma.user.findUnique.mockResolvedValue(USER);
  mockBcryptCompare.mockResolvedValue(true);
});

describe("verifyCredentials", () => {
  it("returns the user on a correct password", async () => {
    const res = await verifyCredentials("user@example.com", "pw");
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.user.id).toBe("u1");
      expect(res.user.role).toBe("CREATOR");
      expect(res.user.orgType).toBe("BRAND");
    }
  });

  it("rejects a wrong password as invalid", async () => {
    mockBcryptCompare.mockResolvedValue(false);
    const res = await verifyCredentials("user@example.com", "wrong");
    expect(res).toEqual({ ok: false, reason: "invalid" });
  });

  it("rejects an unknown user as invalid (no enumeration)", async () => {
    mockPrisma.user.findUnique.mockResolvedValue(null);
    const res = await verifyCredentials("nobody@example.com", "pw");
    expect(res).toEqual({ ok: false, reason: "invalid" });
  });

  it("rejects a user with no passwordHash (Google-only account)", async () => {
    mockPrisma.user.findUnique.mockResolvedValue({ ...USER, passwordHash: null });
    const res = await verifyCredentials("user@example.com", "pw");
    expect(res).toEqual({ ok: false, reason: "invalid" });
  });

  it("rejects an unverified email", async () => {
    mockPrisma.user.findUnique.mockResolvedValue({ ...USER, emailVerified: false });
    const res = await verifyCredentials("user@example.com", "pw");
    expect(res).toEqual({ ok: false, reason: "unverified" });
  });

  it("rejects when the rate limit is tripped (fail-closed)", async () => {
    mockCheckRateLimit.mockResolvedValue({ allowed: false });
    const res = await verifyCredentials("user@example.com", "pw");
    expect(res).toEqual({ ok: false, reason: "rate_limited" });
    // Never reaches bcrypt when rate-limited.
    expect(mockBcryptCompare).not.toHaveBeenCalled();
  });

  it("rejects missing email or password without hitting the DB", async () => {
    expect(await verifyCredentials("", "pw")).toEqual({ ok: false, reason: "invalid" });
    expect(await verifyCredentials("user@example.com", "")).toEqual({
      ok: false,
      reason: "invalid",
    });
    expect(mockPrisma.user.findUnique).not.toHaveBeenCalled();
  });

  it("normalises the email (trim + lowercase) before lookup + rate-limit key", async () => {
    await verifyCredentials("  User@Example.COM ", "pw");
    expect(mockPrisma.user.findUnique).toHaveBeenCalledWith({
      where: { email: "user@example.com" },
    });
    expect(mockCheckRateLimit).toHaveBeenCalledWith(
      "login:user@example.com",
      expect.objectContaining({ failClosed: true }),
    );
  });
});
