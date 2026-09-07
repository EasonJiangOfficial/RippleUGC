/**
 * Integration tests for POST /api/auth/2fa/start.
 *
 * Recognized device → { status: "ok" } (no email, no code stored).
 * Unrecognized device → a code is generated, stored hashed, emailed via Resend
 *   (mocked), and { status: "2fa_required" } returned + an rc_device cookie set
 *   when a new device id was minted.
 * Bad credentials → 401; rate-limited → 429; unverified → 403; email send fail
 *   → 502.
 *
 * Mocks: rate-limit, credentials, device (recognition), store (storeCode),
 * email (Resend sender), and the device-cookie signer (real jose) is left real.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { twoFactorMessageKey } from "@/lib/email/two-factor-message-key";
import { NextRequest } from "next/server";

process.env.NEXTAUTH_SECRET = "test-secret-start-route";

const mockCheckRateLimit = vi.hoisted(() => vi.fn());
const mockVerifyCredentials = vi.hoisted(() => vi.fn());
const mockIsRecognized = vi.hoisted(() => vi.fn());
const mockTouchDevice = vi.hoisted(() => vi.fn());
const mockStoreCode = vi.hoisted(() => vi.fn());
const mockSendEmail = vi.hoisted(() => vi.fn());
const mockEnqueueEmail = vi.hoisted(() => vi.fn());

vi.mock("@/lib/rate-limit", () => ({
  checkRateLimit: (...a: unknown[]) => mockCheckRateLimit(...a),
  getClientIp: (req: Request) => req.headers.get("x-real-ip") ?? "unknown",
}));
vi.mock("@/lib/auth/credentials", () => ({
  verifyCredentials: (...a: unknown[]) => mockVerifyCredentials(...a),
}));
vi.mock("@/lib/auth/device", () => ({
  isDeviceRecognized: (...a: unknown[]) => mockIsRecognized(...a),
  touchDevice: (...a: unknown[]) => mockTouchDevice(...a),
}));
vi.mock("@/lib/auth/two-factor-store", () => ({
  storeCode: (...a: unknown[]) => mockStoreCode(...a),
  // generateCode (in two-factor.ts) imports CODE_LENGTH from this module.
  CODE_LENGTH: 6,
}));
vi.mock("@/lib/email/two-factor", () => ({
  sendTwoFactorCodeEmail: (...a: unknown[]) => mockSendEmail(...a),
  buildTwoFactorCodeEmail: (code: string) => ({
    subject: "Your RippleUGC sign-in code",
    html: `<b>${code}</b>`,
  }),
}));
vi.mock("@/lib/email/outbox", () => ({
  normaliseEmail: (e: string) => e.trim().toLowerCase(),
  enqueueEmail: (...a: unknown[]) => mockEnqueueEmail(...a),
}));

import { POST } from "@/app/api/auth/2fa/start/route";

const OK_USER = {
  ok: true as const,
  user: { id: "u1", email: "user@example.com" },
};

function req(body: Record<string, unknown>, ip = "1.2.3.4", cookie?: string) {
  const headers: Record<string, string> = {
    "content-type": "application/json",
    "x-real-ip": ip,
  };
  if (cookie) headers["cookie"] = cookie;
  return new NextRequest("http://localhost/api/auth/2fa/start", {
    method: "POST",
    headers,
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mockCheckRateLimit.mockResolvedValue({ allowed: true });
  mockVerifyCredentials.mockResolvedValue(OK_USER);
  mockIsRecognized.mockResolvedValue({ recognized: false, knownDeviceNewIp: false });
  mockStoreCode.mockResolvedValue(undefined);
  mockSendEmail.mockResolvedValue(undefined);
  mockTouchDevice.mockResolvedValue(undefined);
});

describe("POST /api/auth/2fa/start", () => {
  it("recognized device → ok, no code stored, no email", async () => {
    mockIsRecognized.mockResolvedValue({ recognized: true, knownDeviceNewIp: false });
    const res = await POST(req({ email: "user@example.com", password: "pw" }));
    const json = await res.json();
    expect(res.status).toBe(200);
    expect(json.status).toBe("ok");
    expect(mockStoreCode).not.toHaveBeenCalled();
    expect(mockSendEmail).not.toHaveBeenCalled();
    expect(mockTouchDevice).toHaveBeenCalledTimes(1);
  });

  it("COUNTS toward the per-email login limiter (the real attempt)", async () => {
    // /2fa/start is the user-initiated attempt and the only password oracle, so
    // it must consume a slot (default — no countTowardRateLimit:false). The
    // downstream /2fa/verify + authorize calls peek instead, so one login is
    // metered exactly once but brute-force against start stays limited.
    await POST(req({ email: "user@example.com", password: "pw" }));
    // Called with just (email, password) — no opts → defaults to counting.
    expect(mockVerifyCredentials).toHaveBeenCalledWith("user@example.com", "pw");
  });

  it("unrecognized device → 2fa_required, stores a hashed code, sends email", async () => {
    const res = await POST(req({ email: "user@example.com", password: "pw" }));
    const json = await res.json();
    expect(res.status).toBe(200);
    expect(json.status).toBe("2fa_required");
    expect(json.emailHint).toContain("@example.com");

    // A 6-digit code was stored under the normalised email + a deviceId.
    expect(mockStoreCode).toHaveBeenCalledTimes(1);
    const [email, deviceId, code] = mockStoreCode.mock.calls[0];
    expect(email).toBe("user@example.com");
    expect(typeof deviceId).toBe("string");
    expect(code).toMatch(/^\d{6}$/);

    // The same code was emailed (and to the user's real address).
    expect(mockSendEmail).toHaveBeenCalledWith("user@example.com", code, expect.any(String));
  });

  it("separate start requests issue distinct challenges even when run concurrently", async () => {
    const results = await Promise.all([POST(req({ email: "user@example.com", password: "pw" })), POST(req({ email: "user@example.com", password: "pw" }))]);
    expect(results.map(r => r.status)).toEqual([200, 200]);
    expect(mockSendEmail.mock.calls[0][2]).not.toBe(mockSendEmail.mock.calls[1][2]);
  });

  it("sets a fresh rc_device cookie when none was presented", async () => {
    const res = await POST(req({ email: "user@example.com", password: "pw" }));
    const setCookie = res.headers.get("set-cookie") ?? "";
    expect(setCookie).toContain("rc_device=");
    expect(setCookie.toLowerCase()).toContain("httponly");
  });

  it("invalid credentials → 401 generic, no code stored", async () => {
    mockVerifyCredentials.mockResolvedValue({ ok: false, reason: "invalid" });
    const res = await POST(req({ email: "user@example.com", password: "bad" }));
    expect(res.status).toBe(401);
    expect(mockStoreCode).not.toHaveBeenCalled();
    expect(mockSendEmail).not.toHaveBeenCalled();
  });

  it("unverified email → 403", async () => {
    mockVerifyCredentials.mockResolvedValue({ ok: false, reason: "unverified" });
    const res = await POST(req({ email: "user@example.com", password: "pw" }));
    expect(res.status).toBe(403);
  });

  it("rate-limited by the per-email limiter → 429", async () => {
    mockVerifyCredentials.mockResolvedValue({ ok: false, reason: "rate_limited" });
    const res = await POST(req({ email: "user@example.com", password: "pw" }));
    expect(res.status).toBe(429);
  });

  it("rate-limited by the per-IP limiter → 429 before touching credentials", async () => {
    mockCheckRateLimit.mockResolvedValue({ allowed: false, retryAfterSec: 30 });
    const res = await POST(req({ email: "user@example.com", password: "pw" }));
    expect(res.status).toBe(429);
    expect(mockVerifyCredentials).not.toHaveBeenCalled();
  });

  it("direct send failure falls back to the OUTBOX → 200 + delayed (login still works)", async () => {
    mockSendEmail.mockRejectedValue(new Error("resend down"));
    mockEnqueueEmail.mockResolvedValue({ outboxId: "ob-1", deduped: false });
    const res = await POST(req({ email: "user@example.com", password: "pw" }));
    const json = await res.json();
    expect(res.status).toBe(200);
    expect(json.status).toBe("2fa_required");
    expect(json.delayed).toBe(true);
    // The queued email reuses the direct path's idempotency key shape.
    expect(mockEnqueueEmail).toHaveBeenCalledTimes(1);
    const arg = mockEnqueueEmail.mock.calls[0][0] as {
      messageKey: string;
      to: string;
      subject: string;
    };
    expect(arg.to).toBe("user@example.com");
    expect(arg.messageKey).toMatch(/^2fa-challenge-[a-f0-9]{64}$/);
    expect(arg.messageKey).not.toContain("user@example.com");
    const challengeId = mockSendEmail.mock.calls[0][2];
    expect(arg.messageKey).toBe(twoFactorMessageKey("user@example.com", challengeId));
    expect(JSON.stringify(json)).not.toContain(challengeId);
  });

  it("direct send AND outbox both failing → 502 (and does not claim 2fa_required)", async () => {
    mockSendEmail.mockRejectedValue(new Error("resend down"));
    mockEnqueueEmail.mockRejectedValue(new Error("db down"));
    const res = await POST(req({ email: "user@example.com", password: "pw" }));
    const json = await res.json();
    expect(res.status).toBe(502);
    expect(json.status).not.toBe("2fa_required");
  });

  it("a successful direct send never reports delayed", async () => {
    mockSendEmail.mockResolvedValue(undefined);
    const res = await POST(req({ email: "user@example.com", password: "pw" }));
    const json = await res.json();
    expect(res.status).toBe(200);
    expect(json.status).toBe("2fa_required");
    expect(json.delayed).toBeUndefined();
    expect(mockEnqueueEmail).not.toHaveBeenCalled();
  });

  it("malformed JSON body → 400", async () => {
    const badReq = new NextRequest("http://localhost/api/auth/2fa/start", {
      method: "POST",
      headers: { "content-type": "application/json", "x-real-ip": "1.2.3.4" },
      body: "{not json",
    });
    const res = await POST(badReq);
    expect(res.status).toBe(400);
  });

  it("missing email field → 400", async () => {
    const res = await POST(req({ password: "pw" }));
    expect(res.status).toBe(400);
  });
});
