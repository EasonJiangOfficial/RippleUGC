/**
 * Tests for lib/auth/establish-device.ts — the INTERNAL, server-side helper that
 * trusts a device + sets the 2fa-passed flag for a flow that has already proven
 * email ownership (verify-email / reset-password). It is NOT a public route and
 * must only be reachable from those handlers.
 *
 * Asserts the same primitives /2fa/verify uses on a correct code:
 *  - trustDevice + setPassedFlag are called with the resolved deviceId + ip.
 *  - an existing valid rc_device cookie's deviceId is reused.
 *  - a fresh deviceId is minted (and trusted) when no cookie is present, and the
 *    issued cookie decodes back to that same id.
 *  - the rc_device cookie is (re)issued on the response.
 *
 * Mocks the device + store modules; uses the real device-cookie signer (jose).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest, NextResponse } from "next/server";

process.env.NEXTAUTH_SECRET = "test-secret-establish-helper";

const mockTrustDevice = vi.hoisted(() => vi.fn());
const mockSetPassedFlag = vi.hoisted(() => vi.fn());

vi.mock("@/lib/auth/device", () => ({
  trustDevice: (...a: unknown[]) => mockTrustDevice(...a),
}));
vi.mock("@/lib/auth/two-factor-store", () => ({
  setPassedFlag: (...a: unknown[]) => mockSetPassedFlag(...a),
}));

import { establishTrustedDeviceForUser } from "@/lib/auth/establish-device";
import {
  signDeviceToken,
  verifyDeviceToken,
  DEVICE_COOKIE,
} from "@/lib/auth/device-cookie";

async function reqWith(opts: { rawDeviceId?: string } = {}) {
  const headers: Record<string, string> = {};
  if (opts.rawDeviceId) {
    headers["cookie"] = `${DEVICE_COOKIE}=${await signDeviceToken(opts.rawDeviceId)}`;
  }
  return new NextRequest("http://localhost/api/auth/verify-email", {
    method: "POST",
    headers,
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mockTrustDevice.mockResolvedValue(undefined);
  mockSetPassedFlag.mockResolvedValue(undefined);
});

describe("establishTrustedDeviceForUser", () => {
  it("trusts the device, sets the passed flag, and issues the rc_device cookie", async () => {
    const req = await reqWith();
    const res = NextResponse.json({ ok: true });
    await establishTrustedDeviceForUser("u1", req, res, "1.2.3.4");

    expect(mockTrustDevice).toHaveBeenCalledTimes(1);
    expect(mockSetPassedFlag).toHaveBeenCalledTimes(1);

    const [trustUser, trustDeviceId, trustIp] = mockTrustDevice.mock.calls[0];
    expect(trustUser).toBe("u1");
    expect(trustIp).toBe("1.2.3.4");
    // The flag's deviceId must equal the trusted device so the gate's
    // hasPassedFlag(userId, deviceId) lookup matches.
    expect(mockSetPassedFlag).toHaveBeenCalledWith("u1", trustDeviceId);

    const setCookie = res.headers.get("set-cookie") ?? "";
    expect(setCookie).toContain("rc_device=");
  });

  it("reuses the existing rc_device deviceId when a valid cookie is present", async () => {
    const req = await reqWith({ rawDeviceId: "existing-dev" });
    const res = NextResponse.json({ ok: true });
    await establishTrustedDeviceForUser("u1", req, res, "1.2.3.4");

    expect(mockTrustDevice).toHaveBeenCalledWith("u1", "existing-dev", "1.2.3.4");
    expect(mockSetPassedFlag).toHaveBeenCalledWith("u1", "existing-dev");
  });

  it("mints a fresh deviceId (and trusts THAT) when there is no cookie", async () => {
    const req = await reqWith();
    const res = NextResponse.json({ ok: true });
    await establishTrustedDeviceForUser("u1", req, res, "1.2.3.4");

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
});
