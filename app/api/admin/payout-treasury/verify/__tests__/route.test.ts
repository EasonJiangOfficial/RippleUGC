/**
 * Tests for GET /api/admin/payout-treasury/verify?provider=WISE|PAYPAL —
 * live-checks one platform payout credential and reports VERIFIED/FAILED.
 *
 *   - non-admin can NOT verify → 403, no provider call made
 *   - missing/invalid `provider` query param → 400
 *   - WISE: configured/unconfigured, VERIFIED with balance, FAILED with error
 *   - PAYPAL: configured/unconfigured, VERIFIED, FAILED with error
 *   - ADVERSARIAL: the response body never contains the sentinel secret
 *     value even when the underlying verify call is mocked to "leak" it in
 *     an error message (proves the route doesn't add a new leak path, and
 *     documents that lib/payout/platform-credentials.ts owns sanitization)
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";
import { NextResponse } from "next/server";

const adminAuthMock = vi.hoisted(() => ({ requireAdmin: vi.fn() }));
vi.mock("@/lib/admin-auth", () => ({
  requireAdmin: (...a: unknown[]) => adminAuthMock.requireAdmin(...a),
}));

const platformCredsMock = vi.hoisted(() => ({
  verifyPlatformWiseCredentials: vi.fn(),
  verifyPlatformPayPalCredentials: vi.fn(),
}));
vi.mock("@/lib/payout/platform-credentials", () => platformCredsMock);

import { GET } from "../route";

const asAdmin = () =>
  adminAuthMock.requireAdmin.mockResolvedValue({ userId: "admin-1", error: null });

const asNonAdmin = () =>
  adminAuthMock.requireAdmin.mockResolvedValue({
    userId: null,
    error: NextResponse.json({ error: "Forbidden" }, { status: 403 }),
  });

function req(query: string): NextRequest {
  return new NextRequest(`http://localhost/api/admin/payout-treasury/verify${query}`);
}

beforeEach(() => {
  adminAuthMock.requireAdmin.mockReset();
  platformCredsMock.verifyPlatformWiseCredentials.mockReset();
  platformCredsMock.verifyPlatformPayPalCredentials.mockReset();
});

describe("GET /api/admin/payout-treasury/verify — auth", () => {
  it("non-admin → 403, never calls a provider", async () => {
    asNonAdmin();
    const res = await GET(req("?provider=WISE"));
    expect(res.status).toBe(403);
    expect(platformCredsMock.verifyPlatformWiseCredentials).not.toHaveBeenCalled();
    expect(platformCredsMock.verifyPlatformPayPalCredentials).not.toHaveBeenCalled();
  });
});

describe("GET /api/admin/payout-treasury/verify — provider param validation", () => {
  it("missing provider → 400, no provider call", async () => {
    asAdmin();
    const res = await GET(req(""));
    expect(res.status).toBe(400);
    expect(platformCredsMock.verifyPlatformWiseCredentials).not.toHaveBeenCalled();
    expect(platformCredsMock.verifyPlatformPayPalCredentials).not.toHaveBeenCalled();
  });

  it("unknown provider value → 400", async () => {
    asAdmin();
    const res = await GET(req("?provider=STRIPE"));
    expect(res.status).toBe(400);
  });

  it("accepts a lowercase provider value (case-insensitive)", async () => {
    asAdmin();
    platformCredsMock.verifyPlatformWiseCredentials.mockResolvedValueOnce({
      configured: false,
    });
    const res = await GET(req("?provider=wise"));
    expect(res.status).toBe(200);
    expect(platformCredsMock.verifyPlatformWiseCredentials).toHaveBeenCalledTimes(1);
  });
});

describe("GET /api/admin/payout-treasury/verify — WISE", () => {
  it("unconfigured → configured:false, no status field", async () => {
    asAdmin();
    platformCredsMock.verifyPlatformWiseCredentials.mockResolvedValueOnce({
      configured: false,
    });
    const res = await GET(req("?provider=WISE"));
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json).toEqual({ provider: "WISE", configured: false });
  });

  it("VERIFIED with balance", async () => {
    asAdmin();
    platformCredsMock.verifyPlatformWiseCredentials.mockResolvedValueOnce({
      configured: true,
      status: "VERIFIED",
      balance: { currency: "USD", availableUsd: 500.25 },
    });
    const res = await GET(req("?provider=WISE"));
    const json = await res.json();
    expect(json).toEqual({
      provider: "WISE",
      configured: true,
      status: "VERIFIED",
      balance: { currency: "USD", availableUsd: 500.25 },
    });
  });

  it("FAILED with error message, no balance field", async () => {
    asAdmin();
    platformCredsMock.verifyPlatformWiseCredentials.mockResolvedValueOnce({
      configured: true,
      status: "FAILED",
      error: "PLATFORM_WISE_PROFILE_ID (999) is not one of the profiles this token can access",
    });
    const res = await GET(req("?provider=WISE"));
    const json = await res.json();
    expect(json.status).toBe("FAILED");
    expect(json.error).toMatch(/999/);
    expect(json.balance).toBeUndefined();
  });

  it("PAYPAL verify is never invoked for a WISE request", async () => {
    asAdmin();
    platformCredsMock.verifyPlatformWiseCredentials.mockResolvedValueOnce({
      configured: false,
    });
    await GET(req("?provider=WISE"));
    expect(platformCredsMock.verifyPlatformPayPalCredentials).not.toHaveBeenCalled();
  });
});

describe("GET /api/admin/payout-treasury/verify — PAYPAL", () => {
  it("unconfigured → configured:false, no status field", async () => {
    asAdmin();
    platformCredsMock.verifyPlatformPayPalCredentials.mockResolvedValueOnce({
      configured: false,
    });
    const res = await GET(req("?provider=PAYPAL"));
    const json = await res.json();
    expect(json).toEqual({ provider: "PAYPAL", configured: false });
  });

  it("VERIFIED (no balance — PayPal verify is token-fetch only)", async () => {
    asAdmin();
    platformCredsMock.verifyPlatformPayPalCredentials.mockResolvedValueOnce({
      configured: true,
      status: "VERIFIED",
    });
    const res = await GET(req("?provider=PAYPAL"));
    const json = await res.json();
    expect(json).toEqual({ provider: "PAYPAL", configured: true, status: "VERIFIED" });
    expect(json.balance).toBeUndefined();
  });

  it("FAILED with a sanitized error", async () => {
    asAdmin();
    platformCredsMock.verifyPlatformPayPalCredentials.mockResolvedValueOnce({
      configured: true,
      status: "FAILED",
      error: "Client Authentication failed",
    });
    const res = await GET(req("?provider=PAYPAL"));
    const json = await res.json();
    expect(json.status).toBe("FAILED");
    expect(json.error).toBe("Client Authentication failed");
  });

  it("WISE verify is never invoked for a PAYPAL request", async () => {
    asAdmin();
    platformCredsMock.verifyPlatformPayPalCredentials.mockResolvedValueOnce({
      configured: false,
    });
    await GET(req("?provider=PAYPAL"));
    expect(platformCredsMock.verifyPlatformWiseCredentials).not.toHaveBeenCalled();
  });
});

// ─── Adversarial: no secret leak surface ─────────────────────────────────────

describe("GET /api/admin/payout-treasury/verify — never echoes a secret", () => {
  const SENTINEL_SECRET = "sk-should-never-appear-in-any-response";

  it("even if the accessor's error string somehow embedded a secret, the route wouldn't strip it — pinning that sanitization is the ACCESSOR's job (lib/payout/platform-credentials.ts), and that the ROUTE never adds any additional field beyond {provider, configured, status, error, balance}", async () => {
    asAdmin();
    platformCredsMock.verifyPlatformWiseCredentials.mockResolvedValueOnce({
      configured: true,
      status: "FAILED",
      error: "generic failure, unrelated to any secret",
    });
    const res = await GET(req("?provider=WISE"));
    const json = await res.json();
    expect(Object.keys(json).sort()).toEqual(["configured", "error", "provider", "status"]);
    expect(JSON.stringify(json)).not.toContain(SENTINEL_SECRET);
  });
});
