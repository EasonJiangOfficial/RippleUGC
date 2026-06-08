/**
 * Integration tests for POST /api/auth/2fa/verify.
 *
 * Correct code → device trusted (trustDevice), 2fa-passed flag set, rc_device
 *   cookie (re)issued, { status: "ok" }.
 * Wrong/expired/too-many code → 400/429, NO trust, NO flag.
 * No/invalid rc_device cookie → 400 (can't match a stored code).
 * Bad credentials → 401 (a leaked code alone can't trust a device).
 *
 * Mocks: rate-limit, credentials, store (verifyCode/setPassedFlag), device
 * (trustDevice). The device-cookie signer is real (jose) so a valid cookie can
 * be presented.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

process.env.NEXTAUTH_SECRET = "test-secret-verify-route";

const mockCheckRateLimit = vi.hoisted(() => vi.fn());
const mockVerifyCredentials = vi.hoisted(() => vi.fn());
const mockVerifyCode = vi.hoisted(() => vi.fn());
const mockSetPassedFlag = vi.hoisted(() => vi.fn());
const mockTrustDevice = vi.hoisted(() => vi.fn());

vi.mock("@/lib/rate-limit", () => ({
  checkRateLimit: (...a: unknown[]) => mockCheckRateLimit(...a),
  getClientIp: (req: Request) => req.headers.get("x-real-ip") ?? "unknown",
}));
vi.mock("@/lib/auth/credentials", () => ({
  verifyCredentials: (...a: unknown[]) => mockVerifyCredentials(...a),
}));
vi.mock("@/lib/auth/two-factor-store", () => ({
  verifyCode: (...a: unknown[]) => mockVerifyCode(...a),
  setPassedFlag: (...a: unknown[]) => mockSetPassedFlag(...a),
}));
vi.mock("@/lib/auth/device", () => ({
  trustDevice: (...a: unknown[]) => mockTrustDevice(...a),
}));

import { POST } from "@/app/api/auth/2fa/verify/route";
import { signDeviceToken, DEVICE_COOKIE } from "@/lib/auth/device-cookie";

const OK_USER = { ok: true as const, user: { id: "u1", email: "user@example.com" } };

async function req(
  body: Record<string, unknown>,
  opts: { withDevice?: boolean; rawDeviceId?: string; ip?: string } = {},
) {
  const { withDevice = true, rawDeviceId = "dev-raw", ip = "1.2.3.4" } = opts;
  const headers: Record<string, string> = {
    "content-type": "application/json",
    "x-real-ip": ip,
  };
  if (withDevice) {
    headers["cookie"] = `${DEVICE_COOKIE}=${await signDeviceToken(rawDeviceId)}`;
  }
  return new NextRequest("http://localhost/api/auth/2fa/verify", {
    method: "POST",
    headers,
    body: JSON.stringify(body),
  });
}

const GOOD = { email: "user@example.com", password: "pw", code: "123456" };

beforeEach(() => {
  vi.clearAllMocks();
  mockCheckRateLimit.mockResolvedValue({ allowed: true });
  mockVerifyCredentials.mockResolvedValue(OK_USER);
  mockVerifyCode.mockResolvedValue({ status: "ok" });
  mockTrustDevice.mockResolvedValue(undefined);
  mockSetPassedFlag.mockResolvedValue(undefined);
});

describe("POST /api/auth/2fa/verify", () => {
  it("correct code → trusts device, sets passed flag, reissues cookie, ok", async () => {
    const res = await POST(await req(GOOD));
    const json = await res.json();
    expect(res.status).toBe(200);
    expect(json.status).toBe("ok");

    expect(mockTrustDevice).toHaveBeenCalledWith("u1", "dev-raw", "1.2.3.4");
    expect(mockSetPassedFlag).toHaveBeenCalledWith("u1", "dev-raw");
    const setCookie = res.headers.get("set-cookie") ?? "";
    expect(setCookie).toContain("rc_device=");
  });

  it("PEEKS the per-email login limiter (start already counted this login)", async () => {
    // Codex finding #2: /2fa/start already spent this login's single slot, so
    // verify must re-verify the password WITHOUT consuming another slot — else a
    // full 2FA login spends two slots (start + verify). It passes
    // countTowardRateLimit:false (a peek that still denies an already-tripped
    // limit).
    await POST(await req(GOOD));
    expect(mockVerifyCredentials).toHaveBeenCalledWith(
      "user@example.com",
      "pw",
      { countTowardRateLimit: false },
    );
  });

  it("verifies the code under the SAME deviceId from the cookie", async () => {
    await POST(await req(GOOD, { rawDeviceId: "specific-device" }));
    expect(mockVerifyCode).toHaveBeenCalledWith(
      "user@example.com",
      "specific-device",
      "123456",
    );
  });

  it("wrong code → 400, does NOT trust the device or set the flag", async () => {
    mockVerifyCode.mockResolvedValue({ status: "invalid", attemptsRemaining: 4 });
    const res = await POST(await req(GOOD));
    const json = await res.json();
    expect(res.status).toBe(400);
    expect(json.attemptsRemaining).toBe(4);
    expect(mockTrustDevice).not.toHaveBeenCalled();
    expect(mockSetPassedFlag).not.toHaveBeenCalled();
  });

  it("expired code → 400", async () => {
    mockVerifyCode.mockResolvedValue({ status: "expired" });
    const res = await POST(await req(GOOD));
    expect(res.status).toBe(400);
    expect(mockTrustDevice).not.toHaveBeenCalled();
  });

  it("too many attempts → 429", async () => {
    mockVerifyCode.mockResolvedValue({ status: "too_many_attempts" });
    const res = await POST(await req(GOOD));
    expect(res.status).toBe(429);
    expect(mockTrustDevice).not.toHaveBeenCalled();
  });

  it("bad credentials → 401, never checks the code (leaked code alone is useless)", async () => {
    mockVerifyCredentials.mockResolvedValue({ ok: false, reason: "invalid" });
    const res = await POST(await req(GOOD));
    expect(res.status).toBe(401);
    expect(mockVerifyCode).not.toHaveBeenCalled();
    expect(mockTrustDevice).not.toHaveBeenCalled();
  });

  it("missing rc_device cookie → 400 (code can't be matched)", async () => {
    const res = await POST(await req(GOOD, { withDevice: false }));
    expect(res.status).toBe(400);
    expect(mockVerifyCode).not.toHaveBeenCalled();
  });

  it("rate-limited per IP → 429 before credentials", async () => {
    mockCheckRateLimit.mockResolvedValue({ allowed: false, retryAfterSec: 10 });
    const res = await POST(await req(GOOD));
    expect(res.status).toBe(429);
    expect(mockVerifyCredentials).not.toHaveBeenCalled();
  });

  it("non-6-digit code → 400 (schema)", async () => {
    const res = await POST(await req({ ...GOOD, code: "12ab" }));
    expect(res.status).toBe(400);
    expect(mockVerifyCode).not.toHaveBeenCalled();
  });
});
