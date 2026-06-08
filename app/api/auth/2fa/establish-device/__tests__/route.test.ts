/**
 * Integration tests for POST /api/auth/2fa/establish-device.
 *
 * This is the no-code device-pass used by the register and forgot-password auto
 * sign-in flows (email ownership already proven). On valid credentials it must
 * take the SAME path /2fa/verify takes on a correct code — trustDevice +
 * setPassedFlag + (re)issue the rc_device cookie — but WITHOUT a code, so the
 * immediate signIn is admitted by the gate.
 *
 * Asserts:
 *  - valid creds → device trusted, 2fa-passed flag set, cookie issued, ok=200.
 *  - bad creds → 401, NO trust, NO flag (a leaked email alone can't trust a
 *    device — the gate is NOT weakened).
 *  - unverified email → 403, NO trust, NO flag.
 *  - reuses an existing rc_device id when the cookie is present + valid.
 *  - mints a fresh deviceId (and trusts THAT) when there's no cookie.
 *  - rate-limited per IP → 429 before credentials.
 *  - malformed body → 400.
 *
 * Mocks: rate-limit, credentials, store (setPassedFlag), device (trustDevice).
 * The device-cookie signer is real (jose) so a valid cookie can be presented.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

process.env.NEXTAUTH_SECRET = "test-secret-establish-route";

const mockCheckRateLimit = vi.hoisted(() => vi.fn());
const mockVerifyCredentials = vi.hoisted(() => vi.fn());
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
  setPassedFlag: (...a: unknown[]) => mockSetPassedFlag(...a),
}));
vi.mock("@/lib/auth/device", () => ({
  trustDevice: (...a: unknown[]) => mockTrustDevice(...a),
}));

import { POST } from "@/app/api/auth/2fa/establish-device/route";
import { signDeviceToken, verifyDeviceToken, DEVICE_COOKIE } from "@/lib/auth/device-cookie";

const OK_USER = { ok: true as const, user: { id: "u1", email: "user@example.com" } };

async function req(
  body: Record<string, unknown>,
  opts: { withDevice?: boolean; rawDeviceId?: string; ip?: string } = {},
) {
  const { withDevice = false, rawDeviceId = "dev-raw", ip = "1.2.3.4" } = opts;
  const headers: Record<string, string> = {
    "content-type": "application/json",
    "x-real-ip": ip,
  };
  if (withDevice) {
    headers["cookie"] = `${DEVICE_COOKIE}=${await signDeviceToken(rawDeviceId)}`;
  }
  return new NextRequest("http://localhost/api/auth/2fa/establish-device", {
    method: "POST",
    headers,
    body: JSON.stringify(body),
  });
}

const GOOD = { email: "user@example.com", password: "pw" };

beforeEach(() => {
  vi.clearAllMocks();
  mockCheckRateLimit.mockResolvedValue({ allowed: true });
  mockVerifyCredentials.mockResolvedValue(OK_USER);
  mockTrustDevice.mockResolvedValue(undefined);
  mockSetPassedFlag.mockResolvedValue(undefined);
});

describe("POST /api/auth/2fa/establish-device", () => {
  it("valid creds → trusts device, sets passed flag, issues cookie, ok", async () => {
    const res = await POST(await req(GOOD));
    const json = await res.json();
    expect(res.status).toBe(200);
    expect(json.status).toBe("ok");

    expect(mockTrustDevice).toHaveBeenCalledTimes(1);
    expect(mockSetPassedFlag).toHaveBeenCalledTimes(1);
    // Same userId + ip flow through both, so the gate's fast path (hasPassedFlag)
    // and its recognized-device path both admit the immediate signIn.
    const [trustUser, , trustIp] = mockTrustDevice.mock.calls[0];
    expect(trustUser).toBe("u1");
    expect(trustIp).toBe("1.2.3.4");
    const [flagUser, flagDevice] = mockSetPassedFlag.mock.calls[0];
    expect(flagUser).toBe("u1");
    // The flag's deviceId must equal the device trusted (so the gate's
    // hasPassedFlag(userId, deviceId) lookup matches).
    expect(flagDevice).toBe(mockTrustDevice.mock.calls[0][1]);

    const setCookie = res.headers.get("set-cookie") ?? "";
    expect(setCookie).toContain("rc_device=");
  });

  it("reuses the existing rc_device id when a valid cookie is present", async () => {
    await POST(await req(GOOD, { withDevice: true, rawDeviceId: "existing-dev" }));
    expect(mockTrustDevice).toHaveBeenCalledWith("u1", "existing-dev", "1.2.3.4");
    expect(mockSetPassedFlag).toHaveBeenCalledWith("u1", "existing-dev");
  });

  it("mints a fresh deviceId (and trusts THAT) when there is no cookie", async () => {
    const res = await POST(await req(GOOD, { withDevice: false }));
    expect(res.status).toBe(200);
    // A new id was minted: it's non-empty and matches the cookie we set, so the
    // very next signIn carries the same trusted device.
    const mintedId = mockTrustDevice.mock.calls[0][1] as string;
    expect(typeof mintedId).toBe("string");
    expect(mintedId.length).toBeGreaterThan(0);
    expect(mockSetPassedFlag).toHaveBeenCalledWith("u1", mintedId);

    // The issued cookie decodes back to the SAME minted deviceId.
    const setCookie = res.headers.get("set-cookie") ?? "";
    const m = /rc_device=([^;]+)/.exec(setCookie);
    expect(m).not.toBeNull();
    const decoded = await verifyDeviceToken(decodeURIComponent(m![1]));
    expect(decoded).toBe(mintedId);
  });

  it("bad credentials → 401, does NOT trust the device or set the flag (gate not weakened)", async () => {
    mockVerifyCredentials.mockResolvedValue({ ok: false, reason: "invalid" });
    const res = await POST(await req(GOOD));
    expect(res.status).toBe(401);
    expect(mockTrustDevice).not.toHaveBeenCalled();
    expect(mockSetPassedFlag).not.toHaveBeenCalled();
  });

  it("unverified email → 403, no trust, no flag", async () => {
    mockVerifyCredentials.mockResolvedValue({ ok: false, reason: "unverified" });
    const res = await POST(await req(GOOD));
    expect(res.status).toBe(403);
    expect(mockTrustDevice).not.toHaveBeenCalled();
    expect(mockSetPassedFlag).not.toHaveBeenCalled();
  });

  it("rate-limited per IP → 429 before credentials", async () => {
    mockCheckRateLimit.mockResolvedValue({ allowed: false, retryAfterSec: 10 });
    const res = await POST(await req(GOOD));
    expect(res.status).toBe(429);
    expect(mockVerifyCredentials).not.toHaveBeenCalled();
    expect(mockTrustDevice).not.toHaveBeenCalled();
  });

  it("malformed body → 400, no trust", async () => {
    const res = await POST(await req({ email: "not-an-email", password: "" }));
    expect(res.status).toBe(400);
    expect(mockTrustDevice).not.toHaveBeenCalled();
  });
});
