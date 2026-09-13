/**
 * Tests for lib/auth/credentials.ts — the shared verifyCredentials() used by
 * both NextAuth authorize and /api/auth/2fa/start.
 *
 * Mocks prisma, the rate limiter, and bcrypt.compare. Covers: good password,
 * bad password, unknown user, no passwordHash, unverified email, rate-limited,
 * missing fields, and email normalisation.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const mockPrisma = vi.hoisted(() => ({
  user: { findUnique: vi.fn() },
}));
const mockCheckRateLimit = vi.hoisted(() => vi.fn());
const mockPeekRateLimit = vi.hoisted(() => vi.fn());
const mockBcryptCompare = vi.hoisted(() => vi.fn());

vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));
vi.mock("@/lib/rate-limit", () => ({
  checkRateLimit: (...a: unknown[]) => mockCheckRateLimit(...a),
  peekRateLimit: (...a: unknown[]) => mockPeekRateLimit(...a),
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
  vi.stubEnv("DEV_LOGIN_RATE_LIMIT_MAX", undefined);
  vi.clearAllMocks();
  mockCheckRateLimit.mockResolvedValue({ allowed: true });
  mockPeekRateLimit.mockResolvedValue({ allowed: true });
  mockPrisma.user.findUnique.mockResolvedValue(USER);
  mockBcryptCompare.mockResolvedValue(true);
});
afterEach(() => vi.unstubAllEnvs());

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

  // ── countTowardRateLimit (the triple-count fix) ──────────────────────────────
  // A single real 2FA login funnels the SAME password through three calls
  // (/2fa/start → /2fa/verify → authorize). Only the first counts; the rest peek.
  describe("countTowardRateLimit", () => {
    it("CONSUMES a slot by default (the real attempt — /2fa/start path)", async () => {
      await verifyCredentials("user@example.com", "pw");
      expect(mockCheckRateLimit).toHaveBeenCalledTimes(1);
      expect(mockPeekRateLimit).not.toHaveBeenCalled();
    });

    it("CONSUMES when explicitly countTowardRateLimit:true", async () => {
      await verifyCredentials("user@example.com", "pw", {
        countTowardRateLimit: true,
      });
      expect(mockCheckRateLimit).toHaveBeenCalledTimes(1);
      expect(mockPeekRateLimit).not.toHaveBeenCalled();
    });

    it("PEEKS (non-consuming) when countTowardRateLimit:false (verify/authorize)", async () => {
      const res = await verifyCredentials("user@example.com", "pw", {
        countTowardRateLimit: false,
      });
      expect(res.ok).toBe(true);
      // Continuation calls must NOT add a new entry...
      expect(mockCheckRateLimit).not.toHaveBeenCalled();
      // ...but they DO peek the same per-email key (fail-closed) so a limit
      // already tripped by /2fa/start still blocks them.
      expect(mockPeekRateLimit).toHaveBeenCalledTimes(1);
      expect(mockPeekRateLimit).toHaveBeenCalledWith(
        "login:user@example.com",
        expect.objectContaining({ maxRequests: 10, failClosed: true }),
      );
    });

    it("a peek that reports rate_limited still blocks a continuation call", async () => {
      mockPeekRateLimit.mockResolvedValue({ allowed: false });
      const res = await verifyCredentials("user@example.com", "pw", {
        countTowardRateLimit: false,
      });
      expect(res).toEqual({ ok: false, reason: "rate_limited" });
      expect(mockBcryptCompare).not.toHaveBeenCalled();
    });

    it("one login of start+verify+authorize consumes exactly ONE slot", async () => {
      // Simulate the three calls of a single 2FA login: start counts, the other
      // two peek. Exactly one consuming call lands on the limiter.
      await verifyCredentials("user@example.com", "pw"); // /2fa/start (counts)
      await verifyCredentials("user@example.com", "pw", {
        countTowardRateLimit: false,
      }); // /2fa/verify (peek)
      await verifyCredentials("user@example.com", "pw", {
        countTowardRateLimit: false,
      }); // authorize (peek)
      expect(mockCheckRateLimit).toHaveBeenCalledTimes(1);
      expect(mockPeekRateLimit).toHaveBeenCalledTimes(2);
    });
  });
});
