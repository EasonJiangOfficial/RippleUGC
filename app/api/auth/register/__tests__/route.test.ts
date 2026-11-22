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
// The trial credit grant (funds the 5 free videos) needs the credit tables; this
// suite's Prisma fake models only `user`. Its own behaviour is covered by
// __tests__/trial-credit-grant.test.ts.
vi.mock("@/lib/credits/trial-grant", () => ({
  grantTrialCredits: vi.fn().mockResolvedValue({ skipped: false, duplicate: false }),
}));

const shutdownMock = vi.hoisted(() => ({ isShutDown: vi.fn(async () => false) }));
vi.mock("@/lib/shutdown", async (orig) => ({
  ...(await orig<typeof import("@/lib/shutdown")>()),
  isShutDown: () => shutdownMock.isShutDown(),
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
    expect(await res.json()).toEqual({ message: "Verification code sent", plan: null });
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

describe("register — name input bounds (public-profile abuse surface)", () => {
  it("rejects an oversized name (81 chars) with 400 and NEVER writes", async () => {
    // `name` flows into the public /creators/[slug] <title>/meta/body — an
    // unbounded value is the abuse vector. Parse fails BEFORE any DB read.
    const res = await POST(req({ ...NEW_SIGNUP, name: "a".repeat(81) }));
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(typeof body.error).toBe("string"); // S1: human string …
    expect(body.fieldErrors).toHaveProperty("name"); // … structured map under its own key
    expect(mockPrisma.user.findUnique).not.toHaveBeenCalled();
    expect(mockPrisma.user.create).not.toHaveBeenCalled();
    expect(mockPrisma.user.update).not.toHaveBeenCalled();
  });

  it("rejects a name containing a control character (newline) with 400", async () => {
    const res = await POST(req({ ...NEW_SIGNUP, name: "Bad\nName" }));
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(typeof body.error).toBe("string"); // S1: human string …
    expect(body.fieldErrors).toHaveProperty("name"); // … structured map under its own key
    expect(mockPrisma.user.create).not.toHaveBeenCalled();
  });

  it("rejects a name containing a NUL byte with 400", async () => {
    // Build the NUL via fromCharCode so no literal control byte lives in source.
    const res = await POST(
      req({ ...NEW_SIGNUP, name: `Evil${String.fromCharCode(0)}Name` }),
    );
    expect(res.status).toBe(400);
    expect(mockPrisma.user.create).not.toHaveBeenCalled();
  });

  it("rejects an all-whitespace name (trims to empty) with 400", async () => {
    const res = await POST(req({ ...NEW_SIGNUP, name: "    " }));
    expect(res.status).toBe(400);
    expect(mockPrisma.user.create).not.toHaveBeenCalled();
  });

  it("accepts a valid 80-char name and trims surrounding whitespace", async () => {
    mockPrisma.user.findUnique.mockResolvedValue(null);
    const name = `  ${"a".repeat(80)}  `;
    const res = await POST(req({ ...NEW_SIGNUP, name }));
    expect(res.status).toBe(200);
    expect(mockPrisma.user.create).toHaveBeenCalledTimes(1);
    // The trimmed (not raw padded) name is what gets persisted.
    expect(mockPrisma.user.create.mock.calls[0][0].data.name).toBe(
      "a".repeat(80),
    );
  });

  it("accepts a request with NO name (name is optional)", async () => {
    mockPrisma.user.findUnique.mockResolvedValue(null);
    const { name: _omit, ...noName } = NEW_SIGNUP;
    const res = await POST(req(noName));
    expect(res.status).toBe(200);
    expect(mockPrisma.user.create).toHaveBeenCalledTimes(1);
  });
});

describe("register — shutdown mode", () => {
  it("503s with the shutdown message and creates nothing", async () => {
    shutdownMock.isShutDown.mockResolvedValueOnce(true);
    const res = await POST(req(NEW_SIGNUP));
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: "Ripple has shut down." });
    expect(mockPrisma.user.create).not.toHaveBeenCalled();
    expect(mockSendVerificationEmail).not.toHaveBeenCalled();
  });
});
