/**
 * Integration tests for POST /api/brand/integrations/wise and
 * DELETE /api/brand/integrations/wise.
 * Validates auth gating (OWNER-only), zod validation, wiseTestConnection
 * integration (success and failure paths), token encryption, profile
 * persistence, and soft-disconnect semantics.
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
  wiseTestConnection: vi.fn(),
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
vi.mock("@/lib/payout/wise-client", () => ({
  wiseTestConnection: mocks.wiseTestConnection,
}));

// ── Imports (after mocks) ──────────────────────────────────────────────────
import {
  POST,
  DELETE,
} from "@/app/api/brand/integrations/wise/route";

function postReq(body: unknown): NextRequest {
  return new NextRequest("http://localhost/api/brand/integrations/wise", {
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

describe("POST /api/brand/integrations/wise", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.encrypt.mockImplementation((value: string) => `enc(${value})`);
    mocks.prisma.paymentIntegration.upsert.mockResolvedValue({});
    mocks.guardAdminImpersonation.mockResolvedValue(null); // not impersonating by default
    // Default: acting org is a normal BRAND (gating guard passes through).
    mocks.prisma.user.findUnique.mockResolvedValue({ orgType: "BRAND" });
  });

  it("G13(d): an admin acting-AS a brand (impersonation guard 403) cannot save Wise creds", async () => {
    seedOwner();
    mocks.guardAdminImpersonation.mockResolvedValue(
      NextResponse.json({ error: "impersonation" }, { status: 403 }),
    );

    const res = await POST(postReq({ apiToken: "t", live: false }));
    expect(res.status).toBe(403);
    expect(mocks.wiseTestConnection).not.toHaveBeenCalled();
    expect(mocks.prisma.paymentIntegration.upsert).not.toHaveBeenCalled();
  });

  it("returns 401 when unauthenticated", async () => {
    mocks.requireBrandSession.mockResolvedValue({
      userId: null,
      brandId: null,
      teamRole: null,
      error: NextResponse.json({ error: "Unauthorized" }, { status: 401 }),
    });

    const res = await POST(postReq({ apiToken: "t", live: false }));
    expect(res.status).toBe(401);
  });

  it("returns 403 for MANAGER (non-OWNER)", async () => {
    seedManager();

    const res = await POST(postReq({ apiToken: "t", live: false }));
    expect(res.status).toBe(403);
    const body = await res.json();
    expect(body.error).toMatch(/owners/i);
    expect(mocks.wiseTestConnection).not.toHaveBeenCalled();
    expect(mocks.prisma.paymentIntegration.upsert).not.toHaveBeenCalled();
  });

  it("returns 403 for a COMMUNITY org (metrics-only — no integrations)", async () => {
    seedOwner();
    mocks.prisma.user.findUnique.mockResolvedValue({ orgType: "COMMUNITY" });

    const res = await POST(postReq({ apiToken: "t", live: false }));
    expect(res.status).toBe(403);
    const body = await res.json();
    expect(body.error).toMatch(/communities/i);
    expect(mocks.wiseTestConnection).not.toHaveBeenCalled();
    expect(mocks.prisma.paymentIntegration.upsert).not.toHaveBeenCalled();
  });

  it("returns 400 when apiToken is missing", async () => {
    seedOwner();

    const res = await POST(postReq({ live: false }));
    expect(res.status).toBe(400);
    expect(mocks.wiseTestConnection).not.toHaveBeenCalled();
  });

  it("returns 400 when apiToken is empty string", async () => {
    seedOwner();

    const res = await POST(postReq({ apiToken: "   ", live: false }));
    expect(res.status).toBe(400);
    expect(mocks.wiseTestConnection).not.toHaveBeenCalled();
  });

  it("returns 400 on invalid token AND persists ERROR row with lastError", async () => {
    seedOwner("brand-err-wise");
    mocks.wiseTestConnection.mockResolvedValue({
      ok: false,
      error: "Wise API token is invalid or unauthorized",
    });

    const res = await POST(postReq({ apiToken: "bad-token", live: false }));
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toMatch(/invalid|unauthorized/i);

    expect(mocks.prisma.paymentIntegration.upsert).toHaveBeenCalledTimes(1);
    const call = mocks.prisma.paymentIntegration.upsert.mock.calls[0][0];
    expect(call.where).toEqual({
      brandId_provider: { brandId: "brand-err-wise", provider: "WISE" },
    });
    expect(call.update).toMatchObject({
      status: "ERROR",
      lastError: expect.stringMatching(/invalid|unauthorized/i),
    });
    expect(call.create).toMatchObject({
      brandId: "brand-err-wise",
      provider: "WISE",
      status: "ERROR",
    });

    // Encrypt must not have been called for invalid token
    expect(mocks.encrypt).not.toHaveBeenCalled();
  });

  it("valid token: encrypts apiToken, saves profileId from test result", async () => {
    seedOwner("brand-ok-wise");
    mocks.wiseTestConnection.mockResolvedValue({
      ok: true,
      profileId: 12345,
      profileName: "Acme Business Ltd",
      profileType: "BUSINESS",
    });

    const res = await POST(
      postReq({ apiToken: "valid-token", live: false }),
    );

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toEqual({
      ok: true,
      profileId: 12345,
      profileName: "Acme Business Ltd",
    });

    expect(mocks.encrypt).toHaveBeenCalledWith("valid-token");

    expect(mocks.prisma.paymentIntegration.upsert).toHaveBeenCalledTimes(1);
    const call = mocks.prisma.paymentIntegration.upsert.mock.calls[0][0];
    // Persisted value must be the encrypted output, not the raw token
    expect(call.update.wiseApiToken).not.toBe("valid-token");
    expect(call.create.wiseApiToken).not.toBe("valid-token");
    expect(call.update).toMatchObject({
      status: "CONNECTED",
      wiseProfileId: 12345,
      wiseLive: false,
      lastError: null,
    });
    expect(call.create).toMatchObject({
      brandId: "brand-ok-wise",
      provider: "WISE",
      status: "CONNECTED",
      wiseProfileId: 12345,
      wiseLive: false,
    });
    expect(call.update.wiseApiToken).toMatch(/^enc\(/);
    expect(call.create.wiseApiToken).toMatch(/^enc\(/);
  });

  it("sandbox (live=false) → wiseTestConnection called with false + wiseLive=false", async () => {
    seedOwner();
    mocks.wiseTestConnection.mockResolvedValue({
      ok: true,
      profileId: 1,
      profileName: "P",
      profileType: "BUSINESS",
    });

    await POST(postReq({ apiToken: "tok", live: false }));

    expect(mocks.wiseTestConnection).toHaveBeenCalledWith("tok", false);
    const call = mocks.prisma.paymentIntegration.upsert.mock.calls[0][0];
    expect(call.update.wiseLive).toBe(false);
    expect(call.create.wiseLive).toBe(false);
  });

  it("live (live=true) → passes true to wiseTestConnection + wiseLive=true", async () => {
    seedOwner();
    mocks.wiseTestConnection.mockResolvedValue({
      ok: true,
      profileId: 2,
      profileName: "P2",
      profileType: "BUSINESS",
    });

    const res = await POST(postReq({ apiToken: "tok", live: true }));
    expect(res.status).toBe(200);
    expect(mocks.wiseTestConnection).toHaveBeenCalledWith("tok", true);
    const call = mocks.prisma.paymentIntegration.upsert.mock.calls[0][0];
    expect(call.update.wiseLive).toBe(true);
    expect(call.create.wiseLive).toBe(true);
  });

  it("rejects invalid JSON body with 400", async () => {
    seedOwner();
    const req = new NextRequest(
      "http://localhost/api/brand/integrations/wise",
      {
        method: "POST",
        body: "{not json",
        headers: { "Content-Type": "application/json" },
      },
    );

    const res = await POST(req);
    expect(res.status).toBe(400);
  });
});

describe("DELETE /api/brand/integrations/wise", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.prisma.paymentIntegration.updateMany.mockResolvedValue({ count: 1 });
    mocks.guardAdminImpersonation.mockResolvedValue(null); // not impersonating by default
    // Default: acting org is a normal BRAND (gating guard passes through).
    mocks.prisma.user.findUnique.mockResolvedValue({ orgType: "BRAND" });
  });

  it("G13(d): an admin acting-AS a brand (impersonation guard 403) cannot disconnect Wise", async () => {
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

  it("OWNER soft-disconnects: status=DISCONNECTED, connectedAt cleared, token RETAINED for consistency with PayPal (Bug 6)", async () => {
    seedOwner("brand-del-wise");

    const res = await DELETE();
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.ok).toBe(true);

    // Wise webhook signatures verify against Wise's public key (not the
    // brand's token), so technically Wise doesn't strictly need the retention
    // policy — but we mirror the PayPal shape for consistency and for any
    // future Wise API calls that need to reconcile a delayed webhook.
    // Codex G7(F13): wiseLive is now PRESERVED on soft-disconnect — a transfer
    // created while CONNECTED must be polled against the SAME environment (live vs
    // sandbox) during read-only reconciliation. Reconnect (POST) sets it explicitly.
    expect(mocks.prisma.paymentIntegration.updateMany).toHaveBeenCalledWith({
      where: { brandId: "brand-del-wise", provider: "WISE" },
      data: {
        status: "DISCONNECTED",
        connectedAt: null,
        lastError: null,
      },
    });

    const call =
      mocks.prisma.paymentIntegration.updateMany.mock.calls[0]?.[0] as
        | { data: Record<string, unknown> }
        | undefined;
    expect(call?.data).not.toHaveProperty("wiseApiToken");
    expect(call?.data).not.toHaveProperty("wiseProfileId");
    // wiseLive must NOT be in the update payload (preserved, not reset).
    expect(call?.data).not.toHaveProperty("wiseLive");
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
