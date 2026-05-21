/**
 * Integration tests for GET /api/brand/integrations.
 * Validates auth gating, redacted status payload for PayPal/Wise rows,
 * and empty-state handling. Uses vi.hoisted + vi.mock against
 * @/lib/prisma and @/lib/brand-auth.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextResponse } from "next/server";

// ── Hoisted mocks ──────────────────────────────────────────────────────────
const mocks = vi.hoisted(() => ({
  prisma: {
    paymentIntegration: {
      findMany: vi.fn(),
    },
  },
  requireBrandSession: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));
vi.mock("@/lib/brand-auth", () => ({
  requireBrandSession: mocks.requireBrandSession,
}));

// ── Imports (after mocks) ──────────────────────────────────────────────────
import { GET } from "@/app/api/brand/integrations/route";

function seedOwner(brandId = "brand-1") {
  mocks.requireBrandSession.mockResolvedValue({
    userId: brandId,
    brandId,
    teamRole: "OWNER",
    error: null,
  });
}

function seedManager(brandId = "brand-1") {
  mocks.requireBrandSession.mockResolvedValue({
    userId: "mgr-user",
    brandId,
    teamRole: "MANAGER",
    error: null,
  });
}

describe("GET /api/brand/integrations", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("returns 401 when unauthenticated", async () => {
    mocks.requireBrandSession.mockResolvedValue({
      userId: null,
      brandId: null,
      teamRole: null,
      error: NextResponse.json({ error: "Unauthorized" }, { status: 401 }),
    });

    const res = await GET();
    expect(res.status).toBe(401);
  });

  it("returns 403 for non-brand user", async () => {
    mocks.requireBrandSession.mockResolvedValue({
      userId: null,
      brandId: null,
      teamRole: null,
      error: NextResponse.json({ error: "Forbidden" }, { status: 403 }),
    });

    const res = await GET();
    expect(res.status).toBe(403);
  });

  it("empty state: no integrations → { paypal: null, wise: null }", async () => {
    seedOwner();
    mocks.prisma.paymentIntegration.findMany.mockResolvedValue([]);

    const res = await GET();
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toEqual({ paypal: null, wise: null });
  });

  it("returns both PayPal + Wise status with no raw credentials exposed", async () => {
    seedOwner();
    const testedAt = new Date("2026-04-01T12:00:00Z");
    mocks.prisma.paymentIntegration.findMany.mockResolvedValue([
      {
        provider: "PAYPAL",
        status: "CONNECTED",
        paypalLive: false,
        paypalClientId: "enc-client-id",
        paypalClientSecret: "enc-client-secret",
        lastTestedAt: testedAt,
        lastError: null,
      },
      {
        provider: "WISE",
        status: "CONNECTED",
        wiseLive: true,
        wiseApiToken: "enc-token",
        wiseProfileId: 42,
        lastTestedAt: testedAt,
        lastError: null,
      },
    ]);

    const res = await GET();
    expect(res.status).toBe(200);
    const body = await res.json();

    expect(body.paypal).toMatchObject({
      connected: true,
      live: false,
      lastTestedAt: testedAt.toISOString(),
      lastError: null,
    });
    expect(body.wise).toMatchObject({
      connected: true,
      live: true,
      profileName: "Profile #42",
      lastTestedAt: testedAt.toISOString(),
      lastError: null,
    });

    // Credentials must NEVER be returned
    const serialized = JSON.stringify(body);
    expect(serialized).not.toContain("enc-client-id");
    expect(serialized).not.toContain("enc-client-secret");
    expect(serialized).not.toContain("enc-token");
  });

  it("PayPal with status=ERROR shows lastError and connected: false", async () => {
    seedOwner();
    const testedAt = new Date("2026-04-02T00:00:00Z");
    mocks.prisma.paymentIntegration.findMany.mockResolvedValue([
      {
        provider: "PAYPAL",
        status: "ERROR",
        paypalLive: false,
        lastTestedAt: testedAt,
        lastError: "Invalid client credentials",
      },
    ]);

    const res = await GET();
    const body = await res.json();
    expect(body.paypal.connected).toBe(false);
    expect(body.paypal.lastError).toBe("Invalid client credentials");
    expect(body.wise).toBeNull();
  });

  it("MANAGER role can view integrations (read-only)", async () => {
    seedManager("brand-2");
    mocks.prisma.paymentIntegration.findMany.mockResolvedValue([
      {
        provider: "PAYPAL",
        status: "CONNECTED",
        paypalLive: false,
        lastTestedAt: new Date("2026-04-03T00:00:00Z"),
        lastError: null,
      },
    ]);

    const res = await GET();
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.paypal.connected).toBe(true);
    // Confirm findMany scoped by the MANAGER's brandId
    expect(mocks.prisma.paymentIntegration.findMany).toHaveBeenCalledWith({
      where: { brandId: "brand-2" },
    });
  });
});
