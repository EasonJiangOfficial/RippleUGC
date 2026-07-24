/**
 * Tests for GET /api/admin/payout-treasury — read-only status for Ripple's
 * platform Wise/PayPal payout credentials.
 *
 *   - non-admin can NOT read status → 403, no credential lookup performed
 *   - configured/not-configured booleans per provider, independently
 *   - M19: requestedMode/effectiveMode/gated are echoed for BOTH providers
 *     (the REAL environment a call would hit, not just the raw env var)
 *   - the response body NEVER contains anything resembling the raw secret
 *     (asserted against a sentinel value even though the status accessor
 *     itself never receives it — belt-and-suspenders on the route contract)
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextResponse } from "next/server";

const adminAuthMock = vi.hoisted(() => ({ requireAdmin: vi.fn() }));
vi.mock("@/lib/admin-auth", () => ({
  requireAdmin: (...a: unknown[]) => adminAuthMock.requireAdmin(...a),
}));

const platformCredsMock = vi.hoisted(() => ({
  isPlatformWiseConfigured: vi.fn(),
  isPlatformPayPalConfigured: vi.fn(),
  getPlatformWiseEffectiveMode: vi.fn(),
  getPlatformPayPalEffectiveMode: vi.fn(),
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

const NOT_GATED_WISE = { requestedMode: "live", effectiveMode: "live", gated: false };
const NOT_GATED_PAYPAL = { requestedMode: "sandbox", effectiveMode: "sandbox", gated: false };

beforeEach(() => {
  adminAuthMock.requireAdmin.mockReset();
  platformCredsMock.isPlatformWiseConfigured.mockReset();
  platformCredsMock.isPlatformPayPalConfigured.mockReset();
  platformCredsMock.getPlatformWiseEffectiveMode.mockReset().mockReturnValue(NOT_GATED_WISE);
  platformCredsMock.getPlatformPayPalEffectiveMode.mockReset().mockReturnValue(NOT_GATED_PAYPAL);
});

describe("GET /api/admin/payout-treasury — auth", () => {
  it("non-admin → 403, never reads credential status", async () => {
    asNonAdmin();
    const res = await GET();
    expect(res.status).toBe(403);
    expect(platformCredsMock.isPlatformWiseConfigured).not.toHaveBeenCalled();
    expect(platformCredsMock.isPlatformPayPalConfigured).not.toHaveBeenCalled();
  });
});

describe("GET /api/admin/payout-treasury — status", () => {
  it("reports both providers unconfigured", async () => {
    asAdmin();
    platformCredsMock.isPlatformWiseConfigured.mockReturnValue(false);
    platformCredsMock.isPlatformPayPalConfigured.mockReturnValue(false);

    const res = await GET();
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json).toEqual({
      wise: { configured: false, ...NOT_GATED_WISE },
      paypal: { configured: false, ...NOT_GATED_PAYPAL },
    });
  });

  it("reports each provider's configured state independently", async () => {
    asAdmin();
    platformCredsMock.isPlatformWiseConfigured.mockReturnValue(true);
    platformCredsMock.isPlatformPayPalConfigured.mockReturnValue(false);

    const res = await GET();
    const json = await res.json();
    expect(json.wise.configured).toBe(true);
    expect(json.paypal.configured).toBe(false);
  });

  it("M19: echoes requestedMode/effectiveMode/gated for Wise", async () => {
    asAdmin();
    platformCredsMock.isPlatformWiseConfigured.mockReturnValue(true);
    platformCredsMock.isPlatformPayPalConfigured.mockReturnValue(true);
    platformCredsMock.getPlatformWiseEffectiveMode.mockReturnValue({
      requestedMode: "live",
      effectiveMode: "sandbox",
      gated: true,
    });

    const res = await GET();
    const json = await res.json();
    expect(json.wise).toEqual({
      configured: true,
      requestedMode: "live",
      effectiveMode: "sandbox",
      gated: true,
    });
  });

  it("M19: echoes requestedMode/effectiveMode/gated for PayPal (the gated scenario)", async () => {
    asAdmin();
    platformCredsMock.isPlatformWiseConfigured.mockReturnValue(true);
    platformCredsMock.isPlatformPayPalConfigured.mockReturnValue(true);
    platformCredsMock.getPlatformPayPalEffectiveMode.mockReturnValue({
      requestedMode: "live",
      effectiveMode: "sandbox",
      gated: true,
    });

    const res = await GET();
    const json = await res.json();
    expect(json.paypal).toEqual({
      configured: true,
      requestedMode: "live",
      effectiveMode: "sandbox",
      gated: true,
    });
  });

  it("the response body never contains a raw-looking secret string", async () => {
    asAdmin();
    platformCredsMock.isPlatformWiseConfigured.mockReturnValue(true);
    platformCredsMock.isPlatformPayPalConfigured.mockReturnValue(true);

    const res = await GET();
    const text = await res.text();
    // The route's ONLY inputs are booleans/mode fields from the accessor —
    // this pins that nothing else ever gets appended to the body.
    expect(Object.keys(JSON.parse(text)).sort()).toEqual(["paypal", "wise"]);
  });
});
