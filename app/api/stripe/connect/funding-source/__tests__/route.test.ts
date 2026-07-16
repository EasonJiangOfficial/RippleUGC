import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest, NextResponse } from "next/server";

const mockRequireBrandSession = vi.fn();
const mockCreateSetupIntent = vi.fn();
const mockConfirmSetupIntent = vi.fn();
const mockGetFundingStatus = vi.fn();
const mockRefreshBalance = vi.fn();
const mockDisconnect = vi.fn();
const mockGetStripeConnectEnabled = vi.hoisted(() =>
  vi.fn(async () => true),
);
// Codex D5: setup / confirm / DELETE all gained guardAdminImpersonation() —
// each is a brand ACH money-config mutation an admin act-as session must never
// perform.
const mockGuardImpersonation = vi.fn();
// Codex G13(c): setup / confirm / DELETE also gained an OWNER check + a community-org
// block (mirroring payout-method). The block is mocked here so happy paths pass through.
const mockBlockCommunity = vi.fn();

vi.mock("@/lib/site-settings", () => ({
  getStripeConnectEnabled: mockGetStripeConnectEnabled,
  getSiteSettings: vi.fn(),
  invalidateSettingsCache: vi.fn(),
}));

vi.mock("@/lib/brand-auth", () => ({
  requireBrandSession: () => mockRequireBrandSession(),
}));

vi.mock("@/lib/admin/impersonation", () => ({
  guardAdminImpersonation: () => mockGuardImpersonation(),
}));

vi.mock("@/lib/community", () => ({
  blockIfCommunityOrg: (...args: unknown[]) => mockBlockCommunity(...args),
}));

vi.mock("@/lib/stripe/connect-funding", () => ({
  createBrandFundingSetupIntent: (...args: unknown[]) =>
    mockCreateSetupIntent(...args),
  confirmBrandFundingSetupIntent: (...args: unknown[]) =>
    mockConfirmSetupIntent(...args),
  getBrandFundingSourceStatus: (...args: unknown[]) =>
    mockGetFundingStatus(...args),
  refreshBrandBankBalance: (...args: unknown[]) => mockRefreshBalance(...args),
  disconnectBrandFundingSource: (...args: unknown[]) => mockDisconnect(...args),
}));

function postReq(url: string, body: unknown = {}) {
  return new NextRequest(url, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-forwarded-for": "203.0.113.10, 10.0.0.1",
    },
    body: JSON.stringify(body),
  });
}

async function loadRoutes(enabled: boolean, fcBalances = false) {
  vi.resetModules();
  mockGetStripeConnectEnabled.mockResolvedValue(enabled);
  process.env.STRIPE_FC_BALANCES_ENABLED = fcBalances ? "true" : "false";
  const [setup, confirm, status, balance] = await Promise.all([
    import("../setup/route"),
    import("../confirm/route"),
    import("../route"),
    import("../balance/route"),
  ]);
  return { setup, confirm, status, balance };
}

describe("brand funding source routes", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetStripeConnectEnabled.mockResolvedValue(true);
    delete process.env.STRIPE_FC_BALANCES_ENABLED;
    mockRequireBrandSession.mockResolvedValue({
      brandId: "brand-1",
      userId: "brand-1",
      teamRole: "OWNER",
      error: null,
    });
    mockGuardImpersonation.mockResolvedValue(null); // not impersonating by default
    mockBlockCommunity.mockResolvedValue(null); // BRAND (not community) by default
  });

  // ── Codex G13(c): OWNER-only + community-org block on all three mutations ──
  it("G13(c): a MANAGER (non-OWNER) is 403'd on setup, confirm, and DELETE before any Stripe call", async () => {
    const { setup, confirm, status } = await loadRoutes(true);
    mockRequireBrandSession.mockResolvedValue({
      brandId: "brand-1",
      userId: "brand-1",
      teamRole: "MANAGER",
      error: null,
    });

    const setupRes = await setup.POST();
    const confirmRes = await confirm.POST(
      postReq(
        "https://app.example.com/api/stripe/connect/funding-source/confirm",
        { setupIntentId: "seti_1" },
      ),
    );
    const deleteRes = await status.DELETE();

    expect(setupRes.status).toBe(403);
    expect(confirmRes.status).toBe(403);
    expect(deleteRes.status).toBe(403);
    expect(mockCreateSetupIntent).not.toHaveBeenCalled();
    expect(mockConfirmSetupIntent).not.toHaveBeenCalled();
    expect(mockDisconnect).not.toHaveBeenCalled();
    // The impersonation + community guards run AFTER the OWNER check, so they aren't reached.
    expect(mockGuardImpersonation).not.toHaveBeenCalled();
  });

  it("G13(c): a community org is 403'd on setup, confirm, and DELETE — no bank mutation", async () => {
    const { setup, confirm, status } = await loadRoutes(true);
    mockBlockCommunity.mockResolvedValue(
      NextResponse.json({ error: "community orgs are metrics-only" }, { status: 403 }),
    );

    const setupRes = await setup.POST();
    const confirmRes = await confirm.POST(
      postReq(
        "https://app.example.com/api/stripe/connect/funding-source/confirm",
        { setupIntentId: "seti_1" },
      ),
    );
    const deleteRes = await status.DELETE();

    expect(setupRes.status).toBe(403);
    expect(confirmRes.status).toBe(403);
    expect(deleteRes.status).toBe(403);
    expect(mockCreateSetupIntent).not.toHaveBeenCalled();
    expect(mockConfirmSetupIntent).not.toHaveBeenCalled();
    expect(mockDisconnect).not.toHaveBeenCalled();
  });

  it("returns 404 with the flag off before auth or Stripe calls", async () => {
    const { setup, confirm, status } = await loadRoutes(false);

    const setupRes = await setup.POST();
    const confirmRes = await confirm.POST(
      postReq("https://app.example.com/api/stripe/connect/funding-source/confirm", {
        setupIntentId: "seti_1",
      }),
    );
    const statusRes = await status.GET();

    expect(setupRes.status).toBe(404);
    expect(confirmRes.status).toBe(404);
    expect(statusRes.status).toBe(404);
    expect(mockRequireBrandSession).not.toHaveBeenCalled();
    expect(mockCreateSetupIntent).not.toHaveBeenCalled();
    expect(mockConfirmSetupIntent).not.toHaveBeenCalled();
    expect(mockGetFundingStatus).not.toHaveBeenCalled();
  });

  it("creates a Financial Connections SetupIntent for the brand", async () => {
    const { setup } = await loadRoutes(true);
    mockCreateSetupIntent.mockResolvedValue({
      id: "seti_1",
      client_secret: "seti_secret",
    });

    const res = await setup.POST();
    const json = await res.json();

    expect(res.status).toBe(200);
    expect(json).toEqual({
      setupIntentId: "seti_1",
      clientSecret: "seti_secret",
    });
    expect(mockCreateSetupIntent).toHaveBeenCalledWith("brand-1");
  });

  it("returns Stripe setup errors as JSON instead of an opaque 500", async () => {
    const { setup } = await loadRoutes(true);
    const errorSpy = vi
      .spyOn(console, "error")
      .mockImplementation(() => undefined);
    mockCreateSetupIntent.mockRejectedValue(
      new Error("The payment method us_bank_account is not activated"),
    );

    const res = await setup.POST();
    const json = await res.json();

    expect(res.status).toBe(400);
    expect(json).toEqual({
      error: "The payment method us_bank_account is not activated",
    });
    expect(errorSpy).toHaveBeenCalledWith(
      "[connect-funding] setup-intent create failed:",
      expect.any(Error),
    );

    errorSpy.mockRestore();
  });

  it("confirms and stores the funding source with mandate IP evidence", async () => {
    const { confirm } = await loadRoutes(true);
    mockConfirmSetupIntent.mockResolvedValue({
      status: "ACTIVE",
      bankLast4: "6789",
      accountHolderType: "company",
      mandateAcceptedAt: new Date("2026-06-16T00:00:00Z"),
    });

    const res = await confirm.POST(
      postReq("https://app.example.com/api/stripe/connect/funding-source/confirm", {
        setupIntentId: "seti_1",
      }),
    );
    const json = await res.json();

    expect(res.status).toBe(200);
    expect(json.status).toBe("ACTIVE");
    expect(mockConfirmSetupIntent).toHaveBeenCalledWith({
      brandId: "brand-1",
      setupIntentId: "seti_1",
      mandateAcceptedIp: "203.0.113.10",
    });
  });

  it("propagates brand auth failures when the flag is on", async () => {
    const { status } = await loadRoutes(true);
    mockRequireBrandSession.mockResolvedValueOnce({
      brandId: null,
      userId: null,
      teamRole: null,
      error: NextResponse.json({ error: "Unauthorized" }, { status: 401 }),
    });

    const res = await status.GET();

    expect(res.status).toBe(401);
    expect(mockGetFundingStatus).not.toHaveBeenCalled();
  });

  it("balance route 404s when Connect is on but FC balances are off", async () => {
    const { balance } = await loadRoutes(true, false);

    const res = await balance.POST();

    expect(res.status).toBe(404);
    expect(mockRequireBrandSession).not.toHaveBeenCalled();
    expect(mockRefreshBalance).not.toHaveBeenCalled();
  });

  it("balance route returns the refreshed snapshot when both flags are on", async () => {
    const { balance } = await loadRoutes(true, true);
    mockRefreshBalance.mockResolvedValue({
      balanceCents: 250000,
      balanceCurrency: "usd",
      balanceAsOf: new Date("2026-06-17T00:00:00Z"),
      balanceFetchedAt: new Date("2026-06-17T01:00:00Z"),
      available: true,
    });

    const res = await balance.POST();
    const json = await res.json();

    expect(res.status).toBe(200);
    expect(json.balanceCents).toBe(250000);
    expect(json.available).toBe(true);
    expect(mockRefreshBalance).toHaveBeenCalledWith("brand-1");
  });

  it("balance route surfaces refresh failures as JSON, not a 500", async () => {
    const { balance } = await loadRoutes(true, true);
    const errorSpy = vi
      .spyOn(console, "error")
      .mockImplementation(() => undefined);
    mockRefreshBalance.mockRejectedValue(new Error("Stripe FC is unavailable"));

    const res = await balance.POST();
    const json = await res.json();

    expect(res.status).toBe(400);
    expect(json).toEqual({ error: "Stripe FC is unavailable" });

    errorSpy.mockRestore();
  });

  // ── F14: the BILLABLE balance refresh gets the same money-action stack as the
  // sibling funding-source mutations. Every denied path must NOT incur the charge. ──
  it("F14: a MANAGER (non-OWNER) is 403'd on balance refresh — the billable FC refresh is NEVER invoked, guards after the OWNER check not reached", async () => {
    const { balance } = await loadRoutes(true, true);
    mockRequireBrandSession.mockResolvedValue({
      brandId: "brand-1",
      userId: "brand-1",
      teamRole: "MANAGER",
      error: null,
    });

    const res = await balance.POST();

    expect(res.status).toBe(403);
    expect(mockRefreshBalance).not.toHaveBeenCalled();
    // The OWNER check precedes the impersonation + community guards.
    expect(mockGuardImpersonation).not.toHaveBeenCalled();
    expect(mockBlockCommunity).not.toHaveBeenCalled();
  });

  it("F14: admin act-as is BLOCKED on balance refresh (guard 403) — no billable refresh", async () => {
    const { balance } = await loadRoutes(true, true);
    mockGuardImpersonation.mockResolvedValue(
      NextResponse.json({ error: "impersonation" }, { status: 403 }),
    );

    const res = await balance.POST();
    const json = await res.json();

    expect(res.status).toBe(403);
    expect(json.error).toBe("impersonation");
    expect(mockRefreshBalance).not.toHaveBeenCalled();
  });

  it("F14: a community org is BLOCKED on balance refresh — no billable refresh", async () => {
    const { balance } = await loadRoutes(true, true);
    mockBlockCommunity.mockResolvedValue(
      NextResponse.json({ error: "community orgs are metrics-only" }, { status: 403 }),
    );

    const res = await balance.POST();

    expect(res.status).toBe(403);
    expect(mockBlockCommunity).toHaveBeenCalledWith("brand-1");
    expect(mockRefreshBalance).not.toHaveBeenCalled();
  });

  it("F14: an OWNER who is not impersonating and not community proceeds — the refresh IS invoked exactly once", async () => {
    const { balance } = await loadRoutes(true, true);
    mockRefreshBalance.mockResolvedValue({
      balanceCents: 100000,
      balanceCurrency: "usd",
      available: true,
    });

    const res = await balance.POST();

    expect(res.status).toBe(200);
    expect(mockGuardImpersonation).toHaveBeenCalledTimes(1);
    expect(mockRefreshBalance).toHaveBeenCalledTimes(1);
    expect(mockRefreshBalance).toHaveBeenCalledWith("brand-1");
  });

  it("DELETE 404s with the flag off before auth or Stripe calls", async () => {
    const { status } = await loadRoutes(false);

    const res = await status.DELETE();

    expect(res.status).toBe(404);
    expect(mockRequireBrandSession).not.toHaveBeenCalled();
    expect(mockDisconnect).not.toHaveBeenCalled();
  });

  it("DELETE disconnects the bank and returns the cleared status", async () => {
    const { status } = await loadRoutes(true);
    mockDisconnect.mockResolvedValue({
      status: "DISABLED",
      bankLast4: null,
      accountHolderType: null,
      mandateAcceptedAt: null,
    });

    const res = await status.DELETE();
    const json = await res.json();

    expect(res.status).toBe(200);
    expect(json.status).toBe("DISABLED");
    expect(json.bankLast4).toBeNull();
    expect(mockDisconnect).toHaveBeenCalledWith("brand-1");
  });

  it("DELETE surfaces a Stripe detach failure as JSON, not a 500", async () => {
    const { status } = await loadRoutes(true);
    const errorSpy = vi
      .spyOn(console, "error")
      .mockImplementation(() => undefined);
    mockDisconnect.mockRejectedValue(new Error("payment method is in use"));

    const res = await status.DELETE();
    const json = await res.json();

    expect(res.status).toBe(400);
    expect(json).toEqual({ error: "payment method is in use" });

    errorSpy.mockRestore();
  });

  // ─── Codex test 6 / D5: admin impersonation guard ─────────────────────────

  it("Codex test 6: setup POST blocks admin act-as with the guard's 403 — no Stripe mutation", async () => {
    const { setup } = await loadRoutes(true);
    mockGuardImpersonation.mockResolvedValue(
      NextResponse.json({ error: "impersonation" }, { status: 403 }),
    );

    const res = await setup.POST();

    expect(res.status).toBe(403);
    expect(mockCreateSetupIntent).not.toHaveBeenCalled();
  });

  it("Codex test 6: confirm POST blocks admin act-as with the guard's 403 — no Stripe mutation", async () => {
    const { confirm } = await loadRoutes(true);
    mockGuardImpersonation.mockResolvedValue(
      NextResponse.json({ error: "impersonation" }, { status: 403 }),
    );

    const res = await confirm.POST(
      postReq("https://app.example.com/api/stripe/connect/funding-source/confirm", {
        setupIntentId: "seti_1",
      }),
    );

    expect(res.status).toBe(403);
    expect(mockConfirmSetupIntent).not.toHaveBeenCalled();
  });

  it("Codex test 6: DELETE blocks admin act-as with the guard's 403 — no Stripe/Prisma mutation", async () => {
    const { status } = await loadRoutes(true);
    mockGuardImpersonation.mockResolvedValue(
      NextResponse.json({ error: "impersonation" }, { status: 403 }),
    );

    const res = await status.DELETE();
    const json = await res.json();

    expect(res.status).toBe(403);
    expect(json.error).toBe("impersonation");
    expect(mockDisconnect).not.toHaveBeenCalled();
  });

  it("Codex test 6: a normal (non-impersonating) owner proceeds through setup/confirm/DELETE", async () => {
    const { setup, confirm, status } = await loadRoutes(true);
    mockCreateSetupIntent.mockResolvedValue({ id: "seti_1", client_secret: "seti_secret" });
    mockConfirmSetupIntent.mockResolvedValue({ status: "ACTIVE" });
    mockDisconnect.mockResolvedValue({ status: "DISABLED" });

    const setupRes = await setup.POST();
    const confirmRes = await confirm.POST(
      postReq("https://app.example.com/api/stripe/connect/funding-source/confirm", {
        setupIntentId: "seti_1",
      }),
    );
    const deleteRes = await status.DELETE();

    expect(setupRes.status).toBe(200);
    expect(confirmRes.status).toBe(200);
    expect(deleteRes.status).toBe(200);
    expect(mockGuardImpersonation).toHaveBeenCalledTimes(3);
    expect(mockCreateSetupIntent).toHaveBeenCalled();
    expect(mockConfirmSetupIntent).toHaveBeenCalled();
    expect(mockDisconnect).toHaveBeenCalled();
  });
});
