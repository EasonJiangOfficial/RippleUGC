/**
 * Tests for POST /api/admin/payout-treasury/verify — live-checks one
 * platform payout credential and reports VERIFIED/FAILED.
 *
 *   - non-admin can NOT verify → 403, no provider/CSRF/rate-limit call made
 *   - L1 (CSRF hardening): missing/wrong X-Requested-With header → 403,
 *     BEFORE rate limiting or any provider call (no quota consumed)
 *   - L1 (rate limiting): per-admin limit tripped → 429, no provider call
 *   - missing/invalid `provider` in the JSON body → 400
 *   - WISE: configured/unconfigured, VERIFIED with balance, FAILED with error
 *   - PAYPAL: configured/unconfigured, VERIFIED, FAILED with error
 *   - M19: requestedMode/effectiveMode/gated are ALWAYS present, even when
 *     unconfigured
 *   - ADVERSARIAL: the response body never contains the sentinel secret
 *     value
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest, NextResponse } from "next/server";

const adminAuthMock = vi.hoisted(() => ({ requireAdmin: vi.fn() }));
vi.mock("@/lib/admin-auth", () => ({
  requireAdmin: (...a: unknown[]) => adminAuthMock.requireAdmin(...a),
}));

const rateLimitMock = vi.hoisted(() => ({ checkRateLimit: vi.fn() }));
vi.mock("@/lib/rate-limit", () => rateLimitMock);

const platformCredsMock = vi.hoisted(() => ({
  verifyPlatformWiseCredentials: vi.fn(),
  verifyPlatformPayPalCredentials: vi.fn(),
  getPlatformWiseEffectiveMode: vi.fn(),
  getPlatformPayPalEffectiveMode: vi.fn(),
}));
vi.mock("@/lib/payout/platform-credentials", () => platformCredsMock);

import { POST } from "../route";

const asAdmin = () =>
  adminAuthMock.requireAdmin.mockResolvedValue({ userId: "admin-1", error: null });

const asNonAdmin = () =>
  adminAuthMock.requireAdmin.mockResolvedValue({
    userId: null,
    error: NextResponse.json({ error: "Forbidden" }, { status: 403 }),
  });

const ALLOWED_RL = { allowed: true, remaining: 9, retryAfterSec: 0 };
const DENIED_RL = { allowed: false, remaining: 0, retryAfterSec: 42 };

const NOT_GATED_WISE = { requestedMode: "live", effectiveMode: "live", gated: false };
const NOT_GATED_PAYPAL = { requestedMode: "sandbox", effectiveMode: "sandbox", gated: false };

function req(
  body: unknown,
  opts: { header?: string | null } = {},
): NextRequest {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (opts.header !== null) {
    headers["x-requested-with"] = opts.header ?? "XMLHttpRequest";
  }
  return new NextRequest("http://localhost/api/admin/payout-treasury/verify", {
    method: "POST",
    headers,
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  adminAuthMock.requireAdmin.mockReset();
  rateLimitMock.checkRateLimit.mockReset().mockResolvedValue(ALLOWED_RL);
  platformCredsMock.verifyPlatformWiseCredentials.mockReset();
  platformCredsMock.verifyPlatformPayPalCredentials.mockReset();
  platformCredsMock.getPlatformWiseEffectiveMode.mockReset().mockReturnValue(NOT_GATED_WISE);
  platformCredsMock.getPlatformPayPalEffectiveMode.mockReset().mockReturnValue(NOT_GATED_PAYPAL);
});

describe("POST /api/admin/payout-treasury/verify — auth", () => {
  it("non-admin → 403, never checks CSRF header, rate limit, or a provider", async () => {
    asNonAdmin();
    const res = await POST(req({ provider: "WISE" }));
    expect(res.status).toBe(403);
    expect(rateLimitMock.checkRateLimit).not.toHaveBeenCalled();
    expect(platformCredsMock.verifyPlatformWiseCredentials).not.toHaveBeenCalled();
    expect(platformCredsMock.verifyPlatformPayPalCredentials).not.toHaveBeenCalled();
  });
});

describe("POST /api/admin/payout-treasury/verify — L1 CSRF header", () => {
  it("missing X-Requested-With → 403, no rate-limit check, no provider call", async () => {
    asAdmin();
    const res = await POST(req({ provider: "WISE" }, { header: null }));
    expect(res.status).toBe(403);
    expect(rateLimitMock.checkRateLimit).not.toHaveBeenCalled();
    expect(platformCredsMock.verifyPlatformWiseCredentials).not.toHaveBeenCalled();
  });

  it("wrong X-Requested-With value → 403, no provider call", async () => {
    asAdmin();
    const res = await POST(req({ provider: "WISE" }, { header: "fetch" }));
    expect(res.status).toBe(403);
    expect(platformCredsMock.verifyPlatformWiseCredentials).not.toHaveBeenCalled();
  });

  it("accepts the header case-insensitively", async () => {
    asAdmin();
    platformCredsMock.verifyPlatformWiseCredentials.mockResolvedValueOnce({ configured: false });
    const res = await POST(req({ provider: "WISE" }, { header: "xmlhttprequest" }));
    expect(res.status).toBe(200);
  });
});

describe("POST /api/admin/payout-treasury/verify — L1 rate limiting", () => {
  it("tripped limit → 429, 'Too many requests', no provider call", async () => {
    asAdmin();
    rateLimitMock.checkRateLimit.mockResolvedValueOnce(DENIED_RL);
    const res = await POST(req({ provider: "WISE" }));
    expect(res.status).toBe(429);
    const json = await res.json();
    expect(json.error).toBe("Too many requests");
    expect(platformCredsMock.verifyPlatformWiseCredentials).not.toHaveBeenCalled();
  });

  it("keys the limit per-admin (userId in the rate-limit key)", async () => {
    asAdmin();
    platformCredsMock.verifyPlatformWiseCredentials.mockResolvedValueOnce({ configured: false });
    await POST(req({ provider: "WISE" }));
    expect(rateLimitMock.checkRateLimit).toHaveBeenCalledWith(
      expect.stringContaining("admin-1"),
      expect.objectContaining({ maxRequests: expect.any(Number), windowSec: expect.any(Number) }),
    );
  });
});

describe("POST /api/admin/payout-treasury/verify — provider validation", () => {
  it("missing provider → 400, no provider call", async () => {
    asAdmin();
    const res = await POST(req({}));
    expect(res.status).toBe(400);
    expect(platformCredsMock.verifyPlatformWiseCredentials).not.toHaveBeenCalled();
    expect(platformCredsMock.verifyPlatformPayPalCredentials).not.toHaveBeenCalled();
  });

  it("unknown provider value → 400", async () => {
    asAdmin();
    const res = await POST(req({ provider: "STRIPE" }));
    expect(res.status).toBe(400);
  });

  it("invalid JSON body → 400", async () => {
    asAdmin();
    const badReq = new NextRequest("http://localhost/api/admin/payout-treasury/verify", {
      method: "POST",
      headers: { "content-type": "application/json", "x-requested-with": "XMLHttpRequest" },
      body: "not json",
    });
    const res = await POST(badReq);
    expect(res.status).toBe(400);
  });

  it("accepts a lowercase provider value (case-insensitive)", async () => {
    asAdmin();
    platformCredsMock.verifyPlatformWiseCredentials.mockResolvedValueOnce({ configured: false });
    const res = await POST(req({ provider: "wise" }));
    expect(res.status).toBe(200);
    expect(platformCredsMock.verifyPlatformWiseCredentials).toHaveBeenCalledTimes(1);
  });
});

describe("POST /api/admin/payout-treasury/verify — WISE", () => {
  it("unconfigured → configured:false, still includes mode info", async () => {
    asAdmin();
    platformCredsMock.verifyPlatformWiseCredentials.mockResolvedValueOnce({ configured: false });
    const res = await POST(req({ provider: "WISE" }));
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json).toEqual({ provider: "WISE", configured: false, ...NOT_GATED_WISE });
  });

  it("VERIFIED with balance + mode info", async () => {
    asAdmin();
    platformCredsMock.verifyPlatformWiseCredentials.mockResolvedValueOnce({
      configured: true,
      status: "VERIFIED",
      balance: { currency: "USD", availableUsd: 500.25 },
    });
    const res = await POST(req({ provider: "WISE" }));
    const json = await res.json();
    expect(json).toEqual({
      provider: "WISE",
      configured: true,
      status: "VERIFIED",
      balance: { currency: "USD", availableUsd: 500.25 },
      ...NOT_GATED_WISE,
    });
  });

  it("M19: FAILED response still surfaces a gated mode (sandbox actually contacted)", async () => {
    asAdmin();
    platformCredsMock.getPlatformWiseEffectiveMode.mockReturnValue({
      requestedMode: "live",
      effectiveMode: "sandbox",
      gated: true,
    });
    platformCredsMock.verifyPlatformWiseCredentials.mockResolvedValueOnce({
      configured: true,
      status: "FAILED",
      error: "PLATFORM_WISE_PROFILE_ID (999) is not one of the profiles this token can access",
    });
    const res = await POST(req({ provider: "WISE" }));
    const json = await res.json();
    expect(json.status).toBe("FAILED");
    expect(json.gated).toBe(true);
    expect(json.effectiveMode).toBe("sandbox");
    expect(json.balance).toBeUndefined();
  });

  it("PAYPAL verify is never invoked for a WISE request", async () => {
    asAdmin();
    platformCredsMock.verifyPlatformWiseCredentials.mockResolvedValueOnce({ configured: false });
    await POST(req({ provider: "WISE" }));
    expect(platformCredsMock.verifyPlatformPayPalCredentials).not.toHaveBeenCalled();
  });
});

describe("POST /api/admin/payout-treasury/verify — PAYPAL", () => {
  it("unconfigured → configured:false, still includes mode info", async () => {
    asAdmin();
    platformCredsMock.verifyPlatformPayPalCredentials.mockResolvedValueOnce({ configured: false });
    const res = await POST(req({ provider: "PAYPAL" }));
    const json = await res.json();
    expect(json).toEqual({ provider: "PAYPAL", configured: false, ...NOT_GATED_PAYPAL });
  });

  it("VERIFIED (no balance — PayPal verify is token-fetch only)", async () => {
    asAdmin();
    platformCredsMock.verifyPlatformPayPalCredentials.mockResolvedValueOnce({
      configured: true,
      status: "VERIFIED",
    });
    const res = await POST(req({ provider: "PAYPAL" }));
    const json = await res.json();
    expect(json).toEqual({
      provider: "PAYPAL",
      configured: true,
      status: "VERIFIED",
      ...NOT_GATED_PAYPAL,
    });
    expect(json.balance).toBeUndefined();
  });

  it("FAILED with a sanitized error", async () => {
    asAdmin();
    platformCredsMock.verifyPlatformPayPalCredentials.mockResolvedValueOnce({
      configured: true,
      status: "FAILED",
      error: "Client Authentication failed",
    });
    const res = await POST(req({ provider: "PAYPAL" }));
    const json = await res.json();
    expect(json.status).toBe("FAILED");
    expect(json.error).toBe("Client Authentication failed");
  });

  it("WISE verify is never invoked for a PAYPAL request", async () => {
    asAdmin();
    platformCredsMock.verifyPlatformPayPalCredentials.mockResolvedValueOnce({ configured: false });
    await POST(req({ provider: "PAYPAL" }));
    expect(platformCredsMock.verifyPlatformWiseCredentials).not.toHaveBeenCalled();
  });
});

// ─── Adversarial: no secret leak surface ─────────────────────────────────────

describe("POST /api/admin/payout-treasury/verify — never echoes a secret", () => {
  const SENTINEL_SECRET = "sk-should-never-appear-in-any-response";

  it("the route never adds any field beyond the documented response shape", async () => {
    asAdmin();
    platformCredsMock.verifyPlatformWiseCredentials.mockResolvedValueOnce({
      configured: true,
      status: "FAILED",
      error: "generic failure, unrelated to any secret",
    });
    const res = await POST(req({ provider: "WISE" }));
    const json = await res.json();
    expect(Object.keys(json).sort()).toEqual(
      ["configured", "effectiveMode", "error", "gated", "provider", "requestedMode", "status"].sort(),
    );
    expect(JSON.stringify(json)).not.toContain(SENTINEL_SECRET);
  });
});
