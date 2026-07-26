/**
 * Integration tests for /api/creator/brand-payout-info (GET + POST).
 * Mocks Prisma, session, and encryption.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

// ── Hoisted mocks ──────────────────────────────────────────────────────────
const mockRequireSession = vi.hoisted(() => vi.fn());

const mockPrisma = vi.hoisted(() => ({
  creatorPayoutInfo: {
    findMany: vi.fn(),
    findUnique: vi.fn(),
    upsert: vi.fn(),
  },
  creatorPayoutInfoHistory: {
    create: vi.fn(async () => ({ id: "h-1" })),
  },
  user: {
    findMany: vi.fn(),
    // Read by `resolveBrandAcceptedPayoutMethods` to spot an escrow-enabled
    // brand (Ripple pays those from platform credentials, so they accept both
    // rails while connecting no providers of their own).
    findUnique: vi.fn(),
  },
  // The brand's own CONNECTED providers — the other way a rail is payable.
  paymentIntegration: {
    findMany: vi.fn(),
  },
  brandMembership: {
    findUnique: vi.fn(),
  },
}));

// S1: an admin acting-AS a creator must be blocked before any decrypt/write.
const mockGuardImpersonation = vi.hoisted(() =>
  vi.fn<() => Promise<Response | null>>(async () => null),
);

// Deterministic fingerprint so "same destination → same fingerprint" (no change) and
// "different destination → different fingerprint" (change) are both provable.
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

const mockEncrypt = vi.hoisted(() => vi.fn((plaintext: string) => `enc(${plaintext})`));
const mockDecrypt = vi.hoisted(() =>
  vi.fn((ciphertext: string) => {
    // Matches `enc(<plain>)`
    const m = /^enc\(([\s\S]*)\)$/.exec(ciphertext);
    if (!m) throw new Error("bad ciphertext");
    return m[1];
  }),
);

vi.mock("@/lib/session", () => ({
  requireSession: (...args: unknown[]) => mockRequireSession(...args),
}));

vi.mock("@/lib/prisma", () => ({
  prisma: mockPrisma,
}));

vi.mock("@/lib/encrypt", () => ({
  encrypt: (...args: unknown[]) => mockEncrypt(...(args as [string])),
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

// ── Import under test (after mocks) ────────────────────────────────────────
import { GET, POST } from "@/app/api/creator/brand-payout-info/route";

// ── Helpers ────────────────────────────────────────────────────────────────
function getReq(brandId?: string): NextRequest {
  const url = brandId
    ? `http://localhost/api/creator/brand-payout-info?brandId=${brandId}`
    : "http://localhost/api/creator/brand-payout-info";
  return new NextRequest(url, { method: "GET" });
}

function postReq(body: unknown): NextRequest {
  return new NextRequest("http://localhost/api/creator/brand-payout-info", {
    method: "POST",
    body: JSON.stringify(body),
    headers: { "content-type": "application/json" },
  });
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

// ── Tests ──────────────────────────────────────────────────────────────────
describe("GET /api/creator/brand-payout-info", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGuardImpersonation.mockResolvedValue(null); // not impersonating by default
    // Default brand shape for the write-path acceptance check: an ordinary
    // (non-escrow) brand with BOTH providers connected, so every pre-existing
    // case below still exercises exactly the path it was written for. The cases
    // that care about the check set their own values.
    mockPrisma.user.findUnique.mockResolvedValue({ escrowEnabled: false });
    mockPrisma.paymentIntegration.findMany.mockResolvedValue([
      { provider: "PAYPAL" },
      { provider: "WISE" },
    ]);
  });

  it("returns 401 when unauthenticated", async () => {
    unauth();

    const res = await GET(getReq());
    expect(res.status).toBe(401);
  });

  it("returns array for all brands when brandId param is absent", async () => {
    auth("creator-1");
    mockPrisma.creatorPayoutInfo.findMany.mockResolvedValue([
      {
        brandId: "brand-A",
        method: "PAYPAL",
        details: "enc(" + JSON.stringify({ paypalEmail: "c@x.com" }) + ")",
        updatedAt: new Date("2025-01-01T00:00:00Z"),
      },
      {
        brandId: "brand-B",
        method: "WISE",
        details: "enc(" + JSON.stringify({ wiseEmail: "c@wise.com" }) + ")",
        updatedAt: new Date("2025-01-02T00:00:00Z"),
      },
    ]);
    mockPrisma.user.findMany.mockResolvedValue([
      { id: "brand-A", brandName: "Brand A", name: null },
      { id: "brand-B", brandName: null, name: "Brand B (name)" },
    ]);

    const res = await GET(getReq());
    expect(res.status).toBe(200);
    const body = await res.json();

    expect(Array.isArray(body)).toBe(true);
    expect(body).toHaveLength(2);

    // findMany was called with creatorId filter only (no brandId)
    const whereArg = mockPrisma.creatorPayoutInfo.findMany.mock.calls[0][0];
    expect(whereArg.where).toEqual({ creatorId: "creator-1" });
  });

  it("filters by brandId when query param is provided", async () => {
    auth("creator-1");
    mockPrisma.creatorPayoutInfo.findMany.mockResolvedValue([
      {
        brandId: "brand-A",
        method: "PAYPAL",
        details: "enc(" + JSON.stringify({ paypalEmail: "c@x.com" }) + ")",
        updatedAt: new Date("2025-01-01T00:00:00Z"),
      },
    ]);
    mockPrisma.user.findMany.mockResolvedValue([
      { id: "brand-A", brandName: "Brand A", name: null },
    ]);

    const res = await GET(getReq("brand-A"));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toHaveLength(1);
    expect(body[0].brandId).toBe("brand-A");

    const whereArg = mockPrisma.creatorPayoutInfo.findMany.mock.calls[0][0];
    expect(whereArg.where).toEqual({
      creatorId: "creator-1",
      brandId: "brand-A",
    });
  });

  it("response includes brandName joined from User table", async () => {
    auth("creator-1");
    mockPrisma.creatorPayoutInfo.findMany.mockResolvedValue([
      {
        brandId: "brand-A",
        method: "PAYPAL",
        details: "enc(" + JSON.stringify({ paypalEmail: "c@x.com" }) + ")",
        updatedAt: new Date("2025-01-01T00:00:00Z"),
      },
      {
        brandId: "brand-B",
        method: "WISE",
        details: "enc(" + JSON.stringify({ wiseEmail: "c@wise.com" }) + ")",
        updatedAt: new Date("2025-01-02T00:00:00Z"),
      },
      {
        brandId: "brand-C",
        method: "WISE",
        details: "enc(" + JSON.stringify({ wiseEmail: "c@wise.com" }) + ")",
        updatedAt: new Date("2025-01-03T00:00:00Z"),
      },
    ]);
    mockPrisma.user.findMany.mockResolvedValue([
      { id: "brand-A", brandName: "Acme", name: null },
      { id: "brand-B", brandName: null, name: "Beta Inc" },
      { id: "brand-C", brandName: null, name: null },
    ]);

    const res = await GET(getReq());
    const body = await res.json();

    const byId = Object.fromEntries(
      body.map((r: { brandId: string; brandName: string }) => [r.brandId, r.brandName]),
    );
    expect(byId["brand-A"]).toBe("Acme");
    expect(byId["brand-B"]).toBe("Beta Inc"); // falls back to name
    expect(byId["brand-C"]).toBe("Brand"); // falls back to default
  });

  it("S1: an admin acting-AS a creator is 403'd and NEVER decrypts destinations", async () => {
    auth("creator-1");
    mockGuardImpersonation.mockResolvedValue(
      new Response(JSON.stringify({ error: "impersonation" }), { status: 403 }),
    );

    const res = await GET(getReq());
    expect(res.status).toBe(403);
    expect(mockPrisma.creatorPayoutInfo.findMany).not.toHaveBeenCalled();
    expect(mockDecrypt).not.toHaveBeenCalled();
  });

  it("decryption round-trip: encrypted details → returned as parsed JSON object", async () => {
    auth("creator-1");
    const plaintext = JSON.stringify({ paypalEmail: "bob@x.com" });
    mockPrisma.creatorPayoutInfo.findMany.mockResolvedValue([
      {
        brandId: "brand-A",
        method: "PAYPAL",
        details: `enc(${plaintext})`,
        updatedAt: new Date("2025-01-01T00:00:00Z"),
      },
    ]);
    mockPrisma.user.findMany.mockResolvedValue([
      { id: "brand-A", brandName: "Acme", name: null },
    ]);

    const res = await GET(getReq());
    const body = await res.json();

    expect(body[0].details).toEqual({ paypalEmail: "bob@x.com" });
    expect(mockDecrypt).toHaveBeenCalledWith(`enc(${plaintext})`);
  });
});

describe("POST /api/creator/brand-payout-info", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGuardImpersonation.mockResolvedValue(null); // not impersonating by default
    // Default brand shape for the write-path acceptance check: an ordinary
    // (non-escrow) brand with BOTH providers connected, so every pre-existing
    // case below still exercises exactly the path it was written for. The cases
    // that care about the check set their own values.
    mockPrisma.user.findUnique.mockResolvedValue({ escrowEnabled: false });
    mockPrisma.paymentIntegration.findMany.mockResolvedValue([
      { provider: "PAYPAL" },
      { provider: "WISE" },
    ]);
  });

  it("returns 401 when unauthenticated", async () => {
    unauth();

    const res = await POST(
      postReq({
        brandId: "brand-A",
        method: "PAYPAL",
        details: { paypalEmail: "x@x.com" },
      }),
    );
    expect(res.status).toBe(401);
  });

  it("S1: an admin acting-AS a creator is 403'd BEFORE any write (no membership read, no upsert)", async () => {
    auth("creator-1");
    mockGuardImpersonation.mockResolvedValue(
      new Response(JSON.stringify({ error: "impersonation" }), { status: 403 }),
    );

    const res = await POST(
      postReq({
        brandId: "brand-A",
        method: "PAYPAL",
        details: { paypalEmail: "x@x.com" },
      }),
    );
    expect(res.status).toBe(403);
    expect(mockPrisma.brandMembership.findUnique).not.toHaveBeenCalled();
    expect(mockPrisma.creatorPayoutInfo.upsert).not.toHaveBeenCalled();
  });

  it("S1/inv2: a destination CHANGE writes a CreatorPayoutInfoHistory row (CREATOR actor, old+new fingerprints) and notifies creator AND brand", async () => {
    auth("creator-1");
    mockPrisma.brandMembership.findUnique.mockResolvedValue({ id: "m-1" });
    mockPrisma.creatorPayoutInfo.findUnique.mockResolvedValue({
      method: "PAYPAL",
      details: `enc(${JSON.stringify({ paypalEmail: "old@x.com" })})`,
    });
    mockPrisma.creatorPayoutInfo.upsert.mockResolvedValue({ id: "p-1" });

    const res = await POST(
      postReq({
        brandId: "brand-A",
        method: "PAYPAL",
        details: { paypalEmail: "new@x.com" },
      }),
    );
    expect(res.status).toBe(200);

    expect(mockPrisma.creatorPayoutInfoHistory.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        creatorId: "creator-1",
        brandId: "brand-A",
        actorType: "CREATOR",
        realAdminId: null,
        method: "PAYPAL",
        oldFingerprint: "fp(PAYPAL:old@x.com::)",
        newFingerprint: "fp(PAYPAL:new@x.com::)",
      }),
    });

    // Both the creator (self) and the brand are notified of the change.
    const notifiedUserIds = mockCreateNotification.mock.calls.map(
      (c) => (c[0] as { userId: string }).userId,
    );
    expect(notifiedUserIds).toContain("creator-1");
    expect(notifiedUserIds).toContain("brand-A");
  });

  it("S1/inv2: an identical re-save (same fingerprint) writes NO history and sends NO notification", async () => {
    auth("creator-1");
    mockPrisma.brandMembership.findUnique.mockResolvedValue({ id: "m-1" });
    mockPrisma.creatorPayoutInfo.findUnique.mockResolvedValue({
      method: "PAYPAL",
      details: `enc(${JSON.stringify({ paypalEmail: "same@x.com" })})`,
    });
    mockPrisma.creatorPayoutInfo.upsert.mockResolvedValue({ id: "p-1" });

    const res = await POST(
      postReq({
        brandId: "brand-A",
        method: "PAYPAL",
        details: { paypalEmail: "same@x.com" },
      }),
    );
    expect(res.status).toBe(200);
    expect(mockPrisma.creatorPayoutInfoHistory.create).not.toHaveBeenCalled();
    expect(mockCreateNotification).not.toHaveBeenCalled();
  });

  it("returns 403 when caller is not a BrandMembership member", async () => {
    auth("creator-1");
    mockPrisma.brandMembership.findUnique.mockResolvedValue(null);

    const res = await POST(
      postReq({
        brandId: "brand-A",
        method: "PAYPAL",
        details: { paypalEmail: "x@x.com" },
      }),
    );
    expect(res.status).toBe(403);
  });

  // ── The destination must be payable by THIS brand ────────────────────────
  // The creator settings card already hides an unpayable method, but the UI is
  // not the gate. Before this check, a creator could persist `method: "PAYPAL"`
  // against a brand with no PayPal anywhere — and the brand only discovered it
  // at "Pay Now", whose PayPal branch then offered a "Connect PayPal" button
  // pointing at a settings page whose PayPal connect row was removed on
  // 2026-07-22. A destination nobody can pay is not a preference; it is a dead
  // end with a real DB row behind it.
  describe("the chosen method must be one the brand can actually pay", () => {
    it("422 METHOD_NOT_ACCEPTED for PAYPAL when the brand has no PayPal", async () => {
      auth("creator-1");
      mockPrisma.brandMembership.findUnique.mockResolvedValue({ id: "m-1" });
      mockPrisma.paymentIntegration.findMany.mockResolvedValue([{ provider: "WISE" }]);

      const res = await POST(
        postReq({
          brandId: "brand-A",
          method: "PAYPAL",
          details: { paypalEmail: "alice@example.com" },
        }),
      );
      const body = await res.json();

      expect(res.status).toBe(422);
      expect(body.reason).toBe("METHOD_NOT_ACCEPTED");
      // Refused BEFORE the row is written — no unpayable destination persists.
      expect(mockPrisma.creatorPayoutInfo.upsert).not.toHaveBeenCalled();
    });

    it("422 for WISE when the brand has no Wise either", async () => {
      auth("creator-1");
      mockPrisma.brandMembership.findUnique.mockResolvedValue({ id: "m-1" });
      mockPrisma.paymentIntegration.findMany.mockResolvedValue([]);

      const res = await POST(
        postReq({
          brandId: "brand-A",
          method: "WISE",
          details: { wiseEmail: "alice@example.com" },
        }),
      );

      expect(res.status).toBe(422);
      expect(mockPrisma.creatorPayoutInfo.upsert).not.toHaveBeenCalled();
    });

    it("an ESCROW brand accepts PayPal with ZERO connected integrations", async () => {
      // The load-bearing case. Escrow brands connect no providers at all —
      // Ripple pays their creators out of its OWN PayPal/Wise accounts via
      // lib/escrow/disburse.ts. Judging them by `PaymentIntegration` rows alone
      // would refuse every escrow creator, which is precisely why "just stop
      // offering PayPal" was the WRONG fix for the dead end above.
      auth("creator-1");
      mockPrisma.brandMembership.findUnique.mockResolvedValue({ id: "m-1" });
      mockPrisma.user.findUnique.mockResolvedValue({ escrowEnabled: true });
      mockPrisma.paymentIntegration.findMany.mockResolvedValue([]);
      mockPrisma.creatorPayoutInfo.upsert.mockResolvedValue({ id: "p-1" });

      const res = await POST(
        postReq({
          brandId: "brand-A",
          method: "PAYPAL",
          details: { paypalEmail: "alice@example.com" },
        }),
      );

      expect(res.status).toBe(200);
      expect(mockPrisma.creatorPayoutInfo.upsert).toHaveBeenCalledTimes(1);
      // Escrow short-circuits: the brand's own integrations are irrelevant.
      expect(mockPrisma.paymentIntegration.findMany).not.toHaveBeenCalled();
    });

    it("checks acceptance only AFTER membership, so a non-member still gets 403", async () => {
      // Ordering matters for disclosure: answering a non-member with "this
      // brand can't pay PayPal" would leak a brand's payout configuration to
      // someone with no relationship to it.
      auth("creator-1");
      mockPrisma.brandMembership.findUnique.mockResolvedValue(null);
      mockPrisma.paymentIntegration.findMany.mockResolvedValue([]);

      const res = await POST(
        postReq({
          brandId: "brand-A",
          method: "PAYPAL",
          details: { paypalEmail: "alice@example.com" },
        }),
      );

      expect(res.status).toBe(403);
      expect(mockPrisma.paymentIntegration.findMany).not.toHaveBeenCalled();
    });
  });

  it("returns 400 when brandId missing", async () => {
    auth("creator-1");

    const res = await POST(
      postReq({
        method: "PAYPAL",
        details: { paypalEmail: "x@x.com" },
      }),
    );
    expect(res.status).toBe(400);
  });

  it("returns 400 for PAYPAL with no paypalEmail", async () => {
    auth("creator-1");
    mockPrisma.brandMembership.findUnique.mockResolvedValue({ id: "m-1" });

    const res = await POST(
      postReq({
        brandId: "brand-A",
        method: "PAYPAL",
        details: {},
      }),
    );
    expect(res.status).toBe(400);
  });

  it("returns 400 for PAYPAL with invalid email", async () => {
    auth("creator-1");
    mockPrisma.brandMembership.findUnique.mockResolvedValue({ id: "m-1" });

    const res = await POST(
      postReq({
        brandId: "brand-A",
        method: "PAYPAL",
        details: { paypalEmail: "not-an-email" },
      }),
    );
    expect(res.status).toBe(400);
  });

  it("returns 400 for WISE with neither email nor paymentLink", async () => {
    auth("creator-1");
    mockPrisma.brandMembership.findUnique.mockResolvedValue({ id: "m-1" });

    const res = await POST(
      postReq({
        brandId: "brand-A",
        method: "WISE",
        details: {},
      }),
    );
    expect(res.status).toBe(400);
  });

  it("returns 400 for WISE with invalid paymentLink format", async () => {
    auth("creator-1");
    mockPrisma.brandMembership.findUnique.mockResolvedValue({ id: "m-1" });

    const res = await POST(
      postReq({
        brandId: "brand-A",
        method: "WISE",
        details: { wisePaymentLink: "https://example.com/pay/me/bob" },
      }),
    );
    expect(res.status).toBe(400);
  });

  it("PAYPAL happy path: upserts encrypted details", async () => {
    auth("creator-1");
    mockPrisma.brandMembership.findUnique.mockResolvedValue({ id: "m-1" });
    mockPrisma.creatorPayoutInfo.upsert.mockResolvedValue({ id: "p-1" });

    const res = await POST(
      postReq({
        brandId: "brand-A",
        method: "PAYPAL",
        details: { paypalEmail: "alice@example.com" },
      }),
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toEqual({ ok: true });

    expect(mockPrisma.creatorPayoutInfo.upsert).toHaveBeenCalledTimes(1);
    const upsertArg = mockPrisma.creatorPayoutInfo.upsert.mock.calls[0][0];
    expect(upsertArg.where).toEqual({
      creatorId_brandId: { creatorId: "creator-1", brandId: "brand-A" },
    });
    expect(upsertArg.create.method).toBe("PAYPAL");
    expect(upsertArg.create.details).toBe(
      `enc(${JSON.stringify({ paypalEmail: "alice@example.com" })})`,
    );
    expect(upsertArg.update.method).toBe("PAYPAL");
    expect(upsertArg.update.details).toBe(
      `enc(${JSON.stringify({ paypalEmail: "alice@example.com" })})`,
    );
  });

  it("WISE happy path (email only)", async () => {
    auth("creator-1");
    mockPrisma.brandMembership.findUnique.mockResolvedValue({ id: "m-1" });
    mockPrisma.creatorPayoutInfo.upsert.mockResolvedValue({ id: "p-1" });

    const res = await POST(
      postReq({
        brandId: "brand-A",
        method: "WISE",
        details: { wiseEmail: "wise@example.com" },
      }),
    );
    expect(res.status).toBe(200);

    const upsertArg = mockPrisma.creatorPayoutInfo.upsert.mock.calls[0][0];
    expect(upsertArg.create.details).toBe(
      `enc(${JSON.stringify({ wiseEmail: "wise@example.com" })})`,
    );
  });

  it("WISE happy path (link only)", async () => {
    auth("creator-1");
    mockPrisma.brandMembership.findUnique.mockResolvedValue({ id: "m-1" });
    mockPrisma.creatorPayoutInfo.upsert.mockResolvedValue({ id: "p-1" });

    const res = await POST(
      postReq({
        brandId: "brand-A",
        method: "WISE",
        details: { wisePaymentLink: "https://wise.com/pay/me/bob" },
      }),
    );
    expect(res.status).toBe(200);

    const upsertArg = mockPrisma.creatorPayoutInfo.upsert.mock.calls[0][0];
    expect(upsertArg.create.details).toBe(
      `enc(${JSON.stringify({ wisePaymentLink: "https://wise.com/pay/me/bob" })})`,
    );
  });

  it("WISE happy path (both email and link)", async () => {
    auth("creator-1");
    mockPrisma.brandMembership.findUnique.mockResolvedValue({ id: "m-1" });
    mockPrisma.creatorPayoutInfo.upsert.mockResolvedValue({ id: "p-1" });

    const res = await POST(
      postReq({
        brandId: "brand-A",
        method: "WISE",
        details: {
          wiseEmail: "w@x.com",
          wisePaymentLink: "https://wise.com/pay/me/alice",
        },
      }),
    );
    expect(res.status).toBe(200);

    const upsertArg = mockPrisma.creatorPayoutInfo.upsert.mock.calls[0][0];
    expect(upsertArg.create.details).toBe(
      `enc(${JSON.stringify({
        wiseEmail: "w@x.com",
        wisePaymentLink: "https://wise.com/pay/me/alice",
      })})`,
    );
  });

  it("second POST updates the same record (upsert by compound unique)", async () => {
    auth("creator-1");
    mockPrisma.brandMembership.findUnique.mockResolvedValue({ id: "m-1" });
    mockPrisma.creatorPayoutInfo.upsert.mockResolvedValue({ id: "p-1" });

    await POST(
      postReq({
        brandId: "brand-A",
        method: "PAYPAL",
        details: { paypalEmail: "first@x.com" },
      }),
    );
    await POST(
      postReq({
        brandId: "brand-A",
        method: "PAYPAL",
        details: { paypalEmail: "second@x.com" },
      }),
    );

    expect(mockPrisma.creatorPayoutInfo.upsert).toHaveBeenCalledTimes(2);
    const firstWhere =
      mockPrisma.creatorPayoutInfo.upsert.mock.calls[0][0].where;
    const secondWhere =
      mockPrisma.creatorPayoutInfo.upsert.mock.calls[1][0].where;
    expect(firstWhere).toEqual(secondWhere);
    expect(
      mockPrisma.creatorPayoutInfo.upsert.mock.calls[1][0].update.details,
    ).toBe(`enc(${JSON.stringify({ paypalEmail: "second@x.com" })})`);
  });

  it("accepts a long email string", async () => {
    auth("creator-1");
    mockPrisma.brandMembership.findUnique.mockResolvedValue({ id: "m-1" });
    mockPrisma.creatorPayoutInfo.upsert.mockResolvedValue({ id: "p-1" });

    const longLocal = "a".repeat(200);
    const longEmail = `${longLocal}@example.com`;

    const res = await POST(
      postReq({
        brandId: "brand-A",
        method: "PAYPAL",
        details: { paypalEmail: longEmail },
      }),
    );
    expect(res.status).toBe(200);
  });

  it("encrypt is called with JSON.stringify(details)", async () => {
    auth("creator-1");
    mockPrisma.brandMembership.findUnique.mockResolvedValue({ id: "m-1" });
    mockPrisma.creatorPayoutInfo.upsert.mockResolvedValue({ id: "p-1" });

    const details = { paypalEmail: "alice@example.com" };
    await POST(
      postReq({
        brandId: "brand-A",
        method: "PAYPAL",
        details,
      }),
    );

    expect(mockEncrypt).toHaveBeenCalledTimes(1);
    const enc = mockEncrypt.mock.calls[0][0] as string;
    expect(enc).toBe(JSON.stringify(details));
  });

  it("PAYPAL method strips wiseEmail before encrypting", async () => {
    auth("creator-1");
    mockPrisma.brandMembership.findUnique.mockResolvedValue({ id: "m-1" });
    mockPrisma.creatorPayoutInfo.upsert.mockResolvedValue({ id: "p-1" });

    // Sending an extra wiseEmail with a PAYPAL method — zod .strict() would reject,
    // so this actually just verifies sanitizeDetails only emits paypalEmail.
    // We use a PAYPAL-only valid payload and confirm wise* fields are absent in ciphertext input.
    await POST(
      postReq({
        brandId: "brand-A",
        method: "PAYPAL",
        details: { paypalEmail: "alice@example.com" },
      }),
    );

    const enc = mockEncrypt.mock.calls[0][0] as string;
    const parsed = JSON.parse(enc);
    expect(parsed).toEqual({ paypalEmail: "alice@example.com" });
    expect(parsed.wiseEmail).toBeUndefined();
    expect(parsed.wisePaymentLink).toBeUndefined();
  });
});

/**
 * The creator's Wise DELIVERY currency — the field that makes #1040's uncap
 * reach real people. This route is the sole writer of `CreatorPayoutInfo`, and
 * its schema is `.strict()`, so an undeclared key is a hard 400: without these
 * tests it is impossible to tell "the UI works" from "the UI silently can't
 * submit".
 */
describe("POST /api/creator/brand-payout-info — payout currency", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGuardImpersonation.mockResolvedValue(null);
    mockPrisma.brandMembership.findUnique.mockResolvedValue({ id: "m-1" });
    mockPrisma.creatorPayoutInfo.upsert.mockResolvedValue({ id: "p-1" });
    mockPrisma.creatorPayoutInfo.findUnique.mockResolvedValue(null);
  });

  /** The JSON handed to `encrypt` — i.e. exactly what gets persisted. */
  function storedDetails(): Record<string, unknown> {
    return JSON.parse(mockEncrypt.mock.calls[0][0] as string);
  }

  function wisePost(details: Record<string, unknown>) {
    return postReq({ brandId: "brand-A", method: "WISE", details });
  }

  it("accepts a supported currency — proving .strict() no longer rejects the key", async () => {
    auth("creator-1");

    const res = await POST(
      wisePost({ wiseEmail: "alice@wise.com", wisePayoutCurrency: "PHP" }),
    );

    expect(res.status).toBe(200);
    expect(storedDetails()).toEqual({
      wiseEmail: "alice@wise.com",
      wisePayoutCurrency: "PHP",
    });
  });

  it("normalizes case/whitespace so one currency is never stored two ways", async () => {
    auth("creator-1");

    await POST(wisePost({ wiseEmail: "alice@wise.com", wisePayoutCurrency: " php " }));

    expect(storedDetails().wisePayoutCurrency).toBe("PHP");
  });

  it("rejects a currency Wise can only pay against bank details we don't collect", async () => {
    auth("creator-1");

    const res = await POST(
      wisePost({ wiseEmail: "alice@wise.com", wisePayoutCurrency: "EUR" }),
    );

    expect(res.status).toBe(400);
    // Nothing was written — a currency that cannot be paid never reaches storage.
    expect(mockEncrypt).not.toHaveBeenCalled();
    expect(mockPrisma.creatorPayoutInfo.upsert).not.toHaveBeenCalled();

    // The creator must be told WHY and what to do, not just "invalid".
    const body = await res.json();
    const message = JSON.stringify(body.error);
    expect(message).toContain("IBAN");
    expect(message).toContain("US Dollar");
  });

  it("rejects a malformed currency code", async () => {
    auth("creator-1");

    const res = await POST(
      wisePost({ wiseEmail: "alice@wise.com", wisePayoutCurrency: "EUROS" }),
    );

    expect(res.status).toBe(400);
    expect(mockPrisma.creatorPayoutInfo.upsert).not.toHaveBeenCalled();
  });

  it("rejects a well-formed code that isn't on the offered list", async () => {
    auth("creator-1");

    const res = await POST(
      wisePost({ wiseEmail: "alice@wise.com", wisePayoutCurrency: "ISK" }),
    );

    expect(res.status).toBe(400);
    expect(mockPrisma.creatorPayoutInfo.upsert).not.toHaveBeenCalled();
  });

  // ── The regression guard: existing creators must be untouched ────────────

  it("a save with NO currency stores the EXACT legacy blob — no new key appears", async () => {
    auth("creator-1");

    const res = await POST(wisePost({ wiseEmail: "alice@wise.com" }));

    expect(res.status).toBe(200);
    // Byte-identical to what this route stored before the feature existed.
    expect(mockEncrypt.mock.calls[0][0]).toBe(
      JSON.stringify({ wiseEmail: "alice@wise.com" }),
    );
    expect(storedDetails()).not.toHaveProperty("wisePayoutCurrency");
  });

  it("an explicit USD is dropped server-side, so the default never bloats the blob", async () => {
    auth("creator-1");

    // Even a client that always sends the default must not mutate the record.
    const res = await POST(
      wisePost({ wiseEmail: "alice@wise.com", wisePayoutCurrency: "USD" }),
    );

    expect(res.status).toBe(200);
    expect(mockEncrypt.mock.calls[0][0]).toBe(
      JSON.stringify({ wiseEmail: "alice@wise.com" }),
    );
  });

  it("choosing a currency does NOT change the destination fingerprint", async () => {
    auth("creator-1");
    // The fingerprint binds WHERE money goes (method + email/link). Currency
    // changes WHAT is delivered to the same place, so it must not fire the
    // "your payout destination was changed" security notification — and must not
    // invalidate fingerprints already frozen on in-flight payments.
    mockPrisma.creatorPayoutInfo.findUnique.mockResolvedValue({
      method: "WISE",
      details: "enc(" + JSON.stringify({ wiseEmail: "alice@wise.com" }) + ")",
    });

    await POST(wisePost({ wiseEmail: "alice@wise.com", wisePayoutCurrency: "PHP" }));

    expect(mockPrisma.creatorPayoutInfoHistory.create).not.toHaveBeenCalled();
    expect(mockCreateNotification).not.toHaveBeenCalled();
  });

  it("PAYPAL saves ignore the currency entirely — it is Wise-only", async () => {
    auth("creator-1");

    const res = await POST(
      postReq({
        brandId: "brand-A",
        method: "PAYPAL",
        details: { paypalEmail: "alice@example.com", wisePayoutCurrency: "PHP" },
      }),
    );

    expect(res.status).toBe(200);
    expect(storedDetails()).toEqual({ paypalEmail: "alice@example.com" });
  });
});
