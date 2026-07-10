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

  it("ADMITS a known device arriving from a NEW IP (device-only recognition)", async () => {
    // Owner spec: "only new devices need to do it, not a new login every
    // time" — a trusted device is recognized from any network.
    mockIsRecognized.mockResolvedValue({ recognized: true, knownDeviceNewIp: true });
    const headers = await headersWithDevice("dev", "9.9.9.9");
    expect(await passesTwoFactorGate("u1", headers)).toBe(true);
  });

  it("fails closed (deny) if recognition throws", async () => {
    mockIsRecognized.mockRejectedValue(new Error("db down"));
    const headers = await headersWithDevice("dev");
    expect(await passesTwoFactorGate("u1", headers)).toBe(false);
  });

  it("ignores a tampered rc_device cookie (treated as new device → deny)", async () => {
    const token = await signDeviceToken("dev");
    // Tamper the PAYLOAD segment, never the last character of the SIGNATURE
    // segment — the latter is NOT deterministic, and here is the exact
    // closed form, not just an empirical guess:
    //
    // HS256's signature is 32 raw bytes = 256 bits -> ceil(256/6) = 43
    // base64url characters. 42 of those chars fully consume 252 bits; the
    // 43rd character's 6 bits hold the remaining 4 significant signature
    // bits PLUS 2 "don't-care" padding bits contributed by base64's
    // 6-bits-per-char grouping. So for a FIXED substitution character (e.g.
    // "X" = base64url alphabet index 23 = binary 010111, top 4 bits 0101),
    // the tampered token still decodes to byte-IDENTICAL signature bytes
    // whenever the original last character happens to share that same
    // 4-bit prefix — true for exactly 4 of the 64 alphabet characters (the
    // 2 don't-care bits can be anything), i.e. a 4/64 = 1/16 = 6.25%
    // theoretical collision rate, independent of load/timing. Measured
    // directly against this repo's own jose + secret (500-iteration runs):
    // 40/500 (8.0%) and 33/500 (6.6%), plus 30/500 (6.0%) and 2/50 (4.0%)
    // via the real vitest harness (self-mutation check) — all consistent
    // with the 6.25% closed form at n=500/n=50 sampling noise. That
    // fraction of the time, the "tampered" token still decodes to a valid
    // signature and verifyDeviceToken wrongly returns the real deviceId,
    // which is exactly the intermittent failure this test used to produce
    // — and why simply re-running it was never going to catch it reliably.
    // The header/payload segments have no such ambiguity: jose computes the
    // HMAC over the literal `header.payload` STRING (not decoded bytes), so
    // changing any character there changes the signing input and ALWAYS
    // invalidates the signature (0/500 measured). Do not "simplify" this
    // back to slicing the signature segment.
    const [h, p, s] = token.split(".");
    const tampered = `${DEVICE_COOKIE}=${h}.${p.slice(0, -1)}${p.endsWith("A") ? "B" : "A"}.${s}`;
    expect(
      await passesTwoFactorGate("u1", { cookie: tampered, "x-real-ip": "1.2.3.4" }),
    ).toBe(false);
    // Tampered token → verifyDeviceToken null → recognition called with null id.
    expect(mockHasPassedFlag).not.toHaveBeenCalled();
  });
});
