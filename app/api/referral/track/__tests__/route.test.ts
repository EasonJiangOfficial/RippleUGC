/**
 * Tests for GET /api/referral/track.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({
  checkRateLimit: vi.fn(),
  getClientIp: vi.fn(),
  getServerSession: vi.fn(),
  trackReferralClick: vi.fn(),
  hashIp: vi.fn(),
  setReferralCookie: vi.fn(),
  resolveReferralCode: vi.fn(),
  isReferralProgramActive: vi.fn(),
  getReferralProgramSettings: vi.fn(),
}));

vi.mock("@/lib/rate-limit", () => ({
  checkRateLimit: (...a: unknown[]) => mocks.checkRateLimit(...a),
  getClientIp: (...a: unknown[]) => mocks.getClientIp(...a),
}));
vi.mock("next-auth", () => ({
  getServerSession: (...a: unknown[]) => mocks.getServerSession(...a),
}));
vi.mock("@/lib/auth", () => ({ authOptions: { providers: [] } }));
vi.mock("@/lib/referral/attribution", () => ({
  trackReferralClick: (...a: unknown[]) => mocks.trackReferralClick(...a),
}));
vi.mock("@/lib/referral/cookie", () => ({
  hashIp: (...a: unknown[]) => mocks.hashIp(...a),
  setReferralCookie: (...a: unknown[]) => mocks.setReferralCookie(...a),
  REFERRAL_COOKIE_NAME: "ripple_ref",
}));
vi.mock("@/lib/referral/codes", () => ({
  normalizeReferralCode: (c: string) => c.trim().toLowerCase(),
  resolveReferralCode: (...a: unknown[]) => mocks.resolveReferralCode(...a),
}));
vi.mock("@/lib/referral/settings", () => ({
  isReferralProgramActive: (...a: unknown[]) => mocks.isReferralProgramActive(...a),
  getReferralProgramSettings: (...a: unknown[]) => mocks.getReferralProgramSettings(...a),
}));

import { GET } from "../route";

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getClientIp.mockReturnValue("203.0.113.1");
  mocks.checkRateLimit.mockResolvedValue({ allowed: true, remaining: 29, retryAfterSec: 0 });
  mocks.getServerSession.mockResolvedValue(null);
  mocks.isReferralProgramActive.mockResolvedValue(true);
  mocks.resolveReferralCode.mockResolvedValue({ id: "code-1", userId: "u1", code: "katie" });
  mocks.getReferralProgramSettings.mockResolvedValue({ attributionWindowDays: 30 });
  mocks.hashIp.mockReturnValue("iphash");
  mocks.trackReferralClick.mockResolvedValue({ tracked: true });
});

describe("GET /api/referral/track", () => {
  it("redirects anonymous users to /register with ref preserved", async () => {
    const res = await GET(
      new NextRequest("http://localhost/api/referral/track?ref=KATIE"),
    );
    expect(res.status).toBe(307);
    expect(res.headers.get("location")).toBe("http://localhost/register?ref=katie");
    expect(mocks.trackReferralClick).toHaveBeenCalledWith("katie", "iphash");
    expect(mocks.setReferralCookie).toHaveBeenCalled();
  });

  it("redirects signed-in users to /pricing", async () => {
    mocks.getServerSession.mockResolvedValue({ user: { id: "u1" } });
    const res = await GET(
      new NextRequest("http://localhost/api/referral/track?ref=katie"),
    );
    expect(res.headers.get("location")).toBe("http://localhost/pricing?ref=katie");
  });

  it("returns 429 when rate limited", async () => {
    mocks.checkRateLimit.mockResolvedValue({ allowed: false, remaining: 0, retryAfterSec: 12 });
    const res = await GET(
      new NextRequest("http://localhost/api/referral/track?ref=katie"),
    );
    expect(res.status).toBe(429);
    expect(mocks.trackReferralClick).not.toHaveBeenCalled();
  });

  it("redirects without tracking when program inactive", async () => {
    mocks.isReferralProgramActive.mockResolvedValue(false);
    const res = await GET(
      new NextRequest("http://localhost/api/referral/track?ref=katie"),
    );
    expect(res.status).toBe(307);
    expect(mocks.trackReferralClick).not.toHaveBeenCalled();
    expect(mocks.setReferralCookie).not.toHaveBeenCalled();
  });

  it("redirects home when ref missing", async () => {
    const res = await GET(new NextRequest("http://localhost/api/referral/track"));
    expect(res.headers.get("location")).toBe("http://localhost/");
  });
});
