/**
 * Tests for lib/auth/device-cookie.ts — the signed rc_device cookie + the
 * 6-digit code generator's sibling, generateDeviceId.
 *
 * Real jose signing/verification (no mock) against a test NEXTAUTH_SECRET, so
 * we exercise the actual HS256 round-trip + tamper rejection.
 */
import { describe, it, expect } from "vitest";

process.env.NEXTAUTH_SECRET = "test-secret-device-cookie";

import {
  generateDeviceId,
  signDeviceToken,
  verifyDeviceToken,
  deviceCookieOptions,
  DEVICE_COOKIE,
} from "@/lib/auth/device-cookie";
import { generateCode } from "@/lib/auth/two-factor";

describe("generateDeviceId", () => {
  it("returns 64 hex chars (32 bytes) and is unique per call", () => {
    const a = generateDeviceId();
    const b = generateDeviceId();
    expect(a).toMatch(/^[0-9a-f]{64}$/);
    expect(a).not.toBe(b);
  });
});

describe("signDeviceToken / verifyDeviceToken", () => {
  it("round-trips a deviceId", async () => {
    const id = generateDeviceId();
    const token = await signDeviceToken(id);
    expect(await verifyDeviceToken(token)).toBe(id);
  });

  it("returns null for an absent token", async () => {
    expect(await verifyDeviceToken(undefined)).toBeNull();
    expect(await verifyDeviceToken(null)).toBeNull();
    expect(await verifyDeviceToken("")).toBeNull();
  });

  it("returns null for a malformed / tampered token", async () => {
    const token = await signDeviceToken("abc");
    // Tamper the PAYLOAD segment (middle of the 3 dot-separated parts). Any
    // change there breaks the HS256 signature deterministically — unlike
    // flipping a single signature char, which can coincidentally land on
    // another valid base64url byte and still verify.
    const [h, p, s] = token.split(".");
    const tamperedPayload = p.slice(0, -1) + (p.endsWith("A") ? "B" : "A");
    const tampered = `${h}.${tamperedPayload}.${s}`;
    expect(await verifyDeviceToken(tampered)).toBeNull();
    expect(await verifyDeviceToken("not.a.jwt")).toBeNull();
  });

  it("returns null for a token signed with a different secret", async () => {
    const token = await signDeviceToken("abc");
    const prev = process.env.NEXTAUTH_SECRET;
    process.env.NEXTAUTH_SECRET = "a-different-secret";
    try {
      expect(await verifyDeviceToken(token)).toBeNull();
    } finally {
      process.env.NEXTAUTH_SECRET = prev;
    }
  });
});

describe("deviceCookieOptions", () => {
  it("is httpOnly, lax, path=/ with a long maxAge", () => {
    const o = deviceCookieOptions();
    expect(o.httpOnly).toBe(true);
    expect(o.sameSite).toBe("lax");
    expect(o.path).toBe("/");
    expect(o.maxAge).toBeGreaterThan(300 * 24 * 60 * 60); // > ~300 days
    expect(DEVICE_COOKIE).toBe("rc_device");
  });
});

describe("generateCode", () => {
  it("always returns exactly 6 digits, including leading-zero codes", () => {
    for (let i = 0; i < 500; i++) {
      const code = generateCode();
      expect(code).toMatch(/^\d{6}$/);
    }
  });
});
