import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest, NextResponse } from "next/server";

const mockRequireSession = vi.fn();
const mockGuardImpersonation = vi.fn();
const mockUserFindUnique = vi.fn();
const mockUserUpdate = vi.fn();
const mockPayoutFindUnique = vi.fn();
const mockPayoutCreate = vi.fn();
const mockCreateExpressAccount = vi.fn();
const mockCreateAccountLink = vi.fn();
const mockGetStripeConnectEnabled = vi.hoisted(() =>
  vi.fn(async () => true),
);

vi.mock("@/lib/site-settings", () => ({
  getStripeConnectEnabled: mockGetStripeConnectEnabled,
  getSiteSettings: vi.fn(),
  invalidateSettingsCache: vi.fn(),
}));

vi.mock("@/lib/session", () => ({
  requireSession: () => mockRequireSession(),
}));

vi.mock("@/lib/admin/impersonation", () => ({
  guardAdminImpersonation: () => mockGuardImpersonation(),
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    user: {
      findUnique: (...args: unknown[]) => mockUserFindUnique(...args),
      update: (...args: unknown[]) => mockUserUpdate(...args),
    },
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

/** POST with a RAW (possibly invalid-JSON) body string, to exercise F1. */
function reqWithRawBody(raw: string): NextRequest {
  return new NextRequest(
    "https://app.example.com/api/creator/payout-account/onboarding",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: raw,
    },
  );
}

async function loadPost(enabled: boolean) {
  vi.resetModules();
  mockGetStripeConnectEnabled.mockResolvedValue(enabled);
  const mod = await import("../route");
  return mod.POST;
}

describe("POST /api/creator/payout-account/onboarding", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetStripeConnectEnabled.mockResolvedValue(true);
    mockRequireSession.mockResolvedValue({ userId: "user_1", error: null });
    mockGuardImpersonation.mockResolvedValue(null); // not impersonating by default
    mockUserFindUnique.mockResolvedValue({
      email: "creator@example.com",
      role: "CREATOR",
      payoutAccountCountryIntent: null,
    });
    mockUserUpdate.mockResolvedValue({});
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

  // ─── F1: raw-body strictness ─────────────────────────────────────────────────

  it("F1: an EMPTY body creates a US account (back-compat) with EXACT create args", async () => {
    const POST = await loadPost(true);
    mockPayoutFindUnique.mockResolvedValueOnce(null);
    mockCreateExpressAccount.mockResolvedValue({
      id: "acct_1",
      country: "US",
      capabilities: { transfers: "pending" },
      requirements: { currently_due: [], past_due: [] },
    });

    const res = await POST(req()); // bodyless

    expect(res.status).toBe(200);
    // EXACT args (not objectContaining) — pins the US-default regression precisely.
    expect(mockCreateExpressAccount).toHaveBeenCalledWith({
      email: "creator@example.com",
      country: "US",
      metadata: { userId: "user_1" },
      idempotencyKey: "connect-account:user_1",
    });
  });

  it("F1: MALFORMED JSON is a 400 and NEVER reaches Stripe (no silent US account)", async () => {
    const POST = await loadPost(true);
    mockPayoutFindUnique.mockResolvedValueOnce(null);

    // A truncated Canadian request — must NOT create a US account.
    const res = await POST(reqWithRawBody('{"country":"CA"'));

    expect(res.status).toBe(400);
    expect(mockCreateExpressAccount).not.toHaveBeenCalled();
    expect(mockPayoutCreate).not.toHaveBeenCalled();
    expect(mockUserUpdate).not.toHaveBeenCalled();
  });

  it("F1: top-level JSON null is a 400 (not treated as an empty body)", async () => {
    const POST = await loadPost(true);
    const res = await POST(reqWithRawBody("null"));
    expect(res.status).toBe(400);
    expect(mockCreateExpressAccount).not.toHaveBeenCalled();
  });

  it("F1: rejects empty-string, 3-letter, and non-string country (400, no Stripe)", async () => {
    const POST = await loadPost(true);

    for (const bad of [{ country: "" }, { country: "USA" }, { country: 42 }]) {
      mockCreateExpressAccount.mockClear();
      const res = await POST(reqWithBody(bad));
      expect(res.status).toBe(400);
      expect(mockCreateExpressAccount).not.toHaveBeenCalled();
    }
  });

  it("F1: rejects an unknown extra key (strict schema) with 400 — blocks an IDOR-shaped body", async () => {
    const POST = await loadPost(true);
    // A body smuggling a victim userId must be rejected outright (strict()).
    const res = await POST(reqWithBody({ country: "US", userId: "victim" }));
    expect(res.status).toBe(400);
    expect(mockCreateExpressAccount).not.toHaveBeenCalled();
  });

  // ─── F2: admin impersonation guard ───────────────────────────────────────────

  it("F2: blocks admin act-as with the guard's 403 — no Stripe, no Prisma write", async () => {
    const POST = await loadPost(true);
    mockGuardImpersonation.mockResolvedValue(
      NextResponse.json({ error: "impersonation" }, { status: 403 }),
    );

    const res = await POST(reqWithBody({ country: "CA" }));

    expect(res.status).toBe(403);
    // The guard runs BEFORE any account lookup / creation.
    expect(mockUserFindUnique).not.toHaveBeenCalled();
    expect(mockPayoutFindUnique).not.toHaveBeenCalled();
    expect(mockCreateExpressAccount).not.toHaveBeenCalled();
    expect(mockUserUpdate).not.toHaveBeenCalled();
  });

  // ─── F4: creation-intent saga ────────────────────────────────────────────────

  it("F4: persists the country intent BEFORE calling Stripe (order enforced)", async () => {
    const POST = await loadPost(true);
    mockPayoutFindUnique.mockResolvedValueOnce(null);
    mockCreateExpressAccount.mockResolvedValue({
      id: "acct_ca",
      country: "CA",
      capabilities: { transfers: "pending" },
      requirements: { currently_due: [], past_due: [] },
    });

    await POST(reqWithBody({ country: "CA" }));

    expect(mockUserUpdate).toHaveBeenCalledWith({
      where: { id: "user_1" },
      data: { payoutAccountCountryIntent: "CA" },
    });
    // Intent write happens strictly before the Stripe account is created.
    const intentOrder = mockUserUpdate.mock.invocationCallOrder[0];
    const stripeOrder = mockCreateExpressAccount.mock.invocationCallOrder[0];
    expect(intentOrder).toBeLessThan(stripeOrder);
  });

  it("F4: after a Stripe-ok / DB-fail orphan, a DIFFERENT-country retry 409s pre-Stripe (no 2nd account)", async () => {
    const POST = await loadPost(true);
    // Simulate the retry AFTER the first attempt persisted intent=CA but never
    // wrote the account row (DB failure). No account exists; the stored intent is CA.
    mockUserFindUnique.mockResolvedValue({
      email: "creator@example.com",
      role: "CREATOR",
      payoutAccountCountryIntent: "CA",
    });
    mockPayoutFindUnique.mockResolvedValueOnce(null); // orphan: no account row

    const res = await POST(reqWithBody({ country: "US" })); // different country
    const json = await res.json();

    expect(res.status).toBe(409);
    expect(json.error).toMatch(/CA/);
    expect(json.error).toMatch(/contact support/i);
    // No second Stripe account is created.
    expect(mockCreateExpressAccount).not.toHaveBeenCalled();
  });

  it("F4: a SAME-country retry after an orphan proceeds to create the account", async () => {
    const POST = await loadPost(true);
    mockUserFindUnique.mockResolvedValue({
      email: "creator@example.com",
      role: "CREATOR",
      payoutAccountCountryIntent: "CA",
    });
    mockPayoutFindUnique.mockResolvedValueOnce(null);
    mockCreateExpressAccount.mockResolvedValue({
      id: "acct_ca_2",
      country: "CA",
      capabilities: { transfers: "pending" },
      requirements: { currently_due: [], past_due: [] },
    });

    const res = await POST(reqWithBody({ country: "CA" }));

    expect(res.status).toBe(200);
    expect(mockCreateExpressAccount).toHaveBeenCalledWith(
      expect.objectContaining({ country: "CA" }),
    );
  });
});
