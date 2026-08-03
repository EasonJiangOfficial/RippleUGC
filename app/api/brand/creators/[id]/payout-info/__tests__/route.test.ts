/**
 * Integration tests for GET /api/brand/creators/[id]/payout-info (brand view — redacted).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

// ── Hoisted mocks ──────────────────────────────────────────────────────────
const mockRequireBrandSession = vi.hoisted(() => vi.fn());

const mockPrisma = vi.hoisted(() => ({
  creatorPayoutInfo: {
    findUnique: vi.fn(),
  },
  brandMembership: {
    findUnique: vi.fn(),
  },
}));

const mockDecrypt = vi.hoisted(() =>
  vi.fn((ciphertext: string) => {
    const m = /^enc\(([\s\S]*)\)$/.exec(ciphertext);
    if (!m) throw new Error("bad ciphertext");
    return m[1];
  }),
);

vi.mock("@/lib/brand-auth", () => ({
  requireBrandManager: (...args: unknown[]) => mockRequireBrandSession(...args),
}));

vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

vi.mock("@/lib/encrypt", () => ({
  encrypt: vi.fn((p: string) => `enc(${p})`),
  decrypt: (...args: unknown[]) => mockDecrypt(...(args as [string])),
}));

import { GET } from "@/app/api/brand/creators/[id]/payout-info/route";

// ── Helpers ────────────────────────────────────────────────────────────────
function req(): NextRequest {
  return new NextRequest(
    "http://localhost/api/brand/creators/creator-A/payout-info",
    { method: "GET" },
  );
}

function ctx(id: string) {
  return { params: Promise.resolve({ id }) };
}

function forbidden() {
  mockRequireBrandSession.mockResolvedValue({
    userId: null,
    brandId: null,
    teamRole: null,
    error: new Response(JSON.stringify({ error: "Forbidden" }), {
      status: 403,
    }),
  });
}

function authAsBrand(brandId = "brand-1", teamRole: "OWNER" | "MANAGER" = "OWNER") {
  mockRequireBrandSession.mockResolvedValue({
    userId: brandId,
    brandId,
    teamRole,
    error: null,
  });
}

// ── Tests ──────────────────────────────────────────────────────────────────
describe("GET /api/brand/creators/[id]/payout-info (redacted)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("returns 403 when caller is not a brand user", async () => {
    forbidden();

    const res = await GET(req(), ctx("creator-A"));
    expect(res.status).toBe(403);
  });

  it("returns 403 when creator is not a member of this brand", async () => {
    authAsBrand("brand-1");
    mockPrisma.brandMembership.findUnique.mockResolvedValue(null);

    const res = await GET(req(), ctx("creator-A"));
    expect(res.status).toBe(403);
    const body = await res.json();
    expect(body.error).toMatch(/not a member/i);
  });

  it("returns { method: null } when no CreatorPayoutInfo exists", async () => {
    authAsBrand("brand-1");
    mockPrisma.brandMembership.findUnique.mockResolvedValue({ id: "m-1" });
    mockPrisma.creatorPayoutInfo.findUnique.mockResolvedValue(null);

    const res = await GET(req(), ctx("creator-A"));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toEqual({ method: null });
  });

  it("PAYPAL method → returns method + masked email only", async () => {
    authAsBrand("brand-1");
    mockPrisma.brandMembership.findUnique.mockResolvedValue({ id: "m-1" });
    mockPrisma.creatorPayoutInfo.findUnique.mockResolvedValue({
      method: "PAYPAL",
      details: `enc(${JSON.stringify({ paypalEmail: "jdoe@example.com" })})`,
    });

    const res = await GET(req(), ctx("creator-A"));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.method).toBe("PAYPAL");
    expect(body.paypalEmailMasked).toMatch(/\*/);
    // Should mask the local-part but keep domain intact
    expect(body.paypalEmailMasked).toMatch(/@example\.com$/);
    expect(body.hasPaymentLink).toBeUndefined();
    // Never returns raw email
    expect(JSON.stringify(body)).not.toContain("jdoe@example.com");
    expect(body.paypalEmail).toBeUndefined();
  });

  it("WISE with email only → masked email, hasPaymentLink=false", async () => {
    authAsBrand("brand-1");
    mockPrisma.brandMembership.findUnique.mockResolvedValue({ id: "m-1" });
    mockPrisma.creatorPayoutInfo.findUnique.mockResolvedValue({
      method: "WISE",
      details: `enc(${JSON.stringify({ wiseEmail: "jdoe@example.com" })})`,
    });

    const res = await GET(req(), ctx("creator-A"));
    const body = await res.json();
    expect(body.method).toBe("WISE");
    expect(body.wiseEmailMasked).toMatch(/@example\.com$/);
    expect(body.wiseEmailMasked).toMatch(/\*/);
    expect(body.hasPaymentLink).toBe(false);
    expect(JSON.stringify(body)).not.toContain("jdoe@example.com");
  });

  it("WISE with link only → no email mask, hasPaymentLink=true", async () => {
    authAsBrand("brand-1");
    mockPrisma.brandMembership.findUnique.mockResolvedValue({ id: "m-1" });
    mockPrisma.creatorPayoutInfo.findUnique.mockResolvedValue({
      method: "WISE",
      details: `enc(${JSON.stringify({
        wisePaymentLink: "https://wise.com/pay/me/alice",
      })})`,
    });

    const res = await GET(req(), ctx("creator-A"));
    const body = await res.json();
    expect(body.method).toBe("WISE");
    expect(body.wiseEmailMasked).toBeNull();
    expect(body.hasPaymentLink).toBe(true);
    // Never returns raw link
    expect(JSON.stringify(body)).not.toContain(
      "https://wise.com/pay/me/alice",
    );
    expect(body.wisePaymentLink).toBeUndefined();
  });

  it("masks jdoe@example.com → jd***@example.com format", async () => {
    authAsBrand("brand-1");
    mockPrisma.brandMembership.findUnique.mockResolvedValue({ id: "m-1" });
    mockPrisma.creatorPayoutInfo.findUnique.mockResolvedValue({
      method: "PAYPAL",
      details: `enc(${JSON.stringify({ paypalEmail: "jdoe@example.com" })})`,
    });

    const res = await GET(req(), ctx("creator-A"));
    const body = await res.json();
    // Visible length is min(2, user.length - 1) = min(2, 3) = 2
    // So jdoe → "jd" + "**" (length - visible = 4 - 2 = 2 asterisks)
    expect(body.paypalEmailMasked).toBe("jd**@example.com");
  });

  it("short 1-char username: a@example.com → *@example.com", async () => {
    authAsBrand("brand-1");
    mockPrisma.brandMembership.findUnique.mockResolvedValue({ id: "m-1" });
    mockPrisma.creatorPayoutInfo.findUnique.mockResolvedValue({
      method: "PAYPAL",
      details: `enc(${JSON.stringify({ paypalEmail: "a@example.com" })})`,
    });

    const res = await GET(req(), ctx("creator-A"));
    const body = await res.json();
    // user.length = 1, visibleLen = min(2, max(0,0)) = 0
    // masked = "*".repeat(max(1, 1 - 0)) = "*"
    // => "*@example.com"
    expect(body.paypalEmailMasked).toBe("*@example.com");
  });

  it("never returns raw paypalEmail, wiseEmail, or wisePaymentLink fields", async () => {
    authAsBrand("brand-1");
    mockPrisma.brandMembership.findUnique.mockResolvedValue({ id: "m-1" });
    mockPrisma.creatorPayoutInfo.findUnique.mockResolvedValue({
      method: "WISE",
      details: `enc(${JSON.stringify({
        wiseEmail: "jdoe@example.com",
        wisePaymentLink: "https://wise.com/pay/me/alice",
      })})`,
    });

    const res = await GET(req(), ctx("creator-A"));
    const body = await res.json();
    const serialized = JSON.stringify(body);
    expect(serialized).not.toContain("jdoe@example.com");
    expect(serialized).not.toContain("https://wise.com/pay/me/alice");
    expect(body.paypalEmail).toBeUndefined();
    expect(body.wiseEmail).toBeUndefined();
    expect(body.wisePaymentLink).toBeUndefined();
  });

  it("team member (role=MANAGER) can also view", async () => {
    authAsBrand("brand-1", "MANAGER");
    mockPrisma.brandMembership.findUnique.mockResolvedValue({ id: "m-1" });
    mockPrisma.creatorPayoutInfo.findUnique.mockResolvedValue({
      method: "PAYPAL",
      details: `enc(${JSON.stringify({ paypalEmail: "jdoe@example.com" })})`,
    });

    const res = await GET(req(), ctx("creator-A"));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.method).toBe("PAYPAL");
    expect(body.paypalEmailMasked).toBe("jd**@example.com");
  });
});
