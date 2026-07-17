/**
 * Integration tests for POST /api/brand/integrations/paypal and
 * DELETE /api/brand/integrations/paypal.
 * Validates auth gating (OWNER-only), zod validation, paypalTestConnection
 * integration (both success and failure paths), credential encryption,
 * and soft-disconnect semantics.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest, NextResponse } from "next/server";

// ── Hoisted mocks ──────────────────────────────────────────────────────────
const mocks = vi.hoisted(() => ({
  prisma: {
    paymentIntegration: {
      upsert: vi.fn(),
      updateMany: vi.fn(),
    },
    // Consumed by the community gating guard (blockIfCommunityOrg).
    user: {
      findUnique: vi.fn(),
    },
  },
  requireBrandSession: vi.fn(),
  guardAdminImpersonation: vi.fn(),
  encrypt: vi.fn(),
  paypalTestConnection: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));
vi.mock("@/lib/brand-auth", () => ({
  requireBrandSession: mocks.requireBrandSession,
}));
// Codex G13(d): POST/DELETE gained an admin-impersonation guard.
vi.mock("@/lib/admin/impersonation", () => ({
  guardAdminImpersonation: () => mocks.guardAdminImpersonation(),
}));
vi.mock("@/lib/encrypt", () => ({
  encrypt: mocks.encrypt,
  decrypt: vi.fn(),
}));
vi.mock("@/lib/payout/paypal-client", () => ({
  paypalTestConnection: mocks.paypalTestConnection,
}));

// ── Imports (after mocks) ──────────────────────────────────────────────────
import {
  POST,
  DELETE,
} from "@/app/api/brand/integrations/paypal/route";

function postReq(body: unknown): NextRequest {
  return new NextRequest("http://localhost/api/brand/integrations/paypal", {
    method: "POST",
    body: JSON.stringify(body),
    headers: { "Content-Type": "application/json" },
  });
}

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

describe("POST /api/brand/integrations/paypal", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.encrypt.mockImplementation((value: string) => `enc(${value})`);
    mocks.prisma.paymentIntegration.upsert.mockResolvedValue({});
    mocks.guardAdminImpersonation.mockResolvedValue(null); // not impersonating by default
    // Default: acting org is a normal BRAND (gating guard passes through).
    mocks.prisma.user.findUnique.mockResolvedValue({ orgType: "BRAND" });
  });

  it("G13(d): an admin acting-AS a brand (impersonation guard 403) cannot save PayPal creds", async () => {
    seedOwner();
    mocks.guardAdminImpersonation.mockResolvedValue(
      NextResponse.json({ error: "impersonation" }, { status: 403 }),
    );

    const res = await POST(postReq({ clientId: "c", clientSecret: "s", live: false }));
    expect(res.status).toBe(403);
    expect(mocks.paypalTestConnection).not.toHaveBeenCalled();
    expect(mocks.prisma.paymentIntegration.upsert).not.toHaveBeenCalled();
  });

  it("returns 401 when unauthenticated", async () => {
    mocks.requireBrandSession.mockResolvedValue({
      userId: null,
      brandId: null,
      teamRole: null,
      error: NextResponse.json({ error: "Unauthorized" }, { status: 401 }),
    });

    const res = await POST(
      postReq({ clientId: "c", clientSecret: "s", live: false }),
    );
    expect(res.status).toBe(401);
  });

  it("returns 403 for MANAGER (non-OWNER) role", async () => {
    seedManager();

    const res = await POST(
      postReq({ clientId: "c", clientSecret: "s", live: false }),
    );
    expect(res.status).toBe(403);
    const body = await res.json();
    expect(body.error).toMatch(/owners/i);
    // Should not have tested or persisted anything
    expect(mocks.paypalTestConnection).not.toHaveBeenCalled();
    expect(mocks.prisma.paymentIntegration.upsert).not.toHaveBeenCalled();
  });

  it("returns 400 when clientId is missing", async () => {
    seedOwner();

    const res = await POST(
      postReq({ clientSecret: "secret", live: false }),
    );
    expect(res.status).toBe(400);
    expect(mocks.paypalTestConnection).not.toHaveBeenCalled();
  });

  it("returns 400 when clientSecret is missing", async () => {
    seedOwner();

    const res = await POST(postReq({ clientId: "id", live: false }));
    expect(res.status).toBe(400);
    expect(mocks.paypalTestConnection).not.toHaveBeenCalled();
  });

  it("returns 400 on invalid creds AND persists ERROR row with lastError", async () => {
    seedOwner("brand-err");
    mocks.paypalTestConnection.mockResolvedValue({
      ok: false,
      error: "Client Authentication failed",
    });

    const res = await POST(
      postReq({ clientId: "bad", clientSecret: "bad", live: false }),
    );
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toBe("Client Authentication failed");

    // Should upsert an ERROR row with the error message
    expect(mocks.prisma.paymentIntegration.upsert).toHaveBeenCalledTimes(1);
    const call = mocks.prisma.paymentIntegration.upsert.mock.calls[0][0];
    expect(call.where).toEqual({
      brandId_provider: { brandId: "brand-err", provider: "PAYPAL" },
    });
    expect(call.update).toMatchObject({
      status: "ERROR",
      lastError: "Client Authentication failed",
    });
    expect(call.create).toMatchObject({
      brandId: "brand-err",
      provider: "PAYPAL",
      status: "ERROR",
      lastError: "Client Authentication failed",
    });

    // Encrypt must NOT have been called with invalid creds
    expect(mocks.encrypt).not.toHaveBeenCalled();
  });

  it("valid creds: tests, encrypts, upserts CONNECTED + returns accountEmail", async () => {
    seedOwner("brand-ok");
    mocks.paypalTestConnection.mockResolvedValue({
      ok: true,
      accountEmail: "merchant@example.com",
      accountId: "ACCT123",
    });

    const res = await POST(
      postReq({
        clientId: "valid-id",
        clientSecret: "valid-secret",
        live: false,
      }),
    );

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toEqual({ ok: true, accountEmail: "merchant@example.com" });

    // Credentials must be encrypted before persist
    expect(mocks.encrypt).toHaveBeenCalledWith("valid-id");
    expect(mocks.encrypt).toHaveBeenCalledWith("valid-secret");

    expect(mocks.prisma.paymentIntegration.upsert).toHaveBeenCalledTimes(1);
    const call = mocks.prisma.paymentIntegration.upsert.mock.calls[0][0];
    // The persisted value must be the encrypted output, not the raw cred
    expect(call.update.paypalClientId).not.toBe("valid-id");
    expect(call.update.paypalClientSecret).not.toBe("valid-secret");
    expect(call.update).toMatchObject({
      status: "CONNECTED",
      paypalLive: false,
      lastError: null,
    });
    expect(call.create).toMatchObject({
      brandId: "brand-ok",
      provider: "PAYPAL",
      status: "CONNECTED",
      paypalLive: false,
    });
    // encrypt() transformed both creds
    expect(call.update.paypalClientId).toMatch(/^enc\(/);
    expect(call.update.paypalClientSecret).toMatch(/^enc\(/);
    expect(call.create.paypalClientId).toMatch(/^enc\(/);
    expect(call.create.paypalClientSecret).toMatch(/^enc\(/);
  });

  it("sandbox mode (live=false) persists paypalLive=false", async () => {
    seedOwner();
    mocks.paypalTestConnection.mockResolvedValue({ ok: true });

    await POST(
      postReq({ clientId: "id", clientSecret: "sec", live: false }),
    );

    const call = mocks.prisma.paymentIntegration.upsert.mock.calls[0][0];
    expect(call.update.paypalLive).toBe(false);
    expect(call.create.paypalLive).toBe(false);
    // paypalTestConnection received live=false
    expect(mocks.paypalTestConnection).toHaveBeenCalledWith(
      "id",
      "sec",
      false,
    );
  });

  it("live mode (live=true) is accepted at server level (double-gate is in client lib)", async () => {
    // Server does not reject live=true — the double-gate sandbox enforcement
    // happens in getPayPalBaseUrl. We assert actual server behavior: it stores
    // paypalLive=true and forwards live=true to paypalTestConnection.
    seedOwner();
    mocks.paypalTestConnection.mockResolvedValue({ ok: true });

    const res = await POST(
      postReq({ clientId: "id", clientSecret: "sec", live: true }),
    );

    expect(res.status).toBe(200);
    expect(mocks.paypalTestConnection).toHaveBeenCalledWith("id", "sec", true);
    const call = mocks.prisma.paymentIntegration.upsert.mock.calls[0][0];
    expect(call.update.paypalLive).toBe(true);
    expect(call.create.paypalLive).toBe(true);
  });

  it("encrypt() is called before any DB write on success", async () => {
    seedOwner();
    mocks.paypalTestConnection.mockResolvedValue({ ok: true });

    const encryptOrder: string[] = [];
    mocks.encrypt.mockImplementation((value: string) => {
      encryptOrder.push(value);
      return `enc(${value})`;
    });

    let upsertCalledAtOrderLen = -1;
    mocks.prisma.paymentIntegration.upsert.mockImplementation(async () => {
      upsertCalledAtOrderLen = encryptOrder.length;
      return {};
    });

    await POST(
      postReq({ clientId: "id1", clientSecret: "sec1", live: false }),
    );

    expect(encryptOrder).toContain("id1");
    expect(encryptOrder).toContain("sec1");
    // Both creds encrypted BEFORE upsert runs
    expect(upsertCalledAtOrderLen).toBeGreaterThanOrEqual(2);
  });

  it("rejects invalid JSON body with 400", async () => {
    seedOwner();
    const req = new NextRequest(
      "http://localhost/api/brand/integrations/paypal",
      {
        method: "POST",
        body: "not json",
        headers: { "Content-Type": "application/json" },
      },
    );

    const res = await POST(req);
    expect(res.status).toBe(400);
  });
});

describe("DELETE /api/brand/integrations/paypal", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.prisma.paymentIntegration.updateMany.mockResolvedValue({ count: 1 });
    mocks.guardAdminImpersonation.mockResolvedValue(null); // not impersonating by default
    // Default: acting org is a normal BRAND (gating guard passes through).
    mocks.prisma.user.findUnique.mockResolvedValue({ orgType: "BRAND" });
  });

  it("G13(d): an admin acting-AS a brand (impersonation guard 403) cannot disconnect PayPal", async () => {
    seedOwner();
    mocks.guardAdminImpersonation.mockResolvedValue(
      NextResponse.json({ error: "impersonation" }, { status: 403 }),
    );
    const res = await DELETE();
    expect(res.status).toBe(403);
    expect(mocks.prisma.paymentIntegration.updateMany).not.toHaveBeenCalled();
  });

  it("returns 403 for MANAGER", async () => {
    seedManager();
    const res = await DELETE();
    expect(res.status).toBe(403);
    expect(mocks.prisma.paymentIntegration.updateMany).not.toHaveBeenCalled();
  });

  it("OWNER soft-disconnects: status=DISCONNECTED, connectedAt cleared, creds RETAINED for late webhook verification (Bug 6)", async () => {
    seedOwner("brand-del");

    const res = await DELETE();
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.ok).toBe(true);

    // Credentials are intentionally retained so delayed PayPal webhooks
    // (which require an access token minted from the client creds to call
    // /v1/notifications/verify-webhook-signature) can still be verified.
    expect(mocks.prisma.paymentIntegration.updateMany).toHaveBeenCalledWith({
      where: { brandId: "brand-del", provider: "PAYPAL" },
      data: {
        status: "DISCONNECTED",
        paypalLive: false,
        connectedAt: null,
        lastError: null,
      },
    });

    // Explicit guard: the update payload must NOT contain paypalClientId /
    // paypalClientSecret keys — a regression that re-nulls them would break
    // late-webhook signature verification.
    const call =
      mocks.prisma.paymentIntegration.updateMany.mock.calls[0]?.[0] as
        | { data: Record<string, unknown> }
        | undefined;
    expect(call?.data).not.toHaveProperty("paypalClientId");
    expect(call?.data).not.toHaveProperty("paypalClientSecret");
  });

  it("is idempotent when no existing row exists (updateMany count=0)", async () => {
    seedOwner();
    mocks.prisma.paymentIntegration.updateMany.mockResolvedValue({ count: 0 });

    const res = await DELETE();
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.ok).toBe(true);
  });
});
