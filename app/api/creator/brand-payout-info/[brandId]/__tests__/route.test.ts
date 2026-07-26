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
  creatorPayoutInfoHistory: {
    create: vi.fn(async () => ({ id: "h-1" })),
  },
  brandMembership: {
    findUnique: vi.fn(),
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

const mockGuardImpersonation = vi.hoisted(() =>
  vi.fn<() => Promise<Response | null>>(async () => null),
);
const mockFingerprint = vi.hoisted(() =>
  vi.fn(
    (d: {
      method: string;
      paypalEmail?: string;
      wiseEmail?: string;
      wisePaymentLink?: string;
    }) =>
      `fp(${d.method}:${d.paypalEmail ?? ""}:${d.wiseEmail ?? ""}:${d.wisePaymentLink ?? ""})`,
  ),
);
const mockCreateNotification = vi.hoisted(() =>
  vi.fn(async (..._a: unknown[]) => ({ ok: true })),
);

vi.mock("@/lib/session", () => ({
  requireSession: (...args: unknown[]) => mockRequireSession(...args),
}));

vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

vi.mock("@/lib/encrypt", () => ({
  encrypt: vi.fn((p: string) => `enc(${p})`),
  decrypt: (...args: unknown[]) => mockDecrypt(...(args as [string])),
}));

vi.mock("@/lib/admin/impersonation", () => ({
  guardAdminImpersonation: () => mockGuardImpersonation(),
}));

vi.mock("@/lib/payout/recipient-fingerprint", () => ({
  recipientFingerprint: (...a: unknown[]) =>
    mockFingerprint(...(a as [Parameters<typeof mockFingerprint>[0]])),
}));

vi.mock("@/lib/notification-service", () => ({
  createNotification: (...a: unknown[]) => mockCreateNotification(...a),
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
    mockGuardImpersonation.mockResolvedValue(null); // not impersonating by default
  });

  it("returns 401 when unauthenticated", async () => {
    unauth();

    const res = await GET(req(), ctx("brand-A"));
    expect(res.status).toBe(401);
  });

  it("returns method:null when no record exists", async () => {
    auth();
    mockPrisma.brandMembership.findUnique.mockResolvedValue({ id: "m-1" });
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

  it("S1: an admin acting-AS a creator is 403'd and NEVER decrypts destinations", async () => {
    auth();
    mockGuardImpersonation.mockResolvedValue(
      new Response(JSON.stringify({ error: "impersonation" }), { status: 403 }),
    );

    const res = await GET(req(), ctx("brand-A"));
    expect(res.status).toBe(403);
    expect(mockPrisma.creatorPayoutInfo.findUnique).not.toHaveBeenCalled();
    expect(mockDecrypt).not.toHaveBeenCalled();
  });

  it("S1/inv7: a FOREIGN brand (creator not a member) → 404, no payout record read", async () => {
    auth("creator-1");
    mockPrisma.brandMembership.findUnique.mockResolvedValue(null);

    const res = await GET(req(), ctx("brand-A"));
    expect(res.status).toBe(404);
    // Same 404 for foreign + unknown → no brand-existence oracle, no destination read.
    expect(mockPrisma.creatorPayoutInfo.findUnique).not.toHaveBeenCalled();
  });

  it("S1/inv7: an UNKNOWN brand yields the SAME 404 as a foreign brand", async () => {
    auth("creator-1");
    mockPrisma.brandMembership.findUnique.mockResolvedValue(null);

    const res = await GET(req(), ctx("does-not-exist"));
    expect(res.status).toBe(404);
  });

  it("returns decrypted details when record exists", async () => {
    auth();
    mockPrisma.brandMembership.findUnique.mockResolvedValue({ id: "m-1" });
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

  // ── acceptedMethods drives which rails the settings card offers ──────────
  describe("acceptedMethods", () => {
    it("lists only the providers a non-escrow brand has CONNECTED", async () => {
      auth();
      mockPrisma.brandMembership.findUnique.mockResolvedValue({ id: "m-1" });
      mockPrisma.creatorPayoutInfo.findUnique.mockResolvedValue(null);
      mockPrisma.user.findUnique.mockResolvedValue({
        brandName: "Acme",
        name: null,
        escrowEnabled: false,
      });
      mockPrisma.paymentIntegration.findMany.mockResolvedValue([{ provider: "WISE" }]);

      const body = await (await GET(req(), ctx("brand-A"))).json();

      // PayPal is absent because this brand cannot pay it — and there is no
      // PayPal connect control anywhere in the app for it to go and add one.
      expect(body.acceptedMethods).toEqual(["WISE"]);
      expect(body.defaultMethod).toBe("WISE");
    });

    it("an ESCROW brand offers BOTH rails despite connecting nothing itself", async () => {
      // Escrow brands are paid out by Ripple from PLATFORM credentials
      // (lib/escrow/disburse.ts dispatches real PAYPAL and WISE legs), so
      // judging them by their own `PaymentIntegration` rows would tell their
      // creators "this brand hasn't configured a payout method yet" about a
      // brand that can pay both.
      auth();
      mockPrisma.brandMembership.findUnique.mockResolvedValue({ id: "m-1" });
      mockPrisma.creatorPayoutInfo.findUnique.mockResolvedValue(null);
      mockPrisma.user.findUnique.mockResolvedValue({
        brandName: "Escrow Co",
        name: null,
        escrowEnabled: true,
      });
      mockPrisma.paymentIntegration.findMany.mockResolvedValue([]);

      const body = await (await GET(req(), ctx("brand-A"))).json();

      expect(body.acceptedMethods).toEqual(["PAYPAL", "WISE"]);
      expect(mockPrisma.paymentIntegration.findMany).not.toHaveBeenCalled();
    });
  });
});

// ── DELETE tests ───────────────────────────────────────────────────────────
describe("DELETE /api/creator/brand-payout-info/[brandId]", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGuardImpersonation.mockResolvedValue(null); // not impersonating by default
  });

  it("returns 401 when unauthenticated", async () => {
    unauth();
    const res = await DELETE(req(), ctx("brand-A"));
    expect(res.status).toBe(401);
  });

  it("S1: an admin acting-AS a creator is 403'd BEFORE any delete", async () => {
    auth("creator-1");
    mockGuardImpersonation.mockResolvedValue(
      new Response(JSON.stringify({ error: "impersonation" }), { status: 403 }),
    );

    const res = await DELETE(req(), ctx("brand-A"));
    expect(res.status).toBe(403);
    expect(mockPrisma.creatorPayoutInfo.deleteMany).not.toHaveBeenCalled();
  });

  it("deletes the record and returns { ok: true }", async () => {
    auth("creator-1");
    mockPrisma.creatorPayoutInfo.findUnique.mockResolvedValue({
      method: "WISE",
      details: `enc(${JSON.stringify({ wiseEmail: "old@wise.com" })})`,
    });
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

  it("S1/inv2: deleting an existing destination writes a history row (newFingerprint null) and notifies creator AND brand", async () => {
    auth("creator-1");
    mockPrisma.creatorPayoutInfo.findUnique.mockResolvedValue({
      method: "WISE",
      details: `enc(${JSON.stringify({ wiseEmail: "old@wise.com" })})`,
    });
    mockPrisma.creatorPayoutInfo.deleteMany.mockResolvedValue({ count: 1 });

    const res = await DELETE(req(), ctx("brand-A"));
    expect(res.status).toBe(200);

    expect(mockPrisma.creatorPayoutInfoHistory.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        creatorId: "creator-1",
        brandId: "brand-A",
        actorType: "CREATOR",
        realAdminId: null,
        method: "WISE",
        oldFingerprint: "fp(WISE::old@wise.com:)",
        newFingerprint: null,
      }),
    });
    const notifiedUserIds = mockCreateNotification.mock.calls.map(
      (c) => (c[0] as { userId: string }).userId,
    );
    expect(notifiedUserIds).toContain("creator-1");
    expect(notifiedUserIds).toContain("brand-A");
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
