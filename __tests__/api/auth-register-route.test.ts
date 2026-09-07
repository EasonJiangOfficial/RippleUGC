/**
 * Tests for POST /api/auth/register — handler-level integration test.
 *
 * Covers two pre-launch hardening fixes in app/api/auth/register/route.ts:
 *
 *   1. Email canonicalization on write — a mixed-case / padded address is
 *      lowercased + trimmed before the Prisma lookup AND the create/update +
 *      verification-email send, so case-variant duplicate User rows can no
 *      longer be created and the suppression/login lookups stay aligned.
 *
 *   2. Re-registration consistency — re-registering over an UNVERIFIED account
 *      fully re-applies role/plan/trial/brand fields (no role/plan desync),
 *      and — separately (#18) — the update NEVER rewrites passwordHash/name:
 *      an unverified row proves nothing about who is POSTing, so the stored
 *      hash must be left untouched (a mistyped password goes through
 *      forgot-password, which proves inbox control).
 *
 * The session is N/A (register is public). Rate-limit, Prisma, the
 * verification-email send, bcrypt and the Stripe trial constant are mocked so
 * the test is deterministic and needs no live DB / Redis / network.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

// ─── Mocks ──────────────────────────────────────────────────────────────────

const userFindUniqueMock = vi.fn();
const userCreateMock = vi.fn();
const userUpdateMock = vi.fn();
const checkRateLimitMock = vi.fn();
const sendVerificationEmailMock = vi.fn();

vi.mock("@/lib/prisma", () => ({
  prisma: {
    user: {
      findUnique: (args: unknown) => userFindUniqueMock(args),
      create: (args: unknown) => userCreateMock(args),
      update: (args: unknown) => userUpdateMock(args),
    },
  },
}));

vi.mock("@/lib/rate-limit", () => ({
  checkRateLimit: (...args: unknown[]) => checkRateLimitMock(...args),
  getClientIp: () => "203.0.113.7",
}));

vi.mock("@/lib/notifications", () => ({
  sendVerificationEmail: (...args: unknown[]) => sendVerificationEmailMock(...args),
}));

vi.mock("@/lib/stripe", () => ({
  TRIAL_DURATION_MS: 7 * 24 * 60 * 60 * 1000,
}));

// The trial credit grant (funds the 5 free videos) needs the credit tables; the
// Prisma mock above models only `user`. Its own behaviour is covered by
// app/api/auth/register/__tests__/trial-credit-grant.test.ts.
vi.mock("@/lib/credits/trial-grant", () => ({
  grantTrialCredits: vi.fn().mockResolvedValue({ skipped: false, duplicate: false }),
}));

// bcrypt.hash is async + CPU heavy; stub it to a deterministic value so the
// test is fast and we can assert the stored hash without a real KDF run.
vi.mock("bcryptjs", () => ({
  default: { hash: vi.fn(async () => "hashed-pw") },
}));

// Import AFTER mocks are wired so the route picks up the mocked modules.
import { POST } from "@/app/api/auth/register/route";

function makeRequest(body: unknown): NextRequest {
  return new NextRequest("http://localhost/api/auth/register", {
    method: "POST",
    body: JSON.stringify(body),
    headers: { "Content-Type": "application/json" },
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  checkRateLimitMock.mockResolvedValue({ allowed: true });
  userFindUniqueMock.mockResolvedValue(null);
  userCreateMock.mockResolvedValue({ id: "user-1" });
  userUpdateMock.mockResolvedValue({ id: "user-1" });
  sendVerificationEmailMock.mockResolvedValue(undefined);
});

describe("POST /api/auth/register — email canonicalization", () => {
  it("lowercases + trims the email before the existence lookup", async () => {
    const res = await POST(makeRequest({ email: "  Foo@Bar.COM ", password: "password123" }));
    expect(res.status).toBe(200);

    // The duplicate-check lookup must run on the canonical address, otherwise
    // Foo@Bar.com and foo@bar.com become two distinct rows.
    expect(userFindUniqueMock).toHaveBeenCalledWith({ where: { email: "foo@bar.com" } });
  });

  it("stores the canonical email on create", async () => {
    await POST(makeRequest({ email: "MixedCase@Example.com", password: "password123" }));

    expect(userCreateMock).toHaveBeenCalledTimes(1);
    const createArg = userCreateMock.mock.calls[0][0] as { data: { email: string } };
    expect(createArg.data.email).toBe("mixedcase@example.com");
  });

  it("sends the verification email to the canonical address", async () => {
    await POST(makeRequest({ email: "Foo@Bar.com", password: "password123" }));

    expect(sendVerificationEmailMock).toHaveBeenCalledTimes(1);
    expect(sendVerificationEmailMock.mock.calls[0][0]).toBe("foo@bar.com");
  });

  it("matches an existing lowercase row even when the request is mixed-case (no duplicate row)", async () => {
    // A row already exists under the canonical email and is unverified.
    userFindUniqueMock.mockResolvedValue({
      id: "user-1",
      email: "foo@bar.com",
      emailVerified: null,
      role: "CREATOR",
    });

    const res = await POST(makeRequest({ email: "FOO@BAR.com", password: "newpassword123" }));
    expect(res.status).toBe(200);

    // Must UPDATE the canonical row, not CREATE a case-variant duplicate.
    expect(userCreateMock).not.toHaveBeenCalled();
    expect(userUpdateMock).toHaveBeenCalledTimes(1);
    const updateArg = userUpdateMock.mock.calls[0][0] as { where: { email: string } };
    expect(updateArg.where.email).toBe("foo@bar.com");
  });

  it("returns 409 for an already-verified canonical email regardless of input case", async () => {
    userFindUniqueMock.mockResolvedValue({
      id: "user-1",
      email: "foo@bar.com",
      emailVerified: new Date(),
    });

    const res = await POST(makeRequest({ email: "Foo@Bar.COM", password: "password123" }));
    expect(res.status).toBe(409);
    expect(userUpdateMock).not.toHaveBeenCalled();
    expect(userCreateMock).not.toHaveBeenCalled();
  });
});

describe("POST /api/auth/register — re-registration consistency", () => {
  it("re-applies role/plan/trial when re-registering CREATOR over an unverified BRAND", async () => {
    // Pre-existing UNVERIFIED account that was a BRAND with seats=5.
    userFindUniqueMock.mockResolvedValue({
      id: "user-1",
      email: "switcher@example.com",
      emailVerified: null,
      role: "BRAND",
      plan: "FREE",
      brandSeats: 5,
    });

    const res = await POST(
      makeRequest({ email: "switcher@example.com", password: "password123", role: "CREATOR" }),
    );
    expect(res.status).toBe(200);
    expect(userUpdateMock).toHaveBeenCalledTimes(1);

    const data = (userUpdateMock.mock.calls[0][0] as { data: Record<string, unknown> }).data;
    // Role/plan/trial must be reset — not left stale at BRAND/FREE.
    expect(data.role).toBe("CREATOR");
    expect(data.plan).toBe("MAX");
    expect(data.trialEndsAt).toBeInstanceOf(Date);
    // Brand fields cleared for a CREATOR; seats reset to the non-null default.
    expect(data.brandName).toBeNull();
    expect(data.brandRole).toBeNull();
    expect(data.brandCompanySize).toBeNull();
    expect(data.brandSeats).toBe(1);
    // SECURITY (#18): credentials must NOT be touched by re-registering over
    // an unverified row — an unverified email proves nothing about who is
    // POSTing. The stored hash stays whatever it already was; only the
    // account owner (proven via forgot-password) may rotate it. This
    // previously asserted the OPPOSITE — `expect(data.passwordHash).toBe(
    // "hashed-pw")` — which pinned the credential-overwrite vulnerability as
    // expected behaviour.
    expect(data).not.toHaveProperty("passwordHash");
    expect(data).not.toHaveProperty("name");
  });

  // Public registration is creator-only: brand accounts are provisioned by the
  // team via the admin panel, never self-created. A direct role=BRAND POST
  // (the public form no longer offers the choice) is rejected outright.
  it("rejects a fresh role=BRAND registration with 403 and writes nothing", async () => {
    const res = await POST(
      makeRequest({
        email: "brand@example.com",
        password: "password123",
        role: "BRAND",
        brandName: "Acme",
        brandRole: "CMO",
        brandCompanySize: "11-50",
        brandSeats: 3,
      }),
    );

    expect(res.status).toBe(403);
    const body = (await res.json()) as { error: string };
    expect(body.error).toMatch(/set up by our team/i);
    expect(userCreateMock).not.toHaveBeenCalled();
    expect(userUpdateMock).not.toHaveBeenCalled();
    expect(sendVerificationEmailMock).not.toHaveBeenCalled();
  });

  it("rejects role=BRAND over an unverified CREATOR with 403 and leaves the row untouched", async () => {
    userFindUniqueMock.mockResolvedValue({
      id: "user-1",
      email: "up@example.com",
      emailVerified: null,
      role: "CREATOR",
      brandName: null,
      brandSeats: 1,
    });

    const res = await POST(
      makeRequest({
        email: "up@example.com",
        password: "password123",
        role: "BRAND",
        brandName: "Beta",
        brandSeats: 4,
      }),
    );

    expect(res.status).toBe(403);
    expect(userUpdateMock).not.toHaveBeenCalled();
    expect(userCreateMock).not.toHaveBeenCalled();
    expect(sendVerificationEmailMock).not.toHaveBeenCalled();
  });
});
