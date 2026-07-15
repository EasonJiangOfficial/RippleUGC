import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest, NextResponse } from "next/server";

const mockRequireSession = vi.fn();
const mockUserFindUnique = vi.fn();
const mockPayoutFindUnique = vi.fn();
const mockPayoutCreate = vi.fn();
const mockCreateExpressAccount = vi.fn();
const mockCreateAccountLink = vi.fn();

vi.mock("@/lib/session", () => ({
  requireSession: () => mockRequireSession(),
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    user: { findUnique: (...args: unknown[]) => mockUserFindUnique(...args) },
    connectedPayoutAccount: {
      findUnique: (...args: unknown[]) => mockPayoutFindUnique(...args),
      create: (...args: unknown[]) => mockPayoutCreate(...args),
    },
  },
}));

vi.mock("@/lib/stripe/connect", () => ({
  createExpressAccount: (...args: unknown[]) => mockCreateExpressAccount(...args),
  createAccountLink: (...args: unknown[]) => mockCreateAccountLink(...args),
}));

function req(): NextRequest {
  return new NextRequest(
    "https://app.example.com/api/creator/payout-account/onboarding",
    { method: "POST" },
  );
}

function reqWithBody(body: unknown): NextRequest {
  return new NextRequest(
    "https://app.example.com/api/creator/payout-account/onboarding",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    },
  );
}

async function loadPost(enabled: boolean) {
  vi.resetModules();
  process.env.STRIPE_CONNECT_ENABLED = enabled ? "true" : "false";
  const mod = await import("../route");
  return mod.POST;
}

describe("POST /api/creator/payout-account/onboarding", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    delete process.env.STRIPE_CONNECT_ENABLED;
    mockRequireSession.mockResolvedValue({ userId: "user_1", error: null });
    mockUserFindUnique.mockResolvedValue({
      email: "creator@example.com",
      role: "CREATOR",
    });
    mockPayoutCreate.mockResolvedValue({});
    mockCreateAccountLink.mockResolvedValue({ url: "https://connect.test/link" });
  });

  it("returns 404 with the flag off before auth or Stripe calls", async () => {
    const POST = await loadPost(false);

    const res = await POST(req());

    expect(res.status).toBe(404);
    expect(mockRequireSession).not.toHaveBeenCalled();
    expect(mockCreateExpressAccount).not.toHaveBeenCalled();
  });

  it("creates a connected account once and returns an onboarding link", async () => {
    const POST = await loadPost(true);
    mockPayoutFindUnique.mockResolvedValueOnce(null);
    mockCreateExpressAccount.mockResolvedValue({
      id: "acct_1",
      country: "US",
      payouts_enabled: false,
      details_submitted: false,
      capabilities: { transfers: "pending" },
      requirements: { currently_due: ["external_account"], past_due: [] },
    });

    const res = await POST(req());
    const json = await res.json();

    expect(res.status).toBe(200);
    expect(json).toEqual({ url: "https://connect.test/link" });
    expect(mockCreateExpressAccount).toHaveBeenCalledWith(
      expect.objectContaining({
        email: "creator@example.com",
        metadata: { userId: "user_1" },
        idempotencyKey: "connect-account:user_1",
      }),
    );
    expect(mockPayoutCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          userId: "user_1",
          stripeAccountId: "acct_1",
          status: "NOT_STARTED",
          requirementsCurrentlyDue: ["external_account"],
        }),
      }),
    );
    expect(mockCreateAccountLink).toHaveBeenCalledWith(
      "acct_1",
      expect.objectContaining({
        refreshUrl: expect.stringContaining("stripe_connect=refresh"),
        returnUrl: expect.stringContaining("stripe_connect=return"),
      }),
    );
  });

  it("reuses an existing connected account and returns a fresh onboarding link", async () => {
    const POST = await loadPost(true);
    mockPayoutFindUnique.mockResolvedValueOnce({ stripeAccountId: "acct_existing" });

    const res = await POST(req());
    const json = await res.json();

    expect(res.status).toBe(200);
    expect(json.url).toBe("https://connect.test/link");
    expect(mockCreateExpressAccount).not.toHaveBeenCalled();
    expect(mockPayoutCreate).not.toHaveBeenCalled();
    expect(mockCreateAccountLink).toHaveBeenCalledWith(
      "acct_existing",
      expect.any(Object),
    );
  });

  it("propagates the auth response when unauthenticated", async () => {
    const POST = await loadPost(true);
    mockRequireSession.mockResolvedValueOnce({
      userId: null,
      error: NextResponse.json({ error: "Unauthorized" }, { status: 401 }),
    });

    const res = await POST(req());

    expect(res.status).toBe(401);
    expect(mockCreateExpressAccount).not.toHaveBeenCalled();
  });

  // ─── cross-border country ──────────────────────────────────────────────────

  it("threads a supported country (CA) into the Stripe account creation", async () => {
    const POST = await loadPost(true);
    mockPayoutFindUnique.mockResolvedValueOnce(null);
    mockCreateExpressAccount.mockResolvedValue({
      id: "acct_ca",
      country: "CA",
      payouts_enabled: false,
      details_submitted: false,
      capabilities: { transfers: "pending" },
      requirements: { currently_due: ["external_account"], past_due: [] },
    });

    const res = await POST(reqWithBody({ country: "CA" }));

    expect(res.status).toBe(200);
    expect(mockCreateExpressAccount).toHaveBeenCalledWith(
      expect.objectContaining({ country: "CA", metadata: { userId: "user_1" } }),
    );
  });

  it("normalizes lowercase country input before creating (ca -> CA)", async () => {
    const POST = await loadPost(true);
    mockPayoutFindUnique.mockResolvedValueOnce(null);
    mockCreateExpressAccount.mockResolvedValue({
      id: "acct_ca",
      country: "CA",
      capabilities: { transfers: "pending" },
      requirements: { currently_due: [], past_due: [] },
    });

    const res = await POST(reqWithBody({ country: "ca" }));

    expect(res.status).toBe(200);
    expect(mockCreateExpressAccount).toHaveBeenCalledWith(
      expect.objectContaining({ country: "CA" }),
    );
  });

  it("defaults to US (unchanged) when no country is supplied — no regression", async () => {
    const POST = await loadPost(true);
    mockPayoutFindUnique.mockResolvedValueOnce(null);
    mockCreateExpressAccount.mockResolvedValue({
      id: "acct_1",
      country: "US",
      capabilities: { transfers: "pending" },
      requirements: { currently_due: [], past_due: [] },
    });

    const res = await POST(req());

    expect(res.status).toBe(200);
    expect(mockCreateExpressAccount).toHaveBeenCalledWith(
      expect.objectContaining({ country: "US" }),
    );
  });

  it("rejects an unsupported country with 400 and NEVER calls Stripe", async () => {
    const POST = await loadPost(true);
    // No findUnique mock: the route must 400 at the country check, before any DB
    // or Stripe call. (Mocking findUnique here would leak an unconsumed
    // mockResolvedValueOnce into later tests, since clearAllMocks keeps the queue.)

    const res = await POST(reqWithBody({ country: "XX" }));
    const json = await res.json();

    expect(res.status).toBe(400);
    expect(typeof json.error).toBe("string");
    expect(mockPayoutFindUnique).not.toHaveBeenCalled();
    expect(mockCreateExpressAccount).not.toHaveBeenCalled();
    expect(mockPayoutCreate).not.toHaveBeenCalled();
  });

  it("rejects a Global-Payouts-only country (IN) with 400 — not a cross-border destination", async () => {
    const POST = await loadPost(true);

    const res = await POST(reqWithBody({ country: "IN" }));

    expect(res.status).toBe(400);
    expect(mockPayoutFindUnique).not.toHaveBeenCalled();
    expect(mockCreateExpressAccount).not.toHaveBeenCalled();
  });

  it("rejects changing the country of an EXISTING account (409) and calls no Stripe", async () => {
    const POST = await loadPost(true);
    // Creator already has a US account; requesting CA must be refused (immutable).
    mockPayoutFindUnique.mockResolvedValueOnce({
      stripeAccountId: "acct_existing",
      country: "US",
    });

    const res = await POST(reqWithBody({ country: "CA" }));
    const json = await res.json();

    expect(res.status).toBe(409);
    expect(json.error).toMatch(/contact support/i);
    expect(mockCreateExpressAccount).not.toHaveBeenCalled();
    expect(mockCreateAccountLink).not.toHaveBeenCalled();
  });

  it("allows re-entry for an existing account when the SAME country is requested (no false 409)", async () => {
    const POST = await loadPost(true);
    mockPayoutFindUnique.mockResolvedValueOnce({
      stripeAccountId: "acct_ca",
      country: "CA",
    });

    const res = await POST(reqWithBody({ country: "CA" }));
    const json = await res.json();

    expect(res.status).toBe(200);
    expect(json.url).toBe("https://connect.test/link");
    expect(mockCreateExpressAccount).not.toHaveBeenCalled();
    expect(mockCreateAccountLink).toHaveBeenCalledWith(
      "acct_ca",
      expect.any(Object),
    );
  });
});
