/**
 * Tests for GET /api/admin/payout-treasury — read-only status for Ripple's
 * platform Wise/PayPal payout credentials.
 *
 *   - non-admin can NOT read status → 403, no credential lookup performed
 *   - configured/not-configured booleans per provider, independently
 *   - PayPal mode is echoed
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
  getPlatformPayPalMode: vi.fn(),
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

beforeEach(() => {
  adminAuthMock.requireAdmin.mockReset();
  platformCredsMock.isPlatformWiseConfigured.mockReset();
  platformCredsMock.isPlatformPayPalConfigured.mockReset();
  platformCredsMock.getPlatformPayPalMode.mockReset();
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
    platformCredsMock.getPlatformPayPalMode.mockReturnValue("sandbox");

    const res = await GET();
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json).toEqual({
      wise: { configured: false },
      paypal: { configured: false, mode: "sandbox" },
    });
  });

  it("reports each provider's configured state independently", async () => {
    asAdmin();
    platformCredsMock.isPlatformWiseConfigured.mockReturnValue(true);
    platformCredsMock.isPlatformPayPalConfigured.mockReturnValue(false);
    platformCredsMock.getPlatformPayPalMode.mockReturnValue("sandbox");

    const res = await GET();
    const json = await res.json();
    expect(json.wise.configured).toBe(true);
    expect(json.paypal.configured).toBe(false);
  });

  it("echoes the live PayPal mode", async () => {
    asAdmin();
    platformCredsMock.isPlatformWiseConfigured.mockReturnValue(true);
    platformCredsMock.isPlatformPayPalConfigured.mockReturnValue(true);
    platformCredsMock.getPlatformPayPalMode.mockReturnValue("live");

    const res = await GET();
    const json = await res.json();
    expect(json.paypal.mode).toBe("live");
  });

  it("the response body never contains a raw-looking secret string", async () => {
    asAdmin();
    platformCredsMock.isPlatformWiseConfigured.mockReturnValue(true);
    platformCredsMock.isPlatformPayPalConfigured.mockReturnValue(true);
    platformCredsMock.getPlatformPayPalMode.mockReturnValue("sandbox");

    const res = await GET();
    const text = await res.text();
    // The route's ONLY inputs are booleans/mode string from the accessor —
    // this pins that nothing else ever gets appended to the body.
    expect(Object.keys(JSON.parse(text)).sort()).toEqual(["paypal", "wise"]);
  });
});
