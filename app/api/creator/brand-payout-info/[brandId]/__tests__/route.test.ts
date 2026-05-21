/**
 * Integration tests for /api/creator/brand-payout-info/[brandId] (GET + DELETE).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

// ── Hoisted mocks ──────────────────────────────────────────────────────────
const mockRequireSession = vi.hoisted(() => vi.fn());

const mockPrisma = vi.hoisted(() => ({
  creatorPayoutInfo: {
    findUnique: vi.fn(),
    deleteMany: vi.fn(),
  },
  user: {
    findUnique: vi.fn(),
  },
  paymentIntegration: {
    findMany: vi.fn(),
  },
}));

const mockDecrypt = vi.hoisted(() =>
  vi.fn((ciphertext: string) => {
    const m = /^enc\(([\s\S]*)\)$/.exec(ciphertext);
    if (!m) throw new Error("bad ciphertext");
    return m[1];
  }),
);

vi.mock("@/lib/session", () => ({
  requireSession: (...args: unknown[]) => mockRequireSession(...args),
}));

vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

vi.mock("@/lib/encrypt", () => ({
  encrypt: vi.fn((p: string) => `enc(${p})`),
  decrypt: (...args: unknown[]) => mockDecrypt(...(args as [string])),
}));

import {
  GET,
  DELETE,
} from "@/app/api/creator/brand-payout-info/[brandId]/route";

// ── Helpers ────────────────────────────────────────────────────────────────
function req(): NextRequest {
  return new NextRequest(
    "http://localhost/api/creator/brand-payout-info/brand-A",
    { method: "GET" },
  );
}

function ctx(brandId: string) {
  return { params: Promise.resolve({ brandId }) };
}

function unauth() {
  mockRequireSession.mockResolvedValue({
    userId: null,
    error: new Response(JSON.stringify({ error: "Unauthorized" }), {
      status: 401,
    }),
  });
}

function auth(userId = "creator-1") {
  mockRequireSession.mockResolvedValue({
    userId,
    session: { user: { id: userId } },
    error: null,
  });
}

// ── GET tests ──────────────────────────────────────────────────────────────
describe("GET /api/creator/brand-payout-info/[brandId]", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("returns 401 when unauthenticated", async () => {
    unauth();

    const res = await GET(req(), ctx("brand-A"));
    expect(res.status).toBe(401);
  });

  it("returns method:null when no record exists", async () => {
    auth();
    mockPrisma.creatorPayoutInfo.findUnique.mockResolvedValue(null);
    mockPrisma.user.findUnique.mockResolvedValue({
      brandName: "Acme",
      name: null,
    });
    mockPrisma.paymentIntegration.findMany.mockResolvedValue([]);

    const res = await GET(req(), ctx("brand-A"));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.method).toBeNull();
    expect(body.details).toBeNull();
    expect(body.brandId).toBe("brand-A");
    expect(body.brandName).toBe("Acme");
  });

  it("returns decrypted details when record exists", async () => {
    auth();
    const plaintext = JSON.stringify({ paypalEmail: "alice@example.com" });
    mockPrisma.creatorPayoutInfo.findUnique.mockResolvedValue({
      method: "PAYPAL",
      details: `enc(${plaintext})`,
      updatedAt: new Date("2025-01-01T00:00:00Z"),
    });
    mockPrisma.user.findUnique.mockResolvedValue({
      brandName: "Acme",
      name: null,
    });
    mockPrisma.paymentIntegration.findMany.mockResolvedValue([
      { provider: "PAYPAL" },
    ]);

    const res = await GET(req(), ctx("brand-A"));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.method).toBe("PAYPAL");
    expect(body.details).toEqual({ paypalEmail: "alice@example.com" });
    expect(body.brandId).toBe("brand-A");
    expect(body.brandName).toBe("Acme");
    expect(mockDecrypt).toHaveBeenCalledWith(`enc(${plaintext})`);
  });
});

// ── DELETE tests ───────────────────────────────────────────────────────────
describe("DELETE /api/creator/brand-payout-info/[brandId]", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("returns 401 when unauthenticated", async () => {
    unauth();
    const res = await DELETE(req(), ctx("brand-A"));
    expect(res.status).toBe(401);
  });

  it("deletes the record and returns { ok: true }", async () => {
    auth("creator-1");
    mockPrisma.creatorPayoutInfo.deleteMany.mockResolvedValue({ count: 1 });

    const res = await DELETE(req(), ctx("brand-A"));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toEqual({ ok: true });

    const arg = mockPrisma.creatorPayoutInfo.deleteMany.mock.calls[0][0];
    expect(arg).toEqual({
      where: { creatorId: "creator-1", brandId: "brand-A" },
    });
  });

  it("no-op when record doesn't exist (deleteMany returns count 0) still returns ok", async () => {
    auth("creator-1");
    mockPrisma.creatorPayoutInfo.deleteMany.mockResolvedValue({ count: 0 });

    const res = await DELETE(req(), ctx("brand-A"));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toEqual({ ok: true });
  });
});
