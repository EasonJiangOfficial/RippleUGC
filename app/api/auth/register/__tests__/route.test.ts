/**
 * Integration tests for POST /api/auth/register — the creator-signup boundary
 * that the dual-account bridge (feature #60, Phase 2) hangs off.
 *
 * These tests pin the two properties the bridge DEPENDS ON and must never let
 * regress (both are binding owner directives):
 *
 *  1. 409 SEMANTICS PRESERVED — an existing VERIFIED email still returns 409 and
 *     the route NEVER auto-creates, auto-updates, or auto-enables anything on the
 *     signup POST. The bridge is a client-side guide layered on TOP of this 409;
 *     it must not have loosened the route.
 *
 *  2. UNIFORM ANTI-ENUMERATION — the 409 response is IDENTICAL regardless of the
 *     existing account's role (BRAND / CREATOR / community) or whether a creator
 *     account is already enabled. The body is exactly `{ error: "Email already
 *     registered" }` and carries NO role / plan / orgType / isCreatorEnabled
 *     field, so an unauthenticated caller learns only "a verified account exists"
 *     (the directive-frozen fact) and nothing more. (A NON-verified existing row
 *     is the re-register path — 200, not 409 — documented here too.)
 *
 * Mocks prisma, rate-limit, bcrypt, the verification email, and referral attrib.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const mockPrisma = vi.hoisted(() => ({
  user: { findUnique: vi.fn(), create: vi.fn(), update: vi.fn() },
}));
const mockCheckRateLimit = vi.hoisted(() => vi.fn());
const mockSendVerificationEmail = vi.hoisted(() => vi.fn());

vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));
vi.mock("@/lib/rate-limit", () => ({
  checkRateLimit: (...a: unknown[]) => mockCheckRateLimit(...a),
  getClientIp: (req: Request) => req.headers.get("x-real-ip") ?? "unknown",
}));
vi.mock("bcryptjs", () => ({
  default: { hash: vi.fn().mockResolvedValue("hashed-pw") },
}));
vi.mock("@/lib/notifications", () => ({
  sendVerificationEmail: (...a: unknown[]) => mockSendVerificationEmail(...a),
}));
vi.mock("@/lib/referral/attribution", () => ({
  attributeSignup: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@/lib/referral/cookie", () => ({
  hashIp: () => "hashed-ip",
  readReferralCodeFromRequest: () => null,
}));

import { POST } from "@/app/api/auth/register/route";

function req(body: Record<string, unknown>, ip = "9.9.9.9") {
  return new NextRequest("http://localhost/api/auth/register", {
    method: "POST",
    headers: { "content-type": "application/json", "x-real-ip": ip },
    body: JSON.stringify(body),
  });
}

const NEW_SIGNUP = {
  email: "person@example.com",
  password: "password123",
  name: "Person",
};

beforeEach(() => {
  vi.clearAllMocks();
  mockCheckRateLimit.mockResolvedValue({ allowed: true });
  mockPrisma.user.create.mockResolvedValue({ id: "new-user-1" });
  mockPrisma.user.update.mockResolvedValue({ id: "existing-user-1" });
  mockSendVerificationEmail.mockResolvedValue(undefined);
});

describe("register — 409 semantics preserved (existing VERIFIED email)", () => {
  it("returns 409 and NEVER creates/updates/enables anything (no auto-enable on POST)", async () => {
    mockPrisma.user.findUnique.mockResolvedValue({
      id: "existing-user-1",
      email: "person@example.com",
      emailVerified: new Date(),
      role: "BRAND",
      isCreatorEnabled: false,
    });

    const res = await POST(req(NEW_SIGNUP));
    expect(res.status).toBe(409);
    // The signup POST must be a pure read on the 409 path — no write of any
    // kind, so it can never flip a flag or provision anything by email alone.
    expect(mockPrisma.user.create).not.toHaveBeenCalled();
    expect(mockPrisma.user.update).not.toHaveBeenCalled();
    expect(mockSendVerificationEmail).not.toHaveBeenCalled();
  });
});

describe("register — UNIFORM anti-enumeration on the 409", () => {
  const roleFixtures: Array<[string, Record<string, unknown>]> = [
    ["a BRAND owner", { role: "BRAND", isCreatorEnabled: false }],
    ["a creator-ENABLED brand owner", { role: "BRAND", isCreatorEnabled: true }],
    ["a classic CREATOR", { role: "CREATOR", isCreatorEnabled: false }],
    ["a community owner", { role: "BRAND", orgType: "COMMUNITY", isCreatorEnabled: false }],
  ];

  for (const [label, extra] of roleFixtures) {
    it(`409 body is identical for ${label} — reveals no role / enabled state`, async () => {
      mockPrisma.user.findUnique.mockResolvedValue({
        id: "existing-user-1",
        email: "person@example.com",
        emailVerified: new Date(),
        ...extra,
      });

      const res = await POST(req(NEW_SIGNUP));
      expect(res.status).toBe(409);
      const body = await res.json();
      // EXACT shape — no leak of role / orgType / plan / isCreatorEnabled.
      expect(body).toEqual({ error: "Email already registered" });
      expect(Object.keys(body)).toEqual(["error"]);
    });
  }
});

describe("register — the non-409 branches (context for the bridge)", () => {
  it("a brand-new email → 200 and creates the account (verify step)", async () => {
    mockPrisma.user.findUnique.mockResolvedValue(null);
    const res = await POST(req(NEW_SIGNUP));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ message: "Verification code sent" });
    expect(mockPrisma.user.create).toHaveBeenCalledTimes(1);
  });

  it("an UNVERIFIED existing row → 200 re-register (update, NOT a 409)", async () => {
    mockPrisma.user.findUnique.mockResolvedValue({
      id: "existing-user-1",
      email: "person@example.com",
      emailVerified: null,
      role: "BRAND",
    });
    const res = await POST(req(NEW_SIGNUP));
    expect(res.status).toBe(200);
    expect(mockPrisma.user.update).toHaveBeenCalledTimes(1);
    expect(mockPrisma.user.create).not.toHaveBeenCalled();
  });
});
