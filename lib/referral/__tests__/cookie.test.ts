/**
 * Tests for referral cookie helpers.
 */
import { describe, it, expect } from "vitest";
import { NextRequest, NextResponse } from "next/server";
import {
  REFERRAL_COOKIE_NAME,
  hashIp,
  readReferralCodeFromRequest,
  setReferralCookie,
} from "@/lib/referral/cookie";

describe("hashIp", () => {
  it("returns a stable sha256 hex digest", () => {
    const a = hashIp("203.0.113.1");
    const b = hashIp("203.0.113.1");
    expect(a).toBe(b);
    expect(a).toMatch(/^[a-f0-9]{64}$/);
  });

  it("differs for different IPs", () => {
    expect(hashIp("1.2.3.4")).not.toBe(hashIp("5.6.7.8"));
  });
});

describe("setReferralCookie", () => {
  it("sets httpOnly cookie with max-age from window days", () => {
    const res = NextResponse.next();
    setReferralCookie(res, "KATIE", 30);
    const cookie = res.cookies.get(REFERRAL_COOKIE_NAME);
    expect(cookie?.value).toBe("katie");
    expect(cookie?.httpOnly).toBe(true);
    expect(cookie?.sameSite).toBe("lax");
    expect(cookie?.maxAge).toBe(30 * 24 * 60 * 60);
  });
});

describe("readReferralCodeFromRequest", () => {
  it("reads normalized code from cookie", () => {
    const req = new NextRequest("http://localhost/register", {
      headers: { cookie: `${REFERRAL_COOKIE_NAME}=Alice` },
    });
    expect(readReferralCodeFromRequest(req)).toBe("alice");
  });

  it("returns null when cookie absent", () => {
    const req = new NextRequest("http://localhost/register");
    expect(readReferralCodeFromRequest(req)).toBeNull();
  });
});
