/**
 * Integration tests for POST /api/brand/integrations/wise and
 * DELETE /api/brand/integrations/wise.
 * Validates auth gating (OWNER-only), zod validation, wiseTestConnection
 * integration (success and failure paths), token encryption, profile
 * persistence, and soft-disconnect semantics.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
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
  wiseResolveProfileSelection: vi.fn(),
  assertPayoutLaunchAllowed: vi.fn(),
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
  wiseResolveProfileSelection: mocks.wiseResolveProfileSelection,
}));
// Launch gate (spec 3.1). Keep the REAL PayoutLaunchBlockedError so the route's
// `instanceof` check matches, but drive the throwing gate from the test.
vi.mock("@/lib/payout/launch-gate", async (importActual) => {
  const actual = await importActual<
    typeof import("@/lib/payout/launch-gate")
  >();
  return {
    ...actual,
    assertPayoutLaunchAllowed: mocks.assertPayoutLaunchAllowed,
  };
});

// ── Imports (after mocks) ──────────────────────────────────────────────────
import {
  POST,
  DELETE,
} from "@/app/api/brand/integrations/wise/route";
import { PayoutLaunchBlockedError } from "@/lib/payout/launch-gate";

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
    // Default: brand is launch-allowlisted for Wise (gate passes).
    mocks.assertPayoutLaunchAllowed.mockResolvedValue(undefined);
    // Ensure PAYMENT_MODE is not "live" so the sandbox config path is allowed.
    vi.stubEnv("PAYMENT_MODE", "sandbox");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("launch gate OFF → 403 fail-closed with ZERO provider calls or writes", async () => {
    seedOwner("brand-gated");
    mocks.assertPayoutLaunchAllowed.mockRejectedValue(
      new PayoutLaunchBlockedError("WISE", "NOT_ALLOWLISTED"),
    );

    const res = await POST(postReq({ apiToken: "tok", live: false }));
    expect(res.status).toBe(403);
    const body = await res.json();
    expect(body.reason).toBe("NOT_ALLOWLISTED");
    expect(mocks.assertPayoutLaunchAllowed).toHaveBeenCalledWith(
      "brand-gated",
      "WISE",
    );
    expect(mocks.wiseResolveProfileSelection).not.toHaveBeenCalled();
    expect(mocks.prisma.paymentIntegration.upsert).not.toHaveBeenCalled();
  });

  it("multiple business profiles → 409 needsProfileSelection with candidate list, no write", async () => {
    seedOwner();
    mocks.wiseResolveProfileSelection.mockResolvedValue({
      ok: false,
      needsSelection: true,
      profiles: [
        { id: 20, name: "Acme Ltd", type: "BUSINESS" },
        { id: 30, name: "Second Co", type: "BUSINESS" },
      ],
      error: "Multiple Wise business profiles found. Choose which one to use for payouts.",
    });

    const res = await POST(postReq({ apiToken: "tok", live: false }));
    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body.needsProfileSelection).toBe(true);
    expect(body.profiles).toEqual([
      { id: 20, name: "Acme Ltd", type: "BUSINESS" },
      { id: 30, name: "Second Co", type: "BUSINESS" },
    ]);
    // A pending selection must NOT persist anything (no ERROR row).
    expect(mocks.prisma.paymentIntegration.upsert).not.toHaveBeenCalled();
    expect(mocks.encrypt).not.toHaveBeenCalled();
  });

  it("explicit wiseProfileId is forwarded to the resolver and persisted", async () => {
    seedOwner("brand-sel");
    mocks.wiseResolveProfileSelection.mockResolvedValue({
      ok: true,
      profileId: 30,
      profileName: "Second Co",
      profileType: "BUSINESS",
    });

    const res = await POST(
      postReq({ apiToken: "tok", live: false, wiseProfileId: 30 }),
    );
    expect(res.status).toBe(200);
    expect(mocks.wiseResolveProfileSelection).toHaveBeenCalledWith(
      "tok",
      false,
      30,
    );
    const call = mocks.prisma.paymentIntegration.upsert.mock.calls[0][0];
    expect(call.update).toMatchObject({
      wiseProfileId: 30,
      wiseProfileName: "Second Co",
      wiseProfileType: "BUSINESS",
    });
    expect(call.create).toMatchObject({
      wiseProfileId: 30,
      wiseProfileName: "Second Co",
      wiseProfileType: "BUSINESS",
    });
  });

  it("PERSONAL-only token → 400 with actionable error + ERROR row, no encrypt", async () => {
    seedOwner("brand-personal");
    mocks.wiseResolveProfileSelection.mockResolvedValue({
      ok: false,
      error:
        "Wise payouts require a business profile. This token only has a personal profile — switch to a Wise Business account and generate the token there.",
    });

    const res = await POST(postReq({ apiToken: "tok", live: false }));
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toMatch(/business profile/i);
    expect(mocks.encrypt).not.toHaveBeenCalled();
    const call = mocks.prisma.paymentIntegration.upsert.mock.calls[0][0];
    expect(call.update).toMatchObject({ status: "ERROR" });
  });

  it("live deployment rejects live:false config → 400 before any provider call", async () => {
    seedOwner();
    vi.stubEnv("PAYMENT_MODE", "live");

    const res = await POST(postReq({ apiToken: "tok", live: false }));
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toMatch(/live deployment/i);
    expect(mocks.wiseResolveProfileSelection).not.toHaveBeenCalled();
    expect(mocks.prisma.paymentIntegration.upsert).not.toHaveBeenCalled();
  });

  it("G13(d): an admin acting-AS a brand (impersonation guard 403) cannot save Wise creds", async () => {
    seedOwner();
    mocks.guardAdminImpersonation.mockResolvedValue(
      NextResponse.json({ error: "impersonation" }, { status: 403 }),
    );

    const res = await POST(postReq({ apiToken: "t", live: false }));
    expect(res.status).toBe(403);
    expect(mocks.wiseResolveProfileSelection).not.toHaveBeenCalled();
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
    expect(mocks.wiseResolveProfileSelection).not.toHaveBeenCalled();
    expect(mocks.prisma.paymentIntegration.upsert).not.toHaveBeenCalled();
  });

  it("returns 403 for a COMMUNITY org (metrics-only — no integrations)", async () => {
    seedOwner();
    mocks.prisma.user.findUnique.mockResolvedValue({ orgType: "COMMUNITY" });

    const res = await POST(postReq({ apiToken: "t", live: false }));
    expect(res.status).toBe(403);
    const body = await res.json();
    expect(body.error).toMatch(/communities/i);
    expect(mocks.wiseResolveProfileSelection).not.toHaveBeenCalled();
    expect(mocks.prisma.paymentIntegration.upsert).not.toHaveBeenCalled();
  });

  it("returns 400 when apiToken is missing", async () => {
    seedOwner();

    const res = await POST(postReq({ live: false }));
    expect(res.status).toBe(400);
    expect(mocks.wiseResolveProfileSelection).not.toHaveBeenCalled();
  });

  it("returns 400 when apiToken is empty string", async () => {
    seedOwner();

    const res = await POST(postReq({ apiToken: "   ", live: false }));
    expect(res.status).toBe(400);
    expect(mocks.wiseResolveProfileSelection).not.toHaveBeenCalled();
  });

  it("returns 400 on invalid token AND persists ERROR row with lastError", async () => {
    seedOwner("brand-err-wise");
    mocks.wiseResolveProfileSelection.mockResolvedValue({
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
    mocks.wiseResolveProfileSelection.mockResolvedValue({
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
      profileType: "BUSINESS",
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
      wiseProfileName: "Acme Business Ltd",
      wiseProfileType: "BUSINESS",
      wiseLive: false,
      lastError: null,
    });
    expect(call.create).toMatchObject({
      brandId: "brand-ok-wise",
      provider: "WISE",
      status: "CONNECTED",
      wiseProfileId: 12345,
      wiseProfileName: "Acme Business Ltd",
      wiseProfileType: "BUSINESS",
      wiseLive: false,
    });
    expect(call.update.wiseApiToken).toMatch(/^enc\(/);
    expect(call.create.wiseApiToken).toMatch(/^enc\(/);
    // Raw token must NEVER be returned in the response.
    expect(JSON.stringify(body)).not.toContain("valid-token");
  });

  it("sandbox (live=false) → resolver called with false + wiseLive=false", async () => {
    seedOwner();
    mocks.wiseResolveProfileSelection.mockResolvedValue({
      ok: true,
      profileId: 1,
      profileName: "P",
      profileType: "BUSINESS",
    });

    await POST(postReq({ apiToken: "tok", live: false }));

    expect(mocks.wiseResolveProfileSelection).toHaveBeenCalledWith(
      "tok",
      false,
      undefined,
    );
    const call = mocks.prisma.paymentIntegration.upsert.mock.calls[0][0];
    expect(call.update.wiseLive).toBe(false);
    expect(call.create.wiseLive).toBe(false);
  });

  it("live (live=true) → passes true to the resolver + wiseLive=true", async () => {
    seedOwner();
    vi.stubEnv("PAYMENT_MODE", "live");
    mocks.wiseResolveProfileSelection.mockResolvedValue({
      ok: true,
      profileId: 2,
      profileName: "P2",
      profileType: "BUSINESS",
    });

    const res = await POST(postReq({ apiToken: "tok", live: true }));
    expect(res.status).toBe(200);
    expect(mocks.wiseResolveProfileSelection).toHaveBeenCalledWith(
      "tok",
      true,
      undefined,
    );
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
    // Default: brand is launch-allowlisted for Wise (gate passes).
    mocks.assertPayoutLaunchAllowed.mockResolvedValue(undefined);
  });

  it("launch gate OFF → 403 fail-closed with no write", async () => {
    seedOwner("brand-gated-del");
    mocks.assertPayoutLaunchAllowed.mockRejectedValue(
      new PayoutLaunchBlockedError("WISE", "NOT_ALLOWLISTED"),
    );

    const res = await DELETE();
    expect(res.status).toBe(403);
    expect(mocks.assertPayoutLaunchAllowed).toHaveBeenCalledWith(
      "brand-gated-del",
      "WISE",
    );
    expect(mocks.prisma.paymentIntegration.updateMany).not.toHaveBeenCalled();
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
