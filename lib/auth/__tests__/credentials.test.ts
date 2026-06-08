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

import { verifyCredentials, countLoginAttempt } from "@/lib/auth/credentials";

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
  mockPeekRateLimit.mockResolvedValue({ allowed: true });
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

describe("verifyCredentials rate-limit metering (countTowardRateLimit)", () => {
  it("CONSUMES a slot by default (checkRateLimit, never peek)", async () => {
    const res = await verifyCredentials("user@example.com", "pw");
    expect(res.ok).toBe(true);
    expect(mockCheckRateLimit).toHaveBeenCalledTimes(1);
    expect(mockPeekRateLimit).not.toHaveBeenCalled();
  });

  it("CONSUMES a slot when countTowardRateLimit:true (explicit)", async () => {
    await verifyCredentials("user@example.com", "pw", {
      countTowardRateLimit: true,
    });
    expect(mockCheckRateLimit).toHaveBeenCalledTimes(1);
    expect(mockPeekRateLimit).not.toHaveBeenCalled();
  });

  it("PEEKS (does not consume) when countTowardRateLimit:false", async () => {
    const res = await verifyCredentials("user@example.com", "pw", {
      countTowardRateLimit: false,
    });
    expect(res.ok).toBe(true);
    // Peeked, never recorded a slot.
    expect(mockPeekRateLimit).toHaveBeenCalledTimes(1);
    expect(mockCheckRateLimit).not.toHaveBeenCalled();
    // Still ran the full password check (bcrypt) — a peek is not a shortcut.
    expect(mockBcryptCompare).toHaveBeenCalledTimes(1);
  });

  it("still returns rate_limited on a PEEK when the bucket is already full", async () => {
    mockPeekRateLimit.mockResolvedValue({ allowed: false });
    const res = await verifyCredentials("user@example.com", "pw", {
      countTowardRateLimit: false,
    });
    expect(res).toEqual({ ok: false, reason: "rate_limited" });
    // An over-limit peek short-circuits before bcrypt, same as a consume.
    expect(mockBcryptCompare).not.toHaveBeenCalled();
    expect(mockCheckRateLimit).not.toHaveBeenCalled();
  });

  it("the peek path uses the SAME login key + failClosed config as the consume path", async () => {
    await verifyCredentials("  User@Example.COM ", "pw", {
      countTowardRateLimit: false,
    });
    expect(mockPeekRateLimit).toHaveBeenCalledWith(
      "login:user@example.com",
      expect.objectContaining({ maxRequests: 10, windowSec: 900, failClosed: true }),
    );
  });
});

describe("countLoginAttempt", () => {
  it("consumes exactly one slot under the canonical login key + config", async () => {
    const allowed = await countLoginAttempt("  User@Example.COM ");
    expect(allowed).toBe(true);
    expect(mockCheckRateLimit).toHaveBeenCalledTimes(1);
    expect(mockCheckRateLimit).toHaveBeenCalledWith(
      "login:user@example.com",
      expect.objectContaining({ maxRequests: 10, windowSec: 900, failClosed: true }),
    );
    // It never peeks — it is the consuming counterpart.
    expect(mockPeekRateLimit).not.toHaveBeenCalled();
  });

  it("returns false (and still records) when the limiter is now over the cap", async () => {
    mockCheckRateLimit.mockResolvedValue({ allowed: false });
    expect(await countLoginAttempt("user@example.com")).toBe(false);
  });

  it("is a no-op for a missing email (no slot spent)", async () => {
    expect(await countLoginAttempt(undefined)).toBe(true);
    expect(mockCheckRateLimit).not.toHaveBeenCalled();
  });
});
