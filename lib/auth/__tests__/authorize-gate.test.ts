/**
 * Tests for lib/auth/authorize-gate.ts — the 2FA gate enforced inside NextAuth
 * authorize. Covers the cookie-header parser, IP extraction, and the gate
 * decision (recognized device passes, fresh 2fa-passed flag passes, untrusted
 * device with no flag is DENIED, fail-closed on error).
 *
 * Mocks the device + store modules; uses the real device-cookie signer to build
 * a valid rc_device header value.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

process.env.NEXTAUTH_SECRET = "test-secret-authorize-gate";

const mockIsRecognized = vi.hoisted(() => vi.fn());
const mockTouchDevice = vi.hoisted(() => vi.fn());
const mockHasPassedFlag = vi.hoisted(() => vi.fn());

vi.mock("@/lib/auth/device", () => ({
  isDeviceRecognized: (...a: unknown[]) => mockIsRecognized(...a),
  touchDevice: (...a: unknown[]) => mockTouchDevice(...a),
}));
vi.mock("@/lib/auth/two-factor-store", () => ({
  hasPassedFlag: (...a: unknown[]) => mockHasPassedFlag(...a),
}));

import {
  readCookieFromHeader,
  ipFromHeaders,
  passesTwoFactorGate,
} from "@/lib/auth/authorize-gate";
import { signDeviceToken, DEVICE_COOKIE } from "@/lib/auth/device-cookie";

beforeEach(() => {
  vi.clearAllMocks();
  mockIsRecognized.mockResolvedValue({ recognized: false, knownDeviceNewIp: false });
  mockHasPassedFlag.mockResolvedValue(false);
  mockTouchDevice.mockResolvedValue(undefined);
});

describe("readCookieFromHeader", () => {
  it("extracts a value from a multi-cookie header", () => {
    const h = "foo=1; rc_device=abc.def.ghi; bar=2";
    expect(readCookieFromHeader(h, "rc_device")).toBe("abc.def.ghi");
  });

  it("handles values containing '=' (a JWT)", () => {
    const h = "rc_device=a.b=c=d";
    expect(readCookieFromHeader(h, "rc_device")).toBe("a.b=c=d");
  });

  it("returns null when absent or header missing", () => {
    expect(readCookieFromHeader("foo=1", "rc_device")).toBeNull();
    expect(readCookieFromHeader(undefined, "rc_device")).toBeNull();
    expect(readCookieFromHeader("", "rc_device")).toBeNull();
  });
});

describe("ipFromHeaders", () => {
  it("reads x-real-ip", () => {
    expect(ipFromHeaders({ "x-real-ip": "10.0.0.1" })).toBe("10.0.0.1");
  });
  it("tolerates an array value", () => {
    expect(ipFromHeaders({ "x-real-ip": ["10.0.0.2"] })).toBe("10.0.0.2");
  });
  it("returns 'unknown' when absent", () => {
    expect(ipFromHeaders({})).toBe("unknown");
    expect(ipFromHeaders(undefined)).toBe("unknown");
  });
});

async function headersWithDevice(deviceId: string, ip = "1.2.3.4") {
  const token = await signDeviceToken(deviceId);
  return { cookie: `${DEVICE_COOKIE}=${token}`, "x-real-ip": ip };
}

describe("passesTwoFactorGate", () => {
  it("DENIES an untrusted device with no passed flag", async () => {
    const headers = await headersWithDevice("dev");
    expect(await passesTwoFactorGate("u1", headers)).toBe(false);
  });

  it("DENIES when there is no rc_device cookie at all (new device)", async () => {
    expect(await passesTwoFactorGate("u1", { "x-real-ip": "1.2.3.4" })).toBe(false);
  });

  it("PASSES a recognized device (trusted row + matching IP) and touches it", async () => {
    mockIsRecognized.mockResolvedValue({ recognized: true, knownDeviceNewIp: false });
    const headers = await headersWithDevice("dev");
    expect(await passesTwoFactorGate("u1", headers)).toBe(true);
    expect(mockTouchDevice).toHaveBeenCalledTimes(1);
  });

  it("PASSES when a fresh 2fa-passed flag exists (just verified the code)", async () => {
    mockHasPassedFlag.mockResolvedValue(true);
    const headers = await headersWithDevice("dev");
    expect(await passesTwoFactorGate("u1", headers)).toBe(true);
    // Fast path: never consults device recognition.
    expect(mockIsRecognized).not.toHaveBeenCalled();
  });

  it("PASSES a known device arriving from a NEW IP (device-only recognition)", async () => {
    // Device-only: a trusted row makes the device recognized even from a new
    // IP. recognition.recognized is true; knownDeviceNewIp is purely advisory.
    mockIsRecognized.mockResolvedValue({ recognized: true, knownDeviceNewIp: true });
    const headers = await headersWithDevice("dev", "9.9.9.9");
    expect(await passesTwoFactorGate("u1", headers)).toBe(true);
    expect(mockTouchDevice).toHaveBeenCalledTimes(1);
  });

  it("fails closed (deny) if recognition throws", async () => {
    mockIsRecognized.mockRejectedValue(new Error("db down"));
    const headers = await headersWithDevice("dev");
    expect(await passesTwoFactorGate("u1", headers)).toBe(false);
  });

  it("ignores a tampered rc_device cookie (treated as new device → deny)", async () => {
    const token = await signDeviceToken("dev");
    const tampered = `${DEVICE_COOKIE}=${token.slice(0, -1)}X`;
    expect(
      await passesTwoFactorGate("u1", { cookie: tampered, "x-real-ip": "1.2.3.4" }),
    ).toBe(false);
    // Tampered token → verifyDeviceToken null → recognition called with null id.
    expect(mockHasPassedFlag).not.toHaveBeenCalled();
  });
});
