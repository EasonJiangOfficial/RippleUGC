/**
 * Route-level tests for the referral half of POST /api/auth/register.
 *
 * This is the seam that turns a click into a tracked signup: the `ripple_ref`
 * cookie set by GET /api/referral/track is read here and handed to
 * `attributeSignup`. It had NO route-level coverage — the sibling suites both
 * stub `readReferralCodeFromRequest` to return null, which means the register
 * route's referral branch was never once executed by a test.
 *
 * Pinned here:
 *   · a referred signup attributes, with the new user's id, the cookie's code,
 *     and a HASHED ip (never the raw one);
 *   · no cookie → no attribution attempt at all;
 *   · attribution failing NEVER fails the signup. The account is already
 *     created and the verification email is about to go out; losing the
 *     account to save a commission row is the wrong trade, and it is the same
 *     best-effort shape the trial credit grant just above it uses.
 */
import { createHash } from "node:crypto";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const mockPrisma = vi.hoisted(() => ({
  user: { findUnique: vi.fn(), create: vi.fn(), update: vi.fn() },
}));
const mockAttributeSignup = vi.hoisted(() => vi.fn());
const mockReadRefCode = vi.hoisted(() => vi.fn());
const mockSendVerificationEmail = vi.hoisted(() => vi.fn());

vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));
vi.mock("@/lib/rate-limit", () => ({
  checkRateLimit: vi.fn().mockResolvedValue({ allowed: true }),
  getClientIp: (req: Request) => req.headers.get("x-real-ip") ?? "unknown",
}));
vi.mock("bcryptjs", () => ({
  default: { hash: vi.fn().mockResolvedValue("hashed-pw") },
}));
vi.mock("@/lib/notifications", () => ({
  sendVerificationEmail: (...a: unknown[]) => mockSendVerificationEmail(...a),
}));
vi.mock("@/lib/referral/attribution", () => ({
  attributeSignup: (...a: unknown[]) => mockAttributeSignup(...a),
}));
// `hashIp` is the REAL implementation on purpose — the point of the assertion
// below is that a raw ip never crosses this boundary, and a stubbed hash would
// prove nothing about that.
vi.mock("@/lib/referral/cookie", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/referral/cookie")>()),
  readReferralCodeFromRequest: (...a: unknown[]) => mockReadRefCode(...a),
}));
vi.mock("@/lib/credits/trial-grant", () => ({
  grantTrialCredits: vi
    .fn()
    .mockResolvedValue({ skipped: false, duplicate: false }),
}));

import { POST } from "@/app/api/auth/register/route";

function req(ip = "203.0.113.7") {
  return new NextRequest("http://localhost/api/auth/register", {
    method: "POST",
    headers: { "content-type": "application/json", "x-real-ip": ip },
    body: JSON.stringify({
      email: "referred@example.com",
      password: "password123",
      name: "Referred",
    }),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mockPrisma.user.findUnique.mockResolvedValue(null);
  mockPrisma.user.create.mockResolvedValue({ id: "user_referred" });
  mockSendVerificationEmail.mockResolvedValue(undefined);
  mockAttributeSignup.mockResolvedValue({ attributed: true });
});

describe("register — referral attribution", () => {
  it("attributes the signup to the cookie's referral code, with a hashed ip", async () => {
    mockReadRefCode.mockReturnValue("katie");

    const res = await POST(req());

    expect(res.status).toBe(200);
    expect(mockAttributeSignup).toHaveBeenCalledTimes(1);
    expect(mockAttributeSignup).toHaveBeenCalledWith(
      "user_referred",
      "katie",
      createHash("sha256").update("203.0.113.7").digest("hex"),
    );
    // The RAW ip must never be handed to the referral layer — it is stored on
    // the attribution row and only ever compared as a hash.
    expect(mockAttributeSignup.mock.calls[0][2]).not.toContain("203.0.113.7");
  });

  it("does not attribute when there is no referral cookie", async () => {
    mockReadRefCode.mockReturnValue(null);

    const res = await POST(req());

    expect(res.status).toBe(200);
    expect(mockAttributeSignup).not.toHaveBeenCalled();
  });

  it("still completes the signup when attribution throws", async () => {
    mockReadRefCode.mockReturnValue("katie");
    mockAttributeSignup.mockRejectedValue(new Error("referral db down"));

    const res = await POST(req());

    expect(res.status).toBe(200);
    // The account survives, and the verification email still goes out.
    expect(mockPrisma.user.create).toHaveBeenCalledTimes(1);
    expect(mockSendVerificationEmail).toHaveBeenCalledTimes(1);
  });
});
