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
import { NextRequest } from "next/server";

process.env.NEXTAUTH_SECRET = "test-secret-start-route";

const mockCheckRateLimit = vi.hoisted(() => vi.fn());
const mockVerifyCredentials = vi.hoisted(() => vi.fn());
const mockIsRecognized = vi.hoisted(() => vi.fn());
const mockTouchDevice = vi.hoisted(() => vi.fn());
const mockStoreCode = vi.hoisted(() => vi.fn());
const mockSetLoginCountedMarker = vi.hoisted(() => vi.fn());
const mockSendEmail = vi.hoisted(() => vi.fn());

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
  setLoginCountedMarker: (...a: unknown[]) => mockSetLoginCountedMarker(...a),
  // generateCode (in two-factor.ts) imports CODE_LENGTH from this module.
  CODE_LENGTH: 6,
}));
vi.mock("@/lib/email/two-factor", () => ({
  sendTwoFactorCodeEmail: (...a: unknown[]) => mockSendEmail(...a),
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
  mockSetLoginCountedMarker.mockResolvedValue(undefined);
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

  it("recognized device → sets the login-counted marker so authorize won't double-count", async () => {
    // Codex finding #1: the recognized path counts a slot (via verifyCredentials)
    // but sets NO 2fa-passed flag. It MUST set the login-counted marker keyed by
    // (userId, deviceId) so the downstream signIn skips counting.
    mockIsRecognized.mockResolvedValue({ recognized: true, knownDeviceNewIp: false });
    const res = await POST(req({ email: "user@example.com", password: "pw" }));
    expect(res.status).toBe(200);
    expect(mockSetLoginCountedMarker).toHaveBeenCalledTimes(1);
    const [userId, deviceId] = mockSetLoginCountedMarker.mock.calls[0];
    expect(userId).toBe("u1");
    expect(typeof deviceId).toBe("string");
    expect((deviceId as string).length).toBeGreaterThan(0);
  });

  it("unrecognized device → ALSO sets the login-counted marker (start counted the slot)", async () => {
    // The 2fa_required branch counts a slot too; mark it so authorize doesn't
    // count again even before /2fa/verify sets the 2fa-passed flag.
    const res = await POST(req({ email: "user@example.com", password: "pw" }));
    expect(res.status).toBe(200);
    expect(mockSetLoginCountedMarker).toHaveBeenCalledTimes(1);
    const [userId, deviceId] = mockSetLoginCountedMarker.mock.calls[0];
    expect(userId).toBe("u1");
    // Same deviceId the code was stored under, so authorize's (userId,deviceId)
    // lookup matches.
    const [, storedDeviceId] = mockStoreCode.mock.calls[0];
    expect(deviceId).toBe(storedDeviceId);
  });

  it("invalid credentials → does NOT set the login-counted marker", async () => {
    mockVerifyCredentials.mockResolvedValue({ ok: false, reason: "invalid" });
    await POST(req({ email: "user@example.com", password: "bad" }));
    expect(mockSetLoginCountedMarker).not.toHaveBeenCalled();
  });

  it("known device from a NEW IP → ok, no code (device-only recognition)", async () => {
    // CHANGE 1: recognition is device-only. A trusted row makes the device
    // recognized even when isDeviceRecognized reports a differing IP, so /start
    // returns ok and never emails a code. lastSeenAt/lastIp is still refreshed.
    mockIsRecognized.mockResolvedValue({ recognized: true, knownDeviceNewIp: true });
    const res = await POST(
      req({ email: "user@example.com", password: "pw" }, "9.9.9.9"),
    );
    const json = await res.json();
    expect(res.status).toBe(200);
    expect(json.status).toBe("ok");
    expect(mockStoreCode).not.toHaveBeenCalled();
    expect(mockSendEmail).not.toHaveBeenCalled();
    expect(mockTouchDevice).toHaveBeenCalledTimes(1);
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
    expect(mockSendEmail).toHaveBeenCalledWith("user@example.com", code);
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

  it("email send failure → 502 (and does not claim 2fa_required)", async () => {
    mockSendEmail.mockRejectedValue(new Error("resend down"));
    const res = await POST(req({ email: "user@example.com", password: "pw" }));
    const json = await res.json();
    expect(res.status).toBe(502);
    expect(json.status).not.toBe("2fa_required");
  });

  it("email send failure → leaves NO login-counted marker (Bugbot finding #3)", async () => {
    // The marker is set only AFTER a successful email send in the 2fa_required
    // branch. A 502 here means the client got no success, so a lingering marker
    // would wrongly let the NEXT signIn / verify skip metering. The per-email
    // slot stays spent (a password WAS submitted), but no stale marker remains.
    mockSendEmail.mockRejectedValue(new Error("resend down"));
    const res = await POST(req({ email: "user@example.com", password: "pw" }));
    expect(res.status).toBe(502);
    expect(mockSetLoginCountedMarker).not.toHaveBeenCalled();
  });

  it("successful email send → sets the marker AFTER the send (ordering)", async () => {
    // Ordering guard for finding #3: the marker must be set strictly after the
    // email send resolves, so a send failure can never strand a marker.
    const order: string[] = [];
    mockSendEmail.mockImplementation(async () => {
      order.push("send");
    });
    mockSetLoginCountedMarker.mockImplementation(async () => {
      order.push("marker");
    });
    const res = await POST(req({ email: "user@example.com", password: "pw" }));
    expect(res.status).toBe(200);
    expect(order).toEqual(["send", "marker"]);
  });

  it("recognized device → sets the marker WITHOUT any email send", async () => {
    // The recognized branch has no email step that could fail, so it sets the
    // marker up front (no send to gate it on).
    mockIsRecognized.mockResolvedValue({ recognized: true, knownDeviceNewIp: false });
    const res = await POST(req({ email: "user@example.com", password: "pw" }));
    expect(res.status).toBe(200);
    expect(mockSetLoginCountedMarker).toHaveBeenCalledTimes(1);
    expect(mockSendEmail).not.toHaveBeenCalled();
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
