/**
 * Integration tests for POST /api/auth/resend-verification.
 *
 * Focus: the endpoint is reachable by ANYONE who can type an email (the user
 * is not logged in yet), so the contract under test is anti-enumeration —
 * every non-rate-limited, well-formed request must produce a byte-identical
 * generic 200 regardless of whether the address is unknown, already verified,
 * pending verification, or the email send blew up (mirrors forgot-password).
 *
 * Asserts:
 *  - unverified account → 200, a FRESH 6-digit code + ~15-min expiry is
 *    persisted, and sendVerificationEmail gets that exact code.
 *  - unknown / already-verified email → the SAME 200 body, nothing persisted,
 *    nothing sent (shape-identity test serialises all three bodies).
 *  - provider-chain send failure → still the same generic 200.
 *  - per-IP limiter trips → 429 before any lookup; per-email limiter trips →
 *    429 with no send.
 *  - malformed email → 400.
 *
 * Mocks prisma, rate-limit, and the notifications sender.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const mockPrisma = vi.hoisted(() => ({
  user: { findUnique: vi.fn(), update: vi.fn() },
}));
const mockCheckRateLimit = vi.hoisted(() => vi.fn());
const mockSendVerificationEmail = vi.hoisted(() => vi.fn());

vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));
vi.mock("@/lib/rate-limit", () => ({
  checkRateLimit: (...a: unknown[]) => mockCheckRateLimit(...a),
  getClientIp: (req: Request) => req.headers.get("x-real-ip") ?? "unknown",
}));
vi.mock("@/lib/notifications", () => ({
  sendVerificationEmail: (...a: unknown[]) => mockSendVerificationEmail(...a),
}));

import { POST } from "@/app/api/auth/resend-verification/route";

function req(body: Record<string, unknown>, ip = "1.2.3.4") {
  return new NextRequest("http://localhost/api/auth/resend-verification", {
    method: "POST",
    headers: { "content-type": "application/json", "x-real-ip": ip },
    body: JSON.stringify(body),
  });
}

const UNVERIFIED_USER = {
  id: "u1",
  email: "user@example.com",
  emailVerified: false,
  verificationCode: "111111",
  verificationExpiry: new Date(Date.now() - 1000), // stale/expired — typical resend case
};

beforeEach(() => {
  vi.clearAllMocks();
  mockCheckRateLimit.mockResolvedValue({ allowed: true });
  mockPrisma.user.findUnique.mockResolvedValue(UNVERIFIED_USER);
  mockPrisma.user.update.mockResolvedValue(UNVERIFIED_USER);
  mockSendVerificationEmail.mockResolvedValue(undefined);
});

describe("POST /api/auth/resend-verification", () => {
  it("unverified account → 200, persists a fresh 6-digit code + 15-min expiry, sends it", async () => {
    const before = Date.now();
    const res = await POST(req({ email: "user@example.com" }));
    expect(res.status).toBe(200);

    expect(mockPrisma.user.update).toHaveBeenCalledTimes(1);
    const { where, data } = mockPrisma.user.update.mock.calls[0][0];
    expect(where).toEqual({ email: "user@example.com" });

    // Fresh code: 6 digits, NOT the stale one that was on the row.
    expect(data.verificationCode).toMatch(/^\d{6}$/);
    expect(data.verificationCode).not.toBe("111111");

    // Expiry ≈ 15 minutes out (same as register).
    const expiryMs = data.verificationExpiry.getTime() - before;
    expect(expiryMs).toBeGreaterThan(14 * 60 * 1000);
    expect(expiryMs).toBeLessThanOrEqual(15 * 60 * 1000 + 5000);

    // The emailed code is the persisted code.
    expect(mockSendVerificationEmail).toHaveBeenCalledWith(
      "user@example.com",
      data.verificationCode,
    );
  });

  it("unknown email → generic 200, nothing persisted, nothing sent", async () => {
    mockPrisma.user.findUnique.mockResolvedValue(null);
    const res = await POST(req({ email: "nobody@example.com" }));
    expect(res.status).toBe(200);
    expect(mockPrisma.user.update).not.toHaveBeenCalled();
    expect(mockSendVerificationEmail).not.toHaveBeenCalled();
  });

  it("already-verified email → generic 200, nothing persisted, nothing sent", async () => {
    mockPrisma.user.findUnique.mockResolvedValue({
      ...UNVERIFIED_USER,
      emailVerified: true,
    });
    const res = await POST(req({ email: "user@example.com" }));
    expect(res.status).toBe(200);
    expect(mockPrisma.user.update).not.toHaveBeenCalled();
    expect(mockSendVerificationEmail).not.toHaveBeenCalled();
  });

  it("anti-enumeration: exists / missing / verified all return byte-identical 200 bodies", async () => {
    // exists + pending
    const sentRes = await POST(req({ email: "user@example.com" }));
    // missing
    mockPrisma.user.findUnique.mockResolvedValue(null);
    const missingRes = await POST(req({ email: "nobody@example.com" }));
    // already verified
    mockPrisma.user.findUnique.mockResolvedValue({
      ...UNVERIFIED_USER,
      emailVerified: true,
    });
    const verifiedRes = await POST(req({ email: "user@example.com" }));

    expect(sentRes.status).toBe(200);
    expect(missingRes.status).toBe(200);
    expect(verifiedRes.status).toBe(200);

    const [sent, missing, verified] = await Promise.all([
      sentRes.text(),
      missingRes.text(),
      verifiedRes.text(),
    ]);
    expect(missing).toBe(sent);
    expect(verified).toBe(sent);
  });

  it("send failure → STILL the same generic 200 (no provider-outage oracle), code already persisted", async () => {
    mockSendVerificationEmail.mockRejectedValue(new Error("provider chain exhausted"));
    const okRes = await POST(req({ email: "user@example.com" }));
    expect(okRes.status).toBe(200);
    expect(mockPrisma.user.update).toHaveBeenCalledTimes(1);

    // Same body as a successful send.
    mockSendVerificationEmail.mockResolvedValue(undefined);
    const successRes = await POST(req({ email: "user@example.com" }));
    expect(await okRes.text()).toBe(await successRes.text());
  });

  it("DB-update failure → STILL the same generic 200 (no status-gap oracle — Bugbot)", async () => {
    // A failed persist used to fall through to the outer 500 while unknown /
    // verified addresses got 200 — a DB blip became an unverified-account
    // existence oracle. Both failure modes now share the generic 200.
    mockPrisma.user.update.mockRejectedValueOnce(new Error("DB offline"));
    const okRes = await POST(req({ email: "user@example.com" }));
    expect(okRes.status).toBe(200);
    expect(mockSendVerificationEmail).not.toHaveBeenCalled();

    const successRes = await POST(req({ email: "user@example.com" }));
    expect(await okRes.text()).toBe(await successRes.text());
  });

  it("per-IP rate limit trips → 429 before any user lookup", async () => {
    mockCheckRateLimit.mockImplementation(async (key: string) =>
      key.startsWith("resend-verification:ip:")
        ? { allowed: false, remaining: 0, retryAfterSec: 30 }
        : { allowed: true },
    );
    const res = await POST(req({ email: "user@example.com" }));
    expect(res.status).toBe(429);
    expect(mockPrisma.user.findUnique).not.toHaveBeenCalled();
    expect(mockSendVerificationEmail).not.toHaveBeenCalled();
  });

  it("per-email rate limit trips → 429, nothing persisted or sent", async () => {
    mockCheckRateLimit.mockImplementation(async (key: string) =>
      key.startsWith("resend-verification:email:")
        ? { allowed: false, remaining: 0, retryAfterSec: 30 }
        : { allowed: true },
    );
    const res = await POST(req({ email: "user@example.com" }));
    expect(res.status).toBe(429);
    expect(mockPrisma.user.update).not.toHaveBeenCalled();
    expect(mockSendVerificationEmail).not.toHaveBeenCalled();
  });

  it("rate-limit keys cover BOTH the client IP and the canonicalised email", async () => {
    await POST(req({ email: "  User@Example.COM  " }, "9.8.7.6"));
    const keys = mockCheckRateLimit.mock.calls.map((c) => c[0]);
    expect(keys).toContain("resend-verification:ip:9.8.7.6");
    expect(keys).toContain("resend-verification:email:user@example.com");
  });

  it("malformed email → 400, nothing sent", async () => {
    const res = await POST(req({ email: "not-an-email" }));
    expect(res.status).toBe(400);
    expect(mockPrisma.user.update).not.toHaveBeenCalled();
    expect(mockSendVerificationEmail).not.toHaveBeenCalled();
  });
});
