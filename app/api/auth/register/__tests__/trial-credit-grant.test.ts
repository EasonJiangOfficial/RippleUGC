/**
 * POST /api/auth/register — the TRIAL CREDIT GRANT.
 *
 * Registration hands out MAX + a 7-day trial, and MAX is credit-metered. So the
 * signup that creates the trial is also the thing that has to fund it, or the
 * creator's first post is refused INSUFFICIENT_CREDITS and "5 free videos" is a
 * paywall. These tests pin three things:
 *
 *   1. a fresh signup is granted trial credits, for the id that was just created;
 *   2. the RE-REGISTER branch (an unverified row) grants for the SAME user id, so
 *      the grant's own idempotency (keyed on the user) collapses it — the route
 *      must not mint a second identity to grant against;
 *   3. a grant failure NEVER fails the signup. The User row is already committed
 *      and the nightly cycle driver re-grants; losing the account to a credit
 *      error would be strictly worse.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const mockPrisma = vi.hoisted(() => ({
  user: { findUnique: vi.fn(), create: vi.fn(), update: vi.fn() },
}));
const mockCheckRateLimit = vi.hoisted(() => vi.fn());
const mockSendVerificationEmail = vi.hoisted(() => vi.fn());
const mockGrantTrialCredits = vi.hoisted(() => vi.fn());

vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));
vi.mock("@/lib/rate-limit", () => ({
  checkRateLimit: (...a: unknown[]) => mockCheckRateLimit(...a),
  getClientIp: () => "203.0.113.7",
}));
vi.mock("bcryptjs", () => ({ default: { hash: vi.fn(async () => "hashed-pw") } }));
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
vi.mock("@/lib/credits/trial-grant", () => ({
  grantTrialCredits: (...a: unknown[]) => mockGrantTrialCredits(...a),
}));

import { POST } from "@/app/api/auth/register/route";

function req(body: Record<string, unknown>) {
  return new NextRequest("http://localhost/api/auth/register", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

const SIGNUP = { email: "person@example.com", password: "password123", name: "Person" };

beforeEach(() => {
  vi.clearAllMocks();
  mockCheckRateLimit.mockResolvedValue({ allowed: true });
  mockPrisma.user.create.mockResolvedValue({ id: "new-user-1" });
  mockPrisma.user.update.mockResolvedValue({ id: "existing-user-1" });
  mockSendVerificationEmail.mockResolvedValue(undefined);
  mockGrantTrialCredits.mockResolvedValue({ skipped: false, duplicate: false });
});

describe("register — funds the trial", () => {
  it("grants trial credits to a brand-new creator, for the id just created", async () => {
    mockPrisma.user.findUnique.mockResolvedValue(null);

    const res = await POST(req(SIGNUP));

    expect(res.status).toBe(200);
    expect(mockGrantTrialCredits).toHaveBeenCalledTimes(1);
    expect(mockGrantTrialCredits).toHaveBeenCalledWith("new-user-1");
  });

  it("re-registering over an UNVERIFIED row grants against the SAME user id", async () => {
    // Which is what lets the grant's own per-user idempotency collapse the
    // repeat into a no-op. A new id here would mean a second real grant.
    mockPrisma.user.findUnique.mockResolvedValue({
      id: "existing-user-1",
      email: "person@example.com",
      emailVerified: null,
    });

    const res = await POST(req(SIGNUP));

    expect(res.status).toBe(200);
    expect(mockGrantTrialCredits).toHaveBeenCalledWith("existing-user-1");
  });

  it("does NOT grant when the email is already registered (409)", async () => {
    mockPrisma.user.findUnique.mockResolvedValue({
      id: "existing-user-1",
      email: "person@example.com",
      emailVerified: new Date(),
    });

    const res = await POST(req(SIGNUP));

    expect(res.status).toBe(409);
    expect(mockGrantTrialCredits).not.toHaveBeenCalled();
  });

  it("does NOT grant when validation rejects the request (400, no user exists)", async () => {
    const res = await POST(req({ ...SIGNUP, password: "short" }));

    expect(res.status).toBe(400);
    expect(mockGrantTrialCredits).not.toHaveBeenCalled();
  });
});

describe("register — a credit-grant failure never costs the account", () => {
  it("still returns 200 and still sends the verification email", async () => {
    mockPrisma.user.findUnique.mockResolvedValue(null);
    mockGrantTrialCredits.mockRejectedValue(new Error("credit ledger unavailable"));
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    const res = await POST(req(SIGNUP));

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ message: "Verification code sent" });
    expect(mockSendVerificationEmail).toHaveBeenCalledTimes(1);
    expect(errSpy).toHaveBeenCalled();
    errSpy.mockRestore();
  });
});
